import { readFileSync } from 'node:fs';
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import {
  commentProperties,
  decodeComment,
  decodeHide,
  decodePoll,
  decodeVote,
  hideProperties,
  NewerSocialFormatError,
  pollProperties,
  SOCIAL_FORMATS,
  SOCIAL_LIMITS,
  SocialInputError,
  SocialReader,
  tallyFrom,
  visibleComments,
  voteProperties,
  type Comment,
  type Hide,
  type SocialConfig,
  type StoredDocument,
} from '../src/social.js';

const id = (fill: number): string => base58.encode(new Uint8Array(32).fill(fill));
const SITE = id(1);
const AUTHOR = id(2);
const stored = (properties: Record<string, unknown>, extra: Partial<StoredDocument> = {}): StoredDocument => ({ id: id(9), ownerId: AUTHOR, createdAt: 1000, properties, ...extra });

describe('writing social documents', () => {
  it('writes a comment with the name normalized as DPNS does, and the current format version', () => {
    const properties = commentProperties({ siteId: SITE, thread: '/blog/first', label: 'Alice-01', text: 'hi', replyTo: id(3) });
    expect(properties).toEqual({
      site: base58.decode(SITE),
      thread: '/blog/first',
      normalizedParentDomainName: 'dash',
      normalizedLabel: 'a11ce-01',
      label: 'Alice-01',
      text: 'hi',
      replyTo: base58.decode(id(3)),
      v: SOCIAL_FORMATS.comment,
    });
    expect(commentProperties({ siteId: SITE, thread: '/', label: 'bob', text: 'x' })).not.toHaveProperty('replyTo');
  });

  it('refuses what Platform would refuse, before paying for it', () => {
    const ok = { siteId: SITE, thread: '/', label: 'bob', text: 'x' };
    for (const bad of [
      { thread: '' },
      { thread: 'a b' },
      { thread: '/é' },
      { thread: `/${'a'.repeat(SOCIAL_LIMITS.thread)}` },
      { text: '' },
      { text: 'x'.repeat(SOCIAL_LIMITS.text + 1) },
      { label: 'a' },
      { label: 'bad_label' },
      { siteId: 'not-an-id' },
      { siteId: base58.encode(new Uint8Array(31)) },
      { replyTo: id(0).slice(0, 10) },
    ]) {
      expect(() => commentProperties({ ...ok, ...bad }), JSON.stringify(bad)).toThrow(SocialInputError);
    }
    expect(() => commentProperties({ ...ok, thread: '/'.repeat(SOCIAL_LIMITS.thread) })).not.toThrow();
  });

  it('counts a comment in characters, as maxLength does, and in UTF-8 bytes, as Platform stores it', () => {
    const comment = (text: string) => () => commentProperties({ siteId: SITE, thread: '/', label: 'bob', text });
    const emoji = '\u{1F600}';
    expect(emoji.length).toBe(2);
    expect(comment('x'.repeat(SOCIAL_LIMITS.text))).not.toThrow();
    expect(comment('x'.repeat(SOCIAL_LIMITS.text + 1))).toThrow(/characters/);
    expect(comment(emoji.repeat(SOCIAL_LIMITS.textBytes / 4))).not.toThrow();
    expect(comment(emoji.repeat(SOCIAL_LIMITS.textBytes / 4 + 1))).toThrow(/bytes/);
    expect(comment('\u4e2d'.repeat(Math.floor(SOCIAL_LIMITS.textBytes / 3) + 1))).toThrow(/bytes/);
  });

  it('writes a hide naming either a comment or an author', () => {
    expect(hideProperties(SITE, { commentId: id(4) })).toEqual({ site: base58.decode(SITE), comment: base58.decode(id(4)), v: SOCIAL_FORMATS.hide });
    expect(hideProperties(SITE, { authorId: AUTHOR })).toEqual({ site: base58.decode(SITE), author: base58.decode(AUTHOR), v: SOCIAL_FORMATS.hide });
  });

  it('writes a poll of 2 to 8 distinct options, with an optional closing time', () => {
    const poll = { siteId: SITE, slug: 'favourite-colour', question: 'Which?', options: ['red', 'blue'] };
    expect(pollProperties(poll)).toEqual({ site: base58.decode(SITE), slug: 'favourite-colour', question: 'Which?', options: ['red', 'blue'], v: SOCIAL_FORMATS.poll });
    expect(pollProperties({ ...poll, closesAt: 5 })).toMatchObject({ closesAt: 5 });
    for (const bad of [
      { options: ['one'] },
      { options: Array.from({ length: SOCIAL_LIMITS.maxOptions + 1 }, (_, i) => `o${i}`) },
      { options: ['same', 'same'] },
      { options: ['', 'b'] },
      { options: ['a', 'b'.repeat(SOCIAL_LIMITS.option + 1)] },
      { slug: 'Upper' },
      { slug: '-dash-first' },
      { slug: 'x'.repeat(SOCIAL_LIMITS.slug + 1) },
      { question: '' },
      { question: 'q'.repeat(SOCIAL_LIMITS.question + 1) },
      { closesAt: -1 },
      { closesAt: 1.5 },
    ]) {
      expect(() => pollProperties({ ...poll, ...bad }), JSON.stringify(bad)).toThrow(SocialInputError);
    }
  });

  it('writes a vote only for an option the poll has', () => {
    const poll = { id: id(5), options: ['a', 'b', 'c'] };
    expect(voteProperties(poll, 2, 'Bob')).toEqual({ poll: base58.decode(id(5)), choice: 2, normalizedParentDomainName: 'dash', normalizedLabel: 'b0b', label: 'Bob', v: SOCIAL_FORMATS.vote });
    for (const choice of [-1, 3, 1.5, Number.NaN]) expect(() => voteProperties(poll, choice, 'Bob')).toThrow(SocialInputError);
  });
});

