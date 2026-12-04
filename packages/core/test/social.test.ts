import { readFileSync } from 'node:fs';
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import {
  canComment,
  canModerate,
  commentProperties,
  commentsFor,
  countedDecisions,
  decisionProperties,
  decodeComment,
  decodeDecision,
  decodeMember,
  decodePoll,
  decodeSettings,
  decodeVote,
  isListed,
  judge,
  memberProperties,
  moderationEffect,
  moderationOf,
  NewerSocialFormatError,
  pollProperties,
  settingsProperties,
  SOCIAL_FORMATS,
  SOCIAL_LIMITS,
  SocialInputError,
  SocialReader,
  tallyFrom,
  usefulActions,
  voteProperties,
  type Comment,
  type CommentMode,
  type Decision,
  type Member,
  type ModerationAction,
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

  it('writes a site\'s settings, its members and decisions in the numbers the contract stores', () => {
    expect(settingsProperties(SITE, 'open')).toEqual({ site: base58.decode(SITE), mode: 0, v: SOCIAL_FORMATS.settings });
    expect(settingsProperties(SITE, 'approve').mode).toBe(1);
    expect(settingsProperties(SITE, 'invited').mode).toBe(2);
    expect(() => settingsProperties(SITE, 'closed' as CommentMode)).toThrow(SocialInputError);
    expect(memberProperties(SITE, AUTHOR, 'moderator')).toEqual({ site: base58.decode(SITE), identity: base58.decode(AUTHOR), role: 1, v: SOCIAL_FORMATS.member });
    expect(memberProperties(SITE, AUTHOR, 'commenter').role).toBe(2);
    expect(() => memberProperties(SITE, 'nobody', 'commenter')).toThrow(SocialInputError);
    expect(decisionProperties(SITE, { commentId: id(4) }, 'hide')).toEqual({ site: base58.decode(SITE), comment: base58.decode(id(4)), state: 1, v: SOCIAL_FORMATS.decision });
    expect(decisionProperties(SITE, { authorId: AUTHOR }, 'show')).toEqual({ site: base58.decode(SITE), author: base58.decode(AUTHOR), state: 2, v: SOCIAL_FORMATS.decision });
    expect(() => decisionProperties(SITE, { commentId: 'nothing' }, 'hide')).toThrow(SocialInputError);
    expect(() => decisionProperties(SITE, { commentId: id(4), authorId: AUTHOR }, 'hide')).toThrow(SocialInputError);
    expect(decisionProperties(SITE, { commentId: id(4) }, 'hide', id(6))).toEqual({ site: base58.decode(SITE), comment: base58.decode(id(4)), state: 1, v: SOCIAL_FORMATS.decision, member: base58.decode(id(6)) });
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
  it('refuses a newer poll or settings as a whole, reads roles and states that Platform acts on in every version, and reads a document without a version as version 1', () => {
    const comment = { site: base58.decode(SITE), thread: '/', normalizedLabel: 'b0b', label: 'Bob', text: 'x' };
    expect(decodeComment(stored(comment)).text).toBe('x');
    expect(() => decodeComment(stored({ ...comment, v: SOCIAL_FORMATS.comment + 1 }))).toThrow(NewerSocialFormatError);
    expect(() => decodePoll(stored({ site: base58.decode(SITE), slug: 's', question: 'q', options: ['a', 'b'], v: 2n }))).toThrow(NewerSocialFormatError);
    expect(() => decodeVote(stored({ poll: base58.decode(id(5)), choice: 0, normalizedLabel: 'b0b', label: 'Bob', v: 2 }))).toThrow(/vote format 2 is newer/);
    expect(decodeSettings(stored({ site: base58.decode(SITE), mode: 1, v: 1 }, { revision: 3 }))).toMatchObject({ mode: 'approve', revision: 3, ownerId: AUTHOR });
    expect(() => decodeSettings(stored({ site: base58.decode(SITE), mode: 1, v: 2 }))).toThrow(NewerSocialFormatError);
    expect(() => decodeSettings(stored({ site: base58.decode(SITE), mode: 3, v: 1 }))).toThrow(NewerSocialFormatError);
    expect(decodeMember(stored({ site: base58.decode(SITE), identity: base58.decode(id(3)), role: 2, v: 1 }))).toMatchObject({ identityId: id(3), role: 'commenter' });
    expect(decodeMember(stored({ site: base58.decode(SITE), identity: base58.decode(id(3)), role: 3, v: 1 }))).not.toHaveProperty('role');
    expect(decodeMember(stored({ site: base58.decode(SITE), identity: base58.decode(id(3)), role: 1, v: 2 }))).toMatchObject({ role: 'moderator' });
    expect(decodeMember(stored({ site: base58.decode(SITE), identity: base58.decode(id(3)), role: 3, v: 2 }))).toMatchObject({ identityId: id(3) });
    expect(decodeDecision(stored({ site: base58.decode(SITE), comment: base58.decode(id(4)), state: 1, v: 1 }))).toEqual(expect.objectContaining({ commentId: id(4), state: 'hide', writerId: AUTHOR }));
    expect(decodeDecision(stored({ site: base58.decode(SITE), comment: base58.decode(id(4)), state: 1, v: 1 }))).not.toHaveProperty('thread');
    expect(decodeDecision(stored({ site: base58.decode(SITE), author: base58.decode(id(4)), state: 9, v: 1 }))).toMatchObject({ authorId: id(4) });
    expect(decodeDecision(stored({ site: base58.decode(SITE), author: base58.decode(id(4)), state: 9, v: 1 }))).not.toHaveProperty('state');
    expect(decodeDecision(stored({ site: base58.decode(SITE), comment: base58.decode(id(4)), state: 2, v: 1, member: base58.decode(id(5)) }))).toMatchObject({ memberId: id(5), state: 'show' });
    expect(decodeDecision(stored({ site: base58.decode(SITE), author: base58.decode(id(4)), state: 1, v: 7 }))).toMatchObject({ authorId: id(4), state: 'hide' });
  });

  it('reads the version 1 documents written to the read-only testnet contract, and counts a moderator\'s decision only under the member record it names', () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/formats/social-docs-v1.json', import.meta.url), 'utf8')) as {
      identifierProperties: string[];
      documents: Array<StoredDocument & { type: 'comment' | 'settings' | 'member' | 'decision' | 'poll' | 'vote' }>;
    };
    const asStored = (document: StoredDocument): StoredDocument => ({
      ...document,
      properties: Object.fromEntries(Object.entries(document.properties).map(([key, value]) => [key, fixture.identifierProperties.includes(key) ? base58.decode(value as string) : value])),
    });
    const decoders = { comment: decodeComment, settings: decodeSettings, member: decodeMember, decision: decodeDecision, poll: decodePoll, vote: decodeVote };
    const decoded = fixture.documents.map((document) => ({ type: document.type, value: decoders[document.type](asStored(document)) as unknown as Record<string, unknown> }));
    expect(new Set(decoded.map((entry) => entry.type))).toEqual(new Set(Object.keys(decoders)));
    for (const { type, value } of decoded) {
      const source = fixture.documents.find((document) => document.id === value.id)!;
      if (type === 'comment') expect(value).toMatchObject({ siteId: source.properties.site, thread: source.properties.thread, text: source.properties.text, name: { label: source.properties.label } });
      if (type === 'settings') expect(['open', 'approve', 'invited']).toContain(value.mode);
      if (type === 'member') expect(value).toMatchObject({ identityId: source.properties.identity, role: ['moderator', 'commenter'][(source.properties.role as number) - 1] });
      if (type === 'decision') expect(value).toMatchObject({ writerId: source.ownerId, commentId: source.properties.comment, state: ['hide', 'show'][(source.properties.state as number) - 1] });
      if (type === 'decision') expect(source.properties).not.toHaveProperty('thread');
      if (type === 'decision') expect(value).toMatchObject({ memberId: source.properties.member });
      if (type === 'member') expect(source).not.toHaveProperty('updatedAt');
      if (type === 'poll') expect(value).toMatchObject({ slug: source.properties.slug, options: source.properties.options });
      if (type === 'vote') expect(value).toMatchObject({ pollId: source.properties.poll, choice: source.properties.choice });
    }
    // The decision was made under an earlier appointment of its writer than the member record here.
    const member = decoded.find((entry) => entry.type === 'member')!.value as unknown as Member;
    const decision = decoded.find((entry) => entry.type === 'decision')!.value as unknown as Decision;
    expect(decision.writerId).toBe(member.identityId);
    expect(decision.memberId).not.toBe(member.id);
    const site = { id: member.siteId, ownerId: member.ownerId };
    expect(countedDecisions(moderationOf(site, undefined, [member]), [decision])).toEqual([]);
    expect(countedDecisions(moderationOf(site, undefined, [{ ...member, id: decision.memberId as string }]), [decision])).toEqual([decision]);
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

describe('reading tallies and decisions on Platform', () => {
  const metadata = { toJSON: () => ({ height: 9, timeMs: 1, coreChainLockedHeight: 1, protocolVersion: 15 }) };
  const config: SocialConfig = { network: 'testnet', contractId: id(30), sitesContractId: id(31) };

  it('counts only the vote versions this code reads, each through the tally index by version', async () => {
    const asked: unknown[] = [];
    const sdk = {
      documents: {
        countWithProof: async (query: { where: unknown }) => {
          asked.push(query.where);
          return { data: new Map([['01', 2n]]), metadata };
        },
      },
    };
    const tally = await new SocialReader(sdk as never, config).tally({ id: id(5), siteId: SITE, ownerId: AUTHOR, slug: 's', question: 'q', options: ['a', 'b', 'c'], createdAt: 0 });
    expect(asked).toEqual(
      Array.from({ length: SOCIAL_FORMATS.vote }, (_, index) => [
        ['poll', '==', id(5)],
        ['v', '==', index + 1],
        ['choice', 'in', [0, 1, 2]],
      ]),
    );
    expect(tally.value.counts).toEqual([0, 2 * SOCIAL_FORMATS.vote, 0]);
  });

  it('reads the decisions on the comments and authors asked about, by target, 25 to a query, whoever wrote them', async () => {
    const asked: unknown[] = [];
    const sdk = {
      documents: {
        queryWithProof: async (query: { where: unknown }) => {
          asked.push(query.where);
          return { data: new Map(), metadata };
        },
      },
    };
    const comments = Array.from({ length: 30 }, (_, index) => id(100 + index));
    await new SocialReader(sdk as never, config).decisions(SITE, { comments, authors: [AUTHOR, AUTHOR, id(3)] });
    expect(asked).toEqual([
      [
        ['site', '==', SITE],
        ['comment', 'in', comments.slice(0, 25)],
      ],
      [
        ['site', '==', SITE],
        ['comment', 'in', comments.slice(25)],
      ],
      [
        ['site', '==', SITE],
        ['author', 'in', [AUTHOR, id(3)]],
      ],
    ]);
    expect((await new SocialReader(sdk as never, config).decisions(SITE, {})).value).toEqual([]);
  });
});

describe('moderation', () => {
  const OWNER = id(40);
  const MOD = id(41);
  const MOD2 = id(42);
  const FRIEND = id(43);
  const STRANGER = id(44);
  const site = { id: SITE, ownerId: OWNER };
  const RECORD: Record<string, string> = { [MOD]: id(50), [MOD2]: id(52), [FRIEND]: id(53) };
  const member = (identityId: string, role: Member['role'], extra: Partial<Member> = {}): Member => ({ id: RECORD[identityId] ?? id(54), siteId: SITE, ownerId: OWNER, identityId, ...(role ? { role } : {}), ...extra });
  const members = [member(MOD, 'moderator'), member(MOD2, 'moderator'), member(FRIEND, 'commenter')];
  const settings = (mode: CommentMode, ownerId = OWNER) => ({ id: id(51), siteId: SITE, ownerId, mode, revision: 1, updatedAt: 0 });
  const comment = (n: number, authorId: string): Comment => ({ id: id(n), siteId: SITE, thread: '/', authorId, name: { label: 'x', normalizedLabel: 'x' }, text: `c${n}`, createdAt: n });
  let next = 60;
  const decision = (writerId: string, state: Decision['state'], target: { commentId: string } | { authorId: string }, memberId: string | undefined = RECORD[writerId]): Decision => ({
    id: id(next++),
    siteId: SITE,
    writerId,
    ...(state ? { state } : {}),
    revision: 1,
    updatedAt: 0,
    ...target,
    ...(memberId ? { memberId } : {}),
  });
  const status = (mode: CommentMode, c: Comment, decisions: Decision[], list = members) => judge(moderationOf(site, settings(mode), list), c, decisions).status;

  it('reads a site without settings as open, and only the settings and members its owner wrote', () => {
    expect(moderationOf(site, undefined, []).mode).toBe('open');
    expect(moderationOf(site, settings('invited', STRANGER), []).mode).toBe('open');
    const read = moderationOf(site, settings('approve'), [...members, member(STRANGER, 'moderator', { ownerId: STRANGER }), member(STRANGER, 'moderator', { siteId: id(7) })]);
    expect(read.mode).toBe('approve');
    expect([...read.moderators]).toEqual([MOD, MOD2]);
    expect([...read.commenters]).toEqual([FRIEND]);
    expect(canModerate(read, OWNER) && canModerate(read, MOD) && !canModerate(read, FRIEND) && !canModerate(read, STRANGER) && !canModerate(read, undefined)).toBe(true);
  });

  it('takes comments under invited only from the owner and those listed', () => {
    const invited = moderationOf(site, settings('invited'), members);
    expect([OWNER, MOD, FRIEND].every((who) => canComment(invited, who))).toBe(true);
    expect(canComment(invited, STRANGER) || canComment(invited, undefined)).toBe(false);
    expect(canComment(moderationOf(site, settings('approve'), members), STRANGER)).toBe(true);
  });

  it('shows every comment under open until the owner or a moderator hides it or mutes its author', () => {
    const c = comment(10, STRANGER);
    expect(status('open', c, [])).toBe('shown');
    expect(status('open', c, [decision(MOD, 'hide', { commentId: c.id })])).toBe('hidden');
    expect(status('open', c, [decision(OWNER, 'hide', { authorId: STRANGER })])).toBe('hidden');
    expect(status('open', c, [decision(MOD2, 'hide', { authorId: STRANGER })])).toBe('hidden');
  });

  it('holds a comment under approve and invited until approved, unless its author is listed', () => {
    for (const mode of ['approve', 'invited'] as const) {
      const c = comment(11, STRANGER);
      expect(status(mode, c, [])).toBe('waiting');
      expect(status(mode, c, [decision(MOD, 'show', { commentId: c.id })])).toBe('shown');
      expect(status(mode, c, [decision(OWNER, 'show', { commentId: c.id })])).toBe('shown');
      for (const who of [OWNER, MOD, FRIEND]) expect(status(mode, comment(12, who), [])).toBe('shown');
    }
  });

  it('counts no decision of a stranger, a commenter, a former moderator or another site', () => {
    const c = comment(13, id(45));
    for (const writer of [STRANGER, FRIEND]) expect(status('open', c, [decision(writer, 'hide', { commentId: c.id })])).toBe('shown');
    expect(status('approve', c, [decision(STRANGER, 'show', { commentId: c.id })])).toBe('waiting');
    const byMod = [decision(MOD, 'hide', { commentId: c.id })];
    expect(status('open', c, byMod)).toBe('hidden');
    expect(status('open', c, byMod, [member(MOD2, 'moderator')])).toBe('shown');
    expect(status('open', c, byMod, [member(MOD, 'commenter')])).toBe('shown');
    expect(status('open', c, [{ ...byMod[0]!, siteId: id(7) }])).toBe('shown');
  });

  it('counts a moderator\'s decisions only when they name their current member record, and the owner\'s always', () => {
    const c = comment(15, STRANGER);
    const again = [member(MOD, 'moderator', { id: id(55) })];
    expect(status('open', c, [decision(MOD, 'hide', { commentId: c.id })], again)).toBe('shown');
    expect(status('open', c, [decision(MOD, 'hide', { authorId: STRANGER })], again)).toBe('shown');
    expect(status('approve', c, [decision(MOD, 'show', { commentId: c.id })], again)).toBe('waiting');
    expect(status('open', c, [decision(MOD, 'hide', { commentId: c.id }, id(55))], again)).toBe('hidden');
    expect(status('open', c, [decision(MOD, 'hide', { commentId: c.id }, null as never)])).toBe('shown');
    expect(status('open', c, [decision(MOD2, 'hide', { commentId: c.id }, RECORD[MOD])])).toBe('shown');
    expect(status('open', c, [decision(OWNER, 'hide', { commentId: c.id })], again)).toBe('hidden');
    expect(moderationOf(site, settings('open'), again).appointments.get(MOD)).toBe(id(55));
  });

  it('gives a role or a state it does not know no effect', () => {
    const c = comment(16, STRANGER);
    const listed = [member(MOD, undefined), member(MOD2, 'moderator')];
    const read = moderationOf(site, settings('invited'), listed);
    expect(canModerate(read, MOD) || isListed(read, MOD) || canComment(read, MOD)).toBe(false);
    expect(status('open', c, [decision(MOD2, undefined, { commentId: c.id })], listed)).toBe('shown');
  });

  describe('what a moderation action would do', () => {
    const read = (mode: CommentMode = 'open') => moderationOf(site, settings(mode), members);
    const effect = (writer: string, action: ModerationAction, decisions: Decision[], c = comment(30, STRANGER), mode: CommentMode = 'open') => moderationEffect(read(mode), c, decisions, writer, action);
    const c = comment(30, STRANGER);

    it('offers a moderator no "show again" on a comment the owner hid, and says the owner\'s decision comes first', () => {
      const hidden = [decision(OWNER, 'hide', { commentId: c.id })];
      expect(effect(MOD, 'show', hidden)).toMatchObject({ useful: false, outranked: 'owner' });
      expect(effect(OWNER, 'show', hidden)).toMatchObject({ useful: true, write: { target: { commentId: c.id } } });
      expect(usefulActions(read(), c, hidden, MOD)).toEqual(['mute']);
      expect(usefulActions(read(), c, hidden, OWNER)).toEqual(['show', 'mute']);
    });

    it('lets no moderator overrule another moderator\'s hide or mute, which only the owner can', () => {
      expect(effect(MOD2, 'show', [decision(MOD, 'hide', { commentId: c.id })])).toMatchObject({ useful: false, outranked: 'moderator' });
      expect(effect(MOD2, 'unmute', [decision(MOD, 'hide', { authorId: STRANGER })])).toMatchObject({ useful: false, outranked: 'moderator' });
      expect(effect(OWNER, 'unmute', [decision(MOD, 'hide', { authorId: STRANGER })])).toMatchObject({ useful: true, write: { target: { authorId: STRANGER }, state: 'show' } });
      expect(effect(MOD, 'unmute', [decision(OWNER, 'hide', { authorId: STRANGER })])).toMatchObject({ useful: false, outranked: 'owner' });
    });

    it('takes back the writer\'s own hide or mute when that is enough, and decides otherwise', () => {
      const mine = [decision(MOD, 'hide', { commentId: c.id })];
      expect(effect(MOD, 'show', mine).write).toEqual({ target: { commentId: c.id } });
      expect(effect(MOD, 'show', mine, c, 'approve').write).toEqual({ target: { commentId: c.id }, state: 'show' });
      expect(effect(MOD, 'unmute', [decision(MOD, 'hide', { authorId: STRANGER })]).write).toEqual({ target: { authorId: STRANGER } });
    });

    it('offers no hide of a comment the owner showed, a mute the owner overruled, or what is done already', () => {
      expect(effect(MOD, 'hide', [decision(OWNER, 'show', { commentId: c.id })])).toMatchObject({ useful: false, outranked: 'owner' });
      expect(effect(MOD, 'mute', [decision(OWNER, 'show', { authorId: STRANGER })])).toMatchObject({ useful: false, outranked: 'owner' });
      expect(effect(MOD, 'hide', [decision(MOD2, 'hide', { commentId: c.id })])).toEqual(expect.objectContaining({ useful: false }));
      expect(effect(MOD, 'hide', [decision(MOD2, 'hide', { commentId: c.id })])).not.toHaveProperty('outranked');
      expect(effect(MOD, 'approve', [], c, 'open').useful).toBe(false);
      expect(usefulActions(read('approve'), c, [], MOD)).toEqual(['approve', 'hide', 'mute']);
      expect(usefulActions(read('approve'), comment(31, MOD), [], MOD)).toEqual([]);
      expect(usefulActions(read('approve'), c, [], FRIEND)).toEqual([]);
    });
  });

  it('lets the owner decide over the moderators, a comment over its author, and a moderator\'s hide over another\'s approval', () => {
    const c = comment(14, STRANGER);
    expect(status('open', c, [decision(MOD, 'hide', { commentId: c.id }), decision(OWNER, 'show', { commentId: c.id })])).toBe('shown');
    expect(status('open', c, [decision(MOD, 'hide', { authorId: STRANGER }), decision(OWNER, 'show', { authorId: STRANGER })])).toBe('shown');
    expect(status('open', c, [decision(OWNER, 'hide', { authorId: STRANGER }), decision(OWNER, 'show', { commentId: c.id })])).toBe('shown');
    expect(status('approve', c, [decision(MOD, 'show', { commentId: c.id }), decision(MOD2, 'hide', { commentId: c.id })])).toBe('hidden');
    expect(status('approve', c, [decision(MOD, 'show', { commentId: c.id }), decision(OWNER, 'hide', { commentId: c.id })])).toBe('hidden');
    expect(status('approve', c, [decision(OWNER, 'show', { authorId: STRANGER })])).toBe('waiting');
    const by = judge(moderationOf(site, settings('open'), members), c, [decision(MOD, 'hide', { commentId: c.id })]).by;
    expect(by?.writerId).toBe(MOD);
  });

  it('shows each viewer what they may see: everyone what is shown, its author their own, moderators everything', () => {
    const shown = comment(20, STRANGER);
    const waiting = comment(21, id(46));
    const hidden = comment(22, id(47));
    const elsewhere = { ...comment(23, STRANGER), siteId: id(7) };
    const moderation = moderationOf(site, settings('approve'), members);
    const decisions = [decision(MOD, 'show', { commentId: shown.id }), decision(MOD, 'hide', { commentId: hidden.id })];
    const seen = (viewer?: string) => commentsFor(moderation, [shown, waiting, hidden, elsewhere], decisions, viewer).map((j) => `${j.comment.text}:${j.status}`);
    expect(seen(undefined)).toEqual(['c20:shown']);
    expect(seen(STRANGER)).toEqual(['c20:shown']);
    expect(seen(id(46))).toEqual(['c20:shown', 'c21:waiting']);
    expect(seen(id(47))).toEqual(['c20:shown', 'c22:hidden']);
    expect(seen(MOD)).toEqual(['c20:shown', 'c21:waiting', 'c22:hidden']);
    expect(seen(OWNER)).toEqual(seen(MOD));
    expect(seen(FRIEND)).toEqual(['c20:shown']);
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
