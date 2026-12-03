import { safeUrl } from '../template.js';
import { cleanRichText } from './markup.js';
import { isTheme, type Theme } from './theme.js';

export const PAGE_MODEL_VERSION = 3;
/** Where a built site keeps its model, so the owner can open it again for editing. */
export const PAGE_MODEL_PATH = '/dash-site.json';
export const IMAGE_PATH = /^\/images\/[a-z0-9][a-z0-9-]{0,63}\.(webp|jpg|png|gif)$/;
export const MAX_BLOCKS = 100;
export const MAX_PAGES = 40;
export const MAX_POSTS = 200;
/** Every post lives under this folder. */
export const POSTS_PREFIX = '/blog';
const MAX_URL = 2048;
const MAX_RICH = 20000;
const SEGMENT = '[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?';
const PAGE_PATH = new RegExp(`^/(?:${SEGMENT}(?:/${SEGMENT}){0,2})?$`);
const SLUG = new RegExp(`^${SEGMENT}$`);
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const COLOR = /^#[0-9a-f]{6}$/;
/** A DPNS label as its owner spells it. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9-]{1,61}[A-Za-z0-9]$/;
/** First path segments a page cannot take: the site's own folders, and the pages a post list adds. */
const RESERVED = new Set(['images', 'page']);

type Field =
  | { kind: 'text'; max: number }
  | { kind: 'code'; max: number }
  | { kind: 'rich' }
  | { kind: 'url' }
  | { kind: 'image' }
  | { kind: 'media' }
  | { kind: 'color' }
  | { kind: 'path' }
  | { kind: 'slug' }
  | { kind: 'date' }
  | { kind: 'name' }
  | { kind: 'choice'; options: readonly [string, ...string[]] }
  | { kind: 'list'; max: number; item: Record<string, Field> };

const text = (max: number) => ({ kind: 'text', max }) as const;
const RICH = { kind: 'rich' } as const;
const URL_FIELD = { kind: 'url' } as const;
const IMAGE = { kind: 'image' } as const;
const MEDIA = { kind: 'media' } as const;
/** The first option is the default, and is left out of the stored model. */
const choice = <const O extends readonly [string, ...string[]]>(...options: O) => ({ kind: 'choice', options }) as const;
const list = <T extends Record<string, Field>>(max: number, item: T) => ({ kind: 'list', max, item }) as const;
const ALIGN = choice('left', 'center');

export const SCHEMAS = {
  header: { image: IMAGE, name: text(120), tagline: text(300), align: ALIGN },
  hero: { eyebrow: text(80), title: text(160), text: text(500), cta: text(60), ctaUrl: URL_FIELD, more: text(60), moreUrl: URL_FIELD, image: IMAGE, look: choice('plain', 'tint', 'accent'), align: choice('center', 'left') },
  heading: { text: text(160), sub: text(400), anchor: text(40), align: ALIGN },
  text: { body: RICH },
  links: { items: list(40, { label: text(120), url: URL_FIELD }), style: choice('list', 'buttons', 'inline') },
  image: { src: IMAGE, alt: text(300), caption: text(300), size: choice('normal', 'wide', 'small') },
  gallery: { items: list(24, { src: IMAGE, alt: text(300), caption: text(200) }), columns: choice('3', '2', '4') },
  split: { image: IMAGE, title: text(160), body: RICH, cta: text(60), ctaUrl: URL_FIELD, side: choice('right', 'left') },
  cards: { items: list(12, { image: IMAGE, title: text(120), text: text(600), url: URL_FIELD }), style: choice('plain', 'boxed') },
  stats: { items: list(8, { value: text(24), label: text(80) }) },
  quote: { text: text(800), name: text(80), role: text(120) },
  faq: { items: list(30, { q: text(240), a: text(2000) }) },
  prices: { title: text(120), items: list(40, { name: text(120), text: text(300), price: text(40) }) },
  timeline: { items: list(40, { when: text(60), title: text(160), text: text(600) }) },
  button: { label: text(80), url: URL_FIELD, style: choice('solid', 'outline'), align: ALIGN },
  video: { url: MEDIA, poster: IMAGE, caption: text(300) },
  embed: { url: MEDIA, title: text(120), height: choice('medium', 'short', 'tall', 'page') },
  posts: { title: text(120), show: choice('all', 'latest'), count: choice('6', '3', '9', '12', '24'), style: choice('list', 'cards') },
  menu: { style: choice('row', 'list') },
  pager: {},
  callout: { tone: choice('note', 'tip', 'warning'), title: text(120), text: text(800) },
  code: { code: { kind: 'code', max: 12000 }, caption: text(200) },
  pay: { to: text(120), amount: text(20), label: text(80), note: text(240), look: choice('card', 'button') },
  chain: { title: text(120), look: choice('cards', 'line') },
  comments: { title: text(120), order: choice('newest', 'oldest'), count: choice('10', '5', '20', '50'), thread: text(63) },
  poll: { question: text(300), options: list(8, { label: text(100) }), closes: { kind: 'date' } },
  signin: { label: text(60) },
  divider: {},
  spacer: { size: choice('medium', 'small', 'large') },
  footer: { text: text(300) },
} as const satisfies Record<string, Record<string, Field>>;