describe('reading social documents', () => {
  it('refuses a newer format version as a whole, and reads a document without one as version 1', () => {
    const comment = { site: base58.decode(SITE), thread: '/', normalizedLabel: 'b0b', label: 'Bob', text: 'x' };
    expect(decodeComment(stored(comment)).text).toBe('x');
    expect(() => decodeComment(stored({ ...comment, v: SOCIAL_FORMATS.comment + 1 }))).toThrow(NewerSocialFormatError);
    expect(() => decodeHide(stored({ site: base58.decode(SITE), comment: base58.decode(id(4)), v: 2 }))).toThrow(NewerSocialFormatError);
    expect(() => decodePoll(stored({ site: base58.decode(SITE), slug: 's', question: 'q', options: ['a', 'b'], v: 2n }))).toThrow(NewerSocialFormatError);
    expect(() => decodeVote(stored({ poll: base58.decode(id(5)), choice: 0, normalizedLabel: 'b0b', label: 'Bob', v: 2 }))).toThrow(/vote format 2 is newer/);
  });

  it('reads the version 1 documents written to testnet', () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/formats/social-v1.json', import.meta.url), 'utf8')) as {
      identifierProperties: string[];
      documents: Array<StoredDocument & { type: 'comment' | 'hide' | 'poll' | 'vote' }>;
    };
    const asStored = (document: StoredDocument): StoredDocument => ({
      id: document.id,
      ownerId: document.ownerId,
      createdAt: document.createdAt,
      properties: Object.fromEntries(Object.entries(document.properties).map(([key, value]) => [key, fixture.identifierProperties.includes(key) ? base58.decode(value as string) : value])),
    });
    const decoded = fixture.documents.map((document) => ({ comment: decodeComment, hide: decodeHide, poll: decodePoll, vote: decodeVote })[document.type](asStored(document)));
    expect(decoded.map((document) => Object.keys(document).sort())).toEqual([
      ['authorId', 'createdAt', 'id', 'name', 'siteId', 'text', 'thread'],
      ['authorId', 'createdAt', 'id', 'name', 'replyTo', 'siteId', 'text', 'thread'],
      ['commentId', 'createdAt', 'id', 'ownerId', 'siteId'],
      ['createdAt', 'id', 'options', 'ownerId', 'question', 'siteId', 'slug'],
      ['closesAt', 'createdAt', 'id', 'options', 'ownerId', 'question', 'siteId', 'slug'],
      ['choice', 'createdAt', 'id', 'name', 'pollId', 'voterId'],
    ]);
    const [comment, reply] = decoded as [Comment, Comment];
    expect(reply.replyTo).toBe(fixture.documents[1]?.properties.replyTo);
    expect(comment.name).toEqual({ label: fixture.documents[0]?.properties.label, normalizedLabel: fixture.documents[0]?.properties.normalizedLabel });
    expect(comment.siteId).toBe(fixture.documents[0]?.properties.site);
  });
});

