import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { buildSite } from '@dash-sites/core';
import { pollSlug, WIDGET_PATHS, WIDGET_SDK } from '@dash-sites/core/widgets';
import { toHtml } from '../src/page/markup.js';
import { loadPageDraft, savePageDraft } from '../src/page/draft.js';
import { newBlock, newPage, newPost, readPageModel, serializePageModel, tidyPageModel, type Block, type PageModel } from '../src/page/model.js';
import { renderPreview, renderSite } from '../src/page/render.js';
import { adopt, decodePublished, encodePublished, forgetPublished, keepPublishedIn, publishedIsNewer, savePublished, ModerationConflict, moderationChanges, moderationOfModel, newPolls, noteUnlisted, onPublishedChange, pairedPublished, planModeration, unlistedOn, pollOfBlock, pollsCredits, PUBLISHED_KEY, publishedFor, setPublished, sitePolls, type LiveModeration, type MemberRecord, type Published } from '../src/page/social.js';
import { TEMPLATES } from '../src/page/templates.js';
import { closing, commentsParts, dialogParts, loginParts, pollParts, threadOrder, when, type CommentItem, type CommentsState } from '../src/widgets/views.js';

const site = (blocks: Block[], posts: PageModel['posts'] = []): PageModel => tidyPageModel({ theme: 'auto', pages: [newPage('/', '', blocks)], posts });
const scripts = { social: 'export{}', read: 'export{}', write: 'export{}' };
const text = (files: ReturnType<typeof renderSite>, path: string): string => new TextDecoder().decode(files.find((file) => file.path === path)?.bytes);
const poll = newBlock('poll', { question: 'Tea or coffee?', options: [{ label: 'Tea' }, { label: 'Coffee' }, { label: '' }] });

describe('comment, poll and sign-in blocks', () => {
  it('publish their tags, the scripts and the SDK by hash on a network that has them', () => {
    const files = renderSite(site([newBlock('comments', { title: 'Comments' }), poll, newBlock('signin', { label: 'Sign in with Dash' })]), 'alice.dash', [], { network: 'testnet', widgetScript: 'x', socialScripts: scripts });
    const page = text(files, '/index.html');
    expect(page).toContain('<dash-comments class="b dw" v="1" net="testnet" order="newest" size="10">');
    expect(page).toContain(`<dash-poll class="b dw dw-poll" v="1" net="testnet" slug="${pollSlug('Tea or coffee?', ['Tea', 'Coffee'])}">`);
    expect(page).toContain('<dash-login class="b dw-login" v="1" net="testnet">');
    expect(page).toContain('<script src="/dash-widgets.js" defer></script>');
    expect(page).toMatch(/<textarea[^>]* disabled=""/);
    expect(page).toContain('Reading comments from Dash Platform');
    const paths = files.map((file) => file.path);
    expect(paths).toEqual(expect.arrayContaining(['/dash-widgets.js', WIDGET_PATHS.social, WIDGET_PATHS.read, WIDGET_PATHS.write, WIDGET_PATHS.sdk]));
    const sdk = files.find((file) => file.path === WIDGET_PATHS.sdk);
    expect(sdk?.npm).toEqual(WIDGET_SDK);
    const bundle = buildSite(files);
    expect(bundle.manifest.v).toBe(2);
    expect(bundle.manifest.files[WIDGET_PATHS.sdk]?.ext?.npm).toBe('@dashevo/evo-sdk');
    expect(bundle.stats.storedBytes).toBeLessThan(20_000);
  });

  it('take the thread name the author set', () => {
    const page = text(renderSite(site([newBlock('comments', { title: '', order: 'oldest', count: '5', thread: 'guestbook' })]), 'a.dash', [], { network: 'testnet', widgetScript: 'x', socialScripts: scripts }), '/index.html');
    expect(page).toContain('<dash-comments class="b dw" v="1" net="testnet" order="oldest" size="5" thread="guestbook">');
  });

  it('leave nothing on a page of a network without them, and the site still publishes', () => {
    const model = site([newBlock('heading', { text: 'Hi' }), newBlock('comments', { title: 'Comments' }), poll, newBlock('signin')]);
    const files = renderSite(model, 'alice.dash', [], { network: 'mainnet', widgetScript: 'x', socialScripts: scripts });
    const page = text(files, '/index.html');
    expect(page).not.toMatch(/dash-comments|dash-poll|dash-login|<script/);
    expect(files.map((file) => file.path)).not.toEqual(expect.arrayContaining([WIDGET_PATHS.sdk]));
    expect(files.map((file) => file.path)).not.toContain('/dash-widgets.js');
    expect(readPageModel(JSON.parse(text(files, '/dash-site.json')))).toEqual(model);
    expect(() => buildSite(files)).not.toThrow();
    expect(renderPreview(model, 'alice.dash', () => undefined, '/', 'mainnet')).toContain('Comments need Dash Platform');
  });

  it('keep a page with only live network numbers as small as before', () => {
    const files = renderSite(site([newBlock('chain', { title: 'Now' })]), 'alice.dash', [], { network: 'testnet', widgetScript: 'x', socialScripts: scripts });
    expect(files.map((file) => file.path).sort()).toEqual(['/404.html', '/dash-site.json', '/dash-widgets.js', '/index.html']);
  });

  it('look as they will in the editor and the preview, with invented comments and votes', () => {
    const html = renderPreview(site([newBlock('comments', { title: 'Comments' }), poll]), 'alice.dash', () => undefined, '/', 'testnet');
    expect(html).toContain('Mirela.dash');
    expect(html).toContain('kofi-builds.dash');
    expect(html).toMatch(/--w:\d+%/);
    expect(html).not.toContain('disabled=""><');
  });
});

