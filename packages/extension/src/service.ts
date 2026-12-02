// Runs in the background worker: one chain proof, one SDK and one read of each site for every tab.
import { cdnSource, httpsFetcher, loadManifest, normalizeLabel, readElsewhere, readerConfig, resolveName, siteChunks, type Network, type Outside, type PlatformReader, type Resolution } from '@dash-sites/core';
import { SEEDS } from '@dash-sites/core/chain';
import { EvoReader } from '@dash-sites/core/evo';
import { CACHE_TTL_MS, PlatformPrefetch } from '@dash-sites/core/prefetch';
import { deleteSite, getMeta, getSite, putSite, siteKey, touchSite } from './cache.js';
import { ChainKeeper } from './chain.js';
import { mergeFastNodes, pickCandidates, raceRouter, respondingNodes, type Race } from './nodes.js';
import type { OpenResult } from './protocol.js';
import { ipfsThrough, loadFiles, mergeRetry, outsidePaths, PER_PLACE_MS, planCheck, RETRY_OUTSIDE_MS } from './files.js';
import { fastNodesKey } from './shared.js';

declare global {
  var dashSitesSdk: WebAssembly.Module | undefined;
}

const nativeFetch = globalThis.fetch.bind(globalThis);
const NODES = 16;
/** Nodes raced with the chain proof, and how many of those that answer the SDK is given. */
const RACED = 10;
const KEEP = 6;
/** Return from the node race as soon as this many fast nodes answer; accept MIN_RACED after grace. */
const READY_RACED = 3;
const NODE_GRACE_MS = 1000;
const MIN_RACED = 2;
const FAST_STORED = 12;

async function readFastNodes(network: Network): Promise<string[]> {
  const key = fastNodesKey(network);
  const value = await chrome.storage.local
    .get(key)
    .then((items) => items[key] as unknown)
    .catch(() => undefined);
  return Array.isArray(value) ? value.filter((node): node is string => typeof node === 'string' && node.startsWith('https://')) : [];
}

/** Public IPFS gateways for `ipfs://` places. They are relied on to answer: every file is checked against its SHA-256. */
const IPFS_GATEWAYS = ['https://ipfs.filebase.io/ipfs/', 'https://gateway.pinata.cloud/ipfs/', 'https://dweb.link/ipfs/'];
const https = httpsFetcher({ idleMs: PER_PLACE_MS });
/** Files a site keeps outside Platform load from where it keeps them, as a browser would load them, and must match the manifest. */
const outside: Outside = {
  external: cdnSource(undefined, { headersMs: PER_PLACE_MS, idleMs: PER_PLACE_MS }),
  elsewhere: (path, file) => readElsewhere(path, file, { https, ipfs: ipfsThrough(IPFS_GATEWAYS, https, file) }),
};

type Progress = (message: string) => void;

let verifier: Promise<WebAssembly.Module> | undefined;
function compileVerifier(): Promise<WebAssembly.Module> {
  verifier ??= WebAssembly.compileStreaming(fetch(chrome.runtime.getURL('verifier.wasm')));
  verifier.catch(() => {
    verifier = undefined;
  });
  return verifier;
}

class NetworkService {
  readonly keeper: ChainKeeper;
  /** Set once the user removed what was proven: work still running then writes nothing. */
  private disposed = false;
  private reader?: Promise<PlatformReader>;
  /** The node race and name read sent with the chain proof; the SDK's first requests are answered from it. */
  prefetch?: Race;
  private readonly inflight = new Map<string, { result: Promise<OpenResult>; listeners: Set<Progress> }>();

  constructor(private readonly network: Network) {
    this.keeper = new ChainKeeper(network);
  }

  dispose(): void {
    this.disposed = true;
    this.keeper.dispose();
  }

  /**
   * Starts the node race and the read of `label` from untrusted nodes while the chain is proven. The
   * SDK, once it has the proven keys, gets their answers as responses to its own requests and checks
   * their proofs like any other, so nothing they hold is used unverified. Before the first proof the
   * nodes raced are the bundled seeds: they only have to answer, as any node the SDK asks.
   */
  private startPrefetch(label: string, candidates: Promise<string[]>): PlatformPrefetch {
    const config = readerConfig(this.network);
    const prefetch = new PlatformPrefetch({
      fetch: nativeFetch,
      candidates: () => candidates,
      contractId: config.contractId,
      normalizedLabel: normalizeLabel(label),
      preload: true,
      keep: KEEP,
    });
    const entry = { race: prefetch, fetch: prefetch.wrapFetch(nativeFetch) };
    this.prefetch = entry;
    setTimeout(() => {
      if (this.prefetch === entry) this.prefetch = undefined;
    }, CACHE_TTL_MS);
    prefetch.start();
    return prefetch;
  }

  private rememberFastNodes(previous: readonly string[], answered: readonly string[]): void {
    if (this.disposed || answered.length === 0) return;
    const merged = mergeFastNodes(previous, answered, FAST_STORED);
    void chrome.storage.local.set({ [fastNodesKey(this.network)]: merged }).catch(() => undefined);
  }