describe('tallies', () => {
  const poll = { id: id(5), options: ['a', 'b', 'c'], closesAt: 2000 };

  it('turns the proved count per option into counts by index, with options nobody chose at 0', () => {
    expect(
      tallyFrom(
        poll,
        new Map([
          ['00', 3n],
          ['02', 4n],
        ]),
        1999,
      ),
    ).toEqual({ pollId: id(5), counts: [3, 0, 4], total: 7, closed: false });
  });

  it('is final from the block at closesAt on, and never for a poll that does not close', () => {
    expect(tallyFrom(poll, new Map(), 2000).closed).toBe(true);
    expect(tallyFrom({ ...poll, closesAt: undefined }, new Map(), Number.MAX_SAFE_INTEGER).closed).toBe(false);
  });

  it('reads each count key as the hex of the one-byte choice, as Platform returns it', () => {
    const wide = { ...poll, options: Array.from({ length: 8 }, (_, index) => `o${index}`) };
    expect(tallyFrom(wide, new Map([['07', 2n]]), 0).counts[7]).toBe(2);
    for (const key of ['03', '3', '0x01', '', '000']) expect(() => tallyFrom(poll, new Map([[key, 1n]]), 0), key).toThrow(/option key/);
  });
});

describe('hiding', () => {
  it('leaves out hidden comments and every comment of a muted author', () => {
    const comment = (n: number, authorId: string): Comment => ({ id: id(n), siteId: SITE, thread: '/', authorId, name: { label: 'x', normalizedLabel: 'x' }, text: '', createdAt: n });
    const comments = [comment(10, AUTHOR), comment(11, AUTHOR), comment(12, id(3)), comment(13, id(4))];
    const hides: Hide[] = [
      { id: id(20), siteId: SITE, ownerId: id(6), commentId: id(12), createdAt: 0 },
      { id: id(21), siteId: SITE, ownerId: id(6), authorId: AUTHOR, createdAt: 0 },
    ];
    expect(visibleComments(comments, hides).map((entry) => entry.id)).toEqual([id(13)]);
    expect(visibleComments(comments, [])).toHaveLength(4);
    const elsewhere = hides.map((hide) => ({ ...hide, siteId: id(7) }));
    expect(visibleComments(comments, elsewhere)).toHaveLength(4);
  });
});

