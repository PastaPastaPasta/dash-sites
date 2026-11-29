import { utf8 } from '@dash-sites/core';
import { LIST_LIMIT_MS, PlatformPrefetch as Prefetch, type PrefetchOptions as BaseOptions } from '@dash-sites/core/prefetch';
import { selectBiasedCandidates, visitorCoords, type NodeGeo } from './geo.js';

export { encodeCompositeNameQuery, GET_DOCUMENTS_PATH, GET_EPOCHS_INFO_BODY, GET_EPOCHS_INFO_PATH, grpcStatusFromResponse } from '@dash-sites/core/prefetch';

const HOST = /^([a-z\d.-]+|\[[\da-f:.]+\]):\d{1,5}$/i;

interface Masternode {
  status?: string;
  versionCheck?: string;
  addresses?: { platform_https?: string[] };
}

export interface PrefetchOptions extends Omit<BaseOptions, 'candidates' | 'warm'> {
  quorumUrl: string;
  geo?: NodeGeo;
  tries?: number;
}

/** The prefetch of dash.site's worker: it races nodes of the quorum service's masternode list, nearest first. */
export class PlatformPrefetch extends Prefetch {
  constructor(private readonly shell: PrefetchOptions) {
    super({ ...shell, warm: [`${shell.quorumUrl}/quorums`, `${shell.quorumUrl}/previous`] });
  }

  override start(): void {
    if (this.shell.quorumUrl) super.start();
  }

  protected override async candidates(): Promise<string[]> {
    const { quorumUrl, fetch, geo, tries = 10 } = this.shell;
    const listUrl = `${quorumUrl}/masternodes`;
    const response = await fetch(listUrl, { credentials: 'omit', signal: AbortSignal.timeout(LIST_LIMIT_MS) });
    const listBytes = new Uint8Array(await response.arrayBuffer());
    if (response.ok) this.keepGet(listUrl, response, listBytes);
    const { data } = JSON.parse(utf8.decode(listBytes)) as { data?: Masternode[] };
    const hosts = (data ?? [])
      .filter((node) => node.status === 'ENABLED' && node.versionCheck === 'success')
      .map((node) => node.addresses?.platform_https?.[0])
      .filter((host): host is string => typeof host === 'string' && HOST.test(host));
    const visitor = visitorCoords(response.headers.get('x-amz-cf-pop'));
    return selectBiasedCandidates(hosts, visitor, geo, { tries }).map((host) => `https://${host}`);
  }
}
