import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  const read = async (shown = false) => {
    const result = readModeration('testnet', site, [comment], site.height, shown).then(
      (value) => value,
      (error: Error) => error,
    );
    await vi.runAllTimersAsync();
    return result;
  };

  it('takes one pass when every part was proved at the same block', async () => {
    heights.push(100, 100, 100, 100);
    expect(await read()).toMatchObject({ height: 100, top: 100 });
    expect(asked).toBe(4);
  });

  it('reads again when the parts were proved at different blocks, until they are one block\'s', async () => {
    heights.push(100, 100, 105, 100, 105, 105, 105, 105);
    expect(await read()).toMatchObject({ height: 105, top: 105 });
    expect(asked).toBe(8);
  });

  it('draws the last answer when the nodes keep answering from different blocks and nothing is shown yet', async () => {
    heights.push(101, 101, 100, 100, 101, 101, 100, 100, 102, 102, 101, 101);
    expect(await read()).toMatchObject({ height: 101, top: 102 });
    expect(asked).toBe(12);
  });

  it('keeps what a widget shows when the nodes keep answering from different blocks', async () => {
    heights.push(101, 101, 100, 100, 101, 101, 100, 100, 102, 102, 101, 101);
    expect(await read(true)).toMatchObject({ name: 'Behind' });
  });

  it('takes nothing older than what was shown, in parts or whole', async () => {
    heights.push(99, 99, 99, 99, 99, 100, 100, 100, 99, 99, 99, 99);
    expect(await read()).toMatchObject({ name: 'Behind' });
  });
});
