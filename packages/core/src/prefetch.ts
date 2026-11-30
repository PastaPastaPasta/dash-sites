import { base58 } from '@scure/base';
import { concat, toHex, utf8 } from './bytes.js';
import { DPNS_CONTRACT_ID } from './config.js';
import { PRELOAD_CHUNKS } from './limits.js';
import { DASH_TLD } from './names.js';

export const GET_EPOCHS_INFO_PATH = '/org.dash.platform.dapi.v0.Platform/getEpochsInfo';
export const GET_DOCUMENTS_PATH = '/org.dash.platform.dapi.v0.Platform/getDocuments';
export const GET_EPOCHS_INFO_BODY = new Uint8Array([0, 0, 0, 0, 10, 10, 8, 10, 0, 16, 1, 24, 1, 32, 1]);

const GRPC_HEADERS = {
  Accept: 'application/grpc-web+proto',
  'Content-Type': 'application/grpc-web+proto',
  'X-Grpc-Web': '1',
};
/** How long after it arrived a prefetched answer is still handed to the SDK. */
export const CACHE_TTL_MS = 30_000;
export const LIST_LIMIT_MS = 1500;
const DOC_HEDGE_DELAY_MS = 180;
const DOC_TIMEOUT_MS = 3500;

interface CachedResponse {
  url: string;
  status: number;
  statusText: string;
  headers: Array<[string, string]>;
  body: Uint8Array;
  at: number;
}

function encodeVarint(value: number): Uint8Array {
  const out: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return new Uint8Array(out);
}

function fieldVarint(field: number, value: number): Uint8Array {
  return concat([encodeVarint((field << 3) | 0), encodeVarint(value)]);
}

function fieldBytes(field: number, data: Uint8Array): Uint8Array {
  return concat([encodeVarint((field << 3) | 2), encodeVarint(data.length), data]);
}

function fieldString(field: number, value: string): Uint8Array {
  return fieldBytes(field, utf8.encode(value));
}

function whereEqString(column: string, value: string): Uint8Array {
  const val = fieldString(5, value);
  return concat([fieldString(1, column), fieldBytes(3, val)]);
}

function grpcWebFrame(payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  new DataView(out.buffer).setUint32(1, payload.length, false);
  out.set(payload, 5);
  return out;
}

export function encodeCompositeNameQuery(contractId: string, normalizedLabel: string, preload: boolean): Uint8Array {
  const dpnsId = base58.decode(DPNS_CONTRACT_ID);
  const siteContractId = base58.decode(contractId);
  const whereParent = fieldBytes(3, whereEqString('normalizedParentDomainName', DASH_TLD));
  const whereLabel = fieldBytes(3, whereEqString('normalizedLabel', normalizedLabel));

  const ownerBind = concat([fieldString(2, '$ownerId'), fieldString(3, '$ownerId')]);
  const siteSub = concat([
    fieldBytes(1, siteContractId),
    fieldString(2, 'site'),
    whereParent,
    whereLabel,
    fieldBytes(7, ownerBind),
  ]);

  const parts: Uint8Array[] = [
    fieldBytes(1, dpnsId),
    fieldString(2, 'domain'),
    whereParent,
    whereLabel,
    fieldVarint(5, 1),
    fieldVarint(8, 1),
    fieldBytes(9, new Uint8Array(0)),
    fieldBytes(14, siteSub),
  ];

  if (preload) {
    const chunkBind = concat([fieldVarint(1, 1), fieldString(2, '$id'), fieldString(3, 'site')]);
    const chunkSub = concat([
      fieldBytes(1, siteContractId),
      fieldString(2, 'chunk'),
      fieldVarint(5, PRELOAD_CHUNKS),
      fieldBytes(7, chunkBind),
    ]);
    parts.push(fieldBytes(14, chunkSub));
  }

  return grpcWebFrame(fieldBytes(2, concat(parts)));
}

export function grpcStatusFromResponse(reply: Response, body: Uint8Array): string | undefined {
  const header = reply.headers.get('grpc-status');
  if (header !== null) return header.trim();
  let offset = 0;
  while (offset + 5 <= body.length) {
    const flag = body[offset] as number;
    const len = new DataView(body.buffer, body.byteOffset + offset + 1, 4).getUint32(0, false);
    offset += 5;
    if (offset + len > body.length) break;
    if (flag & 0x80) {
      const trailers = utf8.decode(body.subarray(offset, offset + len));
      const match = /^grpc-status:\s*([^\r\n]+)/im.exec(trailers);
      if (match) return match[1]?.trim();
    }
    offset += len;
  }
  return undefined;
}

function toCached(url: string, reply: Response, body: Uint8Array, now: () => number): CachedResponse {
  return {
    url: reply.url || url,
    status: reply.status,
    statusText: reply.statusText,
    headers: [...reply.headers.entries()],
    body,
    at: now(),
  };
}

