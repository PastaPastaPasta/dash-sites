import { PlatformPrefetch as Prefetch, type PrefetchOptions as BaseOptions } from '@dash-sites/core/prefetch';
import { selectBiasedCandidates, visitorCoords, type NodeGeo } from './geo.js';

export { encodeCompositeNameQuery, GET_DOCUMENTS_PATH, GET_EPOCHS_INFO_BODY, GET_EPOCHS_INFO_PATH, grpcStatusFromResponse } from '@dash-sites/core/prefetch';

export interface PrefetchOptions extends Omit<BaseOptions, 'candidates'> {
  /** Platform nodes to race, as `https://host:port`: those of the chain-proven list, or the bundled seeds before there is one. */
  nodes: () => Promise<string[]>;
  geo?: NodeGeo;
  tries?: number;
}

/** The prefetch of dash.site's worker: it races proven Platform nodes, nearest first by the bundled node locations. */
export class PlatformPrefetch extends Prefetch {
  constructor(private readonly shell: PrefetchOptions) {
    super(shell);
  }

  protected override async candidates(): Promise<string[]> {
    const { geo, tries = 10 } = this.shell;
    const hosts = (await this.shell.nodes()).map((node) => node.replace(/^https:\/\//, ''));
    return selectBiasedCandidates(hosts, visitorCoords(null), geo, { tries }).map((host) => `https://${host}`);
  }
}
