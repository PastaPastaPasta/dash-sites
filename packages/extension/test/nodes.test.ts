import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeFastNodes, pickCandidates, raceRouter, respondingNodes } from '../src/nodes.js';

const nodes = Array.from({ length: 10 }, (_, i) => `https://10.0.0.${i}:443`);
/** Nodes 0–3 answer at once, 4–5 answer UNAVAILABLE, the rest never answer until cancelled. */
const fake: typeof fetch = (input, init) => {
  const index = Number(/10\.0\.0\.(\d+)/.exec(String(input))?.[1]);
  if (index <= 3) return Promise.resolve(new Response(null, { status: 200, headers: { 'grpc-status': '3' } }));
  if (index <= 5) return Promise.resolve(new Response(null, { status: 200, headers: { 'grpc-status': '14' } }));
  return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
};

describe('picking nodes that answer', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('uses the nodes that answered, not ones that are down or unavailable', async () => {
    const picking = respondingNodes(nodes, 16, { fetch: fake, deadlineMs: 300 });
    await vi.advanceTimersByTimeAsync(300);
    expect(new Set(await picking)).toEqual(new Set(nodes.slice(0, 4)));
  });

  it('stops as soon as enough nodes answered', async () => {
    // The clock stands still, so only the answers can end the wait.
    expect(await respondingNodes(nodes, 16, { fetch: fake, keep: 2, deadlineMs: 5000 })).toHaveLength(2);
  });

  it('falls back to a random pick when too few answer', async () => {
    const picking = respondingNodes(nodes.slice(6), 3, { fetch: fake, deadlineMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(await picking).toHaveLength(3);
  });
});

describe('routing the SDK to the node race', () => {
  it('sends requests for raced nodes, written with or without the default port, through their race', async () => {
    const answer = (text: string): typeof fetch => (async () => new Response(text)) as typeof fetch;
    const races = [undefined, { race: { raced: ['https://10.0.0.1:443', 'https://10.0.0.2:1443'] }, fetch: answer('race') }];
    const route = raceRouter(() => races, answer('direct'));
    expect(await (await route('https://10.0.0.1/org.dash.platform.dapi.v0.Platform/getDocuments')).text()).toBe('race');
    expect(await (await route(new Request('https://10.0.0.2:1443/x'))).text()).toBe('race');
    expect(await (await route('https://10.0.0.2/x')).text()).toBe('direct');
    expect(await (await route('chrome-extension://abc/verifier.wasm')).text()).toBe('direct');
  });
});

describe('remembering fast nodes', () => {
  it('picks remembered fast nodes still in the proven pool, filled out with fresh random nodes', () => {
    const pool = Array.from({ length: 20 }, (_, i) => `https://10.0.0.${i}:443`);
    const remembered = ['https://10.0.0.15:443', 'https://9.9.9.9:443', 'https://10.0.0.3:443', 'https://10.0.0.15:443', 'https://10.0.0.7:443', 'https://10.0.0.9:443'];
    const picked = pickCandidates(pool, remembered, 6, 3, () => 0.5);
    expect(picked).toHaveLength(6);
    expect(picked.slice(0, 3)).toEqual(['https://10.0.0.15:443', 'https://10.0.0.3:443', 'https://10.0.0.7:443']);
    expect(picked).not.toContain('https://9.9.9.9:443');
    expect(new Set(picked).size).toBe(6);
    expect(picked.every((node) => pool.includes(node))).toBe(true);
  });

  it('merges newly fast nodes ahead of older ones without duplicates, up to the cap', () => {
    expect(mergeFastNodes(['a', 'b', 'c', 'd'], ['c', 'e', 'e'], 4)).toEqual(['c', 'e', 'a', 'b']);
  });
});
