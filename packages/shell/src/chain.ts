import { CHECKPOINTS, SEEDS, syncChain, type ChainNetwork, type ChainSnapshot, type SyncOptions } from '@dash-sites/core/chain';

/** The SDK asks again when it meets a quorum it has no key for; the chain is not proven again sooner than this. */
const REFRESH_FLOOR_MS = 30_000;
/** A proof older than this is used as it is and refreshed in the background. */
const BACKGROUND_REFRESH_MS = 10 * 60_000;

/** Site code can write origin storage. Only a proof made in this worker can seed another sync. */
export class ChainKeeper {
  private snapshot?: ChainSnapshot;
  private running?: Promise<ChainSnapshot>;

  constructor(
    readonly network: ChainNetwork,
    private readonly options: { sync?: (options: SyncOptions) => Promise<ChainSnapshot>; ready?: () => Promise<void> } = {},
  ) {}

  /** True if this build carries a checkpoint for its network. */
  static supports(network: string): network is ChainNetwork {
    return Boolean(CHECKPOINTS[network as ChainNetwork] && SEEDS[network as ChainNetwork]);
  }

  /** What this worker has proven, without syncing. */
  current(): ChainSnapshot | undefined {
    return this.snapshot;
  }

  /** The proven keys, refreshed in the background once they are a while old. */
  async get(): Promise<ChainSnapshot> {
    const current = this.snapshot;
    if (!current) return this.run();
    if (Date.now() - current.syncedAt > BACKGROUND_REFRESH_MS) this.run().catch(() => undefined);
    return current;
  }

  /** For the SDK when it meets a quorum it has no key for: a new proof, or the current keys if that fails. */
  async refresh(): Promise<ChainSnapshot> {
    const current = this.snapshot;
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

  /** Nodes of this worker's proof, or the bundled seeds before there is one. */
  nodes(): string[] {
    return this.snapshot?.nodes ?? [...(SEEDS[this.network] ?? [])];
  }

  private run(): Promise<ChainSnapshot> {
    this.running ??= (async () => {
      try {
        await this.options.ready?.();
        const previous = this.snapshot;
        const next = await (this.options.sync ?? syncChain)({
          network: this.network,
          checkpoint: CHECKPOINTS[this.network] as NonNullable<(typeof CHECKPOINTS)[ChainNetwork]>,
          seeds: SEEDS[this.network] ?? [],
          ...(previous ? { previous, learnedSeeds: previous.learnedSeeds ?? [] } : {}),
        });
        this.snapshot = next;
        return next;
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }
}
