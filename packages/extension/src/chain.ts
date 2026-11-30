import type { Network } from '@dash-sites/core';
import { CHECKPOINTS, SEEDS, SNAPSHOT_VERSION, syncChain, type ChainSnapshot } from '@dash-sites/core/chain';
import { chainKey, seedsKey } from './shared.js';

/** The SDK asks again when it meets a quorum it has no key for; the chain is not proven again sooner than this. */
const REFRESH_FLOOR_MS = 30_000;
/** A stored proof older than this is used as it is and refreshed in the background. */
const BACKGROUND_REFRESH_MS = 10 * 60_000;

async function stored(network: Network): Promise<ChainSnapshot | undefined> {
  const value = await chrome.storage.local
    .get(chainKey(network))
    .then((items) => items[chainKey(network)] as ChainSnapshot | undefined)
    .catch(() => undefined);
  return value?.version === SNAPSHOT_VERSION && value.network === network ? value : undefined;
}

async function learnedSeeds(network: Network): Promise<string[]> {
  const value = await chrome.storage.local
    .get(seedsKey(network))
    .then((items) => items[seedsKey(network)] as unknown)
    .catch(() => undefined);
  return Array.isArray(value) ? value.filter((node): node is string => typeof node === 'string' && node.startsWith('https://')) : [];
}

/**
 * The proven chain state for a network, kept by the background worker for every tab and stored
 * across restarts. One sync runs at a time; callers that arrive while it runs wait for it and get
 * its progress.
 */
export class ChainKeeper {
  private snapshot?: ChainSnapshot;
  private running?: Promise<ChainSnapshot>;
  private readonly listeners = new Set<(message: string) => void>();
  private disposed = false;

  constructor(private readonly network: Network) {}

  /** After the user removed the stored proof: a sync still running does not store its result. */
  dispose(): void {
    this.disposed = true;
  }

  /** What was proven last, without syncing. */
  async current(): Promise<ChainSnapshot | undefined> {
    if (!this.snapshot) {
      const read = await stored(this.network);
      this.snapshot ??= read;
    }
    return this.snapshot;
  }

  /**
   * The proven keys for opening a site: the stored ones at once, whatever their age (the SDK asks
   * for newer ones when a response needs them), refreshed in the background once they are a while
   * old. Only a browser that never proved the chain waits for a sync.
   */
  async get(progress?: (message: string) => void): Promise<ChainSnapshot> {
    const current = await this.current();
    if (!current) return this.sync(progress);
    if (Date.now() - current.syncedAt > BACKGROUND_REFRESH_MS) this.sync().catch(() => undefined);
    return current;
  }

  /** For the SDK when it meets a quorum it has no key for: a new proof, or the stored keys if that fails. */
  async refresh(): Promise<ChainSnapshot> {
    const current = await this.current();
    if (current && Date.now() - current.syncedAt < REFRESH_FLOOR_MS) return current;
    try {
      return await this.sync();
    } catch (error) {
      if (current) return current;
      throw error;
    }
  }

  sync(progress?: (message: string) => void): Promise<ChainSnapshot> {
    if (progress) this.listeners.add(progress);
    this.running ??= (async () => {
      try {
        const checkpoint = CHECKPOINTS[this.network];
        const seeds = SEEDS[this.network];
        if (!checkpoint || !seeds) throw new Error(`This build has no checkpoint for ${this.network}`);
        const previous = await this.current();
        const learned = await learnedSeeds(this.network);
        const next = await syncChain({
          network: this.network,
          checkpoint,
          seeds,
          learnedSeeds: learned,
          ...(previous ? { previous } : {}),
          onProgress: (message) => {
            for (const listener of this.listeners) listener(message);
          },
        });
        this.snapshot = next;
        // The learned seeds are stored even after "Forget the verified chain": they are public node addresses, not a proof.
        if (next.learnedSeeds?.length) await chrome.storage.local.set({ [seedsKey(this.network)]: next.learnedSeeds }).catch(() => undefined);
        if (!this.disposed) await chrome.storage.local.set({ [chainKey(this.network)]: next }).catch((error: unknown) => console.warn('Dash Sites: could not store the chain proof', error));
        return next;
      } finally {
        this.running = undefined;
        this.listeners.clear();
      }
    })();
    return this.running;
  }
}
