import { beforeAll, describe, expect, it } from 'vitest';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { buildSite, checkLinks, FORMATS, gzip, publishAlias, publishSite, readerConfig, sha256Hex, utf8, type PlaceFetchers } from '@dash-sites/core';
import { loadFeeModel } from '@dash-sites/core/evo';
import { MemoryPlatform } from '@dash-sites/core/memory';
import { readFileSync } from 'node:fs';
import { cleanRichText, plainText, toHtml, h } from '../src/page/markup.js';
import { BLOCKS, longDate, type ViewContext } from '../src/page/blocks.js';
import { addressNetwork, payment } from '../src/page/dash.js';
import { addPage, addPost, movePage, removeEntry, withEntry } from '../src/page/edit.js';
import { browserUrl, embedTarget, pastedAddress, playable } from '../src/page/media.js';
import { BLOCK_TYPES, emptyPageModel, imagePaths, newBlock, newPage, newPost, PAGE_MODEL_PATH, PAGE_MODEL_VERSION, readPageModel, serializePageModel, tidyPageModel, type Block, type PageModel } from '../src/page/model.js';
import { cssRules, cssText, pageStylesheet, renderHomePage, renderPreview, renderSite, siteRoutes, siteView, WIDGET_SCRIPT_PATH } from '../src/page/render.js';
import { starterPage, TEMPLATES } from '../src/page/templates.js';
import { inkOn, THEMES, themeCss, type Theme } from '../src/page/theme.js';
import { costSplit, fileCredits, setFees } from '../src/page/cost.js';
import { LEGACY_DRAFT_KEY, loadPageDraft, modelFromLegacyDraft, PAGE_DRAFT_KEY, PAGE_IMAGES_KEY, savePageDraft } from '../src/page/draft.js';
import { readPublishedPage, ReopenError, trustedOutside } from '../src/page/reopen.js';
import { scopeCss } from '../src/editor/style.js';
import type { KeyValue } from '../src/wallet.js';
import type { SiteAsset } from '../src/assets.js';

const picture: SiteAsset = { path: '/images/0a1b2c3d4e5f.webp', type: 'image/webp', bytes: new Uint8Array(60_000).map((_, i) => (i * 7919) % 251) };
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`../../core/test/fixtures/formats/${name}.json`, import.meta.url), 'utf8'));
const site = (blocks: Block[], more: Partial<PageModel> = {}): PageModel => tidyPageModel({ theme: 'paper', pages: [newPage('/', '', blocks)], ...more });

/** The reference page of docs/VISUAL-BUILDER.md §3, without the widget tags. */
export const reference: PageModel = site([
  newBlock('header', { image: picture.path, name: 'Alice Nakamoto', tagline: 'Woodworker in Lisbon. I build small furniture and write about the tools.' }),
  newBlock('text', {
    body: '<p>I started with a borrowed chisel and a kitchen table, and ten years later the table is the only thing in the flat I did not make. This page collects the pieces I have for sale, the notes I keep on sharpening and joinery, and the places where you can find me. Everything here is paid for once and stored on Dash Platform under my name, so it stays up without a hosting bill.</p>',
  }),
  newBlock('links', {
    items: [
      { label: 'Shop: stools and side tables', url: 'https://example.com/shop' },
      { label: 'Notes on sharpening', url: '/notes/sharpening' },
      { label: 'Mastodon', url: 'https://example.social/@alice' },
      { label: 'Write to me', url: 'mailto:alice@example.com' },
    ],
  }),
  newBlock('cards', {
    items: [
      { image: '', title: 'Made to order', text: 'Each piece is cut and finished by hand in four to six weeks.', url: '' },
      { image: '', title: 'Local oak and ash', text: 'Timber comes from two sawmills within an hour of the workshop.', url: '' },
      { image: '', title: 'Pay in Dash', text: 'Send to alice.dash from any DashPay wallet, with no card fees.', url: '' },
    ],
  }),
  newBlock('footer', { text: 'alice.dash is published on Dash Platform.' }),
]);

/** A site with three pages and five posts, listed three at a time. */
const blog: PageModel = tidyPageModel({
  theme: 'auto',
  site: { title: 'Notes', footer: 'The end.', links: [{ label: 'Code', url: 'https://github.com/x' }] },
  pages: [
    newPage('/', '', [newBlock('header', { name: 'Notes' }), newBlock('posts', { show: 'latest', count: '3' })]),
    newPage('/blog', 'Blog', [newBlock('posts', { show: 'all', count: '3' }), newBlock('pager')]),
    newPage('/about', 'About', [newBlock('text', { body: '<p>Me. <a href="/blog">Posts</a></p>' }), newBlock('menu'), newBlock('pager')], { description: 'Who writes this' }),
    newPage('/secret', 'Secret', [newBlock('divider')], { menu: 'hide' }),
  ],
  posts: [1, 2, 3, 4, 5].map((n) => newPost(`post-${n}`, `Post ${n}`, [newBlock('text', { body: `<p>Body ${n}</p>` })], { date: `2026-11-0${n}`, summary: `Summary ${n}`, tags: n === 5 ? 'one, two' : '', cover: n === 5 ? picture.path : '' })),
});

function memory(): KeyValue & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return { values, getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value), removeItem: (key) => void values.delete(key) };
}

const file = (files: ReturnType<typeof renderSite>, path: string) => utf8.decode(files.find((f) => f.path === path)!.bytes);

beforeAll(async () => setFees(await loadFeeModel(readerConfig('mainnet'))));

describe('rich text', () => {
  it('keeps the allowed tags and drops everything else', () => {
    expect(cleanRichText('<p class="x" onclick="evil()">Hi <b>there</b> <i>you</i></p><script>alert(1)</script><style>p{}</style>')).toBe('<p>Hi <strong>there</strong> <em>you</em></p>');
    expect(cleanRichText('<h1>Big</h1><h4>Small</h4><ul><li><p>one</p></li></ul><div>plain <span>text</span></div>')).toBe('<h2>Big</h2><h3>Small</h3><ul><li><p>one</p></li></ul>plain text');
    expect(cleanRichText('<img src=x onerror=alert(1)><iframe src="https://x"></iframe><svg><script>x</script></svg>ok')).toBe('ok');
  });

  it('allows only safe links', () => {
    expect(cleanRichText('<a href="javascript:alert(1)">x</a>')).toBe('x');
    expect(cleanRichText('<a href="JaVaScRiPt&colon;alert(1)">x</a>')).toBe('x');
    expect(cleanRichText('<a href="&#106;avascript:alert(1)">x</a>')).toBe('x');
    expect(cleanRichText('<a href="data:text/html,x" target="_blank">x</a>')).toBe('x');
    expect(cleanRichText('<a target="_blank" rel="noopener" href="https://a.example/?q=1&amp;r=&quot;2&quot;">a</a>')).toBe('<a href="https://a.example/?q=1&amp;r=&quot;2&quot;">a</a>');
    expect(cleanRichText("<a href='github.com/x'>gh</a>")).toBe('<a href="https://github.com/x">gh</a>');
  });

  it('escapes text, closes what is open and is canonical', () => {
    const messy = '<p>1 < 2 &amp; 3 > 2 &lt;b&gt; <strong>bold <em>both</p> tail &copy; &#x1F600; &#0;';
    const clean = cleanRichText(messy);
    expect(clean).toBe('<p>1 &lt; 2 &amp; 3 &gt; 2 &lt;b&gt; <strong>bold <em>both</em></strong></p> tail &amp;copy; \u{1F600} �');
    expect(cleanRichText(clean)).toBe(clean);
    expect(cleanRichText('<p>"quotes" and \'apostrophes\'</p>')).toBe('<p>"quotes" and \'apostrophes\'</p>');
    expect(cleanRichText('<!-- <script>x</script> -->a<a href="https://x.example"><a href="https://y.example">b</a>c')).toBe('a<a href="https://x.example">b</a>c');
    expect(plainText('<h2>A &amp; B</h2><p>c</p>')).toBe('A & B c');
  });
});