describe('polls in the builder', () => {
  it('take their slug from the question, the options and the last day', () => {
    expect(pollOfBlock(poll.props as never)).toEqual({ slug: pollSlug('Tea or coffee?', ['Tea', 'Coffee']), question: 'Tea or coffee?', options: ['Tea', 'Coffee'] });
    const closes = newBlock('poll', { question: 'Q', options: [{ label: 'A' }, { label: 'B' }], closes: '2026-12-31' });
    expect(pollOfBlock(closes.props as never)?.closesAt).toBe(Date.UTC(2027, 0, 1));
    expect(pollOfBlock(newBlock('poll', { question: 'Q', options: [{ label: 'A' }] }).props as never)).toBeUndefined();
    expect(pollOfBlock({ ...(closes.props as object), closes: '2026-02-30' } as never)).toBeUndefined();
    expect(pollOfBlock(newBlock('poll', { question: 'Q', options: [{ label: 'A' }, { label: 'A' }] }).props as never)).toBeUndefined();
    expect(pollOfBlock(newBlock('poll', { question: ' ', options: [{ label: 'A' }, { label: 'B' }] }).props as never)).toBeUndefined();
  });

  it('open at publish only where the site does not have them yet', () => {
    const model = site([poll, poll, newBlock('poll', { question: 'Again?', options: [{ label: 'Yes' }, { label: 'No' }] })], [newPost('p', 'P', [poll])]);
    expect(sitePolls(model)).toHaveLength(2);
    const known: Published = { label: 'alice', siteId: 'site', polls: new Set([pollSlug('Tea or coffee?', ['Tea', 'Coffee'])]), mode: 'open', members: new Map(), names: new Map() };
    expect(newPolls(model, known).map((spec) => spec.question)).toEqual(['Again?']);
    expect(newPolls(model, undefined).map((spec) => spec.question)).toEqual(['Tea or coffee?', 'Again?']);
  });

  it('estimate a poll at no less than its measured cost', () => {
    expect(pollsCredits([{ slug: 'p-1', question: 'Does the rehearsal pass?', options: ['yes', 'no'] }])).toBeGreaterThanOrEqual(31_000_000n);
  });
});

