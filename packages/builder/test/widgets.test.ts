import { describe, expect, it } from 'vitest';
import { ago, parseStatus, readStatus, STATUS_PATH, STATUS_REQUEST } from '../src/widgets/status.js';

const varint = (value: number): number[] => {
  const out: number[] = [];
  while (value > 127) {
    out.push((value % 128) | 128);
    value = Math.floor(value / 128);
  }
  return [...out, value];
};
const field = (number: number, value: number | number[]): number[] => (typeof value === 'number' ? [...varint(number * 8), ...varint(value)] : [...varint(number * 8 + 2), ...varint(value.length), ...value]);

/** A gRPC-web answer to getStatus, as a node frames it, followed by its trailers. */
function answer(block: number, more: { core?: number; epoch?: number; blockTime?: number; local?: number } = {}): Uint8Array {
  const chain = [...field(1, 0), ...field(2, [1, 2, 3]), ...field(4, block), ...(more.core ? field(10, more.core) : [])];
  const time = [...field(1, more.local ?? 1796247354), ...field(2, more.blockTime ?? 1796247184626), ...field(4, more.epoch ?? 90)];
  const v0 = [...field(1, field(1, [...field(1, [50, 46, 49])])), ...field(3, chain), ...field(4, [...field(1, [100]), ...field(2, 12)]), ...field(6, time)];
  const message = field(1, v0);
  const trailers = [...new TextEncoder().encode('grpc-status:0\r\n')];
  return new Uint8Array([0, 0, 0, message.length >> 8, message.length & 255, ...message, 128, 0, 0, 0, trailers.length, ...trailers]);
}

const respond = (body: Uint8Array, status = 200): Response => new Response(body as BodyInit, { status });

describe('live Dash network numbers', () => {
  it('reads the heights, the epoch and the clocks from a node’s answer', () => {
    expect(parseStatus(answer(485003, { core: 2582212 }))).toEqual({ block: 485003, core: 2582212, epoch: 90, blockTime: 1796247184626, nodeTime: 1796247354000 });
    expect(parseStatus(answer(7, { local: 1796247354999 })).nodeTime).toBe(1796247354999);
    expect(parseStatus(answer(2 ** 40)).block).toBe(2 ** 40);
    expect(parseStatus(answer(9)).core).toBe(0);
  });

  it('refuses an answer that holds no status', () => {
    expect(() => parseStatus(new Uint8Array())).toThrow();
    expect(() => parseStatus(new Uint8Array([128, 0, 0, 0, 0]))).toThrow(/no status/);
    expect(() => parseStatus(answer(0))).toThrow(/no status/);
    expect(() => parseStatus(answer(5).subarray(0, 12))).toThrow(/truncated/);
    expect(() => parseStatus(new Uint8Array([0, 0, 0, 0, 3, 10, 200, 1]))).toThrow(/truncated/);
  });

  it('asks a few nodes at once and takes the one furthest along', async () => {
    const asked: string[] = [];
    const heights: Record<string, number | undefined> = { 'https://a': 100, 'https://b': 103, 'https://c': undefined, 'https://d': 99 };
    const fetch = (async (url: string, init?: RequestInit) => {
      const node = url.replace(STATUS_PATH, '');
      asked.push(node);
      expect(init?.method).toBe('POST');
      expect(init?.body).toBe(STATUS_REQUEST);
      const height = heights[node];
      if (height === undefined) throw new TypeError('unreachable');
      return respond(answer(height));
    }) as typeof globalThis.fetch;
    const status = await readStatus(Object.keys(heights), { fetch, ask: 3, random: () => 0 });
    expect(asked).toEqual(['https://a', 'https://b', 'https://c']);
    expect(status.block).toBe(103);
    await expect(readStatus(['https://c'], { fetch })).rejects.toThrow(/no node answered/);
    await expect(readStatus([], { fetch })).rejects.toThrow(/no node answered/);
    await expect(readStatus(['https://a'], { fetch: (async () => respond(answer(5), 503)) as typeof globalThis.fetch })).rejects.toThrow(/no node answered/);
  });

  it('gives up on a node that does not answer in time', async () => {
    const fetch = ((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof globalThis.fetch;
    await expect(readStatus(['https://slow'], { fetch, timeoutMs: 10 })).rejects.toThrow(/no node answered/);
  });

  it('says how long ago the last block was', () => {
    expect(ago(1000, 9400)).toBe('8 s ago');
    expect(ago(0, 89_000)).toBe('89 s ago');
    expect(ago(0, 180_000)).toBe('3 min ago');
    expect(ago(0, 3 * 3_600_000)).toBe('3 h ago');
    expect(ago(5000, 1000)).toBe('0 s ago');
  });
});
