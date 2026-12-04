import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Comment } from '@dash-sites/core/social';

const heights: number[] = [];
let asked = 0;
const sdk = {
  documents: {
    queryWithProof: async () => {
      asked++;
      const height = heights.shift() ?? 0;
      return { data: new Map(), metadata: { toJSON: () => ({ height, timeMs: 1, coreChainLockedHeight: 1, protocolVersion: 15 }) } };
    },
  },
};

vi.mock('@dash-sites/core/evo', async (original) => ({ ...(await original<object>()), connectSdk: async () => sdk }));

const { readModeration } = await import('../src/widgets/read.js');

const id = (n: number): string => `${'1'.repeat(43)}${'123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[n]}`;
const site = { label: 'alice', siteId: id(1), ownerId: id(2), height: 100 };
const comment = { id: id(3), siteId: site.siteId, authorId: id(4) } as Comment;

describe('reading who may comment and what was decided', () => {
  beforeEach(() => {
    heights.length = 0;
    asked = 0;
  });

  it('takes one pass when every part was proved at the same block', async () => {
    heights.push(100, 100, 100, 100);
    const read = await readModeration('testnet', site, [comment]);
    expect([read.height, read.top, asked]).toEqual([100, 100, 4]);
  });

  it('reads again, nothing older than the newest part, when the parts were proved at different blocks', async () => {
    heights.push(100, 100, 105, 100, 106, 105, 107, 105);
    const read = await readModeration('testnet', site, [comment]);
    expect([read.height, read.top, asked]).toEqual([105, 107, 8]);
  });

  it('draws the first pass, which is no older than anything shown, when a node stays a block behind', async () => {
    heights.push(101, 101, 100, 100, 101, 101, 100, 100);
    const read = await readModeration('testnet', site, [comment]);
    expect([read.height, read.top, asked]).toEqual([100, 101, 8]);
  });

  it('reports the newest block of a part, so that a later read cannot be older than what was shown', async () => {
    heights.push(100, 100, 105, 100, 105, 105, 105, 105);
    expect((await readModeration('testnet', site, [comment])).top).toBe(105);
  });
});