const SITE_SCHEMA_V2 = {
  title: text(80),
  logo: IMAGE,
  nav: choice('auto', 'none'),
  links: list(8, { label: text(60), url: URL_FIELD }),
  footer: text(400),
  accent: { kind: 'color' },
  font: choice('theme', 'sans', 'serif', 'mono', 'round', 'mix'),
} as const satisfies Record<string, Field>;

/** At most this many moderators and invited commenters: each is a document the owner pays for. */
export const MAX_MODERATORS = 16;
export const MAX_INVITED = 100;

/**
 * Version 3 adds who may comment: the mode, and Dash names (labels, without `.dash`) of moderators
 * and invited commenters. Publishing writes them to Platform, which is what readers go by.
 */
export const SITE_SCHEMA = {
  ...SITE_SCHEMA_V2,
  comments: choice('open', 'approve', 'invited'),
  moderators: list(MAX_MODERATORS, { name: { kind: 'name' } }),
  invited: list(MAX_INVITED, { name: { kind: 'name' } }),
} as const satisfies Record<string, Field>;

/** The blocks version 3 added: they need the social contract. */
export const V3_BLOCKS: ReadonlySet<string> = new Set(['comments', 'poll', 'signin']);

const PAGE_SCHEMA = { path: { kind: 'path' }, title: text(120), description: text(300), menu: choice('show', 'hide') } as const satisfies Record<string, Field>;
const POST_SCHEMA = { slug: { kind: 'slug' }, title: text(160), date: { kind: 'date' }, summary: text(400), cover: IMAGE, tags: text(160), author: text(80) } as const satisfies Record<string, Field>;

export type BlockType = keyof typeof SCHEMAS;
export const BLOCK_TYPES = Object.keys(SCHEMAS) as BlockType[];

type ValueOf<F> = F extends { kind: 'list'; item: infer I } ? Array<PropsOf<I>> : F extends { kind: 'choice'; options: readonly (infer O)[] } ? O : string;
type PropsOf<S> = { -readonly [K in keyof S]: ValueOf<S[K]> };
export type BlockProps<T extends BlockType = BlockType> = PropsOf<(typeof SCHEMAS)[T]>;
export type Block<T extends BlockType = BlockType> = T extends BlockType ? { type: T; props: BlockProps<T> } : never;
export type SiteSettings = PropsOf<typeof SITE_SCHEMA>;
export type Page = PropsOf<typeof PAGE_SCHEMA> & { blocks: Block[] };
export type Post = PropsOf<typeof POST_SCHEMA> & { blocks: Block[] };

export interface PageModel {
  v: typeof PAGE_MODEL_VERSION;
  theme: Theme;
  site: SiteSettings;
  /** In menu order. The first is the home page, at `/`. */
  pages: Page[];
  /** Blog posts, in any order: they are shown newest first. */
  posts: Post[];
}

