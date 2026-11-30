/// <reference lib="webworker" />
import {
  fetchPinned,
  httpsFetcher,
  ipfsFetcher,
  IPFS_MODULE,
  matchesFile,
  parseName,
  readerConfig,
  startIpfs,
  toHex,
  type Network,
  type PlatformReader,
} from '@dash-sites/core';
import { setX11, x11FromWasm, type ChainSnapshot, type SnapshotSource } from '@dash-sites/core/chain';
import { cacheStorage, ChainKeeper } from './chain.js';
import { hostedDenylist } from './hosted-denylist.js';
import { parseSaved, resetLocation, SiteHost, type Reply } from './host.js';
import { BrowserStore, SHELL_CACHE } from './store.js';
import type { Inflater } from './inflate.js';
import { NODE_GEO } from './node-geo.js';
import { unpinOnFailure } from './nodes.js';
import { LIST_LIMIT_MS } from '@dash-sites/core/prefetch';
import { PlatformPrefetch } from './prefetch.js';
import { serviceSnapshot, unconfirmedKeys } from './provisional.js';
import type { Verifier } from './verifier.js';

declare const self: ServiceWorkerGlobalScope & { dashSitesVerifier?: Verifier };
declare const __VERIFIER__: Pinned;
declare const __SDK__: Pinned;
declare const __X11__: Pinned;
declare const __NETWORK__: string;
declare const __CONTRACT_ID__: string;
declare const __BUILDER_URL__: string;
declare const __DENYLIST__: boolean;
declare const __BOOT_PAGE__: string;
declare const __IPFS_ROUTERS__: string[];

/** A file this worker was built with: where it is served, and the SHA-256 and size of its bytes. */
interface Pinned {
  url: string;
  sha256: string;
  size: number;
}

class VerifierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VerifierError';
  }
}

const nativeFetch = globalThis.fetch.bind(globalThis);

const matches = async (bytes: Uint8Array, file: Pinned): Promise<boolean> =>
  toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))) === file.sha256;

const VERIFIER_URLS = [__VERIFIER__.url, __SDK__.url];
/** Where this worker keeps its copy of the IPFS client, which it downloads from npm by hash. */
const IPFS_KEY = `/dash-sites-module-${IPFS_MODULE.sha256}`;
const KEPT_URLS = [...VERIFIER_URLS, __X11__.url, IPFS_KEY];

const label = self.location.hostname.split('.')[0] as string;
const parsedLabel = parseName(label);
const config = readerConfig(__NETWORK__ as Network, __CONTRACT_ID__);
const store = new BrowserStore(KEPT_URLS);
const firstVisit = store.loadState().then(
  (saved) => !parseSaved(saved),
  () => true,
);

/**
 * The quorum keys come from the Dash chain this worker proves itself, as in the extension. A build
 * for a network with no bundled checkpoint (a local devnet) uses the SDK's own.
 */
const chain = ChainKeeper.supports(__NETWORK__) ? new ChainKeeper(__NETWORK__, cacheStorage(SHELL_CACHE, __NETWORK__), { ready: () => loadX11() }) : undefined;
/**
 * Proving the chain from the checkpoint takes about two seconds. Until this origin has a proof, the
 * SDK starts with the keys of Dash's quorum service, recorded as they are handed over; when the proof
 * lands each one must be the proven key of its quorum ({@link confirmProvisional}), or everything read
 * is dropped and read again. From then on, and on every later visit, only proven keys are handed over.
 */
const QUORUM_URL = chain ? `https://quorums.${chain.network}.networks.dash.org` : '';
/** How long a worker whose verifier is ready waits for the node pick when fewer than 2 nodes have answered. */
const NODE_GRACE_MS = 400;

/**
 * Nodes for the race: those of the stored proof. Before there is one, the quorum service's masternode
 * list, as before (nodes are untrusted and the service's keys are checked anyway), or the bundled seeds.
 */
