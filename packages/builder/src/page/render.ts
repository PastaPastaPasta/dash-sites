import { sha256Hex, utf8, type SiteFile } from '@dash-sites/core';
import type { SiteAsset } from '../assets.js';
import { BASE_CSS, BLOCKS, CHROME_CSS, href, longDate, postPages, SCRIPTED, STILL_CSS, type SiteView, type ViewContext } from './blocks.js';
import type { DashNetwork } from './dash.js';
import { escapeHtml } from '../template.js';
import { escapeText, h, toHtml, type Element } from './markup.js';
import { browserUrl } from './media.js';
import { BLOCK_TYPES, imagePaths, isSiteImage, PAGE_MODEL_PATH, postPath, serializePageModel, sortedPosts, tidyPageModel, type Block, type BlockType, type Page, type PageModel, type Post } from './model.js';
import { themeCss, type Theme } from './theme.js';
import { SOCIAL_BLOCKS, socialReady, usesSocial } from './social.js';
import { WIDGET_PATHS, WIDGET_SDK } from '@dash-sites/core/widgets';

/** The script that brings the Dash blocks of a page to life. A site that uses none does not carry it. */
export const WIDGET_SCRIPT_PATH = '/dash-widgets.js';

export interface RenderOptions {
  network?: DashNetwork;
  /** The widget script, added to a site only when one of its blocks needs it. */
  widgetScript?: string;
  /** The parts of the widget script that comments, polls and signing in load when a page has them. */
  socialScripts?: SocialScripts;
}

export interface SocialScripts {
  /** What the widgets look like and do, loaded when the page has one. */
  social: string;
  /** The proved reads, loaded with the SDK when a widget comes into view. */
  read: string;
  /** Signing in and writing, loaded when the visitor acts. */
  write: string;
}

/** Whether a block on a page of a site for `network` needs the widget script. */
const needsScript = (block: Block, network: DashNetwork): boolean => SCRIPTED.has(block.type) && (!SOCIAL_BLOCKS.has(block.type) || socialReady(network));

const ALWAYS = new Set(['html', 'body', 'main']);

interface Rule {
  /** `@container (…)` and the like, for rules inside one. */
  at?: string;
  selector: string;
  body: string;
}

/** A stylesheet as its rules. It may nest rules one level deep, inside `@container` or `@media`. */
export function cssRules(css: string): Rule[] {
  const rules: Rule[] = [];
  let at: string | undefined;
  let position = 0;
  while (position < css.length) {
    if (css[position] === '}') {
      at = undefined;
      position += 1;
      continue;
    }
    const open = css.indexOf('{', position);
    if (open < 0) break;
    const head = css.slice(position, open).trim();
    if (head.startsWith('@')) {
      at = head;
      position = open + 1;
      continue;
    }
    const close = css.indexOf('}', open);
    if (close < 0) break;
    rules.push({ at, selector: head, body: css.slice(open + 1, close) });
    position = close + 1;
  }
  return rules;
}

export function cssText(rules: Rule[]): string {
  let out = '';
  let at: string | undefined;
  for (const rule of rules) {
    if (rule.at !== at) {
      if (at) out += '}';
      if (rule.at) out += `${rule.at}{`;
      at = rule.at;
    }
    out += `${rule.selector}{${rule.body}}`;
  }
  return at ? `${out}}` : out;
}

