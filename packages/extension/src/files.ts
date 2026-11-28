// Reads a site's files for the background worker. Kept apart from the worker so it can be tested without a browser.
import { matchesFile, readFile, WRONG_BYTES, type ChunkSource, type Manifest, type ManifestFile, type Outside, type PlaceFetcher, type Resolution } from '@dash-sites/core';
import type { SiteFile } from './render.js';

export const MAX_SITE_BYTES = 64 << 20;
/** Per place a file kept outside Platform lists, plus its size at a slow but working speed, before the site is shown without it. */
export const PER_PLACE_MS = 20_000;
const SLOW_BYTES_PER_MS = 128;
const IPFS_TRIES = 3;

/** How long a file kept outside Platform may take: room for each place to be tried, and for the bytes to arrive. */
export function outsideBudgetMs(entry: Manifest['files'][string]): number {
  const tries = entry.ext ? 2 : (entry.src ?? []).reduce((sum, place) => sum + (place.startsWith('ipfs://') ? IPFS_TRIES : 1), 0);
  return Math.max(1, tries) * PER_PLACE_MS + entry.size / SLOW_BYTES_PER_MS;
}
/** How long before the files kept outside Platform that no place served are asked for again. */
export const RETRY_OUTSIDE_MS = 5 * 60_000;
const READERS = 4;

export interface LoadedFiles {
  files: SiteFile[];
  skipped: string[];
  /** A file kept outside Platform could not be fetched. */
  missingOutside: boolean;
}

export interface LoadOptions {
  label: string;
  outside: Outside;
  progress: (message: string) => void;
  /** Bytes already loaded, counted against `MAX_SITE_BYTES`. */
  loadedBytes?: number;
  /** Overrides `outsideBudgetMs`. */
  budgetMs?: number;
  read?: typeof readFile;
}

const isOutside = (entry: Manifest['files'][string]): boolean => Boolean(entry.ext || entry.src);

const withBudget = <T>(work: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms / 1000} s`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

/** Reads `paths` and checks each against the manifest. A file from Platform that fails fails the read; one kept outside is left out. */
export async function loadFiles(manifest: Manifest, paths: string[], source: ChunkSource, options: LoadOptions): Promise<LoadedFiles> {
  const read = options.read ?? readFile;
  const files: SiteFile[] = [];
  const skipped: string[] = [];
  let missingOutside = false;
  // Files from Platform are the site: their bytes are counted first, and files kept outside only get what is left.
  let total = paths.reduce((sum, path) => {
    const entry = manifest.files[path];
    return entry && !entry.unread && !isOutside(entry) ? sum + entry.size : sum;
  }, options.loadedBytes ?? 0);
  if (total > MAX_SITE_BYTES) throw new Error(`${options.label}.dash is larger than this extension opens (${MAX_SITE_BYTES >> 20} MB)`);
  let done = 0;
  const queue = [...paths];
  let failed = false;
  const worker = async (): Promise<void> => {
    for (let path = queue.shift(); path !== undefined && !failed; path = queue.shift()) {
      const entry = manifest.files[path];
      if (!entry || entry.unread) {
        skipped.push(path);
        continue;
      }
      if (!isOutside(entry)) {
        files.push({ path, type: entry.type, bytes: (await read(manifest, path, source, options.outside)).bytes });
      } else {
        // Room is reserved before the download, so a file that cannot fit is never fetched.
        if (total + entry.size > MAX_SITE_BYTES) {
          console.warn(`Dash Sites: ${options.label}.dash${path} was left out: the site would be larger than ${MAX_SITE_BYTES >> 20} MB`);
          skipped.push(path);
        } else {
          total += entry.size;
          try {
            files.push({ path, type: entry.type, bytes: (await withBudget(read(manifest, path, source, options.outside), options.budgetMs ?? outsideBudgetMs(entry))).bytes });
          } catch (error) {
            console.warn(`Dash Sites: ${options.label}.dash${path} was not loaded`, error);
            total -= entry.size;
            skipped.push(path);
            missingOutside = true;
          }
        }
      }
      options.progress(`Checking files against their published hashes: ${++done} of ${paths.length}`);
    }
  };
  // One failed file from Platform fails the site; the other readers stop rather than read on into nothing.
  await Promise.all(
    Array.from({ length: READERS }, () =>
      worker().catch((error: unknown) => {
        failed = true;
        throw error;
      }),
    ),
  );
  return { files, skipped, missingOutside };
}

/** The skipped files worth asking for again: those kept outside Platform, not those in a form this version cannot read. */
export const outsidePaths = (manifest: Manifest, skipped: string[]): string[] =>
  skipped.filter((path) => {
    const entry = manifest.files[path];
    return entry !== undefined && !entry.unread && isOutside(entry);
  });

/** The stored copy after asking again for `retried`: what loaded joins the files, what did not stays skipped. */
export function mergeRetry<T extends { files: SiteFile[]; skipped: string[] }>(site: T, retried: string[], loaded: LoadedFiles): Pick<T, 'files' | 'skipped'> & { changed: boolean } {
  return {
    files: [...site.files, ...loaded.files],
    skipped: [...site.skipped.filter((path) => !retried.includes(path)), ...loaded.skipped],
    changed: loaded.files.length > 0,
  };
}

/** Fetches an `ipfs://` place through each gateway in turn, moving on from one that serves other bytes than `file`. */
export function ipfsThrough(gateways: string[], https: PlaceFetcher, file: ManifestFile): PlaceFetcher {
  return async (uri, size) => {
    const problems: string[] = [];
    for (const gateway of gateways) {
      try {
        const bytes = await https(uri.replace(/^ipfs:\/\//, gateway), size);
        if (await matchesFile(bytes, file)) return bytes;
        problems.push(`${new URL(gateway).host}: ${WRONG_BYTES}`);
      } catch (error) {
        problems.push(`${new URL(gateway).host}: ${String((error as Error)?.message ?? error)}`);
      }
    }
    throw new Error(problems.join('; '));
  };
}

export type CheckPlan = 'current' | 'retry-outside' | 'read';

/**
 * What a check does with the stored copy of a site. The same record serves the stored copy until its files
 * kept outside Platform are due to be asked for again; a different record is read in full.
 */
export function planCheck(
  cached: { resolution: Extract<Resolution, { status: 'ok' }>; retryAt?: number } | undefined,
  resolution: Extract<Resolution, { status: 'ok' }>,
  now: number,
): CheckPlan {
  if (!cached || cached.resolution.ownerId !== resolution.ownerId || cached.resolution.site.content !== resolution.site.content) return 'read';
  return cached.retryAt !== undefined && now >= cached.retryAt ? 'retry-outside' : 'current';
}