describe('page model', () => {
  it('round-trips through its canonical JSON, leaving out what is empty or the default', () => {
    const json = serializePageModel(reference);
    expect(readPageModel(JSON.parse(json))).toEqual(reference);
    expect(serializePageModel(readPageModel(JSON.parse(json)))).toBe(json);
    expect(JSON.parse(json).pages[0].blocks[0]).toEqual({ type: 'header', props: { image: picture.path, name: 'Alice Nakamoto', tagline: (reference.pages[0]!.blocks[0]!.props as { tagline: string }).tagline } });
    expect(serializePageModel(site([newBlock('divider')], { theme: 'night' }))).toBe('{"v":2,"theme":"night","pages":[{"path":"/","blocks":[{"type":"divider"}]}]}');
    const full = serializePageModel(blog);
    expect(readPageModel(JSON.parse(full))).toEqual(blog);
    expect(JSON.parse(full).site).toEqual({ title: 'Notes', links: [{ label: 'Code', url: 'https://github.com/x' }], footer: 'The end.' });
    expect(JSON.parse(full).pages[3]).toEqual({ title: 'Secret', menu: 'hide', path: '/secret', blocks: [{ type: 'divider' }] });
    expect(JSON.parse(full).posts[4]).toMatchObject({ slug: 'post-5', title: 'Post 5', date: '2026-11-05', tags: 'one, two', cover: picture.path });
  });

  it('opens every version ever written: the frozen fixtures', () => {
    const v1 = readPageModel(fixture('page-model-v1'));
    expect(v1.v).toBe(PAGE_MODEL_VERSION);
    expect(v1.pages).toHaveLength(1);
    expect(v1.pages[0]!.path).toBe('/');
    expect(v1.pages[0]!.blocks.map((block) => block.type)).toEqual(['header', 'text', 'links', 'image', 'cards', 'button', 'divider', 'footer']);
    expect(v1.pages[0]!.blocks[0]).toEqual(newBlock('header', { image: '/images/0123456789abcdef.webp', name: 'Alice Nakamoto', tagline: 'Furniture maker & occasional writer' }));
    expect(imagePaths(v1)).toEqual(['/images/0123456789abcdef.webp', '/images/fedcba9876543210.jpg']);
    expect(renderHomePage(v1, 'alice.dash')).toContain('<a class="btn" href="mailto:alice@example.com">Get in touch</a>');
    const v2 = fixture('page-model-v2');
    const read = readPageModel(v2);
    expect(serializePageModel(read)).toBe(JSON.stringify(v2));
    const v3 = fixture('page-model-v3');
    const widgets = readPageModel(v3);
    expect(serializePageModel(widgets)).toBe(JSON.stringify(v3));
    expect(widgets.site).toMatchObject({ comments: 'approve', moderators: [{ name: 'Mirela' }, { name: 'kofi-builds' }], invited: [{ name: 'Jun' }] });
    expect(() => readPageModel({ ...v3, v: 2 })).toThrow(/unknown field "comments"|unknown block type "signin"/);
    expect(() => readPageModel({ ...v3, v: 2, site: { title: 'x' } })).toThrow(/unknown block type "signin"/);
    for (const type of ['comments', 'poll', 'signin']) {
      const block = (v3.pages as Array<{ blocks: Array<{ type: string }> }>).flatMap((page) => page.blocks).find((entry) => entry.type === type);
      expect(block, type).toBeDefined();
      expect(() => readPageModel({ v: 2, theme: 'paper', pages: [{ path: '/', blocks: [block] }] }), `${type} in version 2`).toThrow(`unknown block type "${type}"`);
      expect(() => readPageModel({ v: 1, theme: 'paper', pages: { '/': [block] } }), `${type} in version 1`).toThrow(`unknown block type "${type}"`);
    }
    const types = (model: PageModel) => [...model.pages, ...model.posts].flatMap((entry) => entry.blocks.map((block) => block.type));
    expect(new Set([...types(read), ...types(widgets)])).toEqual(new Set(BLOCK_TYPES));
    expect(renderSite(read, 'alice.dash', [])).toHaveLength(8);
  });

  it('refuses anything unexpected', () => {
    const good = JSON.parse(serializePageModel(blog));
    const bad = (change: (m: any) => void): unknown => {
      const copy = structuredClone(good);
      change(copy);
      return copy;
    };
    const cases: Array<[unknown, RegExp]> = [
      [null, /not an object/],
      [[], /not an object/],
      [bad((m) => (m.v = 4)), /version 4 was made with a newer builder/],
      [bad((m) => Object.assign(m, { v: 5, added: true })), /version 5 was made with a newer builder/],
      [bad((m) => (m.v = 0)), /version 0 is not supported/],
      [bad((m) => delete m.v), /version undefined/],
      [bad((m) => (m.theme = 'neon')), /unknown theme/],
      [bad((m) => (m.extra = 1)), /unknown field "extra"/],
      [bad((m) => (m.pages = {})), /page\.pages: not a list/],
      [bad((m) => (m.site.tracker = 'x')), /unknown field "tracker"/],
      [bad((m) => (m.site.accent = 'red')), /not a colour/],
      [bad((m) => (m.site.font = 'comic')), /not one of theme, sans/],
      [bad((m) => (m.pages[0].path = '/home')), /first page is the home page/],
      [bad((m) => (m.pages[2].path = '/blog')), /two pages share an address/],
      [bad((m) => (m.pages[2].path = '/About')), /not a page address/],
      [bad((m) => (m.pages[2].path = '/blog/post-1')), /keeps for itself/],
      [bad((m) => (m.pages[2].path = '/images')), /keeps for itself/],
      [bad((m) => (m.pages[2].path = '/x/page/2')), /keeps for itself/],
      [bad((m) => (m.pages[2].path = '/../etc')), /not a page address/],
      [bad((m) => (m.posts[1].slug = 'post-1')), /two posts share a name/],
      [bad((m) => (m.posts[1].slug = 'a/b')), /not a short name/],
      [bad((m) => (m.posts[1].date = 'yesterday')), /not a date/],
      [bad((m) => (m.pages[0].blocks = {})), /not a list of blocks/],
      [bad((m) => m.pages[0].blocks.push({ type: 'poll-of-doom', props: {} })), /unknown block type "poll-of-doom"/],
      [bad((m) => m.pages[0].blocks.push({ type: 'toString' })), /unknown block type "toString"/],
      [bad((m) => m.pages[0].blocks.push({ type: 'divider', id: 'x' })), /unknown field "id"/],
      [bad((m) => (m.pages[0].blocks[0].props.name = 7)), /blocks\[0\]\.props\.name: not text/],
      [bad((m) => (m.pages[0].blocks[0].props.onclick = 'x')), /unknown field "onclick"/],
      [bad((m) => (m.pages[0].blocks[0].props.name = 'x'.repeat(121))), /longer than 120/],
      [bad((m) => (m.pages[0].blocks[0].props.image = 'http://tracker.example/p.gif')), /not an image of this site, or an https or ipfs address/],
      [bad((m) => (m.pages[0].blocks[0].props.image = '/images/../index.html')), /not an image of this site/],
      [bad((m) => (m.pages[0].blocks[0].props.image = 'javascript:alert(1)')), /not an image of this site/],
      [bad((m) => (m.pages[0].blocks[1].props.count = '7')), /not one of 6, 3, 9/],
      [bad((m) => (m.pages[1].blocks[0] = { type: 'links', props: { items: [{ label: 'a', url: 'javascript:alert(1)' }] } })), /items\[0\]\.url: not a web, mail or site address/],
      [bad((m) => (m.pages[1].blocks[0] = { type: 'links', props: { items: 'x' } })), /not a list/],
      [bad((m) => (m.pages[1].blocks[0] = { type: 'links', props: { items: Array(41).fill({ label: 'a', url: '/a' }) } })), /more than 40 items/],
      [bad((m) => (m.pages[1].blocks[0] = { type: 'video', props: { url: 'javascript:x' } })), /not an https or ipfs address/],
      [bad((m) => (m.pages[1].blocks[0] = { type: 'embed', props: { url: 'http://plain.example/' } })), /not an https or ipfs address/],
      [bad((m) => (m.pages[0].blocks = Array(101).fill({ type: 'divider' }))), /more than 100 blocks/],
      [bad((m) => (m.pages = Array(41).fill({ path: '/' }))), /more than 40 entries/],
    ];
    for (const [input, problem] of cases) expect(() => readPageModel(input), String(problem)).toThrow(problem);
  });

  it('cleans rich text when reading, and repair drops only what is broken', () => {
    const read = readPageModel({ v: 2, theme: 'paper', pages: [{ path: '/', blocks: [{ type: 'text', props: { body: '<p onclick="x">hi</p><script>bad()</script>' } }] }] });
    expect(read.pages[0]!.blocks[0]).toEqual({ type: 'text', props: { body: '<p>hi</p>' } });
    const repaired = readPageModel({ v: 1, theme: 'paper', pages: { '/': [{ type: 'divider' }, { type: 'poll-of-doom' }, { type: 'button', props: { url: 'javascript:x' } }, { type: 'footer', props: { text: 'f' } }] } }, { repair: true });
    expect(repaired.pages[0]!.blocks.map((b) => b.type)).toEqual(['divider', 'footer']);
    const pages = readPageModel({ v: 2, theme: 'auto', pages: [{ path: '/', blocks: [{ type: 'divider' }] }, { path: '/Bad Path', blocks: [] }, { path: '/ok', title: 7 }, { path: '/fine', blocks: [{ type: 'nope' }, { type: 'spacer' }] }] }, { repair: true });
    expect(pages.pages.map((page) => [page.path, page.blocks.length])).toEqual([['/', 1], ['/fine', 1]]);
  });

  it('tidies the editor state into a publishable model', () => {
    const tidy = tidyPageModel({
      theme: 'bogus',
      site: { title: '  Shop  ', accent: '#ABCDEF', font: 'wingdings', links: [{ label: 'x', url: 'javascript:x' }], nope: 1 },
      pages: [
        { path: '/ignored', title: 'Home', blocks: [{ type: 'header', props: { id: 'header-1', name: '  Bob  ', image: 'ftp://x/y.png', extra: 1 } }, { type: 'nope' }, { type: 'button', props: { label: 'Go', url: 'javascript:x' } }] },
        { path: '/About Us!', title: 'About' },
        { path: '/about-us', title: 'Again' },
        { path: '/blog/hello', title: 'Clash' },
        { path: '/', title: 'Second home' },
      ],
      posts: [{ title: 'Hello World', date: '2026-13-40' }, { title: 'Hello World' }, { slug: 'page' }],
    });
    expect(tidy.theme).toBe('auto');
    expect(tidy.site).toMatchObject({ title: 'Shop', accent: '#abcdef', font: 'theme', links: [{ label: 'x', url: '' }] });
    expect(tidy.pages.map((page) => page.path)).toEqual(['/', '/about-us', '/about-us-2', '/clash', '/second-home']);
    expect(tidy.pages[0]!.blocks).toEqual([newBlock('header', { name: 'Bob' }), newBlock('button', { label: 'Go' })]);
    expect(tidy.posts.map((post) => [post.slug, post.date])).toEqual([['hello-world', ''], ['hello-world-2', ''], ['page-2', '']]);
    expect(tidyPageModel(tidy)).toEqual(tidy);
  });

  it('cuts long rich text so that what it saves can be read back', () => {
    const long = [`<p>${'<strong><em>word</em></strong> '.repeat(1200)}</p>`, `<ul>${'<li>item</li>'.repeat(2000)}</ul>`, '&'.repeat(30000), `<p>${'x'.repeat(19990)}<strong><em>tail`];
    for (const body of long) {
      const tidy = site([{ type: 'text', props: { body } }]);
      const kept = (tidy.pages[0]!.blocks[0]?.props as { body: string }).body;
      expect(kept.length).toBeGreaterThan(15000);
      expect(kept.length).toBeLessThanOrEqual(20000);
      expect(readPageModel(JSON.parse(serializePageModel(tidy)))).toEqual(tidy);
    }
  });

  it('keeps rich text whole when it fits exactly, although a cut inside its last entity would not', () => {
    const body = `<p>${'a'.repeat(19989)}&lt;</p>`;
    expect(body.length).toBe(20000);
    expect((site([{ type: 'text', props: { body } }]).pages[0]!.blocks[0]?.props as { body: string }).body).toBe(body);
  });

  it('adds, moves and removes pages and posts', () => {
    const one = addPage(starterPage(), 'About us')!;
    expect(one.at).toEqual({ kind: 'page', index: 1 });
    expect(one.model.pages[1]).toMatchObject({ path: '/about-us', title: 'About us' });
    const two = addPage(one.model, 'About us')!;
    expect(two.model.pages.map((page) => page.path)).toEqual(['/', '/about-us', '/about-us-2']);
    expect(movePage(two.model, 2, -1).pages.map((page) => page.path)).toEqual(['/', '/about-us-2', '/about-us']);
    expect(movePage(two.model, 1, -1)).toBe(two.model);
    expect(removeEntry(two.model, { kind: 'page', index: 0 })).toBe(two.model);
    expect(removeEntry(two.model, { kind: 'page', index: 1 }).pages.map((page) => page.path)).toEqual(['/', '/about-us-2']);
    const post = addPost(two.model, '2026-12-02')!;
    expect(post.addedBlog).toBe(true);
    expect(post.model.pages.at(-1)).toMatchObject({ path: '/blog', title: 'Blog' });
    expect(post.model.posts[0]).toMatchObject({ slug: 'a-new-post', date: '2026-12-02' });
    const again = addPost(post.model, '2026-12-03')!;
    expect(again.addedBlog).toBe(false);
    expect(again.model.posts.map((entry) => entry.slug)).toEqual(['a-new-post', 'a-new-post-2']);
    expect(addPost(emptyPageModel(), '2026-12-02')!.model.pages).toHaveLength(1);
    const edited = withEntry(again.model, { kind: 'post', index: 1 }, { title: 'Renamed', slug: 'renamed', blocks: [newBlock('divider')] });
    expect(edited.posts[1]).toMatchObject({ slug: 'renamed', title: 'Renamed', date: '2026-12-03', blocks: [newBlock('divider')] });
  });
});