function selectorMatches(selector: string, body: string): boolean {
  return selector.split(',').some((one) =>
    (one.replace(/\[[^\]]*\]|::?[\w-]+(\([^)]*\))?/g, '').match(/\.[\w-]+|(?<![\w.#-])[a-z][a-z0-9-]*/g) ?? []).every((token) =>
      token.startsWith('.') ? new RegExp(`class="(?:[^"]* )?${token.slice(1)}(?: [^"]*)?"`).test(body) : ALWAYS.has(token) || new RegExp(`<${token}[\\s>]`).test(body),
    ),
  );
}

export interface StyleSource {
  theme: Theme;
  accent?: string;
  font?: PageModel['site']['font'];
}

/**
 * The look, the base rules, the site's own header and footer, and the rules of each block type
 * used, in a fixed order and each rule once. Given the pages' markup, rules for elements and
 * classes it does not have are left out as well.
 */
export function pageStylesheet(style: StyleSource, used: Iterable<BlockType>, body?: string): string {
  const wanted = new Set(used);
  const css = themeCss(style.theme, { accent: style.accent, font: style.font }) + BASE_CSS + CHROME_CSS + BLOCK_TYPES.filter((type) => wanted.has(type)).map((type) => BLOCKS[type].css).join('');
  const seen = new Set<string>();
  const rules = cssRules(css).filter((rule) => {
    const key = `${rule.at ?? ''}|${rule.selector}|${rule.body}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return body === undefined || selectorMatches(rule.selector, body);
  });
  // Rules inside the same at-rule are written together, after the plain ones they refine.
  const plain = rules.filter((rule) => !rule.at);
  const nested = rules.filter((rule) => rule.at).sort((a, b) => (a.at === b.at ? 0 : (a.at as string) < (b.at as string) ? -1 : 1));
  return cssText([...plain, ...nested]);
}

export function viewBlock(block: Block, context: ViewContext): Element | null {
  return (BLOCKS[block.type].view as (props: unknown, context: ViewContext) => Element | null)(block.props, context);
}

const tagsOf = (post: Post): string[] =>
  post.tags
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);

/** What blocks may know about the site: its pages and its posts, newest first. */
export function siteView(model: PageModel): SiteView {
  return {
    pages: model.pages.map((page, index) => ({ path: page.path, title: page.title || (index === 0 ? 'Home' : page.path.slice(1)), menu: page.menu === 'show' })),
    posts: sortedPosts(model).map((post) => ({ path: postPath(post), title: post.title, date: post.date, summary: post.summary, cover: post.cover, tags: tagsOf(post) })),
  };
}

/** The name the site goes by: the one its owner gave it, else the headline of its home page, else its Dash name. */
export function siteTitle(model: PageModel, siteName: string): string {
  if (model.site.title) return model.site.title;
  for (const block of model.pages[0]?.blocks ?? []) {
    if (block.type === 'header' && block.props.name) return block.props.name;
    if (block.type === 'hero' && block.props.title) return block.props.title;
  }
  return siteName;
}

export interface Route {
  /** The file it is published as. */
  file: string;
  /** The address it answers at, without the trailing slash. */
  path: string;
  kind: 'page' | 'post';
  entry: Page | Post;
  /** Which page of the entry's post list this is, from 1. */
  postsPage: number;
}

const fileOf = (path: string): string => (path === '/' ? '/index.html' : `${path}/index.html`);

/** Every page the site publishes: its pages, the further pages of their post lists, and its posts. */
export function siteRoutes(model: PageModel): Route[] {
  const routes: Route[] = [];
  for (const page of model.pages) {
    const pages = postPages(page.blocks, model.posts.length);
    for (let n = 1; n <= pages; n++) {
      const path = n === 1 ? page.path : `${page.path === '/' ? '' : page.path}/page/${n}`;
      routes.push({ file: fileOf(path), path, kind: 'page', entry: page, postsPage: n });
    }
  }
  for (const post of sortedPosts(model)) routes.push({ file: fileOf(postPath(post)), path: postPath(post), kind: 'post', entry: post, postsPage: 1 });
  return routes;
}

/** Whether the site shows its header: it has somewhere to go, or a name or a mark of its own to show. */
function hasHeader(model: PageModel): boolean {
  const { site } = model;
  return site.nav !== 'none' && (model.pages.some((page) => page.menu === 'show' && page.path !== '/') || site.links.length > 0 || site.title !== '' || site.logo !== '');
}

function siteHeader(model: PageModel, siteName: string, context: ViewContext): Element | null {
  if (!hasHeader(model)) return null;
  const logo = model.site.logo ? context.src(model.site.logo) : undefined;
  const entries = context.site.pages.filter((page) => page.menu && page.path !== '/');
  const current = context.at.kind === 'post' ? undefined : context.at.path;
  const links = [
    ...entries.map((page) => h('a', { href: `${page.path}/`, 'aria-current': page.path === current ? 'page' : undefined }, page.title)),
    ...model.site.links.filter((link) => link.label || link.url).map((link) => h('a', { href: href(link.url, context) }, link.label || link.url)),
  ];
  return h('header', { class: 'top' }, h('a', { class: 'brand', href: '/' }, logo ? h('img', { src: logo, alt: '' }) : null, siteTitle(model, siteName)), links.length > 0 ? h('nav', { 'aria-label': 'Site' }, ...links) : null);
}

const siteFooter = (model: PageModel): Element | null => (model.site.footer ? h('footer', { class: 'foot' }, model.site.footer) : null);

/** The page a post links back to: the one that lists every post, or failing that one that lists the latest. */
function postsHome(model: PageModel): { page: Page; label: string } | undefined {
  const lists = (show: string) => (page: Page) => page.blocks.some((block) => block.type === 'posts' && block.props.show === show);
  const every = model.pages.find(lists('all'));
  if (every) return { page: every, label: 'All posts' };
  const latest = model.pages.find(lists('latest'));
  return latest ? { page: latest, label: 'Latest posts' } : undefined;
}

function postHead(post: Post, context: ViewContext): Element {
  const cover = post.cover ? context.src(post.cover) : undefined;
  const meta = [longDate(post.date), post.author].filter(Boolean).join(' · ');
  return h('header', { class: 'b phead' }, meta ? h('p', { class: 'meta' }, meta) : null, h('h1', null, post.title || 'Untitled'), post.summary ? h('p', { class: 'lead' }, post.summary) : null, cover ? h('img', { class: 'cover', src: cover, alt: '' }) : null);
}

function postFoot(model: PageModel, post: Post, context: ViewContext): Element[] {
  const tags = tagsOf(post);
  const home = postsHome(model);
  const order = [...context.site.posts].reverse();
  const index = order.findIndex((entry) => entry.path === postPath(post));
  const before = index > 0 ? order[index - 1] : undefined;
  const after = index >= 0 ? order[index + 1] : undefined;
  return [
    ...(tags.length > 0 ? [h('p', { class: 'b tags' }, tags.join(' · '))] : []),
    ...(before || after || home
      ? [
          h(
            'nav',
            { class: 'b pg', 'aria-label': 'More posts' },
            before ? h('a', { href: `${before.path}/`, rel: 'prev' }, `← ${before.title || 'Untitled'}`) : h('span', null),
            home ? h('a', { href: home.page.path === '/' ? '/' : `${home.page.path}/` }, home.label) : h('span', null),
            after ? h('a', { href: `${after.path}/`, rel: 'next' }, `${after.title || 'Untitled'} →`) : h('span', null),
          ),
        ]
      : []),
  ];
}

/** The parts of a page that are not its blocks, for the editor to draw around them. */
export function pageChrome(model: PageModel, siteName: string, context: ViewContext, post?: Post): { top: Element | null; head: Element | null; foot: Element[]; bottom: Element | null } {
  return { top: siteHeader(model, siteName, context), head: post ? postHead(post, context) : null, foot: post ? postFoot(model, post, context) : [], bottom: siteFooter(model) };
}

interface Drawn {
  title: string;
  description: string;
  /** Everything inside `<body>`. */
  body: string;
}

function drawRoute(model: PageModel, route: Route, siteName: string, context: Omit<ViewContext, 'at'>): Drawn {
  const at: ViewContext = { ...context, at: { path: route.kind === 'page' ? (route.entry as Page).path : route.path, kind: route.kind, postsPage: route.postsPage } };
  const name = siteTitle(model, siteName);
  const blocks = route.entry.blocks.map((block) => viewBlock(block, at)).filter((part): part is Element => part !== null);
  const parts = route.kind === 'post' ? [postHead(route.entry as Post, at), ...blocks, ...postFoot(model, route.entry as Post, at)] : blocks;
  const own = route.entry.title;
  const first = route.kind === 'page' && route.entry === model.pages[0];
  const title = (first || !own ? name : `${own} · ${name}`) + (route.postsPage > 1 ? ` · Page ${route.postsPage}` : '');
  const description = route.kind === 'post' ? (route.entry as Post).summary : (route.entry as Page).description;
  const body = [siteHeader(model, siteName, at), h('main', null, ...parts.flatMap((part) => ['\n', part]), '\n'), siteFooter(model)]
    .filter((part): part is Element => part !== null)
    .map(toHtml)
    .join('\n');
  return { title, description, body };
}

function documentHtml(page: Drawn, style: { inline: string } | { href: string }, script: boolean, icon?: string): string {
  const description = (page.description ? `\n<meta name="description" content="${escapeHtml(page.description)}">` : '') + (icon ? `\n<link rel="icon" href="${escapeHtml(icon)}">` : '');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeText(page.title)}</title>${description}
${'inline' in style ? `<style>${style.inline}</style>` : `<link rel="stylesheet" href="${style.href}">`}
</head>
<body>
${page.body}${script ? `\n<script src="${WIDGET_SCRIPT_PATH}" defer></script>` : ''}
</body>
</html>
`;
}

function usedTypes(model: PageModel): BlockType[] {
  const used = new Set<BlockType>();
  for (const entry of [...model.pages, ...model.posts]) for (const block of entry.blocks) used.add(block.type);
  return [...used];
}

const styleOf = (model: PageModel): StyleSource => ({ theme: model.theme, accent: model.site.accent, font: model.site.font });

function notFound(model: PageModel, siteName: string, context: Omit<ViewContext, 'at'>): Drawn {
  const at: ViewContext = { ...context, at: { path: '/404', kind: 'page', postsPage: 1 } };
  const name = siteTitle(model, siteName);
  const main = h('main', null, '\n', h('div', { class: 'b' }, h('h1', null, 'Nothing here'), h('p', { class: 'lead' }, h('a', { href: '/' }, `Back to ${name}`))), '\n');
  return { title: `Not found · ${name}`, description: '', body: [siteHeader(model, siteName, at), main, siteFooter(model)].filter((part): part is Element => part !== null).map(toHtml).join('\n') };
}

/** The address an image reference is shown from on the published site: the site's own path, or the other address. */
const publishedSrc = (stored: ReadonlySet<string>) => (ref: string): string | undefined => (isSiteImage(ref) ? (stored.has(ref) ? ref : undefined) : browserUrl(ref));

/**
 * The files of a site built in the editor: a page for every address, a not-found page, the model
 * for later editing, and the images the site stores. A site of one page carries its styles inside
 * the page; a larger one shares one stylesheet. The same model always gives the same bytes.
 */
export function renderSite(model: PageModel, siteName: string, assets: readonly SiteAsset[], options: RenderOptions = {}): SiteFile[] {
  const tidy = tidyPageModel(model);
  const byPath = new Map(assets.map((asset) => [asset.path, asset]));
  const images = imagePaths(tidy).flatMap((path) => byPath.get(path) ?? []);
  const context = { src: publishedSrc(new Set(images.map((image) => image.path))), site: siteView(tidy), network: options.network ?? 'mainnet' };
  const routes = siteRoutes(tidy);
  const drawn = routes.map((route) => drawRoute(tidy, route, siteName, context));
  const missing = notFound(tidy, siteName, context);
  const types = usedTypes(tidy);
  const network = context.network;
  const scriptedPage = (blocks: Block[]): boolean => options.widgetScript !== undefined && blocks.some((block) => needsScript(block, network));
  const scripted = [...tidy.pages, ...tidy.posts].some((entry) => scriptedPage(entry.blocks));
  const social = scripted && options.socialScripts !== undefined && socialReady(network) && usesSocial(tidy);
  const files: SiteFile[] = [];
  let style: { inline: string } | { href: string } | undefined;
  if (routes.length > 1) {
    const css = pageStylesheet(styleOf(tidy), types, [...drawn, missing].map((page) => page.body).join('\n'));
    const bytes = utf8.encode(css);
    const path = `/style-${sha256Hex(bytes).slice(0, 10)}.css`;
    style = { href: path };
    files.push({ path, bytes, type: 'text/css; charset=utf-8' });
  }
  const icon = tidy.site.logo ? context.src(tidy.site.logo) : undefined;
  const page = (one: Drawn, script: boolean): Uint8Array => utf8.encode(documentHtml(one, style ?? { inline: pageStylesheet(styleOf(tidy), types, one.body) }, script, icon));
  return [
    ...routes.map((route, index) => ({ path: route.file, bytes: page(drawn[index] as Drawn, scriptedPage(route.entry.blocks)) })),
    { path: '/404.html', bytes: page(missing, false) },
    ...files,
    { path: PAGE_MODEL_PATH, bytes: utf8.encode(serializePageModel(tidy)) },
    ...(scripted ? [{ path: WIDGET_SCRIPT_PATH, bytes: utf8.encode(options.widgetScript as string), type: 'text/javascript; charset=utf-8' }] : []),
    ...(social ? socialFiles(options.socialScripts as SocialScripts) : []),
    ...images.map((image) => ({ path: image.path, bytes: image.bytes, type: image.type })),
  ];
}

/** The SDK, named by hash and fetched from npm mirrors, and the three parts of the script that use it. */
function socialFiles(scripts: SocialScripts): SiteFile[] {
  const type = 'text/javascript; charset=utf-8';
  return [
    { path: WIDGET_PATHS.social, bytes: utf8.encode(scripts.social), type },
    { path: WIDGET_PATHS.read, bytes: utf8.encode(scripts.read), type },
    { path: WIDGET_PATHS.write, bytes: utf8.encode(scripts.write), type },
    { path: WIDGET_PATHS.sdk, bytes: new Uint8Array(0), type, npm: WIDGET_SDK },
  ];
}

/** The home page alone, as one document. `src` maps image references to the addresses to show them from. */
export function renderHomePage(model: PageModel, siteName: string, src?: (ref: string) => string | undefined, network: DashNetwork = 'mainnet'): string {
  const tidy = tidyPageModel(model);
  const route = siteRoutes(tidy)[0];
  if (!route) return '';
  const context = { src: src ?? publishedSrc(new Set(imagePaths(tidy))), site: siteView(tidy), network };
  const page = drawRoute(tidy, route, siteName, context);
  return documentHtml(page, { inline: pageStylesheet(styleOf(tidy), usedTypes(tidy), page.body) }, false);
}

/**
 * How a link inside the preview names the preview itself. A bare `#section` would be resolved
 * against the builder's own address, which the frame takes from the page around it, and leave the preview.
 */
const HERE = 'about:srcdoc';

const SPOT = /(<[a-z][^<>]*?) id="([^"]+)"/g;

const anchorOf = (path: string): string => `p${path.replace(/[^a-z0-9]+/g, '-').replace(/-$/, '') || '-home'}`;

/**
 * The whole site in one document that needs no scripts: every page is a section, and a link to a
 * page of the site shows that section. It is what the builder previews, where scripts do not run.
 * `start` is the address of the page to open on.
 */
export function renderPreview(model: PageModel, siteName: string, src: (ref: string) => string | undefined, start = '/', network: DashNetwork = 'mainnet'): string {
  const tidy = tidyPageModel(model);
  const routes = siteRoutes(tidy);
  if (routes.length === 0) return '';
  const context = { src: (ref: string) => (isSiteImage(ref) ? src(ref) : browserUrl(ref)), site: siteView(tidy), network, still: true };
  // `/a-b` and `/a/b` would both be `p-a-b`: the later one takes a number.
  const known = new Map<string, string>();
  const taken = new Set<string>();
  for (const route of routes) {
    let anchor = anchorOf(route.path);
    for (let n = 2; taken.has(anchor); n++) anchor = `${anchorOf(route.path)}-${n}`;
    taken.add(anchor);
    known.set(route.path, anchor);
  }
  const opening = known.get(start === '/' ? '/' : start.replace(/\/$/, '')) ?? known.get('/') ?? (known.values().next().value as string);
  // Every page is in one document here, so a heading's name is kept apart from the same name on another page.
  const drawn = routes.map((route) => {
    const body = drawRoute(tidy, route, siteName, context).body;
    return { anchor: known.get(route.path) as string, body, spots: new Set([...body.matchAll(SPOT)].map((match) => match[2] as string)) };
  });
  const spots = new Map(drawn.map((page) => [page.anchor, page.spots]));
  const place = (anchor: string, spot: string | undefined): string => (spot && spots.get(anchor)?.has(spot) ? `${anchor}--${spot}` : anchor);
  const body = drawn
    .map(({ anchor, body }) => {
      const linked = body
        .replace(SPOT, (_, tag: string, spot: string) => `${tag} id="${anchor}--${spot}"`)
        .replace(/ href="#([^"]*)"/g, (_, spot: string) => ` href="#${place(anchor, spot)}"`)
        .replace(/ href="(\/[^"#?]*)(?:#([^"]*))?"/g, (whole, path: string, spot: string | undefined) => {
          const target = known.get(path === '/' ? '/' : path.replace(/\/$/, ''));
          return target ? ` href="#${place(target, spot)}"` : whole;
        });
      return `<section class="pv" id="${anchor}">\n${linked}\n</section>`;
    })
    .join('\n');
  const css = `${pageStylesheet(styleOf(tidy), usedTypes(tidy), body)}${STILL_CSS}.pv{display:none}.pv:target,.pv:has(:target){display:block}body:not(:has(.pv:target,.pv :target)) #${opening}{display:block}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<base target="_blank">
<title>${escapeText(siteTitle(tidy, siteName))}</title>
<style>${css}</style>
</head>
<body>
${body.replace(/ href="#/g, ` target="_self" href="${HERE}#`)}
</body>
</html>
`;
}

/** A sentence about a site, for where the builder lists what is being made. */
export function describeSite(model: PageModel): string {
  const pages = model.pages.length;
  const posts = model.posts.length;
  const blocks = [...model.pages, ...model.posts].reduce((sum, entry) => sum + entry.blocks.length, 0);
  if (blocks === 0 && posts === 0) return '';
  const count = (n: number, one: string): string => `${n === 1 ? 'one' : n} ${one}${n === 1 ? '' : 's'}`;
  return [count(pages, 'page'), posts > 0 ? count(posts, 'post') : '', count(blocks, 'block')].filter(Boolean).join(', ');
}