export class PageModelError extends Error {
  constructor(where: string, problem: string) {
    super(`${where}: ${problem}`);
    this.name = 'PageModelError';
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isBlockType = (value: unknown): value is BlockType => typeof value === 'string' && Object.hasOwn(SCHEMAS, value);

/** An image kept elsewhere, or a video or a page to embed: an `https://` or `ipfs://` address. */
export function mediaUrl(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length > MAX_URL || /[\s"'<>`\\]/.test(trimmed)) return undefined;
  if (/^ipfs:\/\/[A-Za-z0-9]{32,128}(\/[^\s]*)?$/.test(trimmed)) return trimmed;
  if (!/^https:\/\/[^/\s]+\.[^/\s]+/i.test(trimmed)) return undefined;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' && !url.username && !url.password ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

/** A link's address: whatever `safeUrl` takes, a place on the same page (`#prices`), or a Dash payment address. */
export function linkUrl(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length > MAX_URL) return undefined;
  if (/^#[A-Za-z0-9][\w-]{0,63}$/.test(trimmed) || /^(dash|tel):[^\s"'<>]+$/i.test(trimmed)) return trimmed;
  return safeUrl(trimmed);
}

export const isSiteImage = (value: string): boolean => IMAGE_PATH.test(value);

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new PageModelError(where, `unknown field "${key}"`);
}

function readValue(field: Field, value: unknown, where: string): unknown {
  if (field.kind === 'list') {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new PageModelError(where, 'not a list');
    if (value.length > field.max) throw new PageModelError(where, `more than ${field.max} items`);
    return value.map((item, index) => readProps(field.item, item, `${where}[${index}]`));
  }
  if (field.kind === 'choice') {
    if (value === undefined) return field.options[0];
    if (typeof value !== 'string' || !field.options.includes(value)) throw new PageModelError(where, `not one of ${field.options.join(', ')}`);
    return value;
  }
  if (value === undefined) return field.kind === 'path' ? '/' : '';
  if (typeof value !== 'string') throw new PageModelError(where, 'not text');
  switch (field.kind) {
    case 'text':
    case 'code':
      if (value.length > field.max) throw new PageModelError(where, `longer than ${field.max} characters`);
      return value;
    case 'rich':
      if (value.length > MAX_RICH) throw new PageModelError(where, `longer than ${MAX_RICH} characters`);
      return cleanRichText(value);
    case 'url':
      if (value.trim() !== '' && !linkUrl(value)) throw new PageModelError(where, 'not a web, mail or site address');
      return value;
    case 'image':
      if (value !== '' && !isSiteImage(value) && !mediaUrl(value)) throw new PageModelError(where, 'not an image of this site, or an https or ipfs address');
      return value;
    case 'media':
      if (value !== '' && !mediaUrl(value)) throw new PageModelError(where, 'not an https or ipfs address');
      return value;
    case 'color':
      if (value !== '' && !COLOR.test(value)) throw new PageModelError(where, 'not a colour such as #0b5cad');
      return value;
    case 'path':
      if (!PAGE_PATH.test(value)) throw new PageModelError(where, 'not a page address such as /about');
      return value;
    case 'slug':
      if (!SLUG.test(value)) throw new PageModelError(where, 'not a short name of lowercase letters, digits and hyphens');
      return value;
    case 'date':
      if (value !== '' && !DATE.test(value)) throw new PageModelError(where, 'not a date such as 2026-12-31');
      return value;
    case 'name':
      if (value !== '' && !NAME.test(value)) throw new PageModelError(where, 'not a Dash name such as alice');
      return value;
  }
}

function readProps(schema: Record<string, Field>, value: unknown, where: string, extra: readonly string[] = []): Record<string, unknown> {
  if (value === undefined) value = {};
  if (!isRecord(value)) throw new PageModelError(where, 'not an object');
  onlyKeys(value, [...Object.keys(schema), ...extra], where);
  const props: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema)) props[key] = readValue(field, value[key], `${where}.${key}`);
  return props;
}

function readBlock(value: unknown, where: string, version: number): Block {
  if (!isRecord(value)) throw new PageModelError(where, 'not a block');
  onlyKeys(value, ['type', 'props'], where);
  if (!isBlockType(value.type) || (version === 2 && V3_BLOCKS.has(value.type))) throw new PageModelError(where, `unknown block type ${JSON.stringify(value.type)}`);
  return { type: value.type, props: readProps(SCHEMAS[value.type], value.props, `${where}.props`) } as Block;
}

function readBlocks(value: unknown, where: string, repair: boolean, version: number): Block[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new PageModelError(where, 'not a list of blocks');
  if (value.length > MAX_BLOCKS) throw new PageModelError(where, `more than ${MAX_BLOCKS} blocks`);
  const blocks: Block[] = [];
  value.forEach((block, index) => {
    try {
      blocks.push(readBlock(block, `${where}[${index}]`, version));
    } catch (error) {
      if (!repair) throw error;
    }
  });
  return blocks;
}

function readEntries<T>(value: unknown, schema: Record<string, Field>, where: string, max: number, repair: boolean, version: number): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new PageModelError(where, 'not a list');
  if (value.length > max) throw new PageModelError(where, `more than ${max} entries`);
  const entries: T[] = [];
  value.forEach((entry, index) => {
    const at = `${where}[${index}]`;
    try {
      const props = readProps(schema, entry, at, ['blocks']);
      entries.push({ ...props, blocks: readBlocks((entry as Record<string, unknown>).blocks, `${at}.blocks`, repair, version) } as T);
    } catch (error) {
      if (!repair) throw error;
    }
  });
  return entries;
}