async function raceNodes(): Promise<{ nodes: string[]; pop?: string | null; always?: string[] }> {
  if (!chain) return { nodes: [] };
  if (await chain.current()) return { nodes: await chain.nodes() };
  try {
    const response = await nativeFetch(`${QUORUM_URL}/masternodes`, { credentials: 'omit', signal: AbortSignal.timeout(LIST_LIMIT_MS) });
    const { data } = (await response.json()) as { data?: Array<{ status?: string; versionCheck?: string; addresses?: { platform_https?: string[] } }> };
    const nodes = (data ?? [])
      .filter((node) => node.status === 'ENABLED' && node.versionCheck === 'success')
      .map((node) => node.addresses?.platform_https?.[0])
      .filter((host): host is string => typeof host === 'string' && /^(\d+\.\d+\.\d+\.\d+|\[[\da-f:.]+\]):\d{1,5}$/i.test(host))
      .map((host) => `https://${host}`);
    // Two bundled seeds always race too, so the race is not made of the service's nodes alone.
    const seeds = shuffled(await chain.nodes()).slice(0, 2);
    if (nodes.length > 0) return { nodes, always: seeds, pop: response.headers.get('x-amz-cf-pop') };
  } catch {
    // The seeds are raced instead.
  }
  return { nodes: await chain.nodes() };
}

const prefetch = new PlatformPrefetch({
  nodes: raceNodes,
  warm: async () => ((await chain?.current()) ? [] : [`${QUORUM_URL}/quorums`, `${QUORUM_URL}/previous`]),
  fetch: nativeFetch,
  geo: NODE_GEO[__NETWORK__ as Network],
  contractId: config.contractId,
  normalizedLabel: parsedLabel?.normalized,
  preload: firstVisit,
});
const warmFetch = prefetch.wrapFetch(nativeFetch);
globalThis.fetch = warmFetch;

/** Keys of the quorum service handed to the SDK before this worker had a proof, by quorum hash. */
const provisional = new Map<string, string>();
let fromService: Promise<ChainSnapshot> | undefined;
/** Set when no proof could be made: the service's keys are not used again in this worker. */
let serviceRefused = false;

/** The service's `/quorums` and `/previous`, as the local quorum hook answers them; every key handed over is recorded. */
function serviceKeys(): Promise<ChainSnapshot> {
  if (serviceRefused || !chain) return Promise.reject(new Error('no chain proof could be made, and the quorum service is not trusted alone'));
  const network = chain.network;
  fromService ??= (async () => {
    const read = async (path: string): Promise<unknown> => {
      const response = await warmFetch(`${QUORUM_URL}${path}`, { credentials: 'omit', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`the quorum service answered ${response.status}`);
      return ((await response.json()) as { data?: unknown }).data;
    };
    const [current, previous] = await Promise.all([read('/quorums'), read('/previous')]);
    const { snapshot, served } = serviceSnapshot(network, current, previous);
    for (const [hash, key] of served) provisional.set(hash, key);
    return snapshot;
  })().catch((error: unknown) => {
    fromService = undefined;
    throw error;
  });
  return fromService;
}

/**
 * Checks the service's keys against this worker's proof. A key the proof holds otherwise is forged; a
 * quorum it does not hold yet gets one more proof. Anything not confirmed drops what was read under
 * those keys and resets the pages that showed it, as on an owner change.
 */
async function confirmProvisional(snapshot: ChainSnapshot): Promise<void> {
  let left = unconfirmedKeys(provisional, snapshot);
  if (left.forged.length === 0 && left.unknown.length > 0 && chain) left = unconfirmedKeys(provisional, await chain.prove().catch(() => snapshot));
  provisional.clear();
  if (left.forged.length === 0 && left.unknown.length === 0) return;
  console.warn('dash-sites', { event: 'served-keys-unconfirmed', ...left });
  await distrust();
}

async function distrust(): Promise<void> {
  reader = undefined;
  await host.distrust();
  await chain?.persist();
  await resetClients();
}

/** This worker's first proof, retried; one that cannot be made refuses the service's keys and drops what they read. */
async function proveInBackground(): Promise<void> {
  if (!chain) return;
  for (const wait of [0, 2000, 5000, 15000]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      return await confirmProvisional(await chain.get());
    } catch (error) {
      console.warn('dash-sites', { event: 'chain-proof-failed', error: String(error) });
    }
  }
  serviceRefused = true;
  if (provisional.size > 0) {
    provisional.clear();
    await distrust();
  }
}

const pendingWrites = new Set<Promise<unknown>>();
function trackWrite(work: Promise<unknown> | undefined): void {
  if (!work) return;
  const settled = work.catch(() => undefined).finally(() => pendingWrites.delete(settled));
  pendingWrites.add(settled);
}
const flushWrites = (): Promise<unknown> => Promise.all([...pendingWrites]);

