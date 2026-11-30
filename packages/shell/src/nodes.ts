import type { PlatformReader } from '@dash-sites/core';

/**
 * The reader on the picked nodes. Its first failure calls `unpin`, which moves the worker to a reader
 * on a wider sample of the proven nodes: a short outage can get the few picked nodes banned, where more
 * nodes would have absorbed it. A query that failed because every picked node was banned is retried there.
 */
export function unpinOnFailure(inner: PlatformReader, unpin: () => Promise<PlatformReader>): PlatformReader {
  const run = async <T>(query: (reader: PlatformReader) => Promise<T>): Promise<T> => {
    try {
      return await query(inner);
    } catch (error) {
      const next = unpin();
      const message = (error as { message?: unknown } | undefined)?.message;
      if (typeof message === 'string' && /no available addresses/i.test(message)) return query(await next);
      next.catch(() => undefined);
      throw error;
    }
  };
  return {
    get noSiteContract() {
      return inner.noSiteContract;
    },
    getDomain: (label) => run((reader) => reader.getDomain(label)),
    getName: (label, preload) => run((reader) => reader.getName(label, preload)),
    getChunks: (siteId, hashes) => run((reader) => reader.getChunks(siteId, hashes)),
  };
}
