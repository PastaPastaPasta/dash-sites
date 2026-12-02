import type { Network } from '@dash-sites/core';
import { CHECKPOINTS, SEEDS, setX11, SNAPSHOT_VERSION, syncChain, x11FromWasm, type ChainSnapshot } from '@dash-sites/core/chain';
import { chainKey, seedsKey } from './shared.js';

/** The SDK asks again when it meets a quorum it has no key for; the chain is not proven again sooner than this. */
const REFRESH_FLOOR_MS = 30_000;
/** A stored proof older than this is used as it is and refreshed in the background. */
const BACKGROUND_REFRESH_MS = 10 * 60_000;

let x11Ready: Promise<void> | undefined;
/** Compiles and installs the bundled WebAssembly X11 hasher once per worker (~15x faster than pure JS). */
function loadX11(): Promise<void> {
  x11Ready ??= (async () => {
    if (typeof chrome === 'undefined' || typeof chrome.runtime?.getURL !== 'function') return;
    const module = await WebAssembly.compileStreaming(fetch(chrome.runtime.getURL('x11.wasm')));
    setX11(await x11FromWasm(module));
  })().catch(() => {
    x11Ready = undefined;
  });
  return x11Ready;
}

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
  async get(progress?: (message: string) => void, prefer?: readonly string[]): Promise<ChainSnapshot> {
    const current = await this.current();
    if (!current) return this.sync(progress, prefer);
    if (Date.now() - current.syncedAt > BACKGROUND_REFRESH_MS) this.sync(undefined, prefer).catch(() => undefined);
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

  sync(progress?: (message: string) => void, prefer?: readonly string[]): Promise<ChainSnapshot> {
    if (progress) this.listeners.add(progress);
    this.running ??= (async () => {
      try {
        const checkpoint = CHECKPOINTS[this.network];
        const seeds = SEEDS[this.network];
        if (!checkpoint || !seeds) throw new Error(`This build has no checkpoint for ${this.network}`);
        const [, previous, learned] = await Promise.all([loadX11(), this.current(), learnedSeeds(this.network)]);
        const next = await syncChain({
          network: this.network,
          checkpoint,
          seeds,
          learnedSeeds: learned,
          ...(prefer?.length ? { prefer } : {}),
          ...(previous ? { previous } : {}),
          onProgress: (message) => {
            for (const listener of this.listeners) listener(message);
          },
        });
        this.snapshot = next;
        if (!this.disposed) {
          const { learnedSeeds: seedsLearned, ...proof } = next;
          await chrome.storage.local
            .set({ [chainKey(this.network)]: proof, ...(seedsLearned?.length ? { [seedsKey(this.network)]: seedsLearned } : {}) })
            .catch((error: unknown) => console.warn('Dash Sites: could not store the chain proof', error));
        }
        return next;
      } finally {
        this.running = undefined;
        this.listeners.clear();
      }
    })();
    return this.running;
  }
}