/**
 * The verifier is two files: its script, and the Dash SDK's WebAssembly served compressed with brotli.
 * The worker fetches both and keeps them in Cache Storage rather than importing them, because browsers
 * refuse to store a script this large for a private window. Site code can write to that cache, so
 * every read is checked against the hash this worker was built with, and nothing runs before that.
 */
let proving: Promise<void> | undefined;

async function loadVerifier(): Promise<{ verifier: Verifier; sdk: WebAssembly.Module }> {
  // The proof runs while the verifier downloads and the site is first read: with the WebAssembly X11
  // it no longer slows that read. A stored proof is used at once and refreshed once 10 minutes old.
  proving ??= proveInBackground();
  if (chain) prefetch.start();
  const cache = await caches.open(SHELL_CACHE).catch(() => undefined);
  const keptSdk = kept(cache, __SDK__);
  // The SDK is most of the bytes, so its download starts while the script is still coming.
  const early = new AbortController();
  const sdkResponse = keptSdk.then((bytes) => (bytes ? undefined : nativeFetch(__SDK__.url, { signal: early.signal }))).catch(() => undefined);
  let verifier: Verifier;
  try {
    const source = (await kept(cache, __VERIFIER__)) ?? (await downloadChecked(cache, __VERIFIER__, (body) => collect(body, __VERIFIER__.size)));
    (0, eval)(new TextDecoder().decode(source));
    verifier = self.dashSitesVerifier as Verifier;
  } catch (error) {
    early.abort();
    throw error instanceof VerifierError ? error : new VerifierError(error instanceof Error ? error.message : String(error));
  }
  const wasm = (await keptSdk) ?? (await downloadChecked(cache, __SDK__, (body) => inflate(body, verifier.inflater()), await sdkResponse));
  void progress(1);
  return { verifier, sdk: await WebAssembly.compile(wasm as BufferSource) };
}

/** The WebAssembly X11 the chain proof hashes headers with, checked against its pinned hash like the verifier. */
const loadX11 = retryable(async () => {
  const cache = await caches.open(SHELL_CACHE).catch(() => undefined);
  const bytes = (await kept(cache, __X11__)) ?? (await downloadChecked(cache, __X11__, (body) => collect(body, __X11__.size)));
  setX11(await x11FromWasm(bytes as BufferSource));
});

/** A stored copy that matches; one that cannot be read or does not match is dropped. */
async function kept(cache: Cache | undefined, file: Pinned): Promise<Uint8Array | undefined> {
  const response = await cache?.match(file.url).catch(() => undefined);
  if (!response) return undefined;
  const bytes = await response.arrayBuffer().then(
    (buffer) => new Uint8Array(buffer),
    () => undefined,
  );
  if (bytes && (await matches(bytes, file))) return bytes;
  await cache?.delete(file.url).catch(() => undefined);
  return undefined;
}

/** Retried past the HTTP cache: one bad response cached as immutable would otherwise break every name. */
async function downloadChecked(
  cache: Cache | undefined,
  file: Pinned,
  decode: (body: ReadableStream<Uint8Array>) => Promise<Uint8Array>,
  first?: Response,
): Promise<Uint8Array> {
  const attempt = async (response: Response | Promise<Response>): Promise<Uint8Array | undefined> => {
    const { ok, status, body } = await response;
    if (!ok || !body) throw new VerifierError(`the verifier could not be downloaded (${status})`);
    const bytes = await decode(body);
    return (await matches(bytes, file)) ? bytes : undefined;
  };
  const bytes =
    (await attempt(first ?? nativeFetch(file.url)).catch(() => undefined)) ??
    (await attempt(nativeFetch(file.url, { cache: 'reload' })).catch((error: unknown) => {
      throw error instanceof VerifierError ? error : new VerifierError(error instanceof Error ? error.message : String(error));
    }));
  if (!bytes) throw new VerifierError('the verifier does not match the hash this worker was built with');
  trackWrite(cache?.put(file.url, new Response(bytes as BodyInit)));
  return bytes;
}

/**
 * Reads a download into a buffer of the size the worker was built with. `transform` gets each chunk
 * and the room left, and `tell` hears how full the buffer is.
 */
