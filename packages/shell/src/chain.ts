import { CHECKPOINTS, SEEDS, SNAPSHOT_VERSION, syncChain, type ChainNetwork, type ChainSnapshot, type SyncOptions } from '@dash-sites/core/chain';

/** The SDK asks again when it meets a quorum it has no key for; the chain is not proven again sooner than this. */
const REFRESH_FLOOR_MS = 30_000;
/** A stored proof older than this is used as it is and refreshed in the background. */
const BACKGROUND_REFRESH_MS = 10 * 60_000;

/** Where a keeper keeps what it proved: the origin's Cache Storage in the worker, a map in tests. */
export interface ChainStorage {
  load(): Promise<unknown>;
  save(snapshot: ChainSnapshot): Promise<void>;
}

export function cacheStorage(cacheName: string, network: ChainNetwork): ChainStorage {
  const key = `/chain/${network}`;
  return {
    async load() {
      const response = await (await caches.open(cacheName)).match(key);
      return response ? response.json() : undefined;
    },
    async save(snapshot) {
      await (await caches.open(cacheName)).put(key, new Response(JSON.stringify(snapshot), { headers: { 'Content-Type': 'application/json' } }));
    },
  };
}

const isSnapshot = (value: unknown, network: ChainNetwork): value is ChainSnapshot => {
  const snapshot = value as Partial<ChainSnapshot> | undefined;
  return snapshot?.version === SNAPSHOT_VERSION && snapshot.network === network && Array.isArray(snapshot.quorums) && Array.isArray(snapshot.nodes);
};

/**
 * The quorum keys this origin proved from the Dash chain, as the extension does: from the bundled
 * checkpoint and seeds on a first visit, and from the stored proof after that, checking only new
 * blocks. One sync runs at a time; callers that arrive while it runs wait for it.
 */
export class ChainKeeper {
  private snapshot?: ChainSnapshot;
  private running?: Promise<ChainSnapshot>;

  constructor(
    readonly network: ChainNetwork,
    private readonly storage: ChainStorage,
    private readonly options: { sync?: (options: SyncOptions) => Promise<ChainSnapshot>; ready?: () => Promise<void> } = {},
  ) {}

  /** True if this build carries a checkpoint for its network. */
  static supports(network: string): network is ChainNetwork {
    return Boolean(CHECKPOINTS[network as ChainNetwork] && SEEDS[network as ChainNetwork]);
  }

  /** What was proven last, without syncing. */
  async current(): Promise<ChainSnapshot | undefined> {
    if (!this.snapshot) {
      const stored = await this.storage.load().catch(() => undefined);
      if (isSnapshot(stored, this.network)) this.snapshot ??= stored;
    }
    return this.snapshot;
  }

  /** The proven keys: the stored ones at once, refreshed in the background once they are a while old. */
  async get(): Promise<ChainSnapshot> {
    const current = await this.current();
    if (!current) return this.run();
    if (Date.now() - current.syncedAt > BACKGROUND_REFRESH_MS) this.run().catch(() => undefined);
    return current;
  }

  /** For the SDK when it meets a quorum it has no key for: a new proof, or the stored keys if that fails. */
  async refresh(): Promise<ChainSnapshot> {
    const current = await this.current();
    if (current && Date.now() - current.syncedAt < REFRESH_FLOOR_MS) return current;
    try {
      return await this.run();
    } catch (error) {
      if (current) return current;
      throw error;
    }
  }

  /** A new proof now, whatever the age of the last one. */
  prove(): Promise<ChainSnapshot> {
    return this.run();
  }

  /** Stores the proof in memory again, after something wiped the origin's storage. */
  async persist(): Promise<void> {
    if (this.snapshot) await this.storage.save(this.snapshot).catch(() => undefined);
  }

  /** Nodes of the stored proof, or the bundled seeds before there is one. */
  async nodes(): Promise<string[]> {
    return (await this.current())?.nodes ?? [...(SEEDS[this.network] ?? [])];
  }

  private run(): Promise<ChainSnapshot> {
    this.running ??= (async () => {
      try {
        const previous = await this.current();
        await this.options.ready?.();
        const next = await (this.options.sync ?? syncChain)({
          network: this.network,
          checkpoint: CHECKPOINTS[this.network] as NonNullable<(typeof CHECKPOINTS)[ChainNetwork]>,
          seeds: SEEDS[this.network] ?? [],
          ...(previous ? { previous, learnedSeeds: previous.learnedSeeds ?? [] } : {}),
        });
        this.snapshot = next;
        await this.storage.save(next).catch(() => undefined);
        return next;
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }
}