/**
 * Reads a model from parsed JSON, in any version up to this builder's. It may come from a published
 * site, so anything unexpected is refused. With `repair`, a block, page or post that fails is
 * dropped instead (for drafts kept in this browser).
 */
export function readPageModel(value: unknown, options: { repair?: boolean } = {}): PageModel {
  const repair = options.repair === true;
  if (!isRecord(value)) throw new PageModelError('page', 'not an object');
  if (typeof value.v === 'number' && Number.isInteger(value.v) && value.v > PAGE_MODEL_VERSION) throw new PageModelError('page.v', `version ${value.v} was made with a newer builder than this one; reload the builder to get the latest`);
  if (value.v !== 1 && value.v !== 2 && value.v !== PAGE_MODEL_VERSION) throw new PageModelError('page.v', `version ${JSON.stringify(value.v)} is not supported`);
  if (typeof value.theme !== 'string' || !isTheme(value.theme)) throw new PageModelError('page.theme', `unknown theme ${JSON.stringify(value.theme)}`);
  let model: PageModel;
  if (value.v === 1) {
    onlyKeys(value, ['v', 'theme', 'pages'], 'page');
    if (!isRecord(value.pages)) throw new PageModelError('page.pages', 'not an object');
    onlyKeys(value.pages, ['/'], 'page.pages');
    const home = value.pages['/'];
    if (!Array.isArray(home)) throw new PageModelError('page.pages["/"]', 'not a list of blocks');
    const blocks = readBlocks(home, 'page.pages["/"]', repair, 1);
    model = { ...emptyPageModel(value.theme), pages: blocks.length > 0 ? [newPage('/', '', blocks)] : [] };
  } else {
    onlyKeys(value, ['v', 'theme', 'site', 'pages', 'posts'], 'page');
    model = {
      v: PAGE_MODEL_VERSION,
      theme: value.theme,
      site: { ...tidyProps(SITE_SCHEMA, {}), ...readProps(value.v === 2 ? SITE_SCHEMA_V2 : SITE_SCHEMA, value.site, 'page.site') } as SiteSettings,
      pages: readEntries<Page>(value.pages, PAGE_SCHEMA, 'page.pages', MAX_PAGES, repair, value.v),
      posts: readEntries<Post>(value.posts, POST_SCHEMA, 'page.posts', MAX_POSTS, repair, value.v),
    };
    const paths = model.pages.map((page) => page.path);
    const slugs = model.posts.map((post) => post.slug);
    if (!repair) {
      if (model.pages.length > 0 && paths[0] !== '/') throw new PageModelError('page.pages[0].path', 'the first page is the home page, at /');
      if (new Set(paths).size !== paths.length) throw new PageModelError('page.pages', 'two pages share an address');
      if (new Set(slugs).size !== slugs.length) throw new PageModelError('page.posts', 'two posts share a name');
      const taken = paths.find((path) => !pathIsFree(path));
      if (taken) throw new PageModelError('page.pages', `${taken} is an address the site keeps for itself`);
    }
  }
  return tidyPageModel(model);
}