async function collect(
  body: ReadableStream<Uint8Array>,
  size: number,
  transform: (chunk: Uint8Array, room: number) => Iterable<Uint8Array> = (chunk) => [chunk],
  tell?: (share: number) => void,
): Promise<Uint8Array> {
  const bytes = new Uint8Array(size);
  let loaded = 0;
  let told = 0;
  let lastYield = Date.now();
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, loaded);
      for (const out of transform(value, size - loaded)) {
        if (loaded + out.length > size) throw new VerifierError('the verifier is larger than the one this worker was built with');
        bytes.set(out, loaded);
        loaded += out.length;
      }
      const now = Date.now();
      if (tell && now - told > 100) {
        told = now;
        tell(loaded / size);
      }
      if (now - lastYield > 12) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        lastYield = Date.now();
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
}

/** Decompresses the SDK as it arrives and tells open pages how far it has got. */
async function inflate(body: ReadableStream<Uint8Array>, inflater: Inflater): Promise<Uint8Array> {
  try {
    const bytes = await collect(body, __SDK__.size, (chunk, room) => inflater.push(chunk, room), (share) => void progress(share));
    if (!inflater.done) throw new VerifierError('the verifier download was cut short');
    return bytes;
  } finally {
    inflater.free();
  }
}

async function progress(share: number): Promise<void> {
  for (const client of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) client.postMessage({ dashSitesProgress: share });
}

/** Shares one run of `start` until it fails; the next call after a failure starts again. */
function retryable<T>(start: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () =>
    (pending ??= start().catch((error: unknown) => {
      pending = undefined;
      throw error;
    }));
}

const load = retryable(loadVerifier);
let pinned = true;
let reader: Promise<PlatformReader> | undefined;

function connect(): Promise<PlatformReader> {
  reader ??= open().catch((error: unknown) => {
    reader = undefined;
    throw error;
  });
  return reader;
}

async function open(): Promise<PlatformReader> {
  const { verifier, sdk } = await load();
  if (!chain) return verifier.connect(config, sdk);
  const keeper = chain;
  // Keys the SDK asks for while it connects come from what is there; later asks, for a quorum it has
  // no key for, get a new proof. With no proof yet, the service's keys, checked when the proof lands.
  let connecting = true;
  const quorums: SnapshotSource = async () => {
    const proven = await keeper.current();
    // With no proof and no answer from the service, the SDK waits for the proof instead.
    if (!proven) return serviceKeys().catch(() => keeper.get());
    return connecting ? proven : keeper.refresh();
  };
  const raced = pinned ? await prefetch.takeAddresses(NODE_GRACE_MS, 1) : undefined;
  const addresses = raced ?? shuffled(await keeper.nodes()).slice(0, NODES);
  const opened = await verifier.connect(config, sdk, addresses, quorums);
  connecting = false;
  return raced ? unpinOnFailure(opened, unpin) : opened;
}

/** Proven nodes the SDK gets when the race picked none, or after a failure on the picked ones. */
const NODES = 12;
const shuffled = <T>(items: readonly T[]): T[] =>
  items
    .map((item) => ({ item, key: Math.random() }))
    .sort((a, b) => a.key - b.key)
    .map(({ item }) => item);

/** From the first failure on the picked nodes on, this worker uses a wider sample of the proven nodes. */
function unpin(): Promise<PlatformReader> {
  if (pinned) {
    pinned = false;
    reader = undefined;
  }
  return connect();
}

/**
 * The IPFS client is fetched the first time a site asks for a file at an IPFS place, and never
 * for a site that lists none. Like the verifier, the stored copy is checked on every read.
 */
const loadIpfs = retryable(async () => {
  const cache = await caches.open(SHELL_CACHE).catch(() => undefined);
  const stored = await cache
    ?.match(IPFS_KEY)
    .then((response) => response?.arrayBuffer())
    .catch(() => undefined);
  const kept = stored && new Uint8Array(stored);
  if (kept && (await matchesFile(kept, IPFS_MODULE))) return startIpfs(kept, { routers: __IPFS_ROUTERS__ });
  const source = await fetchPinned(IPFS_MODULE);
  trackWrite(cache?.put(IPFS_KEY, new Response(source as BodyInit)));
  return startIpfs(source, { routers: __IPFS_ROUTERS__ });
});

