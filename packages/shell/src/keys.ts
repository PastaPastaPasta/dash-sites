import type { ChainSnapshot, SnapshotSource } from '@dash-sites/core/chain';

export interface KeySourceOptions {
  /** The proof this worker has, if any. */
  current(): ChainSnapshot | undefined;
  /** A proof, made now if there is none. */
  get(): Promise<ChainSnapshot>;
  /** A newer proof, for a quorum the SDK has no key for. */
  refresh(): Promise<ChainSnapshot>;
  /** The quorum service's keys, recorded as handed over so the proof can check them. */
  service(): Promise<ChainSnapshot>;
  /** True on restarts and updates, or once all proof attempts have failed. */
  refused(): boolean;
  /** True while the SDK is connecting: its first asks are answered from what is there. */
  connecting(): boolean;
}

/**
 * The keys the SDK is handed. With a proof, proven keys only. Without one, the service's keys, but
 * looked at again once the service has answered: if the proof landed meanwhile its check has already
 * run, so the service's keys would never be checked, and proven keys are handed over instead; if the
 * service was refused meanwhile, the SDK waits for a proof. With no answer from the service, it waits
 * for the proof too.
 */
export function keySource(options: KeySourceOptions): SnapshotSource {
  return async () => {
    const proven = options.current();
    if (proven) return options.connecting() ? proven : options.refresh();
    if (options.refused()) return options.get();
    const served = await options.service().catch(() => options.get());
    const now = options.current();
    if (now) return now;
    if (options.refused()) return options.get();
    return served;
  };
}