function fromCached(entry: CachedResponse): Response {
  const response = new Response(entry.body as BodyInit, {
    status: entry.status,
    statusText: entry.statusText,
    headers: entry.headers,
  });
  Object.defineProperty(response, 'url', { value: entry.url });
  return response;
}

export interface PrefetchOptions {
  fetch: typeof fetch;
  /** Platform nodes to race, as `https://host:port`, the preferred first. */
  candidates?: () => Promise<string[]>;
  /** GET requests started with the race, each served once. */
  warm?: string[] | (() => Promise<string[]>);
  contractId?: string;
  normalizedLabel?: string;
  preload?: Promise<boolean> | boolean;
  keep?: number;
  deadlineMs?: number;
  now?: () => number;
}

/**
 * Races Platform nodes with the SDK's first request (`getEpochsInfo`) and sends the name's composite
 * read alongside, before the SDK exists. `wrapFetch` hands each answer to the SDK once, as the response
 * it would have fetched: the SDK checks its proof as it would any other, so nothing here is trusted.
 */
export class PlatformPrefetch {
  private readonly now: () => number;
  private readonly getCache = new Map<string, Promise<CachedResponse | undefined>>();
  private readonly postCache = new Map<string, Promise<CachedResponse | undefined>>();
  private readonly answered: string[] = [];
  /** The nodes raced, once known. */
  raced: readonly string[] = [];
  private readonly waiters: Array<() => void> = [];
  private probesDone = false;
  private stop = new AbortController();
  private started = false;
  private docStarted = false;
  private docHedged = false;
  /** Settles once the composite read is sent, or known not to be: a read the SDK sends earlier waits for it. */
  private readonly docReady: Promise<void>;
  private markDocReady!: () => void;

  constructor(private readonly options: PrefetchOptions) {
    this.now = options.now ?? Date.now;
    this.docReady = new Promise((resolve) => (this.markDocReady = resolve));
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    const { warm = [] } = this.options;
    if (Array.isArray(warm)) for (const url of warm) this.prefetchGet(url);
    else void warm().then((urls) => urls.forEach((url) => this.prefetchGet(url)), () => undefined);
    void this.runNodeRace(this.options.fetch);
  }

  protected candidates(): Promise<string[]> {
    return this.options.candidates?.() ?? Promise.resolve([]);
  }

  /** Serves `body` once to the next GET of `url`. */
  protected keepGet(url: string, reply: Response, body: Uint8Array): void {
    this.getCache.set(url, Promise.resolve(toCached(url, reply, body, this.now)));
  }