describe('who may comment, at publish', () => {
  type Role = 'moderator' | 'commenter';
  const base = (more: Partial<Published> = {}): Published => ({ label: 'alice', siteId: 'site', polls: new Set(), mode: 'approve', members: new Map(), names: new Map(), ...more });
  const records = (members: Array<[string, Role | undefined]>): Map<string, MemberRecord> => new Map(members.map(([identity, role]) => [identity, { id: `${identity}-record`, ...(role ? { role } : {}) }]));
  const live = (published: Published): LiveModeration => ({ mode: published.mode, records: records([...published.members]) });
  const spec = (members: Array<[string, Role]>, mode: Published['mode'] = 'approve') => ({ mode, members: members.map(([name, role]) => ({ name, role })) });
  const resolved = (members: Array<[string, Role, string]>) => members.map(([name, role, identityId]) => ({ name, role, identityId }));
  const writes = (plan: ReturnType<typeof planModeration>) => [...(plan.mode ? [`mode:${plan.mode}`] : []), ...plan.put.map((member) => `put ${member.identityId}:${member.role}`), ...plan.remove.map((entry) => `remove ${entry.identityId}`)];

  it('lists one identity once, as moderator when either of its names says so', () => {
    const plan = planModeration('alice', 'site', spec([]), resolved([['Bob', 'commenter', 'B'], ['bobby', 'moderator', 'B'], ['Carol', 'commenter', 'C']]), base(), live(base()));
    expect(writes(plan)).toEqual(['put B:moderator', 'put C:commenter']);
    expect([...plan.after.members]).toEqual([
      ['B', 'moderator'],
      ['C', 'commenter'],
    ]);
  });

  it('refuses to list a name that changed hands since the site was opened, and an edit of a record changed elsewhere', () => {
    const opened = base({ members: new Map([['B', 'moderator']]), names: new Map([['b0b', 'B']]) });
    expect(() => planModeration('alice', 'site', spec([['Bob', 'moderator']]), resolved([['Bob', 'moderator', 'MALLORY']]), opened, live(opened))).toThrow(ModerationConflict);
    const madeCommenter = { mode: 'approve' as const, records: records([['B', 'commenter']]) };
    expect(() => planModeration('alice', 'site', spec([]), resolved([]), opened, madeCommenter)).toThrow(/changed on Dash Platform/);
    expect(() => planModeration('alice', 'site', spec([['Bob', 'commenter']]), resolved([['Bob', 'commenter', 'B']]), opened, { mode: 'approve', records: records([['B', 'moderator']]) })).not.toThrow();
    expect(() => planModeration('alice', 'site', spec([['Bob', 'moderator']], 'invited'), resolved([['Bob', 'moderator', 'B']]), opened, { ...live(opened), mode: 'open' })).toThrow(/changed on Dash Platform/);
  });

  it('applies an edit next to a change made elsewhere to something else, and keeps that change', () => {
    const opened = base({ members: new Map([['A', 'moderator']]), names: new Map([['a11ce', 'A']]) });
    const plan = planModeration('alice', 'site', spec([['Alice', 'moderator'], ['Carol', 'commenter']]), resolved([['Alice', 'moderator', 'A'], ['Carol', 'commenter', 'C']]), opened, { mode: 'approve', records: records([['D', 'moderator']]) });
    expect(writes(plan)).toEqual(['put C:commenter']);
    expect([...plan.after.members].sort()).toEqual([
      ['C', 'commenter'],
      ['D', 'moderator'],
    ]);
    expect(plan.foreign).toBe(true);
  });

  it('accepts what a publish that stopped half way already wrote, and writes only the rest on the next try', () => {
    const opened = base({ mode: 'open' });
    const asked = spec([['Bob', 'commenter'], ['Carol', 'commenter']], 'invited');
    const names = resolved([['Bob', 'commenter', 'B'], ['Carol', 'commenter', 'C']]);
    expect(writes(planModeration('alice', 'site', asked, names, opened, live(opened)))).toEqual(['mode:invited', 'put B:commenter', 'put C:commenter']);
    const halfWay = { mode: 'invited' as const, records: records([['B', 'commenter']]) };
    const retry = planModeration('alice', 'site', asked, names, opened, halfWay);
    expect(writes(retry)).toEqual(['put C:commenter']);
    expect(retry.foreign).toBe(false);
  });

  it('changes a role with the record it read, and refuses a role a newer builder wrote', () => {
    const opened = base({ members: new Map([['B', 'commenter']]), names: new Map([['b0b', 'B']]) });
    const plan = planModeration('alice', 'site', spec([['Bob', 'moderator']]), resolved([['Bob', 'moderator', 'B']]), opened, live(opened));
    expect(plan.put).toEqual([{ name: 'Bob', role: 'moderator', identityId: 'B', current: { id: 'B-record', role: 'commenter' } }]);
    const fresh = base();
    expect(() => planModeration('alice', 'site', spec([['Bob', 'moderator']]), resolved([['Bob', 'moderator', 'B']]), fresh, { mode: 'approve', records: records([['B', undefined]]) })).toThrow(/newer builder/);
  });

  it('writes nothing for an unrelated edit, and never restores a moderator removed elsewhere', () => {
    const opened = base({ members: new Map([['B', 'moderator']]), names: new Map([['b0b', 'B']]) });
    const removedElsewhere = { mode: 'approve' as const, records: records([]) };
    const plan = planModeration('alice', 'site', spec([['Bob', 'moderator']]), resolved([['Bob', 'moderator', 'B']]), opened, removedElsewhere);
    expect(writes(plan)).toEqual([]);
    expect(plan.foreign).toBe(true);
  });

  it('does not reopen a site or bring back a moderator on the second of two unrelated publishes after another browser changed them', () => {
    let model = tidyPageModel({ theme: 'auto', site: { comments: 'open', moderators: [{ name: 'Alice' }] }, pages: [newPage('/', '', [newBlock('heading', { text: 'One' })])] });
    let known = base({ mode: 'open', members: new Map([['A', 'moderator']]), names: new Map([['a11ce', 'A']]) });
    const platform = { mode: 'invited' as const, records: records([]) };
    for (const heading of ['Two', 'Three']) {
      model = { ...model, pages: [newPage('/', '', [newBlock('heading', { text: heading })])] };
      const asked = moderationOfModel(model);
      const plan = planModeration('alice', 'site', asked, asked.members.map((member) => ({ ...member, identityId: 'A' })), known, platform);
      expect(writes(plan)).toEqual([]);
      if (plan.foreign) {
        const adopted = adopt(model, 'alice', 'site', new Set(), { mode: plan.after.mode, members: [...plan.after.members].map(([identityId, role]) => ({ identityId, role })) });
        model = adopted.model;
        known = adopted.published;
      } else known = plan.after;
    }
    expect(model.site).toMatchObject({ comments: 'invited', moderators: [] });
    expect(known).toMatchObject({ mode: 'invited', members: new Map(), names: new Map() });
  });

  it('keeps whose each listed name was across a reload, so a name that changed hands is not listed for its new owner', () => {
    const opened = base({ label: 'a11ce', siteId: 'BhkxJ8AxTtyFojPuV5nZ1qsEQHy3K7vzEJPj9Mf1Xb9v', members: new Map([['5dVf1Xm7zqUjSVJq2sZ4rB7e6rG8i2mK3yQnWcT9pLdA', 'moderator']]), names: new Map([['b0b', '5dVf1Xm7zqUjSVJq2sZ4rB7e6rG8i2mK3yQnWcT9pLdA']]), polls: new Set(['p-1']) });
    const store = new Map<string, string>();
    const kv = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value), removeItem: (key: string) => void store.delete(key) };
    keepPublishedIn(kv);
    setPublished(opened);
    expect(store.has(PUBLISHED_KEY)).toBe(false);
    savePublished();
    forgetPublished();
    savePublished();
    expect(store.has(PUBLISHED_KEY)).toBe(false);
    setPublished(opened);
    savePublished();
    forgetPublished();
    keepPublishedIn(kv);
    const restored = publishedFor('alice');
    expect(restored).toEqual(opened);
    expect(() => planModeration('alice', 'site', spec([['Bob', 'moderator']]), resolved([['Bob', 'moderator', 'NEW-OWNER']]), restored as Published, live(opened))).toThrow(/belongs to another identity/);
    expect(decodePublished('{"v":1,"sites":[{"label":"alice","polls":[],"mode":"open","members":[["x","owner"]],"names":[]}]}')).toBeUndefined();
    expect(decodePublished('{"v":2,"sites":[]}')).toBeUndefined();
    expect(decodePublished('not json')).toBeUndefined();
    expect(publishedIsNewer()).toBe(false);
    store.set(PUBLISHED_KEY, '{"v":2,"sites":"of a newer builder"}');
    expect(publishedIsNewer()).toBe(true);
    savePublished();
    forgetPublished();
    savePublished();
    expect(store.get(PUBLISHED_KEY)).toBe('{"v":2,"sites":"of a newer builder"}');
    keepPublishedIn(undefined);
  });

  it('reads the version 1 baselines a builder saved, and writes them the same', () => {
    const text = readFileSync(new URL('../../core/test/fixtures/formats/page-published-v1.json', import.meta.url), 'utf8');
    const read = decodePublished(text) as Published[];
    expect(read).toEqual([
      {
        label: 'a11ce',
        siteId: 'BhkxJ8AxTtyFojPuV5nZ1qsEQHy3K7vzEJPj9Mf1Xb9v',
        polls: new Set(['p-0123456789ab']),
        mode: 'approve',
        members: new Map([
          ['5dVf1Xm7zqUjSVJq2sZ4rB7e6rG8i2mK3yQnWcT9pLdA', 'moderator'],
          ['7Qn3kYtR2vXc9LmP4sWb8ZfHj6DgA1eN5uToVyKxCqMr', 'commenter'],
        ]),
        names: new Map([['b0b', '5dVf1Xm7zqUjSVJq2sZ4rB7e6rG8i2mK3yQnWcT9pLdA']]),
      },
      { label: 'car01', polls: new Set(), mode: 'open', members: new Map(), names: new Map() },
    ]);
    expect(JSON.parse(encodePublished(read))).toEqual(JSON.parse(text));
  });

  it('keeps what it knows of a site while the builder looks at another, and neither keeps nor saves what it only read for an estimate', () => {
    const opened = base({ label: 'a11ce', siteId: 'BhkxJ8AxTtyFojPuV5nZ1qsEQHy3K7vzEJPj9Mf1Xb9v', mode: 'open', members: new Map([['5dVf1Xm7zqUjSVJq2sZ4rB7e6rG8i2mK3yQnWcT9pLdA', 'moderator']]), names: new Map([['b0b', '5dVf1Xm7zqUjSVJq2sZ4rB7e6rG8i2mK3yQnWcT9pLdA']]) });
    const store = new Map<string, string>();
    keepPublishedIn({ getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value), removeItem: (key: string) => void store.delete(key) });
    const kept: boolean[] = [];
    const stop = onPublishedChange((value) => kept.push(value));
    forgetPublished();
    kept.length = 0;
    setPublished(opened);
    setPublished({ label: 'car01', polls: new Set(), mode: 'invited', members: new Map(), names: new Map(), unpaired: true });
    expect(publishedFor('carol')?.mode).toBe('invited');
    expect(publishedFor('alice')).toEqual(opened);
    setPublished({ label: 'dave', polls: new Set(), mode: 'open', members: new Map(), names: new Map(), unpaired: true });
    expect(publishedFor('carol')).toBeUndefined();
    expect(publishedFor('alice')).toEqual(opened);
    expect(kept).toEqual([true, false, false]);
    savePublished();
    expect(decodePublished(store.get(PUBLISHED_KEY) ?? null)).toEqual([opened]);
    stop();
    forgetPublished();
    keepPublishedIn(undefined);
  });

  it('does not reopen a site after a reload that follows another tab\'s publish: the draft comes back with the baselines of the tab that saved it', async () => {
    const ID = { site: 'BhkxJ8AxTtyFojPuV5nZ1qsEQHy3K7vzEJPj9Mf1Xb9v', bob: '5dVf1Xm7zqUjSVJq2sZ4rB7e6rG8i2mK3yQnWcT9pLdA' };
    const store = new Map<string, string>();
    const kv = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value), removeItem: (key: string) => void store.delete(key) };
    const tab = async () => {
      vi.resetModules();
      const social = await import('../src/page/social.js');
      social.keepPublishedIn(kv);
      const save = (model: PageModel): void => {
        savePageDraft(kv, model, []);
        social.savePublished();
      };
      return { social, save };
    };
    const held = { mode: 'open' as const, members: [{ identityId: ID.bob, role: 'moderator' as const, name: 'Bob' }] };
    const page = (heading: string): PageModel => tidyPageModel({ theme: 'auto', pages: [newPage('/', '', [newBlock('heading', { text: heading })])] });
    const a = await tab();
    const opened = a.social.adopt(page('One'), 'alice', ID.site, new Set(), held);
    a.social.setPublished(opened.published);
    a.save(opened.model);
    const b = await tab();
    const taken = b.social.adopt(opened.model, 'alice', ID.site, new Set(), { mode: 'invited', members: [] });
    b.social.setPublished(taken.published);
    b.save(taken.model);
    a.save({ ...opened.model, pages: page('Two').pages });
    const reloaded = await tab();
    const draft = loadPageDraft(kv).model;
    const asked = reloaded.social.moderationOfModel(draft);
    expect(asked).toMatchObject({ mode: 'open', members: [{ name: 'Bob', role: 'moderator' }] });
    const known = reloaded.social.publishedFor('alice') as Published;
    expect(known).toMatchObject({ mode: 'open', members: new Map([[ID.bob, 'moderator']]) });
    const plan = reloaded.social.planModeration('alice', ID.site, asked, [{ name: 'Bob', role: 'moderator', identityId: ID.bob }], known, { mode: 'invited', records: new Map() });
    expect(writes(plan)).toEqual([]);
    expect(plan.foreign).toBe(true);
    vi.resetModules();
  });

  it('writes the new record of a role change whose delete this builder made and whose create failed, and stops when the record went elsewhere', () => {
    const opened = base({ members: new Map([['B', 'commenter']]), names: new Map([['b0b', 'B']]) });
    const gone = { mode: 'approve' as const, records: records([]) };
    const plan = planModeration('alice', 'site', spec([['Bob', 'moderator']]), resolved([['Bob', 'moderator', 'B']]), opened, gone, new Set(['B']));
    expect(writes(plan)).toEqual(['put B:moderator']);
    expect(plan.put[0]).not.toHaveProperty('current');
    expect(() => planModeration('alice', 'site', spec([['Bob', 'moderator']]), resolved([['Bob', 'moderator', 'B']]), opened, gone)).toThrow(/changed on Dash Platform/);
  });

  it('remembers a half-done role change until the editor takes on what the site holds, not when a read of it merely starts', () => {
    forgetPublished();
    noteUnlisted('site', 'B', true);
    noteUnlisted('site', 'C', true);
    noteUnlisted('site', 'C', false);
    expect([...unlistedOn('site')]).toEqual(['B']);
    setPublished({ label: 'dave', polls: new Set(), mode: 'open', members: new Map(), names: new Map(), unpaired: true });
    expect([...unlistedOn('site')]).toEqual(['B']);
    setPublished(base());
    expect([...unlistedOn('site')]).toEqual([]);
    expect(pairedPublished()).toEqual([base()]);
    forgetPublished();
  });

  it('estimates every name as new and the settings as first written while what the site holds is not known', () => {
    const asked = spec([['Bob', 'moderator']], 'invited');
    expect(moderationChanges(asked, undefined)).toMatchObject({ writes: 2, credits: 44_900_000n + 49_900_000n });
    const opened = base({ mode: 'invited', members: new Map([['B', 'moderator']]), names: new Map([['b0b', 'B']]) });
    expect(moderationChanges(asked, opened)).toMatchObject({ writes: 0, credits: 0n });
  });
});