  private connect(label: string, progress: Progress): Promise<PlatformReader> {
    this.reader ??= (async () => {
      // Pick candidate nodes once so PlatformPrefetch and cold syncChain reuse the same warm TLS/HTTP2 connections.
      const fastPromise = readFastNodes(this.network);
      const candidatesPromise = Promise.all([this.keeper.current(), fastPromise]).then(([current, fast]) =>
        pickCandidates(current?.nodes ?? SEEDS[this.network] ?? [], fast, RACED, KEEP),
      );
      const prefetch = this.startPrefetch(label, candidatesPromise);
      progress('Loading the verifier and the proven chain state');
      const [snapshot, module] = await Promise.all([
        candidatesPromise.then((candidates) => this.keeper.get(progress, candidates)),
        compileVerifier(),
      ]);
      globalThis.dashSitesSdk = module;
      // The SDK asks for the keys once as it connects, then again only for a quorum it has none for.
      let connected = false;
      const quorums = () => {
        if (!connected) {
          connected = true;
          return this.keeper.get();
        }
        return this.keeper.refresh();
      };
      progress('Finding Dash Platform nodes that answer');
      const raced = await prefetch.takeAddresses(NODE_GRACE_MS, READY_RACED);
      const addresses = raced && raced.length >= MIN_RACED ? raced : await respondingNodes(snapshot.nodes, NODES);
      if (raced && raced.length >= MIN_RACED) this.rememberFastNodes(await fastPromise, raced);
      else this.rememberFastNodes(await fastPromise, addresses.slice(0, KEEP));
      return EvoReader.connect(readerConfig(this.network), { addresses, quorums });
    })();
    this.reader.catch(() => {
      this.reader = undefined;
    });
    return this.reader;
  }

  /** Resolves a name and makes sure the site it shows is in the cache. One run per name at a time. */
  open(label: string, progress: Progress): Promise<OpenResult> {
    const key = siteKey(this.network, label);
    let entry = this.inflight.get(key);
    if (!entry) {
      const listeners = new Set<Progress>();
      const fanOut: Progress = (message) => {
        for (const listener of listeners) listener(message);
      };
      const result = this.load(label, key, fanOut).finally(() => this.inflight.delete(key));
      entry = { result, listeners };
      this.inflight.set(key, entry);
    }
    entry.listeners.add(progress);
    return entry.result;
  }

  private async load(label: string, key: string, progress: Progress): Promise<OpenResult> {
    const reader = await this.connect(label, progress);
    try {
      return await this.read(reader, label, key, progress);
    } catch (error) {
      // Every node the SDK holds failed: probe again on the next open rather than keep them.
      if (/no available addresses/i.test((error as Error)?.message ?? '')) this.reader = undefined;
      throw error;
    }
  }

  private async read(reader: PlatformReader, label: string, key: string, progress: Progress): Promise<OpenResult> {
    progress('Reading the name and its site from Dash Platform, with proofs');
    const resolution = await resolveName(reader, label, { preload: true });
    // A name with no site here any more (taken down, moved, or changed hands) leaves nothing cached to show.
    if (resolution.status !== 'ok') {
      if (!this.disposed) await deleteSite(key).catch((error: unknown) => console.warn('Dash Sites: could not remove a stale site', error));
      return { kind: 'unavailable', resolution };
    }
    if (resolution.content.scheme !== 'dash-manifest') {
      if (!this.disposed) await deleteSite(key).catch((error: unknown) => console.warn('Dash Sites: could not remove a stale site', error));
      return { kind: 'external', content: resolution.site.content };
    }
    const now = Date.now();
    const cached = await getMeta(key);
    const plan = planCheck(cached, resolution, now);
    // A copy evicted since `getMeta` is read again rather than reported as current.
    if (plan === 'current' && (this.disposed || (await touchSite(key, resolution, now)))) return { kind: 'site', key, changed: false };
    const source = siteChunks(reader, resolution);
    if (plan === 'retry-outside') {
      const changed = await this.retryOutside(key, resolution, label, source, now, progress);
      if (changed !== undefined) return { kind: 'site', key, changed };
    }
    const manifest = await loadManifest(resolution.content, source);
    const loaded = await loadFiles(manifest, Object.keys(manifest.files), source, { label, outside, progress });
    if (this.disposed) throw new Error('The verified chain was just forgotten. Open the site again.');
    const retryAt = loaded.missingOutside ? Date.now() + RETRY_OUTSIDE_MS : undefined;
    await putSite({ key, network: this.network, resolution, manifest, files: loaded.files, skipped: loaded.skipped, retryAt, checkedAt: now, usedAt: now });
    return { kind: 'site', key, changed: Boolean(cached) };
  }

  /** Asks again for the stored site's files kept outside Platform. Changed only if one of them loaded; undefined when nothing is stored. */
  private async retryOutside(
    key: string,
    resolution: Extract<Resolution, { status: 'ok' }>,
    label: string,
    source: ReturnType<typeof siteChunks>,
    now: number,
    progress: Progress,
  ): Promise<boolean | undefined> {
    const site = await getSite(key);
    if (!site) return undefined;
    const retry = outsidePaths(site.manifest, site.skipped);
    const loadedBytes = site.files.reduce((sum, file) => sum + file.bytes.length, 0);
    const loaded = await loadFiles(site.manifest, retry, source, { label, outside, progress, loadedBytes });
    if (this.disposed) throw new Error('The verified chain was just forgotten. Open the site again.');
    const { files, skipped, changed } = mergeRetry(site, retry, loaded);
    const retryAt = loaded.missingOutside ? Date.now() + RETRY_OUTSIDE_MS : undefined;
    await putSite({ ...site, resolution, files, skipped, retryAt, checkedAt: now, usedAt: now });
    return changed;
  }
}

const services = new Map<Network, NetworkService>();

// Through the read deadline and the local quorum service the SDK installs on top of this.
globalThis.fetch = raceRouter(() => [...services.values()].map((service) => service.prefetch), nativeFetch);
export const serviceFor = (network: Network): NetworkService => {
  let service = services.get(network);
  if (!service) {
    service = new NetworkService(network);
    services.set(network, service);
  }
  return service;
};

/** Forgets everything proven in memory, after the stored proof was removed. Work still running writes nothing. */
export const resetServices = (): void => {
  for (const service of services.values()) service.dispose();
  services.clear();
};
