import { describe, expect, it } from 'vitest';
import { base58 } from '@scure/base';
import { actionText, refusal, type Facts, type WriteAction } from '../src/widgets/flow.js';
import { decodeKey, encodeKey, viewerOf } from '../src/widgets/session.js';

const id = (fill: number): string => base58.encode(new Uint8Array(32).fill(fill));
const me = id(1);
const site = id(3);
const base: Facts = { identityId: me, names: ['Alice'], siteId: site, mode: 'open', moderates: false, listed: false, now: 1_000 };
const comment = { authorId: id(9), siteId: site, thread: '/' };

describe('what a page refuses before paying', () => {
  it('needs a name to comment or vote', () => {
    expect(refusal({ kind: 'comment', thread: '/', text: 'Hi' }, { ...base, names: [] }, 'bob.dash')).toMatch(/no Dash name/);
    expect(refusal({ kind: 'comment', thread: '/', text: 'Hi' }, base, 'bob.dash')).toBeUndefined();
  });

  it('takes comments under invited only from those listed', () => {
    const post: WriteAction = { kind: 'comment', thread: '/', text: 'Hi' };
    expect(refusal(post, { ...base, mode: 'invited' }, 'bob.dash')).toMatch(/only from people its owner invited/);
    expect(refusal(post, { ...base, mode: 'invited', listed: true }, 'bob.dash')).toBeUndefined();
    expect(refusal(post, { ...base, mode: 'approve' }, 'bob.dash')).toBeUndefined();
  });

  it('lets only the owner and moderators approve, hide, show, mute and unmute', () => {
    const actions: WriteAction[] = [
      { kind: 'approve', comment: id(5), thread: '/' },
      { kind: 'hide', comment: id(5), thread: '/' },
      { kind: 'show', comment: id(5), thread: '/' },
      { kind: 'mute', author: id(9) },
      { kind: 'unmute', author: id(9) },
    ];
    for (const action of actions) {
      expect(refusal(action, { ...base, comment }, 'bob.dash'), action.kind).toMatch(/Only the owner of bob.dash, or a moderator/);
      expect(refusal(action, { ...base, comment, moderates: true }, 'bob.dash'), action.kind).toBeUndefined();
    }
    expect(refusal({ kind: 'mute', author: me }, { ...base, moderates: true }, 'bob.dash')).toMatch(/cannot mute yourself/);
    expect(refusal({ kind: 'hide', comment: id(5), thread: '/' }, { ...base, moderates: true, comment: { ...comment, authorId: me } }, 'bob.dash')).toMatch(/delete it instead/);
    expect(refusal({ kind: 'approve', comment: id(5), thread: '/' }, { ...base, moderates: true }, 'bob.dash')).toMatch(/not on Dash Platform/);
  });

  it('lets only an author delete, and only a comment of that site', () => {
    const remove: WriteAction = { kind: 'delete', comment: id(5) };
    expect(refusal(remove, { ...base, comment }, 'bob.dash')).toMatch(/someone else/);
    expect(refusal(remove, { ...base, comment: { authorId: me, siteId: id(7), thread: '/' } }, 'bob.dash')).toMatch(/not on bob.dash/);
    expect(refusal(remove, base, 'bob.dash')).toMatch(/not on Dash Platform/);
    expect(refusal(remove, { ...base, comment: { authorId: me, siteId: site, thread: '/' } }, 'bob.dash')).toBeUndefined();
  });

  it('refuses a reply to a comment that is gone or elsewhere', () => {
    const reply: WriteAction = { kind: 'comment', thread: '/', text: 'Yes', replyTo: id(5) };
    expect(refusal(reply, base, 'bob.dash')).toMatch(/answering is not on Dash Platform/);
    expect(refusal(reply, { ...base, comment: { ...comment, siteId: id(7) } }, 'bob.dash')).toMatch(/not on bob.dash/);
    expect(refusal(reply, { ...base, comment: { ...comment, thread: '/other/' } }, 'bob.dash')).toMatch(/another thread/);
    expect(refusal(reply, { ...base, comment: { ...comment, shown: false } }, 'bob.dash')).toMatch(/not shown on bob.dash any more/);
    expect(refusal(reply, { ...base, comment: { ...comment, shown: true } }, 'bob.dash')).toBeUndefined();
  });

  it('refuses a vote in a poll that is missing, closed or already answered', () => {
    const vote: WriteAction = { kind: 'vote', slug: 'p-1', choice: 1 };
    expect(refusal(vote, base, 'bob.dash')).toMatch(/not on Dash Platform/);
    expect(refusal(vote, { ...base, poll: { options: ['a', 'b'], closesAt: 1_000 } }, 'bob.dash')).toMatch(/closed/);
    expect(refusal(vote, { ...base, poll: { options: ['a'] } }, 'bob.dash')).toMatch(/not one this poll has/);
    expect(refusal(vote, { ...base, poll: { options: ['a', 'b'] }, voted: true }, 'bob.dash')).toMatch(/already voted in this poll. One vote per Dash identity, however many names it has/);
    expect(refusal(vote, { ...base, poll: { options: ['a', 'b'], closesAt: 1_001 } }, 'bob.dash')).toBeUndefined();
  });

  it('names every write and what it costs', () => {
    for (const kind of ['comment', 'delete', 'vote', 'approve', 'hide', 'show', 'mute', 'unmute'] as const) {
      const text = actionText({ kind } as WriteAction);
      expect(text.title && text.verb && text.cost, kind).toBeTruthy();
    }
    expect(actionText({ kind: 'delete', comment: id(5) }).cost).toMatch(/Refunds/);
  });
});

describe('the key a site keeps', () => {
  const contract = id(20);
  const key = { network: 'testnet' as const, contractId: contract, identityId: me, privateKey: new Uint8Array(32).fill(4), keyId: 7, expiresAt: 5_000, name: 'Alice' };

  it('round-trips, and anything else reads as none', () => {
    expect(decodeKey(encodeKey(key), 'testnet', contract)).toEqual(key);
    expect(decodeKey(encodeKey(key), 'mainnet', contract)).toBeUndefined();
    expect(decodeKey(encodeKey(key), 'testnet', id(21))).toBeUndefined();
    expect(decodeKey('{', 'testnet', contract)).toBeUndefined();
    expect(decodeKey(null, 'testnet', contract)).toBeUndefined();
    expect(decodeKey(JSON.stringify({ network: 'testnet', contract, identityId: me, key: 'zz', keyId: 1, expiresAt: 1 }), 'testnet', contract)).toBeUndefined();
    expect(decodeKey(encodeKey({ ...key, name: '<b>' }), 'testnet', contract)?.name).toBeUndefined();
  });

  it('tells the drawing script who it belongs to without the key, until it expires', () => {
    const viewer = viewerOf(encodeKey(key), 'testnet', contract, 4_000);
    expect(viewer).toEqual({ name: 'Alice.dash', label: 'Alice', identityId: me, keyId: 7, expiresAt: 5_000 });
    expect(JSON.stringify(viewer)).not.toContain('0404');
    expect(viewerOf(encodeKey(key), 'testnet', contract, 5_000)).toBeUndefined();
    expect(viewerOf(encodeKey({ ...key, name: undefined }), 'testnet', contract, 0)?.name).toBe(me);
  });
});