/** Rich text cut so that its cleaned form, which closes what the cut left open, still fits. */
function fitRichText(value: string): string {
  const cleaned = (keep: number): string => cleanRichText(value.slice(0, keep)).trim();
  const whole = cleaned(value.length);
  if (whole.length <= MAX_RICH) return whole;
  let fits = '';
  let low = 0;
  let high = Math.min(value.length, MAX_RICH) + 1;
  while (high - low > 1) {
    const keep = (low + high) >> 1;
    const clean = cleaned(keep);
    if (clean.length <= MAX_RICH) {
      fits = clean;
      low = keep;
    } else high = keep;
  }
  return fits;
}

const SLUG_MAX = 63;

/** A page address or a post's short name from whatever was typed: `About us` gives `about-us`. */
export function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '');
}

function tidyPath(value: string): string {
  const segments = value.split('/').map(slugify).filter(Boolean).slice(0, 3);
  return `/${segments.join('/')}`;
}

/** `value` cut to `max`, without leaving half of a character that takes two units, such as an emoji. */
function clip(value: string, max: number): string {
  const cut = value.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

function tidyValue(field: Field, value: unknown): unknown {
  if (field.kind === 'list') return Array.isArray(value) ? value.slice(0, field.max).map((item) => tidyProps(field.item, item)) : [];
  if (field.kind === 'choice') return typeof value === 'string' && field.options.includes(value) ? value : field.options[0];
  if (typeof value !== 'string') return field.kind === 'path' ? '/' : '';
  switch (field.kind) {
    case 'text':
      return clip(value.trim(), field.max);
    case 'code':
      return clip(value.replace(/\r\n?/g, '\n').replace(/\s+$/, ''), field.max);
    case 'rich':
      return fitRichText(value);
    case 'url':
      return linkUrl(value) ? value.trim() : '';
    case 'image':
      return isSiteImage(value) ? value : (mediaUrl(value) ?? '');
    case 'media':
      return mediaUrl(value) ?? '';
    case 'color':
      return COLOR.test(value.trim().toLowerCase()) ? value.trim().toLowerCase() : '';
    case 'path':
      return tidyPath(value);
    case 'slug':
      return slugify(value);
    case 'date':
      return DATE.test(value.trim()) ? value.trim() : '';
    case 'name':
      return dashName(value) ?? '';
  }
}

/** A Dash name as its label, `.dash` and spaces dropped, or nothing when it is not one. */
export function dashName(value: string): string | undefined {
  const label = value.trim().replace(/\.dash$/i, '');
  return NAME.test(label) ? label : undefined;
}

/** The names of a list once each, by their normalized form, without the empty ones and those in `taken`. */
function namesOnce(list: Array<{ name: string }>, taken: Set<string> = new Set()): Array<{ name: string }> {
  return list.filter(({ name }) => {
    const key = name.toLowerCase().replace(/[il]/g, '1').replace(/o/g, '0');
    if (!name || taken.has(key)) return false;
    taken.add(key);
    return true;
  });
}

function tidyProps(schema: Record<string, Field>, value: unknown): Record<string, unknown> {
  const source = isRecord(value) ? value : {};
  const props: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema)) props[key] = tidyValue(field, source[key]);
  return props;
}

