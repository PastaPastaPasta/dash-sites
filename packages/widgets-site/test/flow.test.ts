import { describe, expect, it } from 'vitest';
import { base58 } from '@scure/base';
import { actionText, decodeKey, encodeKey, refusal, type Facts } from '../src/flow.js';

const id = (fill: number): string => base58.encode(new Uint8Array(32).fill(fill));
const me = id(1);
const owner = id(2);
const site = id(3);
const base: Facts = { identityId: me, siteOwnerId: owner, siteId: site, now: 1_000, names: ['Alice'] };

describe('what the write site refuses before paying', () => {
  it('needs a name to comment or vote', () => {
    expect(refusal({ kind: 'comment', site: 'bob', thread: '/', text: 'Hi' }, { ...base, names: [] }, 'bob.dash')).toMatch(/no Dash name/);
    expect(refusal({ kind: 'comment', site: 'bob', thread: '/', text: 'Hi' }, base, 'bob.dash')).toBeUndefined();
  });

  it('lets only the site owner hide, mute and unhide', () => {
    const comment = { authorId: id(9), siteId: site };
    expect(refusal({ kind: 'hide', site: 'bob', comment: id(5) }, { ...base, comment }, 'bob.dash')).toMatch(/Only the owner of bob.dash/);
    expect(refusal({ kind: 'mute', site: 'bob', author: id(9) }, base, 'bob.dash')).toMatch(/Only the owner/);
    expect(refusal({ kind: 'unhide', site: 'bob', hide: id(6) }, base, 'bob.dash')).toMatch(/Only the owner/);
    expect(refusal({ kind: 'hide', site: 'bob', comment: id(5) }, { ...base, identityId: owner, comment }, 'bob.dash')).toBeUndefined();
    expect(refusal({ kind: 'mute', site: 'bob', author: owner }, { ...base, identityId: owner }, 'bob.dash')).toMatch(/cannot mute yourself/);
  });

  it('lets only an author delete, and only a comment of that site', () => {
    expect(refusal({ kind: 'delete', site: 'bob', comment: id(5) }, { ...base, comment: { authorId: id(9), siteId: site } }, 'bob.dash')).toMatch(/someone else/);
    expect(refusal({ kind: 'delete', site: 'bob', comment: id(5) }, { ...base, comment: { authorId: me, siteId: id(7) } }, 'bob.dash')).toMatch(/not on bob.dash/);
    expect(refusal({ kind: 'delete', site: 'bob', comment: id(5) }, base, 'bob.dash')).toMatch(/not on Dash Platform/);
    expect(refusal({ kind: 'delete', site: 'bob', comment: id(5) }, { ...base, comment: { authorId: me, siteId: site } }, 'bob.dash')).toBeUndefined();
  });

  it('refuses a reply to a comment that is gone or elsewhere', () => {
    const reply = { kind: 'comment' as const, site: 'bob', thread: '/', text: 'Yes', replyTo: id(5) };
    expect(refusal(reply, base, 'bob.dash')).toMatch(/answering is not on Dash Platform/);
    expect(refusal(reply, { ...base, comment: { authorId: id(9), siteId: id(7) } }, 'bob.dash')).toMatch(/not on bob.dash/);
  });

  it('refuses a vote in a poll that is missing, closed or already answered', () => {
    const vote = { kind: 'vote' as const, site: 'bob', slug: 'p-1', choice: 1 };
    expect(refusal(vote, base, 'bob.dash')).toMatch(/not on Dash Platform/);
    expect(refusal(vote, { ...base, poll: { options: ['a', 'b'], closesAt: 1_000 } }, 'bob.dash')).toMatch(/closed/);
    expect(refusal(vote, { ...base, poll: { options: ['a'] } }, 'bob.dash')).toMatch(/not one this poll has/);
    expect(refusal(vote, { ...base, poll: { options: ['a', 'b'] }, voted: true }, 'bob.dash')).toMatch(/already voted/);
    expect(refusal(vote, { ...base, poll: { options: ['a', 'b'], closesAt: 1_001 } }, 'bob.dash')).toBeUndefined();
  });
});

describe('the kept key', () => {
  it('round-trips, and anything else reads as none', () => {
    const key = { network: 'testnet' as const, identityId: me, privateKey: new Uint8Array(32).fill(4), keyId: 7, expiresAt: 123, name: 'Alice' };
    expect(decodeKey(encodeKey(key), 'testnet')).toEqual(key);
    expect(decodeKey(encodeKey(key), 'mainnet')).toBeUndefined();
    expect(decodeKey('{', 'testnet')).toBeUndefined();
    expect(decodeKey(null, 'testnet')).toBeUndefined();
    expect(decodeKey(JSON.stringify({ network: 'testnet', identityId: me, key: 'zz', keyId: 1, expiresAt: 1 }), 'testnet')).toBeUndefined();
    expect(decodeKey(encodeKey({ ...key, name: '<b>' }), 'testnet')?.name).toBeUndefined();
  });
});

describe('what each action is called', () => {
  it('names the button after the write and says the cost', () => {
    expect(actionText({ kind: 'vote', site: 'bob', slug: 'p-1', choice: 0 })).toMatchObject({ verb: 'Cast my vote', cost: expect.stringMatching(/cannot be changed/) });
    expect(actionText({ kind: 'comment', site: 'bob', thread: '/', text: 'x', replyTo: id(1) }).verb).toBe('Post reply');
    expect(actionText({ kind: 'signin' }).cost).toMatch(/nothing is written/);
  });
});
