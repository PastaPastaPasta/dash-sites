import { PlatformPrefetch as Prefetch, type PrefetchOptions as BaseOptions } from '@dash-sites/core/prefetch';
import { selectBiasedCandidates, visitorCoords, type NodeGeo } from './geo.js';

export { encodeCompositeNameQuery, GET_DOCUMENTS_PATH, GET_EPOCHS_INFO_BODY, GET_EPOCHS_INFO_PATH, grpcStatusFromResponse } from '@dash-sites/core/prefetch';

export interface PrefetchOptions extends Omit<BaseOptions, 'candidates'> {
  /**
   * Platform nodes to race, as `https://host:port`, and the CloudFront edge the visitor was served from
   * when known, to put nearby nodes first. Nodes are untrusted: every answer is proof-checked.
   */
  nodes: () => Promise<{ nodes: string[]; pop?: string | null; always?: string[] }>;
  geo?: NodeGeo;
  tries?: number;
}

/** The prefetch of dash.site's worker: it races Platform nodes, nearby ones first. */
export class PlatformPrefetch extends Prefetch {
  constructor(private readonly shell: PrefetchOptions) {
    super(shell);
  }

  protected override async candidates(): Promise<string[]> {
    const { geo, tries = 10 } = this.shell;
    const { nodes, pop, always = [] } = await this.shell.nodes();
    const hosts = nodes.filter((node) => !always.includes(node)).map((node) => node.replace(/^https:\/\//, ''));
    return [...always, ...selectBiasedCandidates(hosts, visitorCoords(pop), geo, { tries }).map((host) => `https://${host}`)];
  }
}