describe('paging a thread', () => {
  const T = 1_800_000_000_000;
  const compare = (a: string, b: string): number => Buffer.compare(Buffer.from(base58.decode(a)), Buffer.from(base58.decode(b)));
  /** A node holding `stored`: it orders by time then id, as Drive's index does, and refuses a missing `startAfter`. */
  function reader(stored: Array<{ fill: number; at: number; v?: number }>): { reader: SocialReader; queries: number[] } {
    const documents = stored.map(({ fill, at, v }) => ({ id: id(fill), at, v: v ?? 1 }));
    const queries: number[] = [];
    const sdk = {
      documents: {
        queryWithProof: async (query: { where: Array<[string, string, number]>; orderBy: Array<[string, string]>; limit: number; startAfter?: string }) => {
          queries.push(query.limit);
          const desc = query.orderBy[0]?.[1] === 'desc';
          let rows = [...documents].sort((a, b) => a.at - b.at || compare(a.id, b.id));
          if (desc) rows.reverse();
          for (const [field, op, value] of query.where) {
            if (field !== '$createdAt') continue;
            rows = rows.filter((row) => (op === '>=' ? row.at >= value : row.at <= value));
          }
          if (query.startAfter) {
            const index = rows.findIndex((row) => row.id === query.startAfter);
            if (index < 0) throw new Error('start document not found error: startAfter document not found');
            rows = rows.slice(index + 1);
          }
          const data = new Map(
            rows.slice(0, query.limit).map((row) => [
              row.id,
              { ownerId: { toBase58: () => AUTHOR }, createdAt: BigInt(row.at), toObject: () => ({ site: base58.decode(SITE), thread: '/', normalizedLabel: 'b0b', label: 'Bob', text: row.id, v: row.v }) },
            ]),
          );
          return { data, metadata: { toJSON: () => ({ height: 1, timeMs: T, coreChainLockedHeight: 1, protocolVersion: 15 }) } };
        },
      },
    };
    const config: SocialConfig = { network: 'testnet', contractId: id(30), sitesContractId: id(31) };
    return { reader: new SocialReader(sdk as never, config), queries };
  }
  const ids = (items: Comment[]): string[] => items.map((comment) => comment.id);

  it('carries on after the last comment of a page, oldest or newest first', async () => {
    const { reader: node } = reader([1, 2, 3, 4, 5].map((fill) => ({ fill, at: T + fill })));
    const first = await node.listComments(SITE, '/', { limit: 2 });
    expect(ids(first.value.items)).toEqual([id(1), id(2)]);
    expect(first.value.next).toBe(`${T + 2}.${id(2)}`);
    const second = await node.listComments(SITE, '/', { limit: 2, startAfter: first.value.next });
    expect(ids(second.value.items)).toEqual([id(3), id(4)]);
    const newest = await node.listComments(SITE, '/', { limit: 2, order: 'desc', startAfter: `${T + 4}.${id(4)}` });
    expect(ids(newest.value.items)).toEqual([id(3), id(2)]);
  });

  it('carries on from the time of a deleted last comment, past every comment of that block it already gave', async () => {
    const block = [1, 2, 3, 4, 5].map((fill) => ({ fill, at: T }));
    const { reader: node, queries } = reader([...block, { fill: 7, at: T + 1 }, { fill: 8, at: T + 1 }, { fill: 9, at: T - 1 }]);
    const after = await node.listComments(SITE, '/', { limit: 2, startAfter: `${T}.${id(6)}` });
    expect(ids(after.value.items)).toEqual([id(7)]);
    expect(after.value.next).toBe(`${T + 1}.${id(7)}`);
    expect(queries.length).toBe(4);
    expect(ids((await node.listComments(SITE, '/', { limit: 2, startAfter: after.value.next })).value.items)).toEqual([id(8)]);
    const before = await node.listComments(SITE, '/', { limit: 2, order: 'desc', startAfter: `${T}.${id(6)}` });
    expect(ids(before.value.items)).toEqual([id(5), id(4)]);
    const earlier = await node.listComments(SITE, '/', { limit: 2, order: 'desc', startAfter: `${T}.${id(0)}` });
    expect(ids(earlier.value.items)).toEqual([id(9)]);
    const end = await node.listComments(SITE, '/', { limit: 2, order: 'desc', startAfter: earlier.value.next });
    expect(end.value).toEqual({ items: [], newer: 0 });
  });

  it('leaves out and counts a comment in a newer format, and keeps paging past it', async () => {
    const { reader: node } = reader([{ fill: 1, at: T + 1 }, { fill: 2, at: T + 2, v: 2 }, { fill: 3, at: T + 3 }]);
    const page = await node.listComments(SITE, '/', { limit: 2 });
    expect(ids(page.value.items)).toEqual([id(1)]);
    expect(page.value.newer).toBe(1);
    expect(page.value.next).toBe(`${T + 2}.${id(2)}`);
  });

  it('refuses a cursor it did not make', async () => {
    const { reader: node } = reader([]);
    for (const cursor of [`.${id(1)}`, `${T}`, `${T}.${id(1)}.x`, `x.${id(1)}`]) await expect(node.listComments(SITE, '/', { startAfter: cursor })).rejects.toThrow(SocialInputError);
  });
});