describe('blocks', () => {
  const context: ViewContext = { src: (ref) => browserUrl(ref) ?? ref, site: siteView(blog), at: { path: '/blog', kind: 'page', postsPage: 1 }, network: 'mainnet' };
  const html = (block: ReturnType<typeof newBlock>, more: Partial<ViewContext> = {}) => {
    const view = (BLOCKS[block.type].view as (p: unknown, c: unknown) => ReturnType<typeof h> | null)(block.props, { ...context, ...more });
    return view ? toHtml(view) : '';
  };

  it('renders the blocks a version 1 page could hold', () => {
    expect(html(newBlock('header', { image: '/images/a.webp', name: 'Al', tagline: 'Hi' }))).toBe('<header class="b"><img src="/images/a.webp" alt="" class="pic"><h1>Al</h1><p class="lead">Hi</p></header>');
    expect(html(newBlock('header', { name: 'Al', align: 'center' }))).toBe('<header class="b c"><h1>Al</h1></header>');
    expect(html(newBlock('text', { body: '<p>a</p>' }))).toBe('<div class="b tx"><p>a</p></div>');
    expect(html(newBlock('links', { items: [{ label: 'A', url: 'a.example' }, { label: '', url: '/b' }, { label: '', url: '' }] }))).toBe('<ul class="b links"><li><a href="https://a.example">A</a></li><li><a href="/b">/b</a></li></ul>');
    expect(html(newBlock('links'))).toBe('');
    expect(html(newBlock('image', { src: '/images/a.webp', alt: 'A chair', caption: 'Oak' }))).toBe('<figure class="b fig"><img src="/images/a.webp" alt="A chair" loading="lazy"><figcaption>Oak</figcaption></figure>');
    expect(html(newBlock('image'))).toBe('');
    expect(html(newBlock('cards', { items: [{ image: '', title: 'T', text: 'x', url: '' }, { image: '', title: 'L', text: '', url: '/l' }] }))).toBe('<div class="b wide cards"><div class="card"><h3>T</h3><p>x</p></div><div class="card"><h3><a href="/l">L</a></h3></div></div>');
    expect(html(newBlock('button', { label: 'Buy', url: 'https://shop.example' }))).toBe('<p class="b act"><a class="btn" href="https://shop.example">Buy</a></p>');
    expect(html(newBlock('button', { label: 'Buy', url: 'javascript:x' }))).toBe('<p class="b act"><a class="btn">Buy</a></p>');
    expect(html(newBlock('divider'))).toBe('<hr class="b">');
    expect(html(newBlock('footer', { text: 'f' }))).toBe('<footer class="b fine">f</footer>');
  });

  it('shows an image at an address, through a gateway for IPFS', () => {
    expect(html(newBlock('image', { src: 'https://cdn.example/a.png', alt: 'x' }))).toContain('<img src="https://cdn.example/a.png" alt="x" loading="lazy">');
    expect(html(newBlock('image', { src: 'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/cat.jpg' }))).toContain('<img src="https://ipfs.filebase.io/ipfs/bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/cat.jpg"');
    expect(html(newBlock('gallery', { items: [{ src: 'https://a.example/1.jpg', alt: '', caption: 'One' }, { src: '', alt: '', caption: 'skipped' }], columns: '4' }))).toBe('<div class="b wide grid g4"><figure><img src="https://a.example/1.jpg" alt="" loading="lazy"><figcaption>One</figcaption></figure></div>');
  });

  it('plays a video file, and frames a known player without its cookies', () => {
    expect(html(newBlock('video', { url: 'https://media.example/clip.mp4', poster: 'https://media.example/p.jpg', caption: 'A clip' }))).toBe(
      '<figure class="b fig"><video src="https://media.example/clip.mp4" controls="" preload="metadata" playsinline="" poster="https://media.example/p.jpg"></video><figcaption>A clip</figcaption></figure>',
    );
    expect(html(newBlock('video', { url: 'ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG/talk.webm' }))).toContain('<video src="https://ipfs.filebase.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG/talk.webm"');
    expect(html(newBlock('video', { url: 'https://media.example/show.mp3' }))).toContain('<audio src="https://media.example/show.mp3" controls="" preload="none">');
    const tube = html(newBlock('video', { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3' }));
    expect(tube).toContain('<iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" title="YouTube video" loading="lazy"');
    expect(tube).toContain('referrerpolicy="strict-origin-when-cross-origin"');
    expect(html(newBlock('video', { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }), { still: true })).toBe('<figure class="b fig"><div class="frame ph">▶ YouTube video. It plays on your published site.</div></figure>');
    expect(html(newBlock('video'))).toBe('');
    expect(html(newBlock('video'), { editing: true })).toContain('class="b ph"');
  });

  it('frames another site in a sandbox, and never inside the builder', () => {
    const form = html(newBlock('embed', { url: 'https://forms.example/f/1', title: 'Contact form', height: 'tall' }));
    expect(form).toContain('<iframe class="emb h-tall" src="https://forms.example/f/1" title="Contact form" loading="lazy" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation"');
    expect(form).not.toContain('allow-top-navigation');
    expect(html(newBlock('embed', { url: 'https://forms.example/f/1' }), { still: true })).not.toContain('<iframe');
    expect(html(newBlock('embed', { url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=x' }))).toContain('src="https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M"');
  });

  it('lists posts newest first, a page at a time, with links between the pages', () => {
    const first = html(newBlock('posts', { title: 'All', show: 'all', count: '3' }));
    expect(first.match(/<article/g)).toHaveLength(3);
    expect(first).toContain('<h3><a href="/blog/post-5/">Post 5</a></h3><p class="meta">November 5, 2026 · one · two</p><p>Summary 5</p>');
    expect(first).toContain('<nav class="pg" aria-label="Pages"><span></span><span class="nums"><b aria-current="page">1</b><a href="/blog/page/2/">2</a></span><a href="/blog/page/2/" rel="next">Older →</a></nav>');
    const second = html(newBlock('posts', { show: 'all', count: '3' }), { at: { path: '/blog', kind: 'page', postsPage: 2 } });
    expect(second.match(/<article/g)).toHaveLength(2);
    expect(second).toContain('<a href="/blog/" rel="prev">← Newer</a>');
    expect(html(newBlock('posts', { show: 'all', count: '3' }), { at: { path: '/', kind: 'page', postsPage: 2 } })).toContain('<a href="/" rel="prev">← Newer</a>');
    const latest = html(newBlock('posts', { show: 'latest', count: '3', style: 'cards' }));
    expect(latest.match(/<article class="card"/g)).toHaveLength(3);
    expect(latest).not.toContain('<nav');
    expect(latest).toContain(`<img src="${picture.path}" alt="" loading="lazy">`);
    expect(html(newBlock('posts', { title: 'Posts' }), { site: { pages: [], posts: [] } })).toBe('<div class="b posts"><h2>Posts</h2><p class="meta">Nothing posted yet.</p></div>');
    expect(html(newBlock('posts'), { site: { pages: [], posts: [] } })).toBe('');
    expect(longDate('2026-01-09')).toBe('January 9, 2026');
  });

  it('draws a menu of the pages, and links to the page before and after', () => {
    expect(html(newBlock('menu'))).toBe('<nav class="b nav"><a href="/">Home</a><a href="/blog/" aria-current="page">Blog</a><a href="/about/">About</a></nav>');
    expect(html(newBlock('pager'))).toBe('<nav class="b pg" aria-label="Previous and next"><a href="/" rel="prev">← Home</a><a href="/about/" rel="next">About →</a></nav>');
    expect(html(newBlock('pager'), { at: { path: '/blog/post-3', kind: 'post', postsPage: 1 } })).toBe('<nav class="b pg" aria-label="Previous and next"><a href="/blog/post-2/" rel="prev">← Post 2</a><a href="/blog/post-4/" rel="next">Post 4 →</a></nav>');
    expect(html(newBlock('pager'), { site: { pages: [{ path: '/', title: 'Home', menu: true }], posts: [] }, at: { path: '/', kind: 'page', postsPage: 1 } })).toBe('');
  });

  it('makes a Dash payment request with a code a wallet can scan', () => {
    const address = 'XuUGDZHrKLo841CyamDbG5W7n59epA71h2';
    expect(addressNetwork(address)).toBe('mainnet');
    expect(addressNetwork('yLxkT1fv7WDyVnHnGmVUW17gmEde4DzmcZ')).toBe('testnet');
    expect(addressNetwork(`${address.slice(0, -1)}3`)).toBeUndefined();
    expect(addressNetwork('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa')).toBeUndefined();
    expect(addressNetwork('alice.dash')).toBeUndefined();
    expect(payment(`dash:${address}?amount=9`, ' 1,50 ', 'Tea & cake')).toEqual({ address, amount: '1.50', uri: `dash:${address}?amount=1.50&label=Tea%20%26%20cake` });
    expect(payment(address, '-1', '')?.uri).toBe(`dash:${address}`);
    const card = html(newBlock('pay', { to: address, amount: '0.5', label: 'Coffee', note: 'Thanks' }));
    expect(card).toContain(`<a class="qr" href="dash:${address}?amount=0.5&amp;label=Coffee" aria-label="Payment code for a Dash wallet"><svg viewBox="0 0 `);
    expect(card).toContain(`<code>${address}</code><p><a class="btn" href="dash:${address}?amount=0.5&amp;label=Coffee">Pay 0.5 DASH</a></p>`);
    expect(html(newBlock('pay', { to: address, look: 'button' }))).toBe(`<p class="b act"><a class="btn" href="dash:${address}">Pay with Dash</a></p>`);
    expect(html(newBlock('pay', { to: 'not an address' }))).toBe('');
    expect(html(newBlock('pay', { to: 'not an address' }), { editing: true })).toContain('that is not a Dash address');
  });

  it('marks up live Dash data for the widget script to fill in', () => {
    expect(html(newBlock('chain', { title: 'Now' }), { network: 'testnet' })).toBe(
      '<dash-chain class="b wide chain" v="1" net="testnet"><h3 class="c">Now</h3><dl class="stats"><div><dd data-k="block">…</dd><dt>Platform block</dt></div><div><dd data-k="core">…</dd><dt>Core block</dt></div><div><dd data-k="epoch">…</dd><dt>Epoch</dt></div><div><dd data-k="age">…</dd><dt>Last block</dt></div></dl></dash-chain>',
    );
  });

  it('gives every block a view that draws its defaults, and something to click when it is empty in the editor', () => {
    for (const type of BLOCK_TYPES) {
      const block = newBlock(type);
      expect(() => html(block), type).not.toThrow();
      expect(html(block, { editing: true, still: true }), type).not.toBe('');
      expect(BLOCKS[type].label, type).toBeTruthy();
      expect(cssText(cssRules(BLOCKS[type].css)), type).toBe(BLOCKS[type].css);
    }
  });

  it('escapes every text field and attribute', () => {
    const evil = '"><script>alert(1)</script>';
    const out = [
      html(newBlock('header', { name: evil, tagline: evil })),
      html(newBlock('hero', { eyebrow: evil, title: evil, text: evil, cta: evil, ctaUrl: '/', more: evil })),
      html(newBlock('heading', { text: evil, sub: evil, anchor: evil })),
      html(newBlock('links', { items: [{ label: evil, url: 'https://a.example/"onmouseover="x' }] })),
      html(newBlock('image', { src: '/images/a.webp', alt: evil, caption: evil })),
      html(newBlock('cards', { items: [{ image: '', title: evil, text: evil, url: '' }] })),
      html(newBlock('stats', { items: [{ value: evil, label: evil }] })),
      html(newBlock('quote', { text: evil, name: evil, role: evil })),
      html(newBlock('faq', { items: [{ q: evil, a: evil }] })),
      html(newBlock('prices', { title: evil, items: [{ name: evil, text: evil, price: evil }] })),
      html(newBlock('timeline', { items: [{ when: evil, title: evil, text: evil }] })),
      html(newBlock('button', { label: evil, url: '/' })),
      html(newBlock('embed', { url: 'https://a.example/', title: evil })),
      html(newBlock('callout', { title: evil, text: evil })),
      html(newBlock('code', { code: evil, caption: evil })),
      html(newBlock('pay', { to: 'XuUGDZHrKLo841CyamDbG5W7n59epA71h2', label: evil, note: evil })),
      html(newBlock('footer', { text: evil })),
      html(newBlock('text', { body: evil })),
    ].join('');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('"onmouseover');
    expect(out).toContain('&quot;&gt;&lt;script&gt;');
    expect(out).toContain('href="https://a.example/&quot;onmouseover=&quot;x"');
    expect(out).not.toMatch(/ id="/);
  });

  it('takes an address from what someone pasted', () => {
    expect(pastedAddress('<iframe width="560" src="https://www.youtube.com/embed/abc?a=1&amp;b=2" allowfullscreen></iframe>')).toBe('https://www.youtube.com/embed/abc?a=1&b=2');
    expect(pastedAddress("<iframe src='//maps.example/embed'></iframe>")).toBe('https://maps.example/embed');
    expect(pastedAddress(' http://example.com/a.mp4 ')).toBe('https://example.com/a.mp4');
    expect(pastedAddress('example.com/form')).toBe('https://example.com/form');
    expect(pastedAddress('bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/a.png')).toBe('ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/a.png');
    expect(pastedAddress('just words')).toBe('just words');
    expect(browserUrl('javascript:alert(1)')).toBeUndefined();
    expect(browserUrl('https://user:pw@example.com/a')).toBeUndefined();
    expect(browserUrl('https://example.com/a b')).toBeUndefined();
    expect(playable('https://youtu.be/dQw4w9WgXcQ')).toEqual({ kind: 'frame', src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', provider: 'YouTube' });
    expect(playable('https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI')).toEqual({ kind: 'frame', src: 'https://www.youtube-nocookie.com/embed/videoseries?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI', provider: 'YouTube' });
    expect(playable('https://vimeo.com/channels/staffpicks/76979871')).toEqual({ kind: 'frame', src: 'https://player.vimeo.com/video/76979871', provider: 'Vimeo' });
    expect(playable('https://odysee.com/@chan:1/video:2')).toEqual({ kind: 'frame', src: 'https://odysee.com/$/embed/@chan:1/video:2', provider: 'Odysee' });
    expect(embedTarget('https://www.example.org/x')).toEqual({ src: 'https://www.example.org/x', provider: 'example.org' });
  });
});

describe('published site', () => {
  it('is one page with one stylesheet holding only the rules of the blocks used, and no script', () => {
    const files = renderSite(reference, 'alice.dash', [picture]);
    const page = file(files, '/index.html');
    expect(page.match(/<style>/g)).toHaveLength(1);
    expect(page).not.toMatch(/<script|<link|@import|url\(|https:\/\/fonts/i);
    expect(page).toContain('.links a{display:block;');
    expect(page).toContain('.cards{display:grid;');
    expect(page).not.toMatch(/\.btn\{|\.fig\{|hr\{|\.top\{|\.foot\{|@container/);
    expect(page).toContain('<title>Alice Nakamoto</title>');
    expect(page).toContain(`<img src="${picture.path}" alt="" class="pic">`);
    expect(page).not.toMatch(/[}>]h2\{|blockquote\{/);
    const withHeadings = renderHomePage(site([newBlock('text', { body: '<h2>A</h2><blockquote>q</blockquote>' })]), 'a.dash');
    expect(withHeadings).toMatch(/}h2\{.*}blockquote\{/);
    expect(withHeadings).not.toMatch(/}h3\{|\.cards|\.fine\{/);
    expect(renderHomePage(site([newBlock('gallery', { items: [{ src: 'https://a.example/1.jpg', alt: '', caption: '' }] })]), 'a.dash')).toContain('@container (min-width:40rem){.g3{grid-template-columns:repeat(3,1fr)}}');
  });

  it('writes each rule once, and keeps a rule inside its @container', () => {
    const css = pageStylesheet({ theme: 'night' }, BLOCK_TYPES);
    const rules = cssRules(css);
    expect(new Set(rules.map((rule) => `${rule.at}|${rule.selector}|${rule.body}`)).size).toBe(rules.length);
    expect(cssText(rules)).toBe(css);
    expect(rules.filter((rule) => rule.at).every((rule) => rule.at!.startsWith('@container'))).toBe(true);
    expect(scopeCss(':root{--a:1}body{margin:0}.x,h1{top:0}@container (min-width:1rem){.y{left:0}}', '.dsp')).toBe('.dsp{--a:1}.dsp{margin:0}.dsp .x,.dsp h1{top:0}@container (min-width:1rem){.dsp .y{left:0}}');
  });

  it('is deterministic, keeps the 404 page and stores the model and the images used', () => {
    const a = renderSite(reference, 'alice.dash', [picture, { path: '/images/unused.webp', type: 'image/webp', bytes: new Uint8Array(5) }]);
    const b = renderSite(structuredClone(reference), 'alice.dash', [picture]);
    expect(a.map((f) => f.path)).toEqual(['/index.html', '/404.html', PAGE_MODEL_PATH, picture.path]);
    expect(a.map((f) => [f.path, [...f.bytes].join()])).toEqual(b.map((f) => [f.path, [...f.bytes].join()]));
    expect(buildSite(a).contentUri).toBe(buildSite(b).contentUri);
    expect(file(a, '/404.html')).toContain('<h1>Nothing here</h1>');
    expect(file(a, '/404.html')).toContain('<a href="/">Back to Alice Nakamoto</a>');
    expect(readPageModel(JSON.parse(file(a, PAGE_MODEL_PATH)))).toEqual(reference);
  });

  it('leaves out images that are not stored, and uses the site name as the title', () => {
    const files = renderSite(reference, 'alice.dash', []);
    expect(files.map((f) => f.path)).not.toContain(picture.path);
    expect(file(files, '/index.html')).not.toContain('<img');
    expect(file(renderSite(site([newBlock('divider')], { theme: 'signal' }), 'bob.dash', []), '/index.html')).toContain('<title>bob.dash</title>');
  });

  it('stays small: the reference page, and every template', () => {
    const page = renderHomePage(reference, 'alice.dash');
    expect(utf8.encode(page).length).toBeLessThan(4200);
    expect(gzipSync(page, { level: 9 }).length).toBeLessThan(1800);
    expect(brotliCompressSync(page, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length).toBeLessThan(1450);
    const text = renderSite({ ...reference, pages: [{ ...reference.pages[0]!, blocks: reference.pages[0]!.blocks.slice(1) }] }, 'alice.dash', []);
    expect(costSplit(text)!.total).toBeLessThanOrEqual(330_000_000n);
    expect(utf8.encode(serializePageModel(reference)).length).toBeLessThan(1700);
    for (const template of TEMPLATES) expect(costSplit(renderSite(template.build(), 'alice.dash', []))!.total, template.id).toBeLessThanOrEqual(900_000_000n);
  });

  it('publishes a page for every address, sharing one stylesheet', () => {
    const files = renderSite(blog, 'alice.dash', [picture]);
    const sheet = files.find((f) => /^\/style-[0-9a-f]{10}\.css$/.test(f.path))!;
    expect(files.map((f) => f.path)).toEqual([
      '/index.html',
      '/blog/index.html',
      '/blog/page/2/index.html',
      '/about/index.html',
      '/secret/index.html',
      '/blog/post-5/index.html',
      '/blog/post-4/index.html',
      '/blog/post-3/index.html',
      '/blog/post-2/index.html',
      '/blog/post-1/index.html',
      '/404.html',
      sheet.path,
      PAGE_MODEL_PATH,
      picture.path,
    ]);
    expect(sheet.type).toBe('text/css; charset=utf-8');
    for (const f of files.filter((one) => one.path.endsWith('.html'))) {
      expect(utf8.decode(f.bytes), f.path).toContain(`<link rel="stylesheet" href="${sheet.path}">`);
      expect(utf8.decode(f.bytes), f.path).not.toContain('<style');
    }
    const css = utf8.decode(sheet.bytes);
    expect(css).toContain('.top{');
    expect(css).toContain('.phead{');
    expect(css).not.toContain('.btn{');
    expect(siteRoutes(blog).map((route) => route.path)).toEqual(['/', '/blog', '/blog/page/2', '/about', '/secret', '/blog/post-5', '/blog/post-4', '/blog/post-3', '/blog/post-2', '/blog/post-1']);
    expect(checkLinks(files)).toEqual([]);
  });

  it('gives every page the site menu and footer, and marks where the visitor is', () => {
    const files = renderSite(blog, 'alice.dash', [picture]);
    const about = file(files, '/about/index.html');
    expect(about).toContain('<header class="top"><a class="brand" href="/">Notes</a><nav aria-label="Site"><a href="/blog/">Blog</a><a href="/about/" aria-current="page">About</a><a href="https://github.com/x">Code</a></nav></header>');
    expect(about).toContain('<footer class="foot">The end.</footer>');
    expect(about).toContain('<title>About · Notes</title>');
    expect(about).toContain('<meta name="description" content="Who writes this">');
    expect(about).toContain('<a href="/blog/">Posts</a>'.replace('/blog/', '/blog'));
    expect(file(files, '/blog/page/2/index.html')).toContain('<title>Blog · Notes · Page 2</title>');
    expect(file(files, '/blog/page/2/index.html')).toContain('<a href="/blog/" aria-current="page">Blog</a>');
    expect(file(files, '/secret/index.html')).not.toContain('>Secret</a>');
    expect(file(files, '/404.html')).toContain('<header class="top">');
    expect(file(renderSite({ ...blog, site: { ...blog.site, nav: 'none' } }, 'alice.dash', []), '/index.html')).not.toContain('class="top"');
    const branded = file(renderSite({ ...blog, site: { ...blog.site, logo: picture.path } }, 'alice.dash', [picture]), '/about/index.html');
    expect(branded).toContain(`<link rel="icon" href="${picture.path}">`);
    expect(branded).toContain(`<a class="brand" href="/"><img src="${picture.path}" alt="">Notes</a>`);
    expect(about).not.toContain('rel="icon"');
  });

  it('gives a post its heading, its tags and the way to the posts around it', () => {
    const files = renderSite(blog, 'alice.dash', [picture]);
    const newest = file(files, '/blog/post-5/index.html');
    expect(newest).toContain(`<header class="b phead"><p class="meta">November 5, 2026</p><h1>Post 5</h1><p class="lead">Summary 5</p><img class="cover" src="${picture.path}" alt=""></header>`);
    expect(newest).toContain('<p class="b tags">one · two</p>');
    expect(newest).toContain('<nav class="b pg" aria-label="More posts"><a href="/blog/post-4/" rel="prev">← Post 4</a><a href="/blog/">All posts</a><span></span></nav>');
    expect(newest).toContain('<title>Post 5 · Notes</title>');
    expect(newest).toContain('<meta name="description" content="Summary 5">');
    expect(file(files, '/blog/post-1/index.html')).toContain('<span></span><a href="/blog/">All posts</a><a href="/blog/post-2/" rel="next">Post 2 →</a>');
  });

  it('carries the widget script only when a block needs it, and only on the pages that do', () => {
    const live = tidyPageModel({ ...blog, pages: [...blog.pages, newPage('/now', 'Now', [newBlock('chain')])] });
    const files = renderSite(live, 'alice.dash', [], { widgetScript: 'console.log(1)', network: 'testnet' });
    expect(utf8.decode(files.find((f) => f.path === WIDGET_SCRIPT_PATH)!.bytes)).toBe('console.log(1)');
    expect(file(files, '/now/index.html')).toContain('<script src="/dash-widgets.js" defer></script>\n</body>');
    expect(file(files, '/now/index.html')).toContain('<dash-chain class="b wide chain" v="1" net="testnet">');
    expect(file(files, '/index.html')).not.toContain('<script');
    expect(renderSite(blog, 'alice.dash', [], { widgetScript: 'x' }).some((f) => f.path === WIDGET_SCRIPT_PATH)).toBe(false);
    expect(renderSite(live, 'alice.dash', []).some((f) => f.path === WIDGET_SCRIPT_PATH)).toBe(false);
  });

  it('previews the whole site in one document that needs no scripts', () => {
    const html = renderPreview(blog, 'alice.dash', () => 'data:image/webp;base64,AAAA', '/about');
    expect(html).not.toMatch(/<script/);
    expect(html.match(/<section class="pv"/g)).toHaveLength(10);
    expect(html).toContain('<a target="_self" href="about:srcdoc#p-about" aria-current="page">About</a>');
    expect(html).toContain('<a target="_self" href="about:srcdoc#p-blog-page-2" rel="next">Older →</a>');
    expect(html).toContain('<a class="brand" target="_self" href="about:srcdoc#p-home">');
    expect(html).not.toMatch(/ href="#/);
    expect(renderPreview(site([newBlock('button', { label: 'Prices', url: '#prices' }), newBlock('heading', { text: 'Prices', anchor: 'prices' })]), 'a.dash', () => undefined)).toContain('<a class="btn" target="_self" href="about:srcdoc#p-home--prices">Prices</a>');
    expect(html).toContain('<a href="https://github.com/x">Code</a>');
    expect(html).toContain('.pv:target,.pv:has(:target){display:block}body:not(:has(.pv:target,.pv :target)) #p-about{display:block}');
    expect(html).toContain('src="data:image/webp;base64,AAAA"');
    expect(renderPreview(emptyPageModel(), 'a.dash', () => undefined)).toBe('');
    const homeless = renderPreview({ ...emptyPageModel(), posts: [newPost('first', 'First', [newBlock('divider')])] }, 'a.dash', () => undefined);
    expect(homeless).toContain('body:not(:has(.pv:target,.pv :target)) #p-blog-first{display:block}');
    expect(homeless).toContain('<section class="pv" id="p-blog-first">');
    const alike = renderPreview(tidyPageModel({ theme: 'auto', pages: [newPage('/', '', [newBlock('menu')]), newPage('/a-b', 'Dash', [newBlock('divider')]), newPage('/a/b', 'Slash', [newBlock('divider')])] }), 'a.dash', () => undefined);
    expect(alike.match(/ id="p-a-b(-2)?"/g)).toEqual([' id="p-a-b"', ' id="p-a-b-2"']);
    expect(alike).toContain('href="about:srcdoc#p-a-b">Dash</a><a target="_self" href="about:srcdoc#p-a-b-2">Slash</a>');
  });
});

describe('templates', () => {
  it('are each a complete site that reads back as it was written', () => {
    expect(new Set(TEMPLATES.map((template) => template.id)).size).toBe(TEMPLATES.length);
    expect(TEMPLATES.length).toBeGreaterThanOrEqual(12);
    for (const template of TEMPLATES) {
      const model = template.build();
      expect(readPageModel(JSON.parse(serializePageModel(model))), template.id).toEqual(model);
      expect(JSON.stringify(model), template.id).not.toMatch(/[–—]|lorem ipsum/i);
      const files = renderSite(model, 'alice.dash', []);
      expect(checkLinks(files), template.id).toEqual([]);
      expect(files.every((f) => !/\.html$/.test(f.path) || !utf8.decode(f.bytes).includes('<script')), template.id).toBe(true);
      expect(model.pages[0]!.blocks.length, template.id).toBeGreaterThan(1);
    }
    expect(TEMPLATES.some((template) => template.build().posts.length > 0)).toBe(true);
    expect(starterPage().pages[0]!.blocks.map((block) => block.type)).toEqual(['header', 'text', 'links', 'footer']);
  });
});

describe('cost', () => {
  it('splits text and images', () => {
    const files = renderSite(reference, 'alice.dash', [picture]);
    const split = costSplit(files)!;
    expect(split.imageCount).toBe(1);
    expect(split.imageBytes).toBe(60_000);
    expect(split.images).toBe(fileCredits({ path: picture.path, bytes: picture.bytes, type: picture.type }));
    expect(split.images).toBeGreaterThan(60_000n * 27_000n);
    expect(split.text + split.images).toBe(split.total);
    expect(split.text).toBeGreaterThan(110_000_000n);
    expect(costSplit([])).toBeUndefined();
  });

  it('counts nothing for an image kept outside Platform', () => {
    const files = renderSite(reference, 'alice.dash', [picture]);
    const outside = costSplit(files.map((file) => (file.path === picture.path ? { ...file, src: ['https://media.example.com/photo.webp'] } : file)))!;
    expect(outside.imageCount).toBe(0);
    expect(outside.outsideCount).toBe(1);
    expect(outside.images).toBe(0n);
    expect(outside.total).toBeLessThan(costSplit(files)!.total - 60_000n * 27_000n);
  });
});

describe('looks', () => {
  const luminance = (hex: string): number => {
    const channel = (at: number): number => {
      const value = parseInt(hex.slice(at, at + 2), 16) / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  };
  const contrast = (a: string, b: string): number => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

  it('starts a new site on the look that follows each visitor’s light or dark setting', () => {
    expect(emptyPageModel().theme).toBe('auto');
    const html = renderHomePage({ ...reference, theme: 'auto' }, 'alice.dash');
    expect(html).toContain('color-scheme:light dark');
    expect(html).toMatch(/--bg:light-dark\(#[0-9a-f]{6},#[0-9a-f]{6}\)/);
    expect(html).not.toContain('@media');
  });

  it('keeps a look the author picked as it is for every visitor', () => {
    for (const theme of ['paper', 'night', 'signal', 'forest', 'terminal', 'blossom'] as const) {
      const html = renderHomePage({ ...reference, theme }, 'alice.dash');
      expect(html).not.toContain('light-dark(');
      expect(html).not.toContain('color-scheme');
    }
  });

  it('gives every look text that reads on its background and on its accent', () => {
    for (const theme of Object.keys(THEMES) as Theme[]) {
      const vars = Object.fromEntries([...themeCss(theme).matchAll(/--(\w+):(light-dark\((#[0-9a-f]{6}),(#[0-9a-f]{6})\)|#[0-9a-f]{6})[;}]/g)].map((m) => [m[1], m[3] ? [m[3], m[4]] : [m[2], m[2]]])) as Record<string, [string, string]>;
      for (const mode of [0, 1] as const) {
        expect(contrast(vars.fg![mode], vars.bg![mode]), `${theme} text`).toBeGreaterThanOrEqual(7);
        expect(contrast(vars.muted![mode], vars.bg![mode]), `${theme} soft text`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(vars.muted![mode], vars.card![mode]), `${theme} soft text on a card`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(vars.accent![mode], vars.bg![mode]), `${theme} links`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(vars.on![mode], vars.accent![mode]), `${theme} buttons`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('takes an accent colour and a type of the owner’s choosing', () => {
    expect(themeCss('paper', { accent: '#ffe45c' })).toContain('--accent:#ffe45c;--on:#000000');
    expect(themeCss('paper', { accent: '#7c3aed' })).toContain('--accent:#7c3aed;--on:#ffffff');
    expect(themeCss('auto', { accent: '#7c3aed' })).toContain('--accent:light-dark(#7c3aed,#b793f5);--on:light-dark(#ffffff,#000000)');
    expect(themeCss('night', { font: 'mix' })).toMatch(/--head:Georgia.*body\{font-family:system-ui/);
    expect(themeCss('night', { font: 'theme' })).toBe(themeCss('night'));
    expect(inkOn('#000000')).toBe('#ffffff');
    expect(inkOn('#888888')).toBe('#000000');
    for (const accent of ['#000000', '#888888', '#ffffff', '#7c3aed', '#ff0000', '#00ff00', '#0000ff', '#767676']) {
      const [, light, dark, onLight, onDark] = /--accent:light-dark\((#\w+),(#\w+)\);--on:light-dark\((#\w+),(#\w+)\)/.exec(themeCss('auto', { accent })) ?? [];
      expect(contrast(onLight ?? '', light ?? ''), `${accent} in light`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(onDark ?? '', dark ?? ''), `${accent} in dark`).toBeGreaterThanOrEqual(4.5);
    }
    expect(themeCss('auto')).toContain('--link:var(--accent)');
    expect(themeCss('auto', { accent: '#7c3aed' })).toContain('--link:var(--accent)');
    for (const accent of ['#f6f7f9', '#0d1420', '#ffe45c', '#888888', '#ff0000']) {
      const css = themeCss('auto', { accent });
      const [, light, dark] = /--link:light-dark\((#\w+),(#\w+)\)/.exec(css) ?? /--accent:light-dark\((#\w+),(#\w+)\)/.exec(css) ?? [];
      expect(contrast(light ?? '', '#f6f7f9'), `${accent} as a link in light`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark ?? '', '#0d1420'), `${accent} as a link in dark`).toBeGreaterThanOrEqual(4.5);
      expect(css).toContain(`--accent:light-dark(${accent},`);
    }
    expect(themeCss('auto', { accent: '#f6f7f9' })).toMatch(/--link:light-dark\(#[0-9a-f]{6},#[0-9a-f]{6}\)/);
    expect(themeCss('paper', { accent: '#ffe45c' })).toMatch(/--accent:#ffe45c;--on:#000000;.*--link:#[0-9a-f]{6}/);
    const html = renderHomePage(tidyPageModel({ ...reference, site: { accent: '#7c3aed', font: 'mono' } }), 'alice.dash');
    expect(html).toContain('--accent:#7c3aed');
    expect(html).toContain('a{color:var(--link)}');
    expect(html).toContain('body{font-family:ui-monospace');
  });
});

describe('drafts', () => {
  it('converts a draft of the old form', () => {
    const model = modelFromLegacyDraft({ title: 'Alice', tagline: 'Builds', body: '## Now\n\nWorking on *Dash*. <script>x</script>', links: [{ label: 'Code', url: 'github.com/alice' }, { label: 'bad', url: 'javascript:x' }], theme: 'night' })!;
    expect(model.theme).toBe('night');
    expect(tidyPageModel(model).pages[0]!.blocks).toEqual([
      newBlock('header', { name: 'Alice', tagline: 'Builds' }),
      newBlock('text', { body: '<h2>Now</h2>\n<p>Working on <em>Dash</em>. </p>' }),
      newBlock('links', { items: [{ label: 'Code', url: 'github.com/alice' }] }),
    ]);
    expect(modelFromLegacyDraft({ title: '', body: '', links: [] })).toBeUndefined();
    expect(modelFromLegacyDraft('x')).toBeUndefined();
  });

  it('loads the old draft when there is no new one, and saves and loads the new one with its images', () => {
    const store = memory();
    expect(loadPageDraft(store).model).toEqual(emptyPageModel());
    store.setItem(LEGACY_DRAFT_KEY, JSON.stringify({ title: 'Old', tagline: '', body: '', links: [], theme: 'signal' }));
    expect(loadPageDraft(store).model.pages[0]!.blocks[0]).toEqual(newBlock('header', { name: 'Old' }));
    store.setItem(PAGE_DRAFT_KEY, JSON.stringify(fixture('page-model-v1')));
    expect(loadPageDraft(store).model.pages[0]!.blocks).toHaveLength(8);
    expect(savePageDraft(store, reference, [picture])).toBe('saved');
    const loaded = loadPageDraft(store);
    expect(loaded.model).toEqual(reference);
    expect(loaded.assets).toEqual([picture]);
    expect(loaded.missingImages).toBe(0);
    expect(savePageDraft(store, blog, [picture])).toBe('saved');
    expect(loadPageDraft(store)).toMatchObject({ model: blog, assets: [picture] });
  });

  it('keeps the page but not the images when they do not fit', () => {
    const store = memory();
    const big = { ...picture, bytes: new Uint8Array(1_200_000) };
    expect(savePageDraft(store, reference, [big])).toBe('without-images');
    expect(store.values.has(PAGE_IMAGES_KEY)).toBe(false);
    const loaded = loadPageDraft(store);
    expect(loaded.model).toEqual(reference);
    expect(loaded.missingImages).toBe(1);
    const full: KeyValue = { ...memory(), setItem: (key) => { if (key === PAGE_IMAGES_KEY) throw new Error('quota'); } };
    expect(savePageDraft(full, reference, [picture])).toBe('without-images');
    expect(savePageDraft(undefined, reference, [])).toBe('failed');
    store.setItem(PAGE_DRAFT_KEY, '{broken');
    expect(loadPageDraft(store).model).toEqual(emptyPageModel());
  });

  it('leaves a draft from a newer builder as it is', () => {
    const store = memory();
    const later = JSON.stringify({ v: 4, theme: 'paper', layout: 'wide', pages: [{ path: '/', blocks: [{ type: 'hologram', props: {} }] }] });
    store.setItem(PAGE_DRAFT_KEY, later);
    store.setItem(PAGE_IMAGES_KEY, '{"/images/a.webp":"AA=="}');
    expect(loadPageDraft(store)).toEqual({ model: emptyPageModel(), assets: [], missingImages: 0, newer: true });
    expect(savePageDraft(store, reference, [picture])).toBe('newer');
    expect(store.getItem(PAGE_DRAFT_KEY)).toBe(later);
    expect(store.getItem(PAGE_IMAGES_KEY)).toBe('{"/images/a.webp":"AA=="}');
  });
});

describe('reopening a published page', () => {
  const published = async (files: ReturnType<typeof renderSite>) => {
    const platform = new MemoryPlatform();
    platform.registerName('Alice', 'owner1');
    await publishSite(platform.as('owner1'), 'alice', buildSite(files));
    return platform;
  };
  const open = async (files: ReturnType<typeof renderSite>, places?: PlaceFetchers) => readPublishedPage((await published(files)).as('visitor'), 'alice.dash', places);

  it('reads back the model and its images', async () => {
    const opened = await open(renderSite(reference, 'alice.dash', [picture]));
    expect(opened.model).toEqual(reference);
    expect(opened.assets).toEqual([picture]);
    expect(opened).toMatchObject({ name: 'alice.dash', ownerId: 'owner1' });
  });

  it('reads images kept outside Platform from their places, and says which ones are gone', async () => {
    const place = 'https://media.example.com/photo.webp';
    const files = renderSite(reference, 'alice.dash', [picture]).map((file) => (file.path === picture.path ? { ...file, src: [place] } : file));
    const opened = await open(files, { https: async () => picture.bytes });
    expect(opened.assets).toEqual([picture]);
    expect(opened.outside).toEqual([{ sha256: sha256Hex(picture.bytes), places: [place] }]);
    expect(opened.lost).toEqual([]);
    expect(opened.unknownPlaces).toBe(0);
    expect(trustedOutside(opened, 'owner1')).toEqual(opened.outside);
    expect(trustedOutside(opened, 'someone-else')).toEqual([]);
    expect(trustedOutside(opened, undefined)).toEqual([]);

    const gone = await open(files, { https: async () => new Uint8Array(picture.bytes.length) });
    expect(gone.model).toEqual(reference);
    expect(gone.assets).toEqual([]);
    expect(gone.lost).toEqual([picture.path]);
  });

  it('opens only what the name shows now: nothing of a previous owner', async () => {
    const platform = await published(renderSite(reference, 'alice.dash', [picture]));
    platform.transferName('alice', 'owner2');
    await expect(readPublishedPage(platform.as('visitor'), 'alice.dash')).rejects.toThrow(/alice\.dash has no site/);
  });

  it('says why a site cannot be opened', async () => {
    await expect(open([{ path: '/index.html', bytes: utf8.encode('<h1>hand made</h1>') }])).rejects.toThrow(/not made with the page editor/);
    await expect(open([{ path: PAGE_MODEL_PATH, bytes: utf8.encode('{"v":9}') }])).rejects.toThrow(/version 9/);
    await expect(open([{ path: PAGE_MODEL_PATH, bytes: utf8.encode('nope') }])).rejects.toThrow(/cannot be read/);
    const platform = await published(renderSite(reference, 'alice.dash', []));
    await expect(readPublishedPage(platform.as('visitor'), 'bob.dash')).rejects.toThrow(/bob\.dash is not registered/);
    await expect(readPublishedPage(platform.as('visitor'), 'not a name')).rejects.toThrow(ReopenError);
  });

  it('names the primary when asked to open an alias', async () => {
    const platform = await published(renderSite(reference, 'alice.dash', []));
    platform.registerName('bob', 'owner2');
    await publishAlias(platform.as('owner2'), 'bob', 'alice');
    await expect(readPublishedPage(platform.as('visitor'), 'bob.dash')).rejects.toThrow(/bob\.dash is an alias of alice\.dash/);
  });

  it('asks for a newer builder when the site is stored in a newer format', async () => {
    const platform = await published(renderSite(reference, 'alice.dash', []));
    const [site] = [...platform.sites.values()];
    const piece = gzip(utf8.encode(JSON.stringify({ v: FORMATS.manifest + 1, chunks: [], files: {} })));
    await platform.as('owner1').createChunk(site!.id, sha256Hex(piece), piece);
    const content = site!.content;
    site!.content = `dash-manifest:v1:${sha256Hex(piece)}`;
    await expect(readPublishedPage(platform.as('visitor'), 'alice.dash')).rejects.toThrow(/newer builder than this one\. Reload/);
    site!.content = content;
    site!.v = FORMATS.site + 1;
    await expect(readPublishedPage(platform.as('visitor'), 'alice.dash')).rejects.toThrow(/newer builder than this one\. Reload/);
  });

  it('asks for a newer builder when the manifest holds something this one would not write back', async () => {
    const platform = await published(renderSite(reference, 'alice.dash', []));
    const [site] = [...platform.sites.values()];
    const piece = gzip(utf8.encode('{"chunks":[],"files":{},"later":1,"v":3}'));
    await platform.as('owner1').createChunk(site!.id, sha256Hex(piece), piece);
    site!.content = `dash-manifest:v1:${sha256Hex(piece)}`;
    await expect(readPublishedPage(platform.as('visitor'), 'alice.dash')).rejects.toThrow(/newer builder than this one\. Reload/);
  });
});

describe('edges of a site', () => {
  const pay = 'yLxkT1fv7WDyVnHnGmVUW17gmEde4DzmcZ';

  it('never cuts a label through the middle of an emoji, and a payment link survives one that was', () => {
    const cut = site([newBlock('pay', { to: pay, label: `${'a'.repeat(79)}😀` })]);
    expect((cut.pages[0]!.blocks[0]!.props as { label: string }).label).toBe('a'.repeat(79));
    expect(() => renderSite(cut, 'alice.dash', [])).not.toThrow();
    expect(payment(pay, '', 'tea \uD83D')?.uri).toBe(`dash:${pay}?label=tea`);
    expect(payment(pay, '', 'tea 😀')?.uri).toBe(`dash:${pay}?label=tea%20%F0%9F%98%80`);
  });

  it('gives every post an address that stays the same the next time the site is tidied', () => {
    const title = 'a'.repeat(59) + '-bcd';
    const many = tidyPageModel({ theme: 'auto', pages: [newPage('/', '', [])], posts: Array.from({ length: 120 }, () => newPost('', title, [])) });
    const slugs = many.posts.map((post) => post.slug);
    expect(new Set(slugs).size).toBe(120);
    expect(slugs.every((slug) => slug.length <= 63 && !slug.includes('--'))).toBe(true);
    expect(tidyPageModel(many).posts.map((post) => post.slug)).toEqual(slugs);
    const fewer = removeEntry(many, { kind: 'post', index: 9 });
    expect(fewer.posts.map((post) => post.slug)).toEqual(slugs.filter((_, index) => index !== 9));
  });

  it('keeps a page whose title is an address the site keeps for itself', () => {
    const start = tidyPageModel({ theme: 'auto', pages: [newPage('/', '', [])] });
    const paged = addPage(start, 'Page')!.model;
    const both = addPage(paged, 'Images')!.model;
    expect(both.pages.map((page) => page.path)).toEqual(['/', '/page-1', '/images-1']);
    expect(readPageModel(JSON.parse(serializePageModel(both))).pages.map((page) => page.path)).toEqual(['/', '/page-1', '/images-1']);
  });

  it('shows the menu when the only page it lists is not the home page', () => {
    const hidden = tidyPageModel({ theme: 'auto', pages: [newPage('/', '', [newBlock('divider')], { menu: 'hide' }), newPage('/about', 'About', [newBlock('divider')])] });
    expect(file(renderSite(hidden, 'alice.dash', []), '/index.html')).toContain('<a href="/about/">About</a>');
    const alone = tidyPageModel({ theme: 'auto', pages: [newPage('/', '', [newBlock('divider')])] });
    expect(file(renderSite(alone, 'alice.dash', []), '/index.html')).not.toContain('class="top"');
  });

  it('names the way back from a post for what is there, and ends the page nobody finds like any other', () => {
    const latestOnly = tidyPageModel({ ...blog, pages: blog.pages.filter((page) => page.path !== '/blog') });
    const files = renderSite(latestOnly, 'alice.dash', [picture]);
    expect(file(files, '/blog/post-1/index.html')).toContain('<a href="/">Latest posts</a>');
    expect(file(files, '/404.html')).toContain('<footer class="foot">The end.</footer>');
    expect(file(renderSite(site([newBlock('divider')]), 'alice.dash', []), '/404.html')).not.toContain('<footer');
  });

  it('lists posts on a post without pages of its own', () => {
    const listed = tidyPageModel({ ...blog, posts: blog.posts.map((post, index) => (index === 0 ? { ...post, blocks: [newBlock('posts', { show: 'all', count: '3' })] } : post)) });
    const files = renderSite(listed, 'alice.dash', [picture]);
    const post = file(files, `/blog/${listed.posts[0]!.slug}/index.html`);
    expect(post).toContain('<article class="post">');
    expect(post).not.toContain('/page/2/');
    expect(files.some((entry) => /^\/blog\/[^/]+\/page\//.test(entry.path))).toBe(false);
    const view = (editing: boolean): string => toHtml(BLOCKS.posts.view(newBlock('posts', { show: 'all', count: '3' }).props, { src: () => undefined, site: siteView(listed), at: { path: '/blog/post-1', kind: 'post', postsPage: 1 }, network: 'mainnet', editing }));
    expect(view(true)).toContain('Inside a post this lists the first 3.');
    expect(view(false)).not.toContain('Inside a post');
  });

  it('keeps a heading of one page apart from the same name on another in the preview', () => {
    const jump = (url: string) => newBlock('button', { label: 'Go', url });
    const named = tidyPageModel({
      theme: 'auto',
      pages: [
        newPage('/', '', [jump('#details'), jump('/about/#details'), jump('/about/#nowhere'), jump('#nowhere'), newBlock('heading', { text: 'Home details', anchor: 'details' })]),
        newPage('/about', 'About', [jump('#details'), newBlock('heading', { text: 'About details', anchor: 'details' })]),
      ],
    });
    const html = renderPreview(named, 'a.dash', () => undefined);
    const [home, about] = html.split('<section class="pv" id="p-about">') as [string, string];
    expect(home).toContain('id="p-home--details"');
    expect(about).toContain('id="p-about--details"');
    expect([...home.matchAll(/href="about:srcdoc#([^"]+)"/g)].map((match) => match[1]).slice(-4)).toEqual(['p-home--details', 'p-about--details', 'p-about', 'p-home']);
    expect(about).toContain('<a class="btn" target="_self" href="about:srcdoc#p-about--details">Go</a>');
    expect(file(renderSite(named, 'a.dash', []), '/about/index.html')).toContain(' id="details"');
  });

  it('keeps the key of an unlisted Vimeo video, and reads the address of a frame from its src alone', () => {
    expect(playable('https://player.vimeo.com/video/123456789?h=abcdef1234&badge=0')).toEqual({ kind: 'frame', src: 'https://player.vimeo.com/video/123456789?h=abcdef1234', provider: 'Vimeo' });
    expect(playable('https://vimeo.com/123456789/abcdef1234')).toEqual({ kind: 'frame', src: 'https://player.vimeo.com/video/123456789?h=abcdef1234', provider: 'Vimeo' });
    expect(playable('https://vimeo.com/123456789')).toEqual({ kind: 'frame', src: 'https://player.vimeo.com/video/123456789', provider: 'Vimeo' });
    expect(pastedAddress(`<iframe title="Use src='https://wrong.example/' for help" src="https://right.example/form?a=1&amp;b=2" width="600"></iframe>`)).toBe('https://right.example/form?a=1&b=2');
    expect(pastedAddress('<iframe SRC=https://right.example/x></iframe>')).toBe('https://right.example/x');
    expect(pastedAddress('<iframe title="no address"></iframe>')).toBe('');
  });
});