describe('the widget views', () => {
  const now = Date.UTC(2026, 11, 2, 12);
  const comment = (id: string, more: Partial<CommentItem> = {}): CommentItem => ({ id, name: `${id}.dash`, authorId: `author-${id}`, text: `Text ${id}`, createdAt: now - 60_000, ...more });
  const state = (more: Partial<CommentsState>): CommentsState => ({ title: 'Comments', status: 'ready', comments: [], more: false, newer: 0, now, look: 'live', mode: 'open', ...more });

  it('put each reply under the comment it answers, oldest first, and flag one whose parent is not shown', () => {
    const order = threadOrder([comment('a'), comment('b', { replyTo: 'a', createdAt: now - 1000 }), comment('c', { replyTo: 'a', createdAt: now - 5000 }), comment('d', { replyTo: 'gone' })]);
    expect(order.map((entry) => `${entry.comment.id}${entry.depth}${entry.orphan ? '!' : ''}`)).toEqual(['a0', 'c1', 'b1', 'd0!']);
  });

  it('order a chain of thirty thousand replies, each to the one before, without running out of stack', () => {
    const chain = Array.from({ length: 30_000 }, (_, index) => comment(`c${index}`, index ? { replyTo: `c${index - 1}`, createdAt: now - 60_000 + index } : {}));
    const order = threadOrder(chain);
    expect(order).toHaveLength(30_000);
    expect(order.slice(0, 3).map((entry) => `${entry.comment.id}${entry.depth}`)).toEqual(['c00', 'c11', 'c21']);
  });

  it('show replies that answer each other in a ring, and one that answers itself, once each', () => {
    const order = threadOrder([comment('a'), comment('x', { replyTo: 'y' }), comment('y', { replyTo: 'x' }), comment('z', { replyTo: 'z' })]);
    expect(order.map((entry) => entry.comment.id).sort()).toEqual(['a', 'x', 'y', 'z']);
  });

  it('show Platform text as text, in isolated runs', () => {
    const html = toHtml(commentsParts(state({ comments: [comment('x', { text: '<img src=x onerror=alert(1)>\u202Eevil', name: '<b>Eve</b>.dash' })] })));
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('<p class="dw-t" dir="auto">');
    expect(html).toContain('<b class="dw-who" dir="auto">&lt;b&gt;Eve&lt;/b&gt;.dash</b>');
  });

  it('offer each viewer only what they may do', () => {
    const me = { name: 'Me.dash', identityId: 'me' };
    const mine = comment('m', { authorId: 'me' });
    const theirs = comment('t');
    const visitor = toHtml(commentsParts(state({ comments: [mine, theirs], viewer: me })));
    expect(visitor.match(/data-act="delete"/g)).toHaveLength(1);
    expect(visitor).not.toContain('data-act="hide"');
    const moderator = toHtml(
      commentsParts(
        state({
          comments: [
            mine,
            { ...theirs, can: ['hide', 'mute'] },
            comment('h', { status: 'hidden', hiddenBy: 'author', can: ['unmute'] }),
            comment('w', { status: 'waiting', can: ['approve', 'hide', 'mute'] }),
            comment('x', { status: 'hidden', hiddenBy: 'comment', can: ['show', 'mute'] }),
            comment('o', { status: 'hidden', hiddenBy: 'comment', can: ['mute'] }),
          ],
          viewer: me,
          moderates: true,
          mode: 'approve',
        }),
      ),
    );
    expect(moderator).toContain('data-act="hide" data-id="t"');
    expect(moderator).toContain('data-act="mute" data-id="author-t"');
    expect(moderator).toContain('data-act="unmute" data-id="author-h">Unmute author');
    expect(moderator).toContain('author muted: this site does not show it to visitors');
    expect(moderator).toContain('public on Dash Platform all the same');
    expect(moderator).not.toMatch(/only you and the other moderators see/i);
    expect(moderator).toContain('data-act="approve" data-id="w"');
    expect(moderator).toContain('data-act="show" data-id="x">Show again');
    expect(moderator).toContain('1 comment waits for approval');
    expect(moderator).not.toContain('data-act="hide" data-id="m"');
    expect(moderator).not.toContain('data-act="show" data-id="o"');
  });

  it('show a visitor their own waiting comment, marked, and say how approval works', () => {
    const me = { name: 'Me.dash', identityId: 'me' };
    const html = toHtml(commentsParts(state({ mode: 'approve', viewer: me, comments: [comment('w', { authorId: 'me', status: 'waiting' })] })));
    expect(html).toContain('waiting for approval: this site does not show it to others yet');
    expect(html).toContain('Your comment is public on Dash Platform at once; this site shows it once its owner or a moderator approves it.');
    expect(html).not.toMatch(/only you and/i);
    expect(html).not.toContain('data-act="reply" data-id="w"');
    expect(toHtml(commentsParts(state({ mode: 'approve', viewer: me, listed: true })))).not.toContain('approves it');
  });

  it('count what the viewer is shown once the whole thread is read, and say what Dash Platform holds before', () => {
    expect(toHtml(commentsParts(state({ count: 3 })))).toContain('<span class="dw-n">3 comments</span>');
    expect(toHtml(commentsParts(state({ count: 12, countStored: true })))).toContain('<span class="dw-n">12 comments on Dash Platform</span>');
  });

  it('say a comment is public on Dash Platform, whatever this site shows', () => {
    expect(toHtml(commentsParts(state({})))).toContain('public on Dash Platform, whatever this site shows');
  });

  it('take no second vote from a viewer who voted in a newer format', () => {
    const poll = { status: 'ready' as const, question: 'Q', options: ['a', 'b'], counts: [1, 0], now, look: 'live' as const, viewer: { name: 'Me.dash', identityId: 'me' } };
    expect(toHtml(pollParts(poll))).toContain('data-act="vote"');
    const voted = toHtml(pollParts({ ...poll, voted: true }));
    expect(voted).not.toContain('data-act="vote"');
    expect(voted).toContain('newer version of this page');
  });

  it('tell a visitor under invited that they cannot comment, before they sign anything', () => {
    const signedOut = toHtml(commentsParts(state({ mode: 'invited' })));
    expect(signedOut).toContain('Only people the owner of this site invited can comment here.');
    expect(signedOut).toMatch(/<textarea[^>]* disabled=""/);
    expect(signedOut).not.toContain('type="submit"');
    expect(signedOut).toContain('data-act="signin"');
    const stranger = toHtml(commentsParts(state({ mode: 'invited', viewer: { name: 'Eve.dash', identityId: 'eve' }, comments: [comment('a')] })));
    expect(stranger).toContain('so you cannot comment here');
    expect(stranger).not.toContain('type="submit"');
    expect(stranger).not.toContain('data-act="reply"');
    const invited = toHtml(commentsParts(state({ mode: 'invited', listed: true, viewer: { name: 'Bob.dash', identityId: 'bob' } })));
    expect(invited).toContain('type="submit"');
    expect(invited).not.toMatch(/<textarea[^>]* disabled=""/);
  });

  it('draw the sign-in and confirm dialog with Platform text as text', () => {
    const code = toHtml(dialogParts({ kind: 'signin', step: 'code', uri: 'dashpay://connect?x', qr: { size: 21, path: 'M0 0h1v1h-1z' }, status: 'Waiting for your wallet.', left: 'This code works for 4:59.', site: 'alice.dash' }));
    expect(code).toContain('<svg viewBox="0 0 21 21"');
    expect(code).toContain('href="dashpay://connect?x"');
    expect(code).toContain('0.01 DASH and 30 days');
    const answered = toHtml(dialogParts({ kind: 'answered', names: ['Bob', 'Bobby'], identityId: 'ID', allowance: '0.01 DASH', until: 'Jan 2, 2027', site: 'alice.dash' }));
    expect(answered).toContain('<option value="Bob">Bob.dash</option>');
    expect(answered).toContain('data-act="keep"');
    expect(answered).toContain('data-act="not-me"');
    const review = toHtml(dialogParts({ kind: 'review', title: 'Post a comment', verb: 'Post comment', facts: [['Your comment', '<script>x</script>\u202E']], cost: 'About 0.0007 DASH.' }));
    expect(review).toContain('&lt;script&gt;');
    expect(review).toContain('<span class="dw-said" dir="auto">');
    expect(review).toContain('data-act="confirm"');
    const refused = toHtml(dialogParts({ kind: 'review', title: 'Vote', verb: 'Cast my vote', facts: [], cost: '', refusal: 'You have already voted in this poll.' }));
    expect(refused).not.toContain('data-act="confirm"');
    expect(refused).toContain('role="alert"');
  });

  it('say how things stand: loading, empty, failed, newer, more', () => {
    expect(toHtml(commentsParts(state({ status: 'loading' })))).toContain('aria-busy="true"');
    expect(toHtml(commentsParts(state({})))).toContain('No comments yet');
    expect(toHtml(commentsParts(state({ status: 'failed' })))).toContain('data-act="retry"');
    expect(toHtml(commentsParts(state({ newer: 2, comments: [comment('a')] })))).toContain('2 comments need a newer version');
    expect(toHtml(commentsParts(state({ count: 1, more: true, comments: [comment('a')] })))).toMatch(/1 comment<.*Show more comments/s);
  });

  it('draw a poll with its tally, the viewer\'s vote and the sentiment note', () => {
    const base = { status: 'ready' as const, question: 'Tea?', options: ['Yes', 'No'], counts: [3, 1], now, look: 'live' as const };
    const open = toHtml(pollParts(base));
    expect(open).toContain('data-act="vote" data-id="0"');
    expect(open).toContain('style="--w:75%"');
    expect(open).toContain('4 votes · Open, with no closing date');
    expect(open).toContain('One vote per Dash identity, however many names it has.');
    const voted = toHtml(pollParts({ ...base, mine: 1 }));
    expect(voted).not.toContain('data-act="vote"');
    expect(voted).toContain('your vote');
    const closed = toHtml(pollParts({ ...base, closesAt: now - 1 }));
    expect(closed).not.toContain('data-act="vote"');
    expect(closed).toContain('Closed on Dec 2, 2026');
    expect(toHtml(pollParts({ ...base, status: 'missing', counts: undefined }))).toContain('opens when its site is published');
  });

  it('show the sign-in button or the name', () => {
    expect(toHtml(loginParts({ label: 'Sign in', look: 'live' }))).toContain('data-act="signin"');
    expect(toHtml(loginParts({ label: 'Sign in', look: 'live', viewer: { name: 'Alice.dash', identityId: 'x' } }))).toContain('Signed in as <b class="dw-who" dir="auto">Alice.dash</b>');
  });

  it('give times in words', () => {
    expect(when(now - 10_000, now)).toBe('just now');
    expect(when(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(when(now - 3 * 3600_000, now)).toBe('3 h ago');
    expect(when(now - 30 * 3600_000, now)).toBe('yesterday');
    expect(when(now - 4 * 86_400_000, now)).toBe('4 days ago');
    expect(when(Date.UTC(2026, 2, 4), now)).toBe('Mar 4, 2026');
    expect(closing(now + 3 * 86_400_000, now, false)).toBe('Closes in 3 days');
    expect(closing(now + 90 * 60_000, now, false)).toBe('Closes in 2 hours');
    expect(closing(now + 30_000, now, false)).toBe('Closes in 1 minute');
    expect(closing(Date.UTC(2027, 0, 1), now, true)).toBe('Closed on Dec 31, 2026');
  });
});

describe('templates', () => {
  it('carry comments and a poll only on a network that has them', () => {
    const blog = TEMPLATES.find((template) => template.id === 'blog')!;
    const community = TEMPLATES.find((template) => template.id === 'community')!;
    const types = (model: PageModel) => [...model.pages, ...model.posts].flatMap((entry) => entry.blocks.map((block) => block.type));
    expect(types(blog.build('testnet')).filter((type) => type === 'comments')).toHaveLength(3);
    expect(types(community.build('testnet'))).toEqual(expect.arrayContaining(['poll', 'signin']));
    for (const template of TEMPLATES) expect(types(template.build('mainnet'))).not.toEqual(expect.arrayContaining(['comments']));
    expect(types(community.build('mainnet'))).not.toContain('poll');
    expect(serializePageModel(blog.build())).toBe(serializePageModel(blog.build('mainnet')));
  });
});

describe('the editor canvas', () => {
  it('passes a style attribute to React as an object, custom properties kept', async () => {
    const { styleObject } = await import('../src/editor/react-view.js');
    expect(styleObject('--w:34%; margin-top: 2px')).toEqual({ '--w': '34%', marginTop: '2px' });
  });
});