function tidyBlocks(value: unknown): Block[] {
  return (Array.isArray(value) ? value : [])
    .filter((block): block is { type: BlockType; props?: unknown } => isRecord(block) && isBlockType(block.type))
    .slice(0, MAX_BLOCKS)
    .map((block) => ({ type: block.type, props: tidyProps(SCHEMAS[block.type], block.props) }) as Block);
}

/** Whether a page may live at `path`: not in a folder the site keeps for itself, and not among the posts. */
function pathIsFree(path: string): boolean {
  const first = path.split('/')[1] ?? '';
  return !RESERVED.has(first) && !path.startsWith(`${POSTS_PREFIX}/`) && !/\/page\/\d+$/.test(path);
}

/**
 * `wanted`, or `wanted-2`, `wanted-3`… until `taken` does not have it; then it is added to `taken`.
 * The result is one `slugify` leaves alone, so an address never changes the next time the model is tidied.
 */
function unique(wanted: string, taken: Set<string>): string {
  let name = wanted;
  for (let n = 2; taken.has(name); n++) {
    const suffix = `-${n}`;
    name = `${wanted.slice(0, SLUG_MAX - suffix.length).replace(/[-/]+$/, '')}${suffix}`;
  }
  taken.add(name);
  return name;
}

interface Loose {
  theme?: unknown;
  site?: unknown;
  pages?: unknown;
  posts?: unknown;
}

/**
 * The model as it is published: text trimmed, rich text cleaned, unsafe addresses left out, every
 * page and post at an address of its own, and fields in a fixed order. Takes anything shaped like
 * a model, such as the editor's state.
 */
export function tidyPageModel(model: Loose): PageModel {
  const theme: Theme = typeof model.theme === 'string' && isTheme(model.theme) ? model.theme : 'auto';
  const paths = new Set<string>();
  const pages = (Array.isArray(model.pages) ? model.pages : []).slice(0, MAX_PAGES).map((entry, index) => {
    const source = isRecord(entry) ? entry : {};
    const props = tidyProps(PAGE_SCHEMA, source) as PropsOf<typeof PAGE_SCHEMA>;
    const titled = `/${slugify(props.title) || 'page'}`;
    const fallback = pathIsFree(titled) ? titled : `${titled}-1`;
    const wanted = index === 0 ? '/' : props.path === '/' || !pathIsFree(props.path) ? fallback : props.path;
    return { ...props, path: unique(wanted, paths), blocks: tidyBlocks(source.blocks) };
  });
  const slugs = new Set<string>(['page']);
  const posts = (Array.isArray(model.posts) ? model.posts : []).slice(0, MAX_POSTS).map((entry) => {
    const source = isRecord(entry) ? entry : {};
    const props = tidyProps(POST_SCHEMA, source) as PropsOf<typeof POST_SCHEMA>;
    return { ...props, slug: unique(props.slug || slugify(props.title) || 'post', slugs), blocks: tidyBlocks(source.blocks) };
  });
  const site = tidyProps(SITE_SCHEMA, model.site) as SiteSettings;
  const taken = new Set<string>();
  site.moderators = namesOnce(site.moderators, taken);
  site.invited = namesOnce(site.invited, taken);
  return { v: PAGE_MODEL_VERSION, theme, site, pages, posts };
}

function compact(schema: Record<string, Field>, props: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema)) {
    const value = props[key];
    if (field.kind === 'list') {
      if (Array.isArray(value) && value.length > 0) out[key] = value.map((item) => compact(field.item, item as Record<string, unknown>));
    } else if (field.kind === 'choice') {
      if (value !== field.options[0]) out[key] = value;
    } else if (value !== '') out[key] = value;
  }
  return out;
}

const compactBlocks = (blocks: Block[]): unknown[] =>
  blocks.map((block) => {
    const props = compact(SCHEMAS[block.type], block.props as Record<string, unknown>);
    return Object.keys(props).length > 0 ? { type: block.type, props } : { type: block.type };
  });

/** Whether a model holds anything version 2 cannot: a block for comments, polls or signing in, or who may comment. */
export function needsVersion3(model: PageModel): boolean {
  const site = model.site;
  return site.comments !== 'open' || site.moderators.length > 0 || site.invited.length > 0 || [...model.pages, ...model.posts].some((entry) => entry.blocks.some((block) => V3_BLOCKS.has(block.type)));
}