async function decompressBrotli(data: Uint8Array, size: number): Promise<Uint8Array> {
  const { verifier } = await load();
  const inflater = verifier.inflater();
  try {
    const out = new Uint8Array(size);
    let offset = 0;
    for (const chunk of inflater.push(data, size)) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    if (!inflater.done || offset !== size) throw new Error('brotli stream did not match expected size');
    return out;
  } finally {
    inflater.free();
  }
}

/** Earlier versions' verifier and module files are dropped once this worker is in charge. */
async function pruneShellCache(): Promise<void> {
  const cache = await caches.open(SHELL_CACHE);
  const current = new Set(KEPT_URLS.map((url) => new URL(url, self.location.href).href));
  for (const request of await cache.keys()) {
    if (/^\/dash-sites-(verifier|module)-/.test(new URL(request.url).pathname) && !current.has(request.url)) await cache.delete(request);
  }
}

async function resetClients(): Promise<void> {
  for (const client of await self.clients.matchAll({ type: 'window' })) {
    await client.navigate(resetLocation(new URL(client.url))).catch(() => undefined);
  }
}

const DENYLIST_URL = '/.well-known/dash-gateway/denylist.json';

/** Only the droplet build has an operator denylist; the static build drops this code. */
const hostedDenied = __DENYLIST__
  ? hostedDenylist({
      fetchList: async () => {
        const response = await nativeFetch(DENYLIST_URL, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
        return response.ok ? ((await response.json()) as unknown) : undefined;
      },
      load: async () => (await (await caches.open(SHELL_CACHE)).match(DENYLIST_URL))?.json() as Promise<unknown>,
      save: async (value) => (await caches.open(SHELL_CACHE)).put(DENYLIST_URL, new Response(JSON.stringify(value))),
    })
  : undefined;

const host = new SiteHost({
  label,
  network: __NETWORK__,
  reader: connect,
  store,
  places: { https: httpsFetcher(), ipfs: ipfsFetcher(loadIpfs) },
  brotli: decompressBrotli,
  builderUrl: __BUILDER_URL__,
  onOwnerChange: () => void resetClients(),
  onNewerFormat: () => void self.registration.update().catch(() => undefined),
  denied: hostedDenied,
  log: (entry) => console.warn('dash-sites', entry),
});

/**
 * A new worker serves nothing from a site until Platform has answered. Meanwhile a page load gets the
 * same progress page the first visit shows, which waits for the answer and then loads the site.
 */
const BOOT_HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

/** A response built in a worker has no address of its own, so a relative `Location` is made absolute here. */
function toResponse(reply: Reply, request: Request): Response {
  const headers = reply.headers.Location ? { ...reply.headers, Location: new URL(reply.headers.Location, request.url).href } : reply.headers;
  return new Response(request.method === 'HEAD' || reply.body === undefined ? null : (reply.body as BodyInit), { status: reply.status, headers });
}

self.addEventListener('install', (event) => {
  if (self.registration.active) {
    event.waitUntil(load().then(() => self.skipWaiting()));
    return;
  }
  void load().catch(() => undefined);
  event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', (event) => event.waitUntil(Promise.all([self.clients.claim(), pruneShellCache().catch(() => undefined)])));
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    event.respondWith(new Response('This site is read-only: it has no server to send data to.\n', { status: 405, headers: { Allow: 'GET, HEAD' } }));
    return;
  }
  if (request.mode === 'navigate' && request.destination === 'document' && !host.proved) {
    event.respondWith(new Response(__BOOT_PAGE__, { headers: BOOT_HEADERS }));
    // The first proof checks the keys this read used: the worker is kept alive for it.
    event.waitUntil(host.prove().catch(() => undefined).then(flushWrites).then(() => proving));
    return;
  }
  const reply = host
    .respond({ url, navigation: request.mode === 'navigate', topLevel: request.destination === 'document', range: request.headers.get('range'), waitUntil: (work) => event.waitUntil(work) })
    .then((result) => toResponse(result, request))
    .catch((error: unknown) => {
      console.error('dash-sites', error);
      return new Response('The verifier failed while loading this file.\n', { status: 500, headers: { 'Content-Type': 'text/plain' } });
    });
  event.respondWith(reply);
  // Kept alive for the first proof too: it checks the keys this read may have used.
  event.waitUntil(reply.then(flushWrites, flushWrites).then(() => proving));
});
