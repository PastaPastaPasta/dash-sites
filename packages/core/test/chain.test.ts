import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromHex } from '../src/bytes.js';
import { decodeCbor, decodeCborMapHead } from '../src/chain/cbor.js';
import { fields, masternodeListDiff } from '../src/chain/dapi.js';
import { bitsFromTarget, extend, parseHeader, setX11, stateFromHeaders, targetFromBits, x11FromWasm, type ChainNetwork } from '../src/chain/header.js';
import { asDiff, formatIpv6, ipv6, parseCoinbase, PLATFORM_LLMQ, verifyDiff, verifyHead, type ListHead, type MnListDiff } from '../src/chain/mnlist.js';
import { answerQuorumRequest, LOCAL_QUORUM_URL, withLocalQuorums } from '../src/chain/quorums.js';
import { agreed, learnSeeds, LEARNED_SEEDS, nodeOrder, STORED_DEPTH, syncChain as syncChainNow, type ChainSnapshot, type Checkpoint, type Dapi, type SyncOptions } from '../src/chain/sync.js';
import { toDisplay } from '../src/chain/wire.js';

const fixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/chain/${name}`, import.meta.url));
const headers = (network: ChainNetwork): { height: number; raws: Uint8Array[] } => {
  const json = JSON.parse(fixture(`${network}-headers.json`).toString()) as { height: number; headers: string[] };
  return { height: json.height, raws: json.headers.map(fromHex) };
};
const diff = (): MnListDiff => asDiff(JSON.parse(gunzipSync(fixture('testnet-diff.json.gz')).toString()));
const headOf = (list: MnListDiff): ListHead => ({ baseBlockHash: list.baseBlockHash, blockHash: list.blockHash, cbTxMerkleTree: list.cbTxMerkleTree, cbTx: list.cbTx });

/** CBOR for the JSON values DAPI wraps, in key order. */
function encodeCbor(value: unknown): number[] {
  const head = (major: number, n: number): number[] => {
    if (n < 24) return [(major << 5) | n];
    if (n < 256) return [(major << 5) | 24, n];
    if (n < 65536) return [(major << 5) | 25, n >> 8, n & 255];
    return [(major << 5) | 26, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  if (value === null) return [0xf6];
  if (typeof value === 'boolean') return [value ? 0xf5 : 0xf4];
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') {
    const bytes = [...Buffer.from(value)];
    return [...head(3, bytes.length), ...bytes];
  }
  if (Array.isArray(value)) return [...head(4, value.length), ...value.flatMap(encodeCbor)];
  const entries = Object.entries(value as Record<string, unknown>);
  return [...head(5, entries.length), ...entries.flatMap(([key, item]) => [...encodeCbor(key), ...encodeCbor(item)])];
}
// Header times are checked against the clock; the fixtures are from November 2026.
const NOW = 1_800_000_000;

describe('block headers', () => {
  for (const network of ['mainnet', 'testnet'] as const) {
    it(`verifies 200 ${network} headers from a 24-header checkpoint`, () => {
      const { height, raws } = headers(network);
      const start = stateFromHeaders(network, height - 200, raws.slice(0, 24));
      const { state, headers: accepted } = extend(start, raws.slice(24), NOW);
      expect(state.height).toBe(height);
      expect(accepted).toHaveLength(200);
    });
  }

  it('refuses a header with a changed nonce, difficulty or link', () => {
    const { height, raws } = headers('mainnet');
    const start = stateFromHeaders('mainnet', height - 200, raws.slice(0, 24));
    const next = Uint8Array.from(raws[24] as Uint8Array);
    next[79] ^= 1;
    expect(() => extend(start, [next], NOW)).toThrow(/proof of work/);
    const easier = Uint8Array.from(raws[24] as Uint8Array);
    new DataView(easier.buffer).setUint32(72, 0x1e0fffff, true);
    expect(() => extend(start, [easier], NOW)).toThrow(/DGW requires/);
    expect(() => extend(start, [raws[25] as Uint8Array], NOW)).toThrow(/does not follow/);
  });

  it('refuses headers from the future', () => {
    const { height, raws } = headers('mainnet');
    const start = stateFromHeaders('mainnet', height - 200, raws.slice(0, 24));
    expect(() => extend(start, raws.slice(24, 30), parseHeader(raws[24] as Uint8Array).time - 3 * 3600)).toThrow(/future/);
  });

  it('hashes headers with the WebAssembly X11 exactly as with the JS one', async () => {
    const wasm = await x11FromWasm(readFileSync(new URL('../x11/x11.wasm', import.meta.url)));
    for (const network of ['mainnet', 'testnet'] as const) {
      const { height, raws } = headers(network);
      const js = raws.map((raw) => parseHeader(raw).hash);
      expect(raws.map((raw) => wasm(raw))).toEqual(js);
      const previous = setX11(wasm);
      try {
        expect(extend(stateFromHeaders(network, height - 200, raws.slice(0, 24)), raws.slice(24), NOW).state.height).toBe(height);
      } finally {
        setX11(previous);
      }
    }
    expect(() => wasm(new Uint8Array(5000))).toThrow(/too long/);
  });

  it('round-trips compact difficulty', () => {
    for (const bits of [0x1e0fffff, 0x1a0b4f2c, 0x1b0404cb]) expect(bitsFromTarget(targetFromBits(bits))).toBe(bits);
    expect(() => targetFromBits(0x04923456)).toThrow(/negative/);
  });
});

describe('masternode list', () => {
  const { raws } = headers('testnet');
  const block = parseHeader(raws[raws.length - 1] as Uint8Array);

  it('proves the quorum list and the masternode list against the block', () => {
    const list = verifyDiff(diff(), block.merkleRoot);
    expect(list.blockHash).toBe(toDisplay(block.hash));
    const platform = list.quorums.filter((q) => q.llmqType === PLATFORM_LLMQ.testnet);
    expect(platform.length).toBeGreaterThanOrEqual(20);
    expect(platform[0]?.publicKey).toMatch(/^[0-9a-f]{96}$/);
    expect(list.nodes?.length).toBeGreaterThan(10);
    expect(list.nodes?.every((node) => /^https:\/\/(\d+\.\d+\.\d+\.\d+|\[[0-9a-f:]+\]):\d+$/.test(node))).toBe(true);
  });

  it('refuses a changed quorum key', () => {
    const changed = diff();
    const quorum = changed.newQuorums.find((q) => q.llmqType === PLATFORM_LLMQ.testnet);
    if (!quorum) throw new Error('no quorum');
    quorum.quorumPublicKey = `${quorum.quorumPublicKey.slice(0, -2)}00`;
    expect(() => verifyDiff(changed, block.merkleRoot)).toThrow(/quorum list does not match/);
  });

  it('refuses a dropped quorum and a list for another block', () => {
    const dropped = diff();
    dropped.newQuorums.pop();
    expect(() => verifyDiff(dropped, block.merkleRoot)).toThrow(/quorum list does not match/);
    expect(() => verifyDiff(diff(), parseHeader(raws[raws.length - 2] as Uint8Array).merkleRoot)).toThrow(/not in the block/);
  });

  it('drops the nodes of a list with a changed masternode address', () => {
    const changed = diff();
    const extended = changed.mnList.find((m) => m.nType === 1 && m.nVersion >= 3 && m.addresses?.platform_https?.length);
    if (!extended?.addresses?.platform_https) throw new Error('no version 3 evonode');
    extended.addresses.platform_https[0] = '1.2.3.4:443';
    const forged = verifyDiff(changed, block.merkleRoot);
    expect(forged.nodes).toBeUndefined();
    expect(forged.quorums.length).toBeGreaterThan(0);
    const legacy = diff();
    const old = legacy.mnList.find((m) => m.nType === 1 && m.nVersion === 2);
    if (!old) throw new Error('no version 2 evonode');
    old.platformHTTPPort = 8443;
    expect(verifyDiff(legacy, block.merkleRoot).nodes).toBeUndefined();
  });

  it('proves a head alone into the block, with the roots of the whole list', () => {
    expect(verifyHead(headOf(diff()), block.merkleRoot).roots).toBe(verifyDiff(diff(), block.merkleRoot).roots);
    expect(() => verifyHead(headOf(diff()), parseHeader(raws[raws.length - 2] as Uint8Array).merkleRoot)).toThrow(/not in the block/);
  });

  it('writes nodes from the hashed bytes, and refuses fields that would hash as other values', () => {
    const honest = verifyDiff(diff(), block.merkleRoot).nodes;
    const padded = diff();
    for (const entry of padded.mnList) {
      if (entry.addresses?.platform_https) entry.addresses.platform_https = entry.addresses.platform_https.map((a) => a.replace(/(^|\.)(\d)(?=[.:])/g, '$100$2').replace(/:(\d+)$/, ':0$1'));
    }
    expect(JSON.stringify(padded)).toMatch(/"00\d\./);
    expect(verifyDiff(padded, block.merkleRoot).nodes).toEqual(honest);
    const mapped = diff();
    for (const entry of mapped.mnList) {
      if (entry.nVersion !== 2) continue;
      entry.service = entry.service.replace(/^(\d+)\.(\d+)\.(\d+)\.(\d+):/, (_, a, b, c, d) => `[::ffff:${((+a << 8) | +b).toString(16)}:${((+c << 8) | +d).toString(16)}]:`);
    }
    expect(JSON.stringify(mapped)).toMatch(/::ffff:/);
    expect(verifyDiff(mapped, block.merkleRoot).roots).toBe(verifyDiff(diff(), block.merkleRoot).roots);
    expect(verifyDiff(mapped, block.merkleRoot).nodes).toEqual(honest);
    const changes: ((entry: MnListDiff['mnList'][number]) => void)[] = [
      (e) => (e.platformHTTPPort = (e.platformHTTPPort ?? 0) + 65536),
      (e) => (e.nType = 1 + 65536),
      (e) => ((e as { isValid: unknown }).isValid = 1),
    ];
    for (const change of changes) {
      const changed = diff();
      const legacy = changed.mnList.find((m) => m.nType === 1 && m.nVersion === 2);
      if (!legacy) throw new Error('no version 2 evonode');
      change(legacy);
      expect(verifyDiff(changed, block.merkleRoot).nodes).toBeUndefined();
    }
  });

  it('writes IPv6 addresses in RFC 5952 form', () => {
    expect(formatIpv6(ipv6('2001:0db8:0000:0000:0000:0000:0000:0001') as Uint8Array)).toBe('2001:db8::1');
    expect(formatIpv6(ipv6('2001:db8:0:0:1:0:0:1') as Uint8Array)).toBe('2001:db8::1:0:0:1');
    expect(formatIpv6(ipv6('2001:db8:0:1:1:1:1:1') as Uint8Array)).toBe('2001:db8:0:1:1:1:1:1');
    expect(formatIpv6(ipv6('::1') as Uint8Array)).toBe('::1');
    expect(formatIpv6(ipv6('fe80::') as Uint8Array)).toBe('fe80::');
  });

  it('parses IPv6 addresses', () => {
    expect(Array.from(ipv6('2001:db8::1') ?? [])).toEqual([0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    expect(ipv6('::')).toEqual(new Uint8Array(16));
    expect(ipv6('1:2:3')).toBeUndefined();
    expect(ipv6('1::2::3')).toBeUndefined();
  });
});

describe('wire formats', () => {
  it('decodes CBOR maps, arrays and scalars', () => {
    const bytes = Uint8Array.from([0xa3, 0x61, 0x61, 0x01, 0x61, 0x62, 0x82, 0xf5, 0xf6, 0x61, 0x63, 0x39, 0x01, 0x00]);
    expect(decodeCbor(bytes)).toEqual({ a: 1, b: [true, null], c: -257 });
    expect(() => decodeCbor(Uint8Array.from([0x82, 0x01]))).toThrow(/longer than its input|truncated/);
    expect(() => decodeCbor(Uint8Array.from([0x63, 0x61]))).toThrow(/truncated/);
    expect(() => decodeCbor(Uint8Array.from([0x01, 0x02]))).toThrow(/trailing/);
  });

  it('reads the head of a CBOR map before the rest has arrived', () => {
    const bytes = Uint8Array.from(encodeCbor({ a: 1, b: 'two', c: [1, 2, 3] }));
    expect(decodeCborMapHead(bytes, ['a', 'b'])).toEqual({ a: 1, b: 'two' });
    expect(decodeCborMapHead(bytes.subarray(0, 10), ['a', 'b'])).toEqual({ a: 1, b: 'two' });
    expect(decodeCborMapHead(bytes.subarray(0, 9), ['a', 'b'])).toBeUndefined();
    expect(decodeCborMapHead(bytes.subarray(0, 14), ['a', 'b', 'c'])).toBeUndefined();
    expect(decodeCborMapHead(bytes, ['d'])).toBeUndefined();
    expect(() => decodeCborMapHead(Uint8Array.from([0x82, 0x01, 0x02]), ['a'])).toThrow(/not a map/);
    const repeated = Uint8Array.from(encodeCbor({ a: 1 }).concat());
    repeated[0] = 0xa2;
    const twice = Uint8Array.from([...repeated, 0x61, 0x61, 0x02]);
    expect(() => decodeCbor(twice)).toThrow(/repeats the key/);
    expect(() => decodeCborMapHead(twice, ['a', 'b'])).toThrow(/repeats the key/);
  });

  describe('a masternode list streamed in parts', () => {
    const list = diff();
    const answerWith = (value: unknown): Uint8Array => {
      const cbor = encodeCbor(value);
      const length = [(cbor.length & 127) | 128, ((cbor.length >> 7) & 127) | 128, cbor.length >> 14];
      const message = Uint8Array.from([0x0a, ...length, ...cbor]);
      const out = new Uint8Array(5 + message.length);
      new DataView(out.buffer).setUint32(1, message.length);
      out.set(message, 5);
      return out;
    };
    const body = answerWith(list);
    /** A gRPC-web answer sent in chunks of `sizes` (the last one repeats); `sent` counts what the reader pulled. */
    const stream = (sizes: number[] = [4096], bytes = body) => {
      let sent = 0;
      let chunk = 0;
      const fetch = (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              if (sent >= bytes.length) return controller.close();
              const size = sizes[Math.min(chunk++, sizes.length - 1)] as number;
              controller.enqueue(bytes.slice(sent, sent + size));
              sent += size;
            },
          }),
          { headers: { 'content-type': 'application/grpc-web+proto' } },
        )) as typeof globalThis.fetch;
      return { fetch, sent: () => sent };
    };
    const unwanted = { wantList: () => false };

    it('stops after the head when the rest is not wanted', async () => {
      const { fetch, sent } = stream();
      let seen: ListHead | undefined;
      const answer = await masternodeListDiff('https://node', {
        fetch,
        wantList: (head) => {
          seen = head;
          return false;
        },
      });
      expect(answer).toEqual(headOf(list));
      expect(seen).toBe(answer);
      expect(sent()).toBeLessThan(16384);
    });

    it('finds the head in large chunks and across a split length', async () => {
      for (const sizes of [[70_000], [7, 1, 4096]]) {
        const { fetch, sent } = stream(sizes);
        expect(await masternodeListDiff('https://node', { fetch, ...unwanted })).toEqual(headOf(list));
        expect(sent()).toBeLessThan(body.length);
      }
    });

    it('reads a list whole when its head is not at its start, and refuses a malformed head', async () => {
      const { mnList, ...rest } = list;
      expect(await masternodeListDiff('https://node', { fetch: stream([4096], answerWith({ mnList, ...rest })).fetch, ...unwanted })).toEqual(list);
      const notFromGenesis = answerWith({ ...list, baseBlockHash: '11'.repeat(32) });
      await expect(masternodeListDiff('https://node', { fetch: stream([4096], notFromGenesis).fetch, ...unwanted })).rejects.toThrow(/not from genesis/);
    });

    it('reads the whole list when it is wanted, or no one asks', async () => {
      const wanted = stream();
      expect(await masternodeListDiff('https://node', { fetch: wanted.fetch, wantList: () => true })).toEqual(list);
      expect(wanted.sent()).toBeGreaterThanOrEqual(body.length);
      expect(await masternodeListDiff('https://node', { fetch: stream().fetch })).toEqual(list);
    });
  });

  it('reads protobuf fields', () => {
    expect(fields(Uint8Array.from([0x08, 0x96, 0x01, 0x12, 0x02, 0xaa, 0xbb]))).toEqual([
      { number: 1, value: 150 },
      { number: 2, value: Uint8Array.from([0xaa, 0xbb]) },
    ]);
  });
});

describe('local quorum service', () => {
  const quorum = (hash: string, provenAt: number) => ({ llmqType: 6, quorumHash: hash, publicKey: 'ab'.repeat(48), validMembers: 25, provenAt });
  const snapshot = { listHeight: 100, quorums: [quorum('11'.repeat(32), 100), quorum('22'.repeat(32), 90)] } as unknown as ChainSnapshot;

  it('answers the SDK in the quorum service format', async () => {
    const current = await (await answerQuorumRequest(new URL(`${LOCAL_QUORUM_URL}/quorums`), async () => snapshot)).json();
    expect(current).toEqual({ success: true, data: [{ quorum_hash: '11'.repeat(32), key: 'ab'.repeat(48), height: 100, valid_members_count: 25 }] });
    const previous = await (await answerQuorumRequest(new URL(`${LOCAL_QUORUM_URL}/previous`), async () => snapshot)).json();
    expect(previous.data.quorums.map((q: { quorum_hash: string }) => q.quorum_hash)).toEqual(['22'.repeat(32)]);
  });

  it('never sends a quorum request to the network', async () => {
    const sent: string[] = [];
    const hooked = withLocalQuorums(async (input) => {
      sent.push(String(input));
      return new Response('');
    }, async () => snapshot);
    await hooked(`${LOCAL_QUORUM_URL}/quorums`);
    await hooked('https://1.2.3.4:443/x');
    expect(sent).toEqual(['https://1.2.3.4:443/x']);
  });
});

describe('choosing nodes and agreeing lists', () => {
  it('keeps only what every list holds, given at least two', () => {
    const id = (x: string): string => x;
    expect(agreed([['a', 'b'], ['a', 'c']], id)).toEqual(['a']);
    expect(agreed([['a', 'b'], ['a', 'b'], ['x', 'b']], id)).toEqual(['b']);
    expect(agreed([['a'], ['a'], ['a'], ['x']], id)).toEqual([]);
    expect(agreed([['a', 'a'], ['a']], id)).toEqual(['a']);
    expect(agreed([['a']], id)).toEqual([]);
  });

  it('puts two seeds in every round of six', () => {
    const seeds = ['s1', 's2', 's3', 's4'];
    const stored = Array.from({ length: 12 }, (_, i) => `n${i}`);
    const order = nodeOrder({ seeds }, { nodes: [...stored, 's1'] });
    expect(order.slice(0, 6).filter((node) => node.startsWith('s'))).toHaveLength(2);
    expect(order.slice(6, 12).filter((node) => node.startsWith('s'))).toHaveLength(2);
    expect(new Set(order).size).toBe(order.length);
    expect(nodeOrder({ seeds }, { nodes: ['n1'] })).toEqual(expect.arrayContaining(seeds));
  });

  it('orders preferred nodes first within seeds and within stored nodes without breaking round quotas', () => {
    const seeds = ['s1', 's2', 's3', 's4'];
    const stored = Array.from({ length: 12 }, (_, i) => `n${i}`);
    const order = nodeOrder({ seeds, prefer: ['n9', 's3', 'n2', 's4', 'foreign'] }, { nodes: stored });
    expect(order.slice(0, 2)).toEqual(['s3', 's4']);
    expect(order.slice(2, 4)).toEqual(['n9', 'n2']);
    expect(order.slice(0, 6).filter((node) => node.startsWith('s'))).toHaveLength(2);
    expect(order).not.toContain('foreign');
    expect(new Set(order).size).toBe(order.length);
  });

  it('asks learned seeds in the stored list’s place when there is none', () => {
    const seeds = ['s1', 's2', 's3', 's4'];
    const learnedSeeds = Array.from({ length: 12 }, (_, i) => `l${i}`);
    const stored = Array.from({ length: 12 }, (_, i) => `n${i}`);
    const withList = nodeOrder({ seeds, learnedSeeds }, { nodes: stored });
    expect(withList.filter((node) => node.startsWith('l'))).toEqual([]);
    for (const previous of [undefined, { nodes: ['n1'] }]) {
      const order = nodeOrder({ seeds, learnedSeeds: [...learnedSeeds, 's1'] }, previous);
      expect(order.slice(0, 6).filter((node) => node.startsWith('s'))).toHaveLength(2);
      expect(order.slice(0, 6).filter((node) => node.startsWith('l'))).toHaveLength(4);
      expect(new Set(order).size).toBe(order.length);
      expect(new Set(order)).toEqual(new Set([...seeds, ...learnedSeeds]));
    }
  });

  it('learns seeds from a proven list, keeping those it still holds', () => {
    const proven = Array.from({ length: 100 }, (_, i) => `n${i}`);
    const first = learnSeeds([], proven);
    expect(first).toHaveLength(LEARNED_SEEDS);
    expect(new Set(first).size).toBe(LEARNED_SEEDS);
    const next = learnSeeds(['gone', ...first.slice(0, 10)], proven.filter((node) => node !== first[0]));
    expect(next.slice(0, 9)).toEqual(first.slice(1, 10));
    expect(next).not.toContain('gone');
    expect(next).toHaveLength(LEARNED_SEEDS);
    expect(learnSeeds(['a'], ['a', 'b'])).toEqual(['a', 'b']);
  });
});

const realImmediate = setImmediate;
/** Lets everything that waits on no timer finish. */
const drained = (): Promise<void> => new Promise((resolve) => realImmediate(resolve));

/**
 * A sync on a simulated clock, which moves on only once everything due before is done: a slow machine
 * changes neither which node answers first nor how long the sync says it took.
 */
async function syncChain(options: SyncOptions): Promise<ChainSnapshot> {
  let settled = false;
  const syncing = syncChainNow(options).finally(() => (settled = true));
  syncing.catch(() => undefined);
  const limit = Date.now() + 10 * 60_000;
  await drained();
  while (!settled) {
    if (vi.getTimerCount() === 0 || Date.now() > limit) throw new Error('the sync never settles');
    vi.advanceTimersToNextTimer();
    await drained();
  }
  return syncing;
}

describe('syncing from several nodes', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const { height: tip, raws } = headers('testnet');
  const first = tip - raws.length + 1;
  const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
  const checkpoint: Checkpoint = { network: 'testnet', height: first + 23, headers: raws.slice(0, 24).map(toHex) };

  interface FakeNode {
    tip?: number;
    /** The tip it reports, when a block arrived after it answered. */
    reported?: number;
    headers?: (from: number, count: number) => Uint8Array[];
    diff?: () => MnListDiff;
    /** Never answers a list request until it is cancelled. */
    hangs?: boolean;
    /** Never answers a tip request until it is cancelled. */
    silent?: boolean;
    /** What happens after the head of its list, when the rest is wanted. */
    body?: 'fails' | 'hangs';
  }
  const cancelled = (signal?: AbortSignal): Promise<never> => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
  /** Nodes that send a list's head first, as a real stream does, and log each read whole as `node:list` and each stopped after the head as `node:head`. */
  function streaming(nodes: Record<string, FakeNode>, reads: string[]): Dapi {
    const base = dapi(nodes);
    return {
      ...base,
      masternodeListDiff: async (address, options) => {
        const node = nodes[address] ?? {};
        if (node.hangs) return cancelled(options?.signal);
        const list = (node.diff ?? diff)();
        if (options?.wantList && !options.wantList(headOf(list))) {
          reads.push(`${address}:head`);
          return headOf(list);
        }
        reads.push(`${address}:list`);
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (node.body === 'fails') throw new Error('connection reset');
        if (node.body === 'hangs') return cancelled(options?.signal);
        return list;
      },
    };
  }
  function dapi(nodes: Record<string, FakeNode>): Dapi {
    const node = (address: string): FakeNode => nodes[address] ?? {};
    return {
      bestBlockHeight: async (address, options) =>
        node(address).silent
          ? new Promise<never>((_, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }))
          : (node(address).reported ?? node(address).tip ?? tip),
      blockHeaders: async (address, from, count) => {
        const custom = node(address).headers;
        if (custom) return custom(from, count);
        if (from + count - 1 > (node(address).tip ?? tip)) throw new Error('count exceeds chain tip');
        return raws.slice(from - first, from - first + count);
      },
      masternodeListDiff: async (address, options) =>
        node(address).hangs
          ? new Promise<never>((_, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }))
          : (node(address).diff ?? diff)(),
    };
  }
  const sync = (nodes: Record<string, FakeNode>, previous?: ChainSnapshot) =>
    syncChain({ network: 'testnet', checkpoint, seeds: Object.keys(nodes), dapi: dapi(nodes), ...(previous ? { previous } : {}), random: () => 0.5 });

  it('proves the quorum keys with two honest nodes and stores the chain below the tip', async () => {
    const snapshot = await sync({ a: {}, b: {} });
    expect(snapshot.listHeight).toBe(tip);
    expect(snapshot.chain.height).toBe(tip - STORED_DEPTH);
    expect(snapshot.quorums.length).toBeGreaterThanOrEqual(20);
    expect(snapshot.nodes.length).toBeGreaterThan(10);
  });

  describe('reading each list once', () => {
    const run = (nodes: Record<string, FakeNode>, reads: string[]) =>
      syncChain({ network: 'testnet', checkpoint, seeds: Object.keys(nodes), dapi: streaming(nodes, reads), random: () => 0.5 });

    it('reads one list and proves the others by their heads, with the same result', async () => {
      const reads: string[] = [];
      const snapshot = await run({ a: {}, b: {}, c: {} }, reads);
      expect(reads.filter((read) => read.endsWith(':list'))).toHaveLength(1);
      expect(reads.filter((read) => read.endsWith(':head'))).toHaveLength(2);
      const whole = await sync({ a: {}, b: {}, c: {} });
      expect(snapshot.quorums).toEqual(whole.quorums);
      expect(snapshot.nodes).toEqual(whole.nodes);
    });

    it('gives the same nodes when the list read is written differently but hashes alike', async () => {
      const padded = (): MnListDiff => {
        const changed = diff();
        for (const entry of changed.mnList) {
          if (entry.addresses?.platform_https) entry.addresses.platform_https = entry.addresses.platform_https.map((a) => a.replace(/^(\d{1,2})\./, '0$1.'));
          if (entry.nVersion === 2) entry.service = entry.service.replace(/^(\d+)\.(\d+)\.(\d+)\.(\d+):/, (_, a, b, c, d) => `[::ffff:${((+a << 8) | +b).toString(16)}:${((+c << 8) | +d).toString(16)}]:`);
        }
        return changed;
      };
      const reads: string[] = [];
      const snapshot = await run({ a: { diff: padded }, b: {}, c: {} }, reads);
      expect(reads).toEqual(['a:list', 'b:head', 'c:head']);
      expect(snapshot.nodes).toEqual((await sync({ a: {}, b: {} })).nodes);
    });

    it('reads another node’s list for the nodes when the list read proves only quorums', async () => {
      const reads: string[] = [];
      const snapshot = await run({ a: { diff: withoutNodes }, b: {}, c: {} }, reads);
      expect(reads).toEqual(['a:list', 'b:head', 'c:head', 'b:list']);
      // Two lists counted, one with nodes: as with every list read in full, the nodes fall back to the seeds.
      expect(snapshot.quorums.length).toBeGreaterThanOrEqual(20);
      expect(snapshot.nodes).toEqual(['a', 'b', 'c']);
    });

    it('proves a later sync’s lists by their heads alone when their roots were proven before', async () => {
      const reads: string[] = [];
      const first = await run({ a: {}, b: {}, c: {} }, reads);
      expect(first.bodies).toHaveLength(1);
      reads.length = 0;
      const nodes: Record<string, FakeNode> = { a: {}, b: {}, c: {} };
      const again = await syncChain({ network: 'testnet', checkpoint, seeds: Object.keys(nodes), dapi: streaming(nodes, reads), previous: first, random: () => 0.5 });
      expect(reads).toHaveLength(3);
      expect(reads.every((read) => read.endsWith(':head'))).toBe(true);
      expect(again.quorums).toEqual(first.quorums);
      expect(again.nodes).toEqual(first.nodes);
      const resync = async (bodies: unknown): Promise<ChainSnapshot> => {
        reads.length = 0;
        return syncChain({ network: 'testnet', checkpoint, seeds: Object.keys(nodes), dapi: streaming(nodes, reads), previous: { ...first, bodies } as ChainSnapshot, random: () => 0.5 });
      };
      const body = first.bodies?.[0] as NonNullable<ChainSnapshot['bodies']>[number];
      // A stored body is used only for the roots a head proves, and only in the format this build writes.
      for (const stored of [[{ ...body, roots: 'ff:ff', quorums: [] }], [{ ...body, format: 0 }], [{ roots: body.roots }], [{ ...body, quorums: [null] }], [{ ...body, nodes: [1] }], [null], 'garbage', undefined]) {
        const snapshot = await resync(stored);
        expect(reads.filter((read) => read.endsWith(':list'))).toEqual(['a:list']);
        expect(snapshot.quorums).toEqual(first.quorums);
      }
    });

    it('keeps the bodies used last', async () => {
      const reads: string[] = [];
      const first = await run({ a: {}, b: {}, c: {} }, reads);
      const used = first.bodies?.[0] as NonNullable<ChainSnapshot['bodies']>[number];
      const others = ['1', '2', '3', '4'].map((n) => ({ ...used, roots: `${n}:${n}` }));
      const nodes: Record<string, FakeNode> = { a: {}, b: {}, c: {} };
      const again = await syncChain({ network: 'testnet', checkpoint, seeds: Object.keys(nodes), dapi: streaming(nodes, reads), previous: { ...first, bodies: [used, ...others] }, random: () => 0.5 });
      expect(again.bodies?.map((b) => b.roots)).toEqual(['2:2', '3:3', '4:4', used.roots]);
    });

    it('does not count a head whose coinbase is not in the block', async () => {
      const elsewhere = (): MnListDiff => ({ ...diff(), cbTxMerkleTree: diff().cbTxMerkleTree.replace(/^(.{20})../, '$1ff') });
      const reads: string[] = [];
      await expect(run({ a: {}, b: { diff: elsewhere } }, reads)).rejects.toThrow(/1 of the 2 masternode lists/);
      expect(reads).toEqual(['a:list', 'b:head']);
    });

    it('reads another node’s list when the one being read fails or does not check out', async () => {
      const tampered = (): MnListDiff => {
        const changed = diff();
        changed.newQuorums.pop();
        return changed;
      };
      for (const reader of [{ body: 'fails' as const }, { diff: tampered }]) {
        const reads: string[] = [];
        const snapshot = await run({ a: reader, b: {}, c: {} }, reads);
        expect(reads.slice(0, 3)).toEqual(['a:list', 'b:head', 'c:head']);
        expect(reads.filter((read) => read.endsWith(':list'))).toHaveLength(2);
        expect(snapshot.quorums.length).toBeGreaterThanOrEqual(20);
      }
    });

    it('does not read another list while the one that arrived waits for headers', async () => {
      const reads: string[] = [];
      const nodes: Record<string, FakeNode> = { a: {}, b: {}, c: {} };
      const base = streaming(nodes, reads);
      const slowHeaders: Dapi = {
        ...base,
        blockHeaders: async (...args) => {
          await new Promise((resolve) => setTimeout(resolve, 4000));
          return base.blockHeaders(...args);
        },
      };
      await syncChain({ network: 'testnet', checkpoint, seeds: Object.keys(nodes), dapi: slowHeaders, random: () => 0.5 });
      expect(reads).toEqual(['a:list', 'b:head', 'c:head']);
    });

    it('keeps reading others’ lists while the one read after a failure is slow', async () => {
      const tampered = (): MnListDiff => {
        const changed = diff();
        changed.newQuorums.pop();
        return changed;
      };
      const reads: string[] = [];
      const nodes: Record<string, FakeNode> = { a: { diff: tampered }, b: { body: 'hangs' }, c: {} };
      const base = streaming(nodes, reads);
      const slowHeaders: Dapi = {
        ...base,
        blockHeaders: async (...args) => {
          await new Promise((resolve) => setTimeout(resolve, 3000));
          return base.blockHeaders(...args);
        },
      };
      // Only c's list checks out, so the round waits on b until its request times out; it is cancelled here.
      const cancel = new AbortController();
      setTimeout(() => cancel.abort(), 15000);
      await expect(syncChain({ network: 'testnet', checkpoint, seeds: Object.keys(nodes), dapi: slowHeaders, random: () => 0.5, signal: cancel.signal })).rejects.toThrow(/cancelled/);
      expect(reads).toEqual(['a:list', 'b:head', 'c:head', 'b:list', 'c:list']);
    });

    it('reads another node’s list when the one being read is slow', async () => {
      const reads: string[] = [];
      const started = Date.now();
      const snapshot = await run({ a: { body: 'hangs' }, b: {}, c: {} }, reads);
      expect(reads.filter((read) => read.endsWith(':list'))).toEqual(['a:list', 'b:list']);
      expect(snapshot.quorums.length).toBeGreaterThanOrEqual(20);
      expect(Date.now() - started).toBeLessThan(10000);
    });
  });

  describe('when the bundled seeds have gone away', () => {
    const learnedSeeds = ['l1', 'l2', 'l3'];
    const gone = { silent: true };

    it('starts from learned seeds with no snapshot', async () => {
      const nodes: Record<string, FakeNode> = { s1: gone, s2: gone, s3: gone };
      const snapshot = await syncChain({ network: 'testnet', checkpoint, seeds: ['s1', 's2', 's3'], learnedSeeds, dapi: dapi(nodes), random: () => 0.5 });
      expect(snapshot.listHeight).toBe(tip);
      expect(snapshot.learnedSeeds?.length).toBeGreaterThanOrEqual(8);
      expect(snapshot.learnedSeeds?.every((node) => snapshot.nodes.includes(node))).toBe(true);
    });

    it('still needs a bundled seed’s list when one answers: learned seeds are not seeds', async () => {
      let seedLists = 0;
      const nodes: Record<string, FakeNode> = { s1: {} };
      const base = dapi(nodes);
      const counting: Dapi = {
        ...base,
        masternodeListDiff: async (address, options) => {
          if (address === 's1') seedLists++;
          return base.masternodeListDiff(address, options);
        },
      };
      for (let run = 0; run < 10; run++) await syncChain({ network: 'testnet', checkpoint, seeds: ['s1'], learnedSeeds: [...learnedSeeds, 'l4', 'l5'], dapi: counting });
      expect(seedLists).toBe(10);
    });

    it('drops a learned seed whose list is on another block, as any node, without failing the sync', async () => {
      const elsewhere = (): MnListDiff => ({ ...diff(), blockHash: '11'.repeat(32) });
      const snapshot = await syncChain({ network: 'testnet', checkpoint, seeds: ['s1'], learnedSeeds, dapi: dapi({ l1: { diff: elsewhere }, l2: { diff: elsewhere } }), random: () => 0.5 });
      expect(snapshot.listHeight).toBe(tip);
      // A bundled seed doing the same still fails it.
      await expect(syncChain({ network: 'testnet', checkpoint, seeds: ['s1'], learnedSeeds, dapi: dapi({ s1: { diff: elsewhere } }), random: () => 0.5 })).rejects.toThrow(/seed is on another branch/);
    });

    it('still asks learned seeds after a sync whose stored nodes fell back to the bundled seeds', async () => {
      const nodes: Record<string, FakeNode> = { s1: gone, s2: gone, s3: gone, l1: { diff: withoutNodes }, l2: { diff: withoutNodes }, l3: { diff: withoutNodes } };
      const seeds = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'];
      for (const seed of seeds) nodes[seed] = gone;
      const previous = await syncChain({ network: 'testnet', checkpoint, seeds, learnedSeeds, dapi: dapi(nodes), random: () => 0.5 });
      expect(previous.nodes).toEqual(seeds);
      expect(nodeOrder({ seeds, learnedSeeds }, previous)).toEqual(expect.arrayContaining(learnedSeeds));
      await syncChain({ network: 'testnet', checkpoint, seeds, learnedSeeds, previous, dapi: dapi(nodes), random: () => 0.5 });
    });

    it('keeps its learned seeds when a list proves no nodes', async () => {
      const snapshot = await syncChain({ network: 'testnet', checkpoint, seeds: ['a', 'b'], learnedSeeds, dapi: dapi({ a: { diff: withoutNodes }, b: { diff: withoutNodes }, l1: { diff: withoutNodes }, l2: { diff: withoutNodes }, l3: { diff: withoutNodes } }), random: () => 0.5 });
      expect(snapshot.learnedSeeds).toEqual(learnedSeeds);
    });
  });

  it('needs a second node whose list checks out', async () => {
    await expect(sync({ a: {} })).rejects.toThrow(/not enough nodes/);
    const tampered = (): MnListDiff => {
      const changed = diff();
      changed.newQuorums.pop();
      return changed;
    };
    await expect(sync({ a: {}, b: { diff: tampered } })).rejects.toThrow(/1 of the 2 masternode lists/);
  });

  const withoutNodes = (): MnListDiff => {
    const changed = diff();
    const evo = changed.mnList.find((m) => m.nType === 1 && m.nVersion >= 3 && m.addresses?.platform_https?.length);
    if (evo?.addresses?.platform_https) evo.addresses.platform_https[0] = '1.2.3.4:443';
    return changed;
  };

  it('falls back to the seeds when the lists prove no nodes', async () => {
    const snapshot = await sync({ a: { diff: withoutNodes }, b: { diff: withoutNodes } });
    expect(snapshot.nodes).toEqual(['a', 'b']);
    const again = await sync({ a: { diff: withoutNodes }, b: { diff: withoutNodes } }, { ...snapshot, nodes: [] });
    expect(again.nodes.length).toBeGreaterThan(0);
  });

  it('does not wait for a node that never sends its tip', async () => {
    const started = Date.now();
    const snapshot = await sync({ quiet: { silent: true }, a: {}, b: {} });
    expect(snapshot.listHeight).toBe(tip);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('waits for the seed list even when two other lists arrive first', async () => {
    let seedAnswered = 0;
    const delayed = (): Promise<MnListDiff> =>
      new Promise((resolve) =>
        setTimeout(() => {
          seedAnswered = Date.now();
          resolve(diff());
        }, 1500),
      );
    let seedAsked = false;
    const nodes = { s1: {}, a: {}, b: {} };
    const base = dapi(nodes);
    const snapshot = await syncChain({
      network: 'testnet',
      checkpoint,
      seeds: ['s1'],
      previous: { ...(await sync({ a: {}, b: {} })), nodes: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] },
      dapi: {
        ...base,
        masternodeListDiff: async (address, options) => {
          if (address === 's1') {
            seedAsked = true;
            return delayed();
          }
          return base.masternodeListDiff(address, options);
        },
      },
      random: () => 0.5,
    });
    const finished = Date.now();
    expect(seedAsked).toBe(true);
    expect(seedAnswered).toBeGreaterThan(0);
    expect(finished).toBeGreaterThanOrEqual(seedAnswered);
    expect(snapshot.listHeight).toBe(tip);
  });

  it('fails rather than leave out a seed whose list is not on the chain the others served', async () => {
    const elsewhere = (): MnListDiff => ({ ...diff(), blockHash: '11'.repeat(32) });
    await expect(
      syncChain({
        network: 'testnet',
        checkpoint,
        seeds: ['s1'],
        previous: { ...(await sync({ a: {}, b: {} })), nodes: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] },
        dapi: dapi({ s1: { diff: elsewhere }, a: {}, b: {} }),
        random: () => 0.5,
      }),
    ).rejects.toThrow(/seed is on another branch/);
  });

  /** The fixture's list with the height its coinbase payload states changed. */
  const atHeight = (height: number): MnListDiff => {
    const old = diff();
    const bytes = fromHex(old.cbTx);
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    let at = -1;
    for (let i = 0; i + 4 <= bytes.length; i++) if (view.getUint32(i, true) === tip) at = i;
    expect(at).toBeGreaterThan(0);
    view.setUint32(at, height, true);
    expect(parseCoinbase(bytes).height).toBe(height);
    return { ...old, cbTx: Buffer.from(bytes).toString('hex') };
  };
  const stored = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

  it('drops the list of a seed that is behind, rather than failing the sync', async () => {
    // A list for a block below the headers this sync kept: there is no header to compare it with.
    const behind = (): MnListDiff => atHeight(tip - 5000);
    const snapshot = await syncChain({
      network: 'testnet',
      checkpoint,
      seeds: ['s1'],
      previous: { ...(await sync({ a: {}, b: {} })), nodes: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] },
      dapi: dapi({ s1: { diff: behind }, a: {}, b: {} }),
      random: () => 0.5,
    });
    expect(snapshot.listHeight).toBe(tip);
  });

  it('waits for a seed that never sends its list only until the grace ends', async () => {
    const base = dapi({ s1: { hangs: true } });
    let listed = 0;
    let lastList = 0;
    let pendingBeforeDeadline = false;
    let done = false;
    const attempt = syncChain({
      network: 'testnet',
      checkpoint,
      seeds: ['s1'],
      previous: { ...(await sync({ a: {}, b: {} })), nodes: stored },
      dapi: {
        ...base,
        masternodeListDiff: async (address, options) => {
          const list = await base.masternodeListDiff(address, options);
          if (address !== 's1' && ++listed === 2) {
            lastList = Date.now();
            setTimeout(() => (pendingBeforeDeadline = !done), 4500);
          }
          return list;
        },
      },
      random: () => 0.5,
    }).finally(() => (done = true));
    const snapshot = await attempt;
    expect(snapshot.listHeight).toBe(tip);
    expect(pendingBeforeDeadline).toBe(true);
    expect(Date.now() - lastList).toBeGreaterThanOrEqual(5000);
    expect(Date.now() - lastList).toBeLessThan(6500);
  });

  it('does not end the round while a seed\'s list is still being checked', async () => {
    // The seed's list is for a block past the tip, and the header it then sends, after the grace has
    // run out, does not follow the chain: the seed is on another branch.
    const base = dapi({ s1: {} });
    await expect(
      syncChain({
        network: 'testnet',
        checkpoint,
        seeds: ['s1'],
        previous: { ...(await sync({ a: {}, b: {} })), nodes: stored },
        dapi: {
          ...base,
          masternodeListDiff: async (address, options) => {
            if (address !== 's1') return base.masternodeListDiff(address, options);
            await new Promise((resolve) => setTimeout(resolve, 300));
            return atHeight(tip + 1);
          },
          blockHeaders: async (address, from, count, options) => {
            if (address !== 's1' || from <= tip) return base.blockHeaders(address, from, count, options);
            await new Promise((resolve) => setTimeout(resolve, 5500));
            return [raws[0] as Uint8Array];
          },
        },
        random: () => 0.5,
      }),
    ).rejects.toThrow(/seed is on another branch/);
  });

  it('takes a list whose block arrived after the nodes reported their tips', async () => {
    const snapshot = await sync({ a: { reported: tip - 1 }, b: { reported: tip - 1 } });
    expect(snapshot.listHeight).toBe(tip);
    expect(snapshot.chain.height).toBe(tip - STORED_DEPTH);
  });

  it('asks for the lists while the headers stream, and proves them once the headers reach their block', async () => {
    const events: string[] = [];
    let listsAsked!: () => void;
    const asked = new Promise<void>((resolve) => (listsAsked = resolve));
    const base = dapi({ a: {}, b: {} });
    const slow: Dapi = {
      ...base,
      blockHeaders: async (address, from, count, options) => {
        // The headers come only once both lists were asked for, or never, if lists wait for headers.
        await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, 2000))]);
        events.push('headers');
        return base.blockHeaders(address, from, count, options);
      },
      masternodeListDiff: async (address, options) => {
        events.push('list');
        if (events.filter((event) => event === 'list').length === 2) listsAsked();
        return base.masternodeListDiff(address, options);
      },
    };
    const snapshot = await syncChain({ network: 'testnet', checkpoint, seeds: ['a', 'b'], dapi: slow, random: () => 0.5 });
    expect(events.slice(0, 2)).toEqual(['list', 'list']);
    expect(snapshot.listHeight).toBe(tip);
    expect(snapshot.quorums.length).toBeGreaterThanOrEqual(20);
  });

  it('does not count the list of a node whose headers turn out invalid', async () => {
    const bad = (from: number, count: number): Uint8Array[] =>
      raws.slice(from - first, from - first + count).map((raw) => {
        const copy = Uint8Array.from(raw);
        copy[79] ^= 1;
        return copy;
      });
    // Only `bad` claims the tip at first, so it is asked for the headers its valid list needs.
    await expect(sync({ a: { reported: tip - 1 }, bad: { headers: bad } })).rejects.toThrow(/1 of the 2 masternode lists.*sent invalid headers/);
  });

  it('waits for the headers before telling a stranded chain from unreachable lists', async () => {
    const good = await sync({ a: {}, b: {} });
    const strandedNodes = Array.from({ length: 8 }, (_, i) => `x${i}`);
    const stranded: ChainSnapshot = { ...good, chain: { network: 'testnet', height: tip - 70, headers: raws.slice(100, 124).map(toHex) }, nodes: strandedNodes };
    const base = dapi(Object.fromEntries(['a', 'b', ...strandedNodes].map((node) => [node, {}])));
    let restarted = false;
    const late: Dapi = {
      ...base,
      // Headers that do not follow the stored chain arrive only after every list request failed.
      blockHeaders: async (address, from, count, options) => {
        if (!restarted) await new Promise((resolve) => setTimeout(resolve, 50));
        return base.blockHeaders(address, from, count, options);
      },
      masternodeListDiff: async (address, options) => {
        if (!restarted) throw new Error('unreachable');
        return base.masternodeListDiff(address, options);
      },
    };
    const onProgress = (message: string): void => {
      if (/Starting again from the checkpoint/.test(message)) restarted = true;
    };
    const snapshot = await syncChain({ network: 'testnet', checkpoint, seeds: ['a', 'b'], dapi: late, previous: stranded, onProgress, random: () => 0.5 });
    expect(restarted).toBe(true);
    expect(snapshot.listHeight).toBe(tip);
  });

  it('needs a seed list even when the only seed sends invalid headers', async () => {
    const bad = (from: number, count: number): Uint8Array[] => raws.slice(from - first, from - first + count).map((raw, i) => (i === count - 1 ? Uint8Array.from(raw).fill(0, 0, 4) : raw));
    const stored = Array.from({ length: 8 }, (_, i) => `n${i}`);
    const good = await sync({ a: {}, b: {} });
    const nodes = Object.fromEntries([['s', { headers: bad }], ...stored.map((node) => [node, { reported: tip - 1 }])]);
    // Only the seed claims the tip at first, so it is asked for the headers; lists from stored nodes alone are not enough.
    await expect(syncChain({ network: 'testnet', checkpoint, seeds: ['s'], dapi: dapi(nodes), previous: { ...good, nodes: stored }, random: () => 0.5 })).rejects.toThrow(/no bundled seed sent its masternode list/);
  });

  it('still requires a seed list when the only seed fails early header verification before firstTips settles', async () => {
    const bad = (from: number, count: number): Uint8Array[] => raws.slice(from - first, from - first + count).map((raw, i) => (i === count - 1 ? Uint8Array.from(raw).fill(0, 0, 4) : raw));
    const stored = Array.from({ length: 8 }, (_, i) => `n${i}`);
    const good = await sync({ a: {}, b: {} });
    const nodes = Object.fromEntries([['s', { headers: bad }], ...stored.map((node) => [node, {}])]);
    const base = dapi(nodes);
    const delayedStored: Dapi = {
      ...base,
      // Seed reports its tip first and fails early headers before the stored nodes report their tips.
      bestBlockHeight: async (address, options) => {
        if (address !== 's') await new Promise((resolve) => setTimeout(resolve, 40));
        return base.bestBlockHeight(address, options);
      },
    };
    await expect(syncChain({ network: 'testnet', checkpoint, seeds: ['s'], dapi: delayedStored, previous: { ...good, nodes: stored }, random: () => 0.5 })).rejects.toThrow(/no bundled seed sent its masternode list/);
  });

  it('takes the headers of whichever node streams them first', async () => {
    const base = dapi({});
    const slow = (from: number, count: number): Uint8Array[] => raws.slice(from - first, from - first + count);
    const nodes = { s1: {}, s2: {}, fast: {} };
    const racing: Dapi = {
      ...base,
      blockHeaders: async (address, from, count, options) => {
        if (address !== 'fast')
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, 3000);
            options?.signal?.addEventListener('abort', () => (clearTimeout(timer), reject(new Error('cancelled'))), { once: true });
          });
        return slow(from, count);
      },
    };
    const started = Date.now();
    const snapshot = await syncChain({ network: 'testnet', checkpoint, seeds: Object.keys(nodes), dapi: racing, random: () => 0.5 });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(snapshot.listHeight).toBe(tip);
  });

  it('asks one more node for the headers while the ones asked have not answered', async () => {
    const base = dapi({});
    const stalled = (signal?: AbortSignal): Promise<never> => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
    const hedged: Dapi = {
      ...base,
      // The seed's tip is waited for and comes last, so the first nodes raced are the four that stall.
      bestBlockHeight: async (address, options) => {
        if (address === 'fast') await new Promise((resolve) => setTimeout(resolve, 20));
        return base.bestBlockHeight(address, options);
      },
      blockHeaders: (address, from, count, options) => (address === 'fast' ? base.blockHeaders(address, from, count, options) : stalled(options?.signal)),
    };
    const started = Date.now();
    const snapshot = await syncChain({ network: 'testnet', checkpoint, seeds: ['fast'], learnedSeeds: ['l1', 'l2', 'l3', 'l4'], dapi: hedged, random: () => 0.5, timeoutMs: 60_000 });
    expect(Date.now() - started).toBeLessThan(4000);
    expect(snapshot.listHeight).toBe(tip);
  });

  it('settles when a progress listener throws while headers are raced', async () => {
    const bad = (from: number, count: number): Uint8Array[] => raws.slice(from - first, from - first + count).map((raw) => Uint8Array.from(raw).fill(0, 0, 4));
    const nodes = { bad: { headers: bad }, a: {}, b: {} };
    const onProgress = (message: string): void => {
      if (/invalid headers/.test(message)) throw new Error('port closed');
    };
    const snapshot = await syncChain({ network: 'testnet', checkpoint, seeds: Object.keys(nodes), dapi: dapi(nodes), onProgress, random: () => 0.5 });
    expect(snapshot.listHeight).toBe(tip);
  });

  it('takes an honest racer when a faster one sends invalid headers', async () => {
    const base = dapi({});
    const racing: Dapi = {
      ...base,
      blockHeaders: async (address, from, count, options) => {
        const honest = await base.blockHeaders(address, from, count, options);
        if (address === 'bad') return honest.map((raw) => Uint8Array.from(raw).fill(0, 0, 4));
        await new Promise((resolve) => setTimeout(resolve, 50));
        return honest;
      },
    };
    const snapshot = await syncChain({ network: 'testnet', checkpoint, seeds: ['bad', 'a', 'b'], dapi: racing, random: () => 0.5 });
    expect(snapshot.listHeight).toBe(tip);
  });

  it('does not restart from the checkpoint when nodes are only unreachable', async () => {
    const good = await sync({ a: {}, b: {} });
    const down = (): never => {
      throw new Error('unreachable');
    };
    const dead = { headers: down, diff: down };
    const messages: string[] = [];
    const nodes = { a: dead, b: dead };
    const attempt = syncChain({ network: 'testnet', checkpoint, seeds: Object.keys(nodes), dapi: dapi(nodes), previous: { ...good, nodes: [] }, onProgress: (m) => messages.push(m) });
    await expect(attempt).rejects.toThrow(/0 of the 2/);
    expect(messages.some((m) => /checkpoint/.test(m))).toBe(false);
  });

  it('does not let a node with an inflated tip get honest nodes dropped', async () => {
    const snapshot = await sync({ liar: { tip: tip + 1_000_000, headers: () => [] }, a: {}, b: {} });
    expect(snapshot.listHeight).toBe(tip);
  });

  it('drops a node that sends invalid headers and uses the others', async () => {
    const bad = (from: number, count: number): Uint8Array[] =>
      raws.slice(from - first, from - first + count).map((raw, i) => {
        const copy = Uint8Array.from(raw);
        if (i === count - 1) copy[79] ^= 1;
        return copy;
      });
    const snapshot = await sync({ bad: { headers: bad }, a: {}, b: {} });
    expect(snapshot.listHeight).toBe(tip);
  });

  it('starts again from the checkpoint when the stored chain is on a branch the nodes left', async () => {
    const good = await sync({ a: {}, b: {} });
    // A stored chain whose headers are real but labelled 30 blocks higher: nothing the nodes send follows it.
    const fake = { llmqType: 6, quorumHash: 'ee'.repeat(32), publicKey: 'ab'.repeat(48), validMembers: 25, provenAt: tip, provenBlockHash: good.listBlockHash };
    const strandedNodes = Array.from({ length: 8 }, (_, i) => `x${i}`);
    const stranded: ChainSnapshot = {
      ...good,
      chain: { network: 'testnet', height: tip - 70, headers: raws.slice(100, 124).map(toHex) },
      quorums: [...good.quorums, fake],
      nodes: strandedNodes,
    };
    const nodes = Object.fromEntries(['a', 'b', ...strandedNodes].map((node) => [node, { diff: withoutNodes }]));
    const snapshot = await syncChain({ network: 'testnet', checkpoint, seeds: ['a', 'b'], dapi: dapi(nodes), previous: stranded, random: () => 0.5 });
    expect(snapshot.listHeight).toBe(tip);
    // The stranded branch's own keys and nodes are not carried over.
    expect(snapshot.quorums.some((q) => q.quorumHash === fake.quorumHash)).toBe(false);
    expect(snapshot.nodes).toEqual(['a', 'b']);
  });

  it('drops a kept key whose block a reorg above the stored chain replaced', async () => {
    const good = await sync({ a: {}, b: {} });
    const height = tip - 5;
    expect(height).toBeGreaterThan(good.chain.height);
    const hash = toDisplay(parseHeader(raws[height - first] as Uint8Array).hash);
    const kept = (quorumHash: string, provenAt: number, provenBlockHash: string) => ({ llmqType: 6, quorumHash, publicKey: 'ab'.repeat(48), validMembers: 25, provenAt, provenBlockHash });
    const replaced = kept('e1'.repeat(32), height, 'ee'.repeat(32));
    const intact = kept('e2'.repeat(32), height, hash);
    const buried = kept('e3'.repeat(32), good.chain.height - 50, 'ee'.repeat(32));
    const snapshot = await sync({ a: {}, b: {} }, { ...good, quorums: [...good.quorums, replaced, intact, buried] });
    const hashes = snapshot.quorums.map((q) => q.quorumHash);
    expect(hashes).not.toContain(replaced.quorumHash);
    expect(hashes).toContain(intact.quorumHash);
    expect(hashes).toContain(buried.quorumHash);
  });

  it('asks the first round\'s other nodes for lists when there is no second round of nodes', async () => {
    const nodes = Object.fromEntries(['n1', 'n2', 'n3', 'n4', 'n5', 'n6'].map((node) => [node, {}]));
    const base = dapi(nodes);
    let calls = 0;
    const snapshot = await syncChain({
      network: 'testnet',
      checkpoint,
      seeds: Object.keys(nodes),
      dapi: {
        ...base,
        masternodeListDiff: async (address, options) => {
          if (++calls <= 3) throw new Error('unavailable');
          return base.masternodeListDiff(address, options);
        },
      },
      random: () => 0.5,
    });
    expect(snapshot.listHeight).toBe(tip);
  });

  it('fails when the seed\'s list request fails and no other seed is left to ask', async () => {
    const unavailable = (): never => {
      throw new Error('unavailable');
    };
    const nodes = { s1: { diff: unavailable }, a: {}, b: {} };
    await expect(
      syncChain({
        network: 'testnet',
        checkpoint,
        seeds: ['s1'],
        previous: { ...(await sync({ a: {}, b: {} })), nodes: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] },
        dapi: dapi(nodes),
        random: () => 0.5,
      }),
    ).rejects.toThrow(/no bundled seed sent its masternode list/);
  });

  it('asks the next round\'s seeds when the first round\'s seeds fail after two lists checked out', async () => {
    const healthy = Object.fromEntries(['s1', 's2', 's3', 's4', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((node) => [node, {}]));
    const base = dapi(healthy);
    let failed = 0;
    const seedLists: string[] = [];
    const snapshot = await syncChain({
      network: 'testnet',
      checkpoint,
      seeds: ['s1', 's2', 's3', 's4'],
      previous: { ...(await sync({ a: {}, b: {} })), nodes: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] },
      dapi: {
        ...base,
        masternodeListDiff: async (address, options) => {
          if (!address.startsWith('s')) return base.masternodeListDiff(address, options);
          if (failed < 2) {
            failed++;
            await new Promise((resolve) => setTimeout(resolve, 200));
            throw new Error('unavailable');
          }
          seedLists.push(address);
          return base.masternodeListDiff(address, options);
        },
      },
      random: () => 0.1,
    });
    expect(seedLists.length).toBeGreaterThan(0);
    expect(snapshot.listHeight).toBe(tip);
  });

  it('asks again the nodes whose tip request was cancelled when the first round\'s lists fail', async () => {
    const nodes = Object.fromEntries(['n1', 'n2', 'n3', 'n4', 'n5', 'n6'].map((node) => [node, {}]));
    const base = dapi(nodes);
    const tipAsked = new Map<string, number>();
    let listCalls = 0;
    const snapshot = await syncChain({
      network: 'testnet',
      checkpoint,
      seeds: Object.keys(nodes),
      dapi: {
        ...base,
        bestBlockHeight: async (address, options) => {
          tipAsked.set(address, (tipAsked.get(address) ?? 0) + 1);
          // Two nodes are slower than the first four the first time they are asked.
          if ((address === 'n5' || address === 'n6') && tipAsked.get(address) === 1) await new Promise((resolve) => setTimeout(resolve, 100));
          return base.bestBlockHeight(address, options);
        },
        masternodeListDiff: async (address, options) => {
          if (++listCalls <= 3) throw new Error('unavailable');
          return base.masternodeListDiff(address, options);
        },
      },
      random: () => 0.5,
    });
    expect(snapshot.listHeight).toBe(tip);
    expect(tipAsked.get('n5')).toBe(2);
  });

  it('fails when the only seed\'s list fails its proof', async () => {
    const tampered = (): MnListDiff => {
      const changed = diff();
      changed.newQuorums.pop();
      return changed;
    };
    await expect(
      syncChain({
        network: 'testnet',
        checkpoint,
        seeds: ['s1'],
        previous: { ...(await sync({ a: {}, b: {} })), nodes: stored },
        dapi: dapi({ s1: { diff: tampered } }),
        random: () => 0.5,
      }),
    ).rejects.toThrow(/no bundled seed sent its masternode list/);
  });

  it('keeps the lists that checked out when a round\'s last seed fails, for the next round\'s seed', async () => {
    const base = dapi({});
    let seedTips = 0;
    let seedLists = 0;
    let otherLists = 0;
    const snapshot = await syncChain({
      network: 'testnet',
      checkpoint,
      seeds: ['s1', 's2', 's3'],
      previous: { ...(await sync({ a: {}, b: {} })), nodes: stored },
      dapi: {
        ...base,
        // The first round's second seed does not answer its tip request: its first seed is its last.
        bestBlockHeight: async (address, options) => {
          if (address.startsWith('s') && ++seedTips === 2) throw new Error('unavailable');
          return base.bestBlockHeight(address, options);
        },
        // That seed's list request fails at once, before the two other lists of its round arrive; no
        // other node sends a list after them.
        masternodeListDiff: async (address, options) => {
          if (address.startsWith('s')) {
            if (++seedLists === 1) throw new Error('unavailable');
            return base.masternodeListDiff(address, options);
          }
          if (++otherLists > 2) throw new Error('unavailable');
          await new Promise((resolve) => setTimeout(resolve, 100));
          return base.masternodeListDiff(address, options);
        },
      },
      random: () => 0.5,
    });
    expect(snapshot.listHeight).toBe(tip);
    expect(seedLists).toBe(2);
  });

  it('waits for another seed\'s list when the seed\'s list request fails', async () => {
    const base = dapi({ s1: {}, s2: {}, a: {} });
    let seedCalls = 0;
    let seedAnswered = 0;
    const snapshot = await syncChain({
      network: 'testnet',
      checkpoint,
      seeds: ['s1', 's2'],
      previous: { ...(await sync({ a: {}, b: {} })), nodes: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] },
      dapi: {
        ...base,
        masternodeListDiff: async (address, options) => {
          if (!address.startsWith('s')) return base.masternodeListDiff(address, options);
          if (++seedCalls === 1) throw new Error('unavailable');
          return new Promise((resolve) =>
            setTimeout(() => {
              seedAnswered = Date.now();
              resolve(diff());
            }, 1500),
          );
        },
      },
      // The other seed is not among the nodes first picked for lists.
      random: () => 0.1,
    });
    const finished = Date.now();
    expect(seedAnswered).toBeGreaterThan(0);
    expect(finished).toBeGreaterThanOrEqual(seedAnswered);
    expect(snapshot.listHeight).toBe(tip);
  });
});