/**
 * Canonical JSON for a model: the same site always gives the same bytes. Empty fields and defaults
 * are left out. A model that needs nothing of version 3 is written as version 2, so that a builder
 * of version 2 still opens it.
 */
export function serializePageModel(model: PageModel): string {
  const tidy = tidyPageModel(model);
  const site = compact(SITE_SCHEMA, tidy.site);
  return JSON.stringify({
    v: needsVersion3(tidy) ? 3 : 2,
    theme: tidy.theme,
    ...(Object.keys(site).length > 0 ? { site } : {}),
    pages: tidy.pages.map((page) => ({ ...compact(PAGE_SCHEMA, page), path: page.path, blocks: compactBlocks(page.blocks) })),
    ...(tidy.posts.length > 0 ? { posts: tidy.posts.map((post) => ({ ...compact(POST_SCHEMA, post), blocks: compactBlocks(post.blocks) })) } : {}),
  });
}

export function emptyPageModel(theme: Theme = 'auto'): PageModel {
  return { v: PAGE_MODEL_VERSION, theme, site: tidyProps(SITE_SCHEMA, {}) as SiteSettings, pages: [], posts: [] };
}

/** Nothing to publish yet: no page has a block, and there are no posts. */
export const isBlankModel = (model: PageModel): boolean => model.pages.every((page) => page.blocks.length === 0) && model.posts.length === 0;

export function newBlock<T extends BlockType>(type: T, props: Partial<BlockProps<T>> = {}): Block<T> {
  return { type, props: { ...tidyProps(SCHEMAS[type], {}), ...props } } as unknown as Block<T>;
}

export function newPage(path: string, title: string, blocks: Block[] = [], more: Partial<Page> = {}): Page {
  return { ...(tidyProps(PAGE_SCHEMA, {}) as PropsOf<typeof PAGE_SCHEMA>), path, title, ...more, blocks };
}

export function newPost(slug: string, title: string, blocks: Block[] = [], more: Partial<Post> = {}): Post {
  return { ...(tidyProps(POST_SCHEMA, {}) as PropsOf<typeof POST_SCHEMA>), slug, title, ...more, blocks };
}

function eachImage(schema: Record<string, Field>, props: Record<string, unknown>, visit: (ref: string) => void): void {
  for (const [key, field] of Object.entries(schema)) {
    const value = props[key];
    if (field.kind === 'image' && typeof value === 'string' && value) visit(value);
    else if (field.kind === 'list' && Array.isArray(value)) for (const item of value) eachImage(field.item, item as Record<string, unknown>, visit);
  }
}

/** Paths of the images the site stores that the model refers to, in page order. Images kept at other addresses are not among them. */
export function imagePaths(model: PageModel): string[] {
  const paths: string[] = [];
  const visit = (ref: string): void => {
    if (isSiteImage(ref) && !paths.includes(ref)) paths.push(ref);
  };
  eachImage(SITE_SCHEMA, model.site, visit);
  for (const page of model.pages) for (const block of page.blocks) eachImage(SCHEMAS[block.type], block.props as Record<string, unknown>, visit);
  for (const post of model.posts) {
    if (post.cover) visit(post.cover);
    for (const block of post.blocks) eachImage(SCHEMAS[block.type], block.props as Record<string, unknown>, visit);
  }
  return paths;
}

/** Posts newest first; posts without a date come last, in the order they were written. */
export function sortedPosts(model: PageModel): Post[] {
  return model.posts
    .map((post, index) => ({ post, index }))
    .sort((a, b) => (a.post.date === b.post.date ? a.index - b.index : a.post.date === '' ? 1 : b.post.date === '' ? -1 : a.post.date < b.post.date ? 1 : -1))
    .map(({ post }) => post);
}

export const postPath = (post: Pick<Post, 'slug'>): string => `${POSTS_PREFIX}/${post.slug}`;