  private prefetchGet(url: string): void {
    const work = this.options
      .fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(LIST_LIMIT_MS) })
      .then(async (reply) => {
        if (!reply.ok) return undefined;
        const body = new Uint8Array(await reply.arrayBuffer());
        return toCached(url, reply, body, this.now);
      })
      .catch(() => undefined);
    this.getCache.set(url, work);
  }

  private notify(): void {
    for (const wake of this.waiters.splice(0)) wake();
  }

  private async runNodeRace(fetch: typeof globalThis.fetch): Promise<void> {
    const { keep = 3, deadlineMs = 2500 } = this.options;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resolveEpoch!: (entry: CachedResponse | undefined) => void;
    const epochKey = `${GET_EPOCHS_INFO_PATH}:${toHex(GET_EPOCHS_INFO_BODY)}`;
    let epochSettled = false;
    this.postCache.set(
      epochKey,
      new Promise<CachedResponse | undefined>((resolve) => {
        resolveEpoch = (entry) => {
          if (epochSettled) return;
          epochSettled = true;
          resolve(entry);
        };
      }),
    );

    try {
      const [candidates, preload] = await Promise.all([this.candidates(), Promise.resolve(this.options.preload ?? true)]);
      this.raced = candidates;
      this.startDocPrefetch(candidates.slice(0, 4), preload);
      this.markDocReady();

      timer = setTimeout(() => this.stop.abort(), deadlineMs);
      const probes = candidates.map(async (address) => {
        try {
          const url = `${address}${GET_EPOCHS_INFO_PATH}`;
          const reply = await fetch(url, {
            method: 'POST',
            credentials: 'omit',
            headers: GRPC_HEADERS,
            body: GET_EPOCHS_INFO_BODY,
            signal: this.stop.signal,
          });
          if (!reply.ok) {
            await reply.body?.cancel().catch(() => undefined);
            return;
          }
          const body = new Uint8Array(await reply.arrayBuffer());
          const grpcStatus = grpcStatusFromResponse(reply, body);
          if (grpcStatus !== '0' || body.length <= 5) return;
          this.answered.push(address);
          resolveEpoch(toCached(url, reply, body, this.now));
          this.notify();
          if (this.answered.length >= keep) this.stop.abort();
        } catch {
          // Probe failed or aborted.
        }
      });
      await Promise.allSettled(probes);
    } catch {
      // No nodes to race; the SDK uses its own list.
    } finally {
      clearTimeout(timer);
      this.probesDone = true;
      this.markDocReady();
      resolveEpoch(undefined);
      this.notify();
    }
  }

  private startDocPrefetch(initialAddresses: string[], preload: boolean): void {
    if (this.docStarted || !this.options.contractId || !this.options.normalizedLabel || initialAddresses.length === 0) return;
    this.docStarted = true;
    const { contractId, normalizedLabel, fetch } = this.options;
    const reqBody = encodeCompositeNameQuery(contractId, normalizedLabel, preload);
    const key = `${GET_DOCUMENTS_PATH}:${toHex(reqBody)}`;
    const controller = new AbortController();
    let settled = false;

    const work = new Promise<CachedResponse | undefined>((resolve) => {
      const finish = (entry: CachedResponse | undefined) => {
        if (settled) return;
        settled = true;
        clearTimeout(hedgeTimer);
        clearTimeout(limitTimer);
        controller.abort();
        resolve(entry);
      };

      const tried = new Set<string>();
      let inFlight = 0;

      const queryNode = async (address: string): Promise<void> => {
        inFlight += 1;
        try {
          const url = `${address}${GET_DOCUMENTS_PATH}`;
          const reply = await fetch(url, {
            method: 'POST',
            credentials: 'omit',
            headers: GRPC_HEADERS,
            body: reqBody as BodyInit,
            signal: controller.signal,
          });
          if (!reply.ok) {
            await reply.body?.cancel().catch(() => undefined);
            return;
          }
          const body = new Uint8Array(await reply.arrayBuffer());
          if (grpcStatusFromResponse(reply, body) === '0' && body.length > 5) {
            finish(toCached(url, reply, body, this.now));
          }
        } catch {
          // Query failed or aborted.
        } finally {
          inFlight -= 1;
          if (!settled && inFlight === 0 && !launchAnswered() && this.probesDone) finish(undefined);
        }
      };

      const launch = (address: string): void => {
        if (settled || tried.has(address)) return;
        tried.add(address);
        void queryNode(address);
      };

      const launchAnswered = (): boolean => {
        const next = this.answered.find((addr) => !tried.has(addr));
        if (!next) return false;
        launch(next);
        return true;
      };

      for (const address of initialAddresses) launch(address);

      const watchWinner = () => {
        if (settled) return;
        if (inFlight === 0) {
          if (!launchAnswered() && this.probesDone) finish(undefined);
        } else if (this.answered.length > 0 && !tried.has(this.answered[0] as string)) {
          launch(this.answered[0] as string);
        }
        if (!settled && !this.probesDone) {
          this.waiters.push(watchWinner);
        }
      };
      this.waiters.push(watchWinner);

      const hedgeTimer = setTimeout(() => {
        if (settled || this.docHedged) return;
        this.docHedged = true;
        launchAnswered();
      }, DOC_HEDGE_DELAY_MS);

      const limitTimer = setTimeout(() => finish(undefined), DOC_TIMEOUT_MS);
    });

    this.postCache.set(key, work);
  }

  /**
   * Returns warmed node addresses once `minReady` have answered, or after `graceMs` returns
   * whatever nodes have already answered (never throwing away healthy nodes on timeout).
   */
  async takeAddresses(graceMs = 400, minReady = 2): Promise<string[] | undefined> {
    if (!this.started) this.start();
    const keep = this.options.keep ?? 4;
    if (this.answered.length >= minReady || this.probesDone) {
      if (this.answered.length >= minReady) this.stop.abort();
      return this.answered.length > 0 ? this.answered.slice(0, keep) : undefined;
    }
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const check = () => {
        if (this.answered.length >= minReady || this.probesDone) finish();
        else this.waiters.push(check);
      };
      const timer = setTimeout(finish, graceMs);
      this.waiters.push(check);
    });
    if (this.answered.length > 0) this.stop.abort();
    return this.answered.length > 0 ? this.answered.slice(0, keep) : undefined;
  }

  wrapFetch(inner: typeof fetch): typeof fetch {
    return async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();

      if (method === 'GET') {
        const pending = this.getCache.get(url);
        if (pending) {
          this.getCache.delete(url);
          const hit = await pending;
          if (hit && this.now() - hit.at <= CACHE_TTL_MS) return fromCached(hit);
        }
        return inner(input, init);
      }

      if (method === 'POST') {
        const pathname = new URL(url, 'https://local/').pathname;
        if (pathname === GET_EPOCHS_INFO_PATH || pathname === GET_DOCUMENTS_PATH) {
          const req = init !== undefined || !(input instanceof Request) ? new Request(input, init) : input;
          const reqBytes = new Uint8Array(await req.clone().arrayBuffer());
          if (this.started && pathname === GET_DOCUMENTS_PATH) await this.docReady;
          const key = `${pathname}:${toHex(reqBytes)}`;
          const pending = this.postCache.get(key);
          if (pending) {
            this.postCache.delete(key);
            const hit = await pending;
            if (hit && this.now() - hit.at <= CACHE_TTL_MS) return fromCached(hit);
          }
          return inner(req);
        }
      }

      return inner(input, init);
    };
  }
}
