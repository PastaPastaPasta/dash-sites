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

const { readComment, readModeration, readPoll, siteOf } = await import('../src/widgets/read.js');
const { EvoReader } = await import('@dash-sites/core/evo');
const { SocialReader } = await import('@dash-sites/core/social');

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

describe('reading a poll', () => {
  const meta = (height: number) => ({ height, timeMs: 1, coreChainLockedHeight: 1, protocolVersion: 15 });
  const poll = { id: id(5), siteId: site.siteId, ownerId: site.ownerId, slug: 'p-1', question: 'Q', options: ['a', 'b'], createdAt: 0 };
  const tally = { counts: [0, 0], total: 0, closed: false };
  const vote = { id: id(6), pollId: poll.id, voterId: id(4), choice: 1, createdAt: 0 };
  const answers = (blocks: Array<[number, number, number]>) => {
    let turn = -1;
    const at = (part: number) => meta((blocks[Math.min(turn, blocks.length - 1)] as number[])[part] as number);
    vi.spyOn(SocialReader.prototype, 'getPoll').mockImplementation(async () => (turn++, { value: poll as never, meta: meta(100) }));
    vi.spyOn(SocialReader.prototype, 'tally').mockImplementation(async () => ({ value: tally as never, meta: at(0) }));
    vi.spyOn(SocialReader.prototype, 'voteOf').mockImplementation(async () => ({ value: vote as never, meta: at(1) }));
    vi.spyOn(SocialReader.prototype, 'hasVoted').mockImplementation(async () => ({ value: true, meta: at(2) }));
  };
  const read = async () => {
    const result = readPoll('testnet', site, 'p-1', id(4)).then(
      (value) => value,
      (error: Error) => error,
    );
    await vi.runAllTimersAsync();
    return result;
  };
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads the count and the viewer\'s vote again until they are one block\'s', async () => {
    answers([[100, 101, 101], [101, 101, 101]]);
    expect(await read()).toMatchObject({ mine: 1, voted: true, height: 100, top: 101 });
  });

  it('gives no poll to draw when the count and the vote keep coming from different blocks', async () => {
    answers([[100, 101, 101]]);
    expect(await read()).toMatchObject({ name: 'Behind' });
  });
});

describe('reading one comment', () => {
  afterEach(() => vi.restoreAllMocks());

  it('does not take its absence from a block older than the one it was shown at', async () => {
    const meta = (height: number) => ({ height, timeMs: 1, coreChainLockedHeight: 1, protocolVersion: 15 });
    const answer = vi.spyOn(SocialReader.prototype, 'getComment');
    answer.mockResolvedValueOnce({ value: undefined, meta: meta(104) });
    await expect(readComment('testnet', id(3), 105)).rejects.toMatchObject({ name: 'Behind' });
    answer.mockResolvedValueOnce({ value: undefined, meta: meta(105) });
    expect(await readComment('testnet', id(3), 105)).toBeUndefined();
  });
});

describe('the site record a widget writes under', () => {
  it('is the name\'s own when the name has become an alias, without reading the primary', async () => {
    const meta = { height: 7, timeMs: 1, coreChainLockedHeight: 1, protocolVersion: 15 };
    const domain = (label: string, ownerId: string) => ({ id: label, ownerId, label, normalizedLabel: label, transferredAt: 0 });
    const record = (label: string, ownerId: string, v: number, content: string) => ({ id: `${label}-site`, ownerId, normalizedLabel: label, v, content, revision: 1, updatedAt: 1 });
    const names: Record<string, object> = {
      a11as: { domain: domain('a11as', 'one'), site: record('a11as', 'one', 2, 'dash-name:v1:pr1mary') },
    };
    const getName = vi.spyOn(EvoReader.prototype, 'getName').mockImplementation(async (name) => {
      if (!names[name]) throw new Error(`${name} cannot be read`);
      return { value: names[name], meta } as never;
    });
    try {
      expect(await siteOf('testnet', 'a11as', true)).toEqual({ label: 'a11as', siteId: 'a11as-site', ownerId: 'one', height: 7 });
    } finally {
      getName.mockRestore();
    }
  });
});
