import { shuffle } from '@dash-sites/core/chain';

const PROBE_PATH = '/org.dash.platform.dapi.v0.Platform/getDocuments';
const UNAVAILABLE = '14';
const MIN_NODES = 2;

export interface ProbeOptions {
  /** Nodes probed at once. */
  tries?: number;
  /** Answers to wait for. */
  keep?: number;
  /** After this, the nodes that answered are used, or the fallback if too few did. */
  deadlineMs?: number;
  fetch?: typeof fetch;
}

/**
 * Nodes of the proven list that answer now. Each gets an empty Platform request, which DAPI refuses
 * at once; the first to answer are used, so a node that is down or slow does not cost the SDK a
 * read deadline. Answers prove nothing: every read is still proof-checked. With too few answers,
 * a random pick of the list is used as before.
 */
export async function respondingNodes(nodes: readonly string[], fallback: number, options: ProbeOptions = {}): Promise<string[]> {
  const { tries = 10, deadlineMs = 2500 } = options;
  const keep = Math.max(options.keep ?? 6, MIN_NODES);
  const fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
  const stop = new AbortController();
  const answered: string[] = [];
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, deadlineMs);
    const probes = shuffle(nodes)
      .slice(0, tries)
      .map(async (node) => {
        const reply = await fetcher(`${node}${PROBE_PATH}`, {
          method: 'POST',
          credentials: 'omit',
          headers: { 'Content-Type': 'application/grpc-web+proto', 'X-Grpc-Web': '1' },
          body: new Uint8Array(0),
          signal: stop.signal,
        });
        await reply.body?.cancel();
        if (reply.ok && reply.headers.get('grpc-status') !== UNAVAILABLE) {
          answered.push(node);
          if (answered.length >= keep) resolve();
        }
      });
    void Promise.allSettled(probes).then(() => resolve());
    stop.signal.addEventListener('abort', () => clearTimeout(timer));
  });
  stop.abort();
  return answered.length >= MIN_NODES ? answered.slice(0, keep) : shuffle(nodes).slice(0, fallback);
}

/** A node race that can answer the SDK's first requests to the nodes it raced. */
export interface Race {
  race: { readonly raced: readonly string[] };
  fetch: typeof fetch;
}

const originOf = (url: string): string | undefined => {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

/**
 * Picks up to `total` candidate nodes from `pool`: up to `rememberLimit` recently fastest nodes
 * that still belong to `pool` (fastest first), filled out with fresh random nodes from the rest
 * of `pool` so faster or newer nodes are continually discovered.
 */
export function pickCandidates(
  pool: readonly string[],
  remembered: readonly string[],
  total: number,
  rememberLimit: number,
  random: () => number = Math.random,
): string[] {
  const allowed = new Set(pool);
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const node of remembered) {
    if (picked.length >= Math.min(rememberLimit, total)) break;
    if (!allowed.has(node) || seen.has(node)) continue;
    seen.add(node);
    picked.push(node);
  }
  if (picked.length < total) {
    const rest = pool.filter((node) => !seen.has(node));
    for (const node of shuffle(rest, random)) {
      if (picked.length >= total) break;
      if (seen.has(node)) continue;
      seen.add(node);
      picked.push(node);
    }
  }
  return picked;
}

/** Merges newly fastest responding nodes ahead of previously remembered ones, capped at `limit`. */
export function mergeFastNodes(previous: readonly string[], answered: readonly string[], limit = 12): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const node of [...answered, ...previous]) {
    if (out.length >= limit) break;
    if (seen.has(node)) continue;
    seen.add(node);
    out.push(node);
  }
  return out;
}

/** Sends a request for a node one of `races` raced through that race, and every other request to `inner`. */
export function raceRouter(races: () => Iterable<Race | undefined>, inner: typeof fetch): typeof fetch {
  return (input, init) => {
    const origin = originOf(input instanceof Request ? input.url : String(input));
    if (origin) for (const race of races()) if (race?.race.raced.some((node) => originOf(node) === origin)) return race.fetch(input, init);
    return inner(input, init);
  };
}
