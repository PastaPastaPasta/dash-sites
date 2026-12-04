import { qrShape } from '../wallet.js';
import { payment, type DashNetwork } from './dash.js';
import { cleanRichText, h, type Child, type Element } from './markup.js';
import { embedTarget, playable } from './media.js';
import { linkUrl, type BlockProps, type BlockType } from './model.js';
import { pollOfBlock, socialReady } from './social.js';
import { WIDGET_CSS } from '../widgets/style.js';
import { commentsParts, loginParts, pollParts, SAMPLE_COUNTS, SAMPLE_NOW, sampleComments } from '../widgets/views.js';

/** What a block may know about the site around it. */
export interface SiteView {
  /** Pages in menu order, the home page first. */
  pages: Array<{ path: string; title: string; menu: boolean }>;
  /** Posts, newest first. */
  posts: Array<{ path: string; title: string; date: string; summary: string; cover: string; tags: string[] }>;
}

export interface ViewContext {
  /** The address an image is shown from: one of the site's own, or one kept elsewhere. */
  src(ref: string): string | undefined;
  site: SiteView;
  /** The page being drawn, and which page of its post list this is (from 1). */
  at: { path: string; kind: 'page' | 'post'; postsPage: number };
  network: DashNetwork;
  /** Drawn in the editor: blocks with nothing to show yet say where they are. */
  editing?: boolean;
  /** Drawn where frames from other sites cannot load (the editor, the builder's preview): a note stands in for each. */
  still?: boolean;
}

export type Category = 'basics' | 'sections' | 'media' | 'site' | 'dash';

export interface BlockDefinition<T extends BlockType> {
  label: string;
  /** What it is for, in a few words. */
  hint: string;
  category: Category;
  /** Rules this block needs, written for the published page. */
  css: string;
  view(props: BlockProps<T>, context: ViewContext): Element | null;
}

export const CATEGORIES: Record<Category, string> = { basics: 'Basics', sections: 'Sections', media: 'Media', site: 'Pages and blog', dash: 'Dash' };

/**
 * In the editor, a text field edited in place arrives as an opaque node instead of a string; views
 * only test it with `present` and pass it on, so the same view serves the editor and the page.
 */
export const present = (value: unknown): boolean => typeof value !== 'string' || value.trim() !== '';
const rich = (value: string): Child => (typeof value === 'string' ? { html: cleanRichText(value) } : value);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const cls = (...names: Array<string | false | undefined>): string => names.filter(Boolean).join(' ');

/** A link's address as published: a page of the site gets its trailing slash, so it is served without a redirect. */
export function href(url: unknown, context: ViewContext): string | undefined {
  if (typeof url !== 'string') return undefined;
  const safe = linkUrl(url);
  if (!safe || !safe.startsWith('/') || safe.endsWith('/')) return safe;
  const known = context.site.pages.some((page) => page.path === safe) || context.site.posts.some((post) => post.path === safe);
  return known ? `${safe}/` : safe;
}

const pageHref = (path: string): string => (path === '/' ? '/' : `${path}/`);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** `2026-12-02` as `December 2, 2026`. Written out here so that the same model gives the same bytes everywhere. */
export function longDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return year && month && day ? `${MONTHS[month - 1]} ${day}, ${year}` : '';
}

/** Where a block that has nothing to show yet sits in the editor; published pages leave it out. */
const empty = (context: ViewContext, label: string): Element | null => (context.editing ? h('div', { class: 'b ph' }, label) : null);

/** A Dash block whose network has no social contract yet: a quiet note in the editor, nothing on the page. */
const unavailable = (context: ViewContext, what: string): Element | null =>
  context.still ? h('div', { class: 'b ph' }, `${what} need Dash Platform's social contract, which ${context.network} does not have yet. This block is left out when you publish.`) : null;

const picture = (ref: unknown, context: ViewContext, attrs: Record<string, string | undefined> = {}): Element | null => {
  const url = typeof ref === 'string' && ref ? context.src(ref) : undefined;
  return url ? h('img', { src: url, alt: '', loading: 'lazy', ...attrs }) : null;
};

const button = (label: unknown, url: unknown, context: ViewContext, ghost = false): Element => h('a', { class: cls('btn', ghost && 'ghost'), href: href(url, context) }, label as Child);

/** The page links of a post list: newer and older, with the page numbers between them when they fit. */
export function pagination(base: string, page: number, pages: number): Element | null {
  if (pages <= 1) return null;
  const at = (n: number): string => (n === 1 ? pageHref(base) : `${base === '/' ? '' : base}/page/${n}/`);
  const numbers = pages <= 7 ? Array.from({ length: pages }, (_, index) => (index + 1 === page ? h('b', { 'aria-current': 'page' }, String(page)) : h('a', { href: at(index + 1) }, String(index + 1)))) : [h('span', null, `Page ${page} of ${pages}`)];
  return h(
    'nav',
    { class: 'b pg', 'aria-label': 'Pages' },
    page > 1 ? h('a', { href: at(page - 1), rel: 'prev' }, '← Newer') : h('span', null),
    h('span', { class: 'nums' }, ...numbers),
    page < pages ? h('a', { href: at(page + 1), rel: 'next' }, 'Older →') : h('span', null),
  );
}

/** How many pages the post lists of a page run to: the longest of them. */
export function postPages(blocks: ReadonlyArray<{ type: string; props: unknown }>, posts: number): number {
  let pages = 1;
  for (const block of blocks) {
    if (block.type !== 'posts') continue;
    const props = block.props as BlockProps<'posts'>;
    if (props.show === 'all') pages = Math.max(pages, Math.ceil(posts / Number(props.count)));
  }
  return pages;
}

const BTN = '.btn{display:inline-block;padding:.65em 1.4em;border-radius:var(--r);background:var(--accent);color:var(--on);font-weight:650;text-decoration:none;border:1.5px solid transparent}.ghost{background:none;color:var(--link);border-color:currentColor}';
const LEAD = '.lead{font-size:1.25rem;line-height:1.5;color:var(--muted);margin:0 0 1.4em}';
const FIG = '.fig{margin-block:2em}.fig img{display:block;width:100%;height:auto;border-radius:var(--r)}figcaption{font-size:.85rem;color:var(--muted);margin-top:.6em}';
const CARDS = '.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));gap:24px;margin-block:2em}.card h3{font-size:1.1rem;margin:0 0 6px}.card p{margin:0;font-size:.95rem;color:var(--muted)}.card img{display:block;width:100%;aspect-ratio:3/2;object-fit:cover;border-radius:var(--r);margin-bottom:14px}.card a{color:inherit;text-decoration:none}.card a:hover{text-decoration:underline}.boxed .card{padding:20px;border:1px solid var(--line);border-radius:var(--r);background:var(--card)}';
const STATS = '.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(5.5rem,1fr));gap:24px;margin-block:2.5em;text-align:center}.stats dd{margin:0;font-family:var(--head);font-size:clamp(1.8rem,6cqi,2.8rem);font-weight:700;line-height:1.1;color:var(--link)}.stats dt{color:var(--muted);font-size:.9rem}';
const PG = '.pg{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-block:2em;font-size:.95rem}.pg a{text-decoration:none;padding:.4em .9em;border:1px solid var(--line);border-radius:var(--r)}.pg span{color:var(--muted)}.nums{display:flex;gap:6px;align-items:center}.nums b{padding:.4em .9em}';
const META = '.meta{font-size:.85rem;color:var(--muted);margin:0 0 6px}';

/** Rules every page has. Flat rules, or one level inside `@container`: the stylesheet is filtered rule by rule. */
export const BASE_CSS =
  '*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;background:var(--bg)}body{margin:0;background:var(--bg);color:var(--fg);font-size:18px;line-height:1.65;overflow-wrap:anywhere;container-type:inline-size}' +
  'main{padding:clamp(28px,7cqi,72px) 20px 72px}.b{max-width:42rem;margin-left:auto;margin-right:auto}.wide{max-width:66rem}.c{text-align:center}' +
  'a{color:var(--link)}h1{font-size:clamp(2.2rem,8cqi,3.6rem);line-height:1.05;margin:0 0 .4em}h2{font-size:clamp(1.5rem,4.5cqi,2rem);line-height:1.15;margin:2em 0 .5em}h3{font-size:1.15rem;line-height:1.3;margin:1.6em 0 .4em}p{margin:0 0 1em}';

/** The site's own header, footer and the head of a post: not blocks, but drawn on every page that has them. */
export const CHROME_CSS =
  '.top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 24px;max-width:calc(66rem + 40px);margin:0 auto;padding:18px 20px}.brand{display:flex;align-items:center;gap:10px;font-family:var(--head);font-weight:700;font-size:1.05rem;color:var(--fg);text-decoration:none}.brand img{width:28px;height:28px;border-radius:6px;object-fit:cover}.top nav{display:flex;flex-wrap:wrap;gap:4px 20px;font-size:.95rem}.top nav a{color:var(--muted);text-decoration:none}.top nav a:hover{color:var(--fg)}.top nav [aria-current]{color:var(--fg);font-weight:600}' +
  '.foot{max-width:calc(66rem + 40px);margin:0 auto;padding:24px 20px 40px;border-top:1px solid var(--line);font-size:.85rem;color:var(--muted)}' +
  `.phead{margin-bottom:2em}.phead .lead{margin-bottom:1em}.cover{display:block;width:100%;height:auto;border-radius:var(--r);margin-top:1.4em}.tags{margin-top:3em;font-size:.85rem;color:var(--muted)}${META}${LEAD}${PG}`;

export const BLOCKS: { [T in BlockType]: BlockDefinition<T> } = {
  header: {
    label: 'Profile',
    hint: 'A picture, your name and a line about you',
    category: 'sections',
    css: `.pic{width:96px;height:96px;border-radius:50%;object-fit:cover;display:block;margin:0 0 24px}.c .pic{margin-left:auto;margin-right:auto}${LEAD}`,
    view: ({ image, name, tagline, align }, context) =>
      h('header', { class: cls('b', align === 'center' && 'c') }, picture(image, context, { class: 'pic', loading: undefined }), h('h1', null, name), present(tagline) ? h('p', { class: 'lead' }, tagline) : null),
  },
  hero: {
    label: 'Hero',
    hint: 'A big headline with buttons',
    category: 'sections',
    css:
      `.hero{padding-top:clamp(24px,7cqi,72px);padding-bottom:clamp(24px,7cqi,72px)}.hero h1{max-width:18ch}.hero .lead{max-width:36rem}.hero.c h1,.hero.c .lead{margin-left:auto;margin-right:auto}` +
      `.tint,.acc{padding-left:clamp(20px,5cqi,56px);padding-right:clamp(20px,5cqi,56px);border-radius:calc(var(--r)*2);margin-block:1em}.tint{background:var(--card);border:1px solid var(--line)}.acc{background:var(--accent);color:var(--on)}.acc .lead,.acc .eye{color:inherit;opacity:.85}.acc .btn{background:var(--on);color:var(--accent)}.acc .ghost{background:none;color:var(--on)}` +
      `.eye{font-size:.8rem;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--link);margin:0 0 1em}.acts{display:flex;flex-wrap:wrap;gap:12px;margin:1.6em 0 0}.c .acts{justify-content:center}.shot{display:block;width:100%;height:auto;border-radius:var(--r);margin-top:clamp(24px,5cqi,48px)}${LEAD}${BTN}`,
    view: ({ eyebrow, title, text, cta, ctaUrl, more, moreUrl, image, look, align }, context) => {
      const first = present(cta) ? button(cta, ctaUrl, context) : null;
      const second = present(more) ? button(more, moreUrl, context, true) : null;
      return h(
        'section',
        { class: cls('b wide hero', align === 'center' && 'c', look === 'tint' && 'tint', look === 'accent' && 'acc') },
        present(eyebrow) ? h('p', { class: 'eye' }, eyebrow) : null,
        h('h1', null, title),
        present(text) ? h('p', { class: 'lead' }, text) : null,
        first || second ? h('p', { class: 'acts' }, first, second) : null,
        picture(image, context, { class: 'shot', loading: undefined }),
      );
    },
  },
  heading: {
    label: 'Heading',
    hint: 'A section title, with a line under it',
    category: 'basics',
    css: '.sec h2{margin-bottom:.3em}.sub{color:var(--muted);font-size:1.1rem;margin:0 0 1em}',
    view: ({ text, sub, anchor, align }) => h('div', { class: cls('b sec', align === 'center' && 'c'), id: /^[A-Za-z][\w-]*$/.test(str(anchor)) ? str(anchor) : undefined }, h('h2', null, text), present(sub) ? h('p', { class: 'sub' }, sub) : null),
  },
  text: {
    label: 'Text',
    hint: 'Paragraphs, headings, lists and links',
    category: 'basics',
    css: 'blockquote{margin:1.2em 0;padding-left:1em;border-left:3px solid var(--line);color:var(--muted)}.tx code{font-size:.9em;background:var(--card);border:1px solid var(--line);border-radius:4px;padding:.1em .35em}.tx hr{border:0;border-top:1px solid var(--line);margin:2em 0}',
    view: ({ body }) => h('div', { class: 'b tx' }, rich(body)),
  },
  links: {
    label: 'Links',
    hint: 'A list, a stack of buttons, or a row',
    category: 'basics',
    css:
      '.links{list-style:none;padding:0;margin-block:2em;border-top:1px solid var(--line)}.links li{border-bottom:1px solid var(--line)}.links a{display:block;padding:14px 0;text-decoration:none}.links a:hover{text-decoration:underline}' +
      '.pills{border:0;display:grid;gap:12px}.pills li{border:0}.pills a{padding:14px 18px;border:1.5px solid var(--line);border-radius:var(--r);background:var(--card);color:var(--fg);font-weight:600;text-align:center}.pills a:hover{border-color:var(--accent);text-decoration:none}' +
      '.row{border:0;display:flex;flex-wrap:wrap;gap:6px 22px}.row li{border:0}.row a{padding:0}',
    view: ({ items, style }, context) => {
      const shown = items.filter((item) => present(item.label) || present(item.url));
      if (shown.length === 0) return empty(context, 'Links: add one in the panel');
      return h('ul', { class: cls('b links', style === 'buttons' && 'pills', style === 'inline' && 'row') }, ...shown.map((item) => h('li', null, h('a', { href: href(item.url, context) }, present(item.label) ? item.label : item.url))));
    },
  },
  image: {
    label: 'Image',
    hint: 'A picture you upload, or one at an address (IPFS works)',
    category: 'basics',
    css: `${FIG}.small{max-width:24rem}`,
    view: ({ src, alt, caption, size }, context) => {
      const image = picture(src, context, { alt: str(alt) });
      if (!image) return empty(context, 'Image: choose a picture or paste an address');
      return h('figure', { class: cls('b fig', size === 'wide' && 'wide', size === 'small' && 'small') }, image, present(caption) ? h('figcaption', null, caption) : null);
    },
  },
  gallery: {
    label: 'Gallery',
    hint: 'A grid of pictures',
    category: 'media',
    css: '.grid{display:grid;gap:14px;grid-template-columns:repeat(2,1fr);margin-block:2em}.grid figure{margin:0}.grid img{display:block;width:100%;aspect-ratio:1;object-fit:cover;border-radius:var(--r)}.grid figcaption{margin-top:.4em}figcaption{font-size:.85rem;color:var(--muted)}@container (min-width:40rem){.g3{grid-template-columns:repeat(3,1fr)}.g4{grid-template-columns:repeat(4,1fr)}}',
    view: ({ items, columns }, context) => {
      const shown = items.flatMap((item) => {
        const image = picture(item.src, context, { alt: str(item.alt) });
        return image ? [h('figure', null, image, present(item.caption) ? h('figcaption', null, item.caption) : null)] : [];
      });
      if (shown.length === 0) return empty(context, 'Gallery: add pictures in the panel');
      return h('div', { class: `b wide grid g${columns}` }, ...shown);
    },
  },
  split: {
    label: 'Picture and text',
    hint: 'A picture beside a few paragraphs',
    category: 'sections',
    css: `.split{display:grid;gap:clamp(20px,5cqi,56px);align-items:center;margin-block:clamp(2em,6cqi,4em)}.split img{display:block;width:100%;height:auto;border-radius:var(--r)}.split h2{margin-top:0}@container (min-width:46rem){.split{grid-template-columns:1fr 1fr}.pr img,.pr .ph{order:2}}${BTN}`,
    view: ({ image, title, body, cta, ctaUrl, side }, context) => {
      const shown = picture(image, context) ?? (context.editing ? h('div', { class: 'ph' }, 'Choose a picture in the panel') : null);
      const words = h('div', null, present(title) ? h('h2', null, title) : null, rich(body), present(cta) ? h('p', null, button(cta, ctaUrl, context)) : null);
      // Without its picture it is a plain column of text, not half an empty row.
      return shown ? h('section', { class: cls('b wide split', side === 'right' && 'pr') }, shown, words) : h('section', { class: 'b sec' }, ...words.children);
    },
  },
  cards: {
    label: 'Cards',
    hint: 'Columns of short items, with or without pictures',
    category: 'sections',
    css: CARDS,
    view: ({ items, style }, context) => {
      const shown = items.filter((item) => present(item.title) || present(item.text) || item.image);
      if (shown.length === 0) return empty(context, 'Cards: add one in the panel');
      return h(
        'div',
        { class: cls('b wide cards', style === 'boxed' && 'boxed') },
        ...shown.map((item) => {
          const link = href(item.url, context);
          return h('div', { class: 'card' }, picture(item.image, context), h('h3', null, link ? h('a', { href: link }, item.title) : item.title), present(item.text) ? h('p', null, item.text) : null);
        }),
      );
    },
  },
  stats: {
    label: 'Numbers',
    hint: 'A row of figures with labels',
    category: 'sections',
    css: STATS,
    view: ({ items }, context) => {
      const shown = items.filter((item) => present(item.value));
      if (shown.length === 0) return empty(context, 'Numbers: add one in the panel');
      return h('dl', { class: 'b wide stats' }, ...shown.map((item) => h('div', null, h('dd', null, item.value), h('dt', null, item.label))));
    },
  },
  quote: {
    label: 'Quote',
    hint: 'Something someone said, and who',
    category: 'sections',
    css: '.quote{margin-block:2.5em}.quote blockquote{margin:0;padding:0;border:0;font-family:var(--head);font-size:clamp(1.3rem,4cqi,1.7rem);line-height:1.35;color:var(--fg)}.quote figcaption{margin-top:1em;font-size:.95rem;color:var(--muted)}',
    view: ({ text, name, role }) => h('figure', { class: 'b quote' }, h('blockquote', null, text), present(name) || present(role) ? h('figcaption', null, present(name) ? h('b', null, name) : null, present(name) && present(role) ? ', ' : null, role) : null),
  },
  faq: {
    label: 'Questions',
    hint: 'Questions that open to show their answers',
    category: 'sections',
    css: '.faq{margin-block:2em;border-top:1px solid var(--line)}.faq details{border-bottom:1px solid var(--line)}.faq summary{cursor:pointer;padding:14px 0;font-weight:650}.faq p{margin:0 0 16px;color:var(--muted);white-space:pre-line}',
    view: ({ items }, context) => {
      const shown = items.filter((item) => present(item.q));
      if (shown.length === 0) return empty(context, 'Questions: add one in the panel');
      return h('div', { class: 'b faq' }, ...shown.map((item) => h('details', null, h('summary', null, item.q), h('p', null, item.a))));
    },
  },
  prices: {
    label: 'Price list',
    hint: 'Items with a price: a menu, services, plans',
    category: 'sections',
    css: '.prices{margin-block:2em}.prices h3{margin-top:0}.prices ul{list-style:none;padding:0;margin:0}.prices li{display:flex;justify-content:space-between;gap:16px;padding:12px 0;border-bottom:1px solid var(--line)}.prices b{display:block}.prices span{color:var(--muted);font-size:.95rem}.prices .amt{flex:none;color:var(--fg);font-weight:650;font-size:1rem}',
    view: ({ title, items }, context) => {
      const shown = items.filter((item) => present(item.name));
      if (shown.length === 0 && !present(title)) return empty(context, 'Price list: add items in the panel');
      return h(
        'div',
        { class: 'b prices' },
        present(title) ? h('h3', null, title) : null,
        h('ul', null, ...shown.map((item) => h('li', null, h('div', null, h('b', null, item.name), present(item.text) ? h('span', null, item.text) : null), present(item.price) ? h('span', { class: 'amt' }, item.price) : null))),
      );
    },
  },
  timeline: {
    label: 'Timeline',
    hint: 'A schedule, a history or a list of jobs',
    category: 'sections',
    css: '.tl{list-style:none;padding:0;margin-block:2em;border-bottom:1px solid var(--line)}.tl li{display:grid;gap:2px 20px;padding:14px 0;border-top:1px solid var(--line)}.when{color:var(--muted);font-size:.9rem;font-variant-numeric:tabular-nums}.tl b{display:block}.tl p{margin:4px 0 0;color:var(--muted);font-size:.95rem;white-space:pre-line}@container (min-width:36rem){.tl li{grid-template-columns:9rem 1fr}}',
    view: ({ items }, context) => {
      const shown = items.filter((item) => present(item.title) || present(item.when));
      if (shown.length === 0) return empty(context, 'Timeline: add entries in the panel');
      return h('ol', { class: 'b tl' }, ...shown.map((item) => h('li', null, h('span', { class: 'when' }, item.when), h('div', null, h('b', null, item.title), present(item.text) ? h('p', null, item.text) : null))));
    },
  },
  button: {
    label: 'Button',
    hint: 'One link that stands out',
    category: 'basics',
    css: `.act{margin-block:1.4em}${BTN}`,
    view: ({ label, url, style, align }, context) => h('p', { class: cls('b act', align === 'center' && 'c') }, h('a', { class: cls('btn', style === 'outline' && 'ghost'), href: href(url, context) }, label)),
  },
  video: {
    label: 'Video',
    hint: 'A video or audio file at an address (IPFS works), or a YouTube, Vimeo or Odysee link',
    category: 'media',
    css: `${FIG}.fig video{display:block;width:100%;border-radius:var(--r);background:#000}.fig audio{display:block;width:100%}.frame{position:relative;aspect-ratio:16/9;border-radius:var(--r);overflow:hidden;background:var(--card)}.frame iframe{position:absolute;inset:0;width:100%;height:100%;border:0}`,
    view: ({ url, poster, caption }, context) => {
      const media = playable(str(url));
      if (!media) return empty(context, 'Video: paste the address of a video');
      const note = present(caption) ? h('figcaption', null, caption) : null;
      if (media.kind === 'frame') {
        if (context.still) return h('figure', { class: 'b fig' }, h('div', { class: 'frame ph' }, `▶ ${media.provider} video. It plays on your published site.`), note);
        return h('figure', { class: 'b fig' }, h('div', { class: 'frame' }, h('iframe', { src: media.src, title: `${media.provider} video`, loading: 'lazy', allow: 'fullscreen; picture-in-picture; encrypted-media', allowfullscreen: '', referrerpolicy: 'strict-origin-when-cross-origin' })), note);
      }
      const still = typeof poster === 'string' && poster ? context.src(poster) : undefined;
      const player = media.kind === 'audio' ? h('audio', { src: media.src, controls: '', preload: 'none' }) : h('video', { src: media.src, controls: '', preload: 'metadata', playsinline: '', poster: still });
      return h('figure', { class: 'b fig' }, player, note);
    },
  },
  embed: {
    label: 'Embed',
    hint: 'Another site in a frame: a form, a map, a playlist',
    category: 'media',
    css: `${FIG}.emb{display:block;width:100%;height:420px;border:1px solid var(--line);border-radius:var(--r);background:var(--card)}.h-short{height:240px}.h-tall{height:680px}.h-page{height:92vh}`,
    view: ({ url, title, height }, context) => {
      const target = embedTarget(str(url));
      if (!target) return empty(context, 'Embed: paste an address, or the embed code a service gives you');
      const size = height === 'medium' ? undefined : `h-${height}`;
      if (context.still) return h('figure', { class: 'b fig wide' }, h('div', { class: cls('emb ph', size) }, `${target.provider} shows here on your published site.`));
      return h(
        'figure',
        { class: 'b fig wide' },
        h('iframe', {
          class: cls('emb', size),
          src: target.src,
          title: str(title) || `Content from ${target.provider}`,
          loading: 'lazy',
          sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation',
          allow: 'fullscreen; picture-in-picture; encrypted-media; clipboard-write',
          allowfullscreen: '',
          referrerpolicy: 'strict-origin-when-cross-origin',
        }),
      );
    },
  },
  posts: {
    label: 'Blog posts',
    hint: 'Your posts, newest first, a page at a time',
    category: 'site',
    css: `.posts h2{margin-top:0}.post{padding:18px 0;border-top:1px solid var(--line)}.post h3{margin:0 0 4px;font-size:1.25rem}.post a{color:inherit;text-decoration:none}.post a:hover{text-decoration:underline}.post p:last-child{margin:0;color:var(--muted)}${META}${PG}${CARDS}`,
    view: ({ title, show, count, style }, context) => {
      const all = context.site.posts;
      const size = Number(count);
      const paged = show === 'all' && context.at.kind !== 'post';
      const pages = paged ? Math.max(1, Math.ceil(all.length / size)) : 1;
      const page = Math.min(context.at.postsPage, pages);
      const shown = paged ? all.slice((page - 1) * size, page * size) : all.slice(0, size);
      const heading = present(title) ? h('h2', null, title) : null;
      if (all.length === 0) return context.editing ? h('div', { class: 'b posts' }, heading, h('div', { class: 'ph' }, 'Your posts will be listed here. Add one from the pages menu.')) : heading ? h('div', { class: 'b posts' }, heading, h('p', { class: 'meta' }, 'Nothing posted yet.')) : null;
      const meta = (post: SiteView['posts'][number]): Element | null => (post.date || post.tags.length > 0 ? h('p', { class: 'meta' }, [longDate(post.date), ...post.tags].filter(Boolean).join(' · ')) : null);
      const list =
        style === 'cards'
          ? h(
              'div',
              { class: 'cards boxed' },
              ...shown.map((post) => h('article', { class: 'card' }, picture(post.cover, context), meta(post), h('h3', null, h('a', { href: pageHref(post.path) }, post.title || 'Untitled')), post.summary ? h('p', null, post.summary) : null)),
            )
          : shown.map((post) => h('article', { class: 'post' }, h('h3', null, h('a', { href: pageHref(post.path) }, post.title || 'Untitled')), meta(post), post.summary ? h('p', null, post.summary) : null));
      const nav = paged ? pagination(context.at.path, page, pages) : null;
      const cut = context.editing && show === 'all' && !paged && all.length > size ? h('div', { class: 'ph' }, `Inside a post this lists the first ${size}. On a page it lists them all, a page at a time.`) : null;
      return h('div', { class: cls('b posts', style === 'cards' && 'wide') }, heading, list, nav ? { ...nav, attrs: { ...nav.attrs, class: 'pg' } } : null, cut);
    },
  },
  menu: {
    label: 'Page menu',
    hint: 'Links to the pages of the site',
    category: 'site',
    css: '.nav{display:flex;flex-wrap:wrap;gap:6px 22px;margin-block:1.4em}.col{flex-direction:column}.nav [aria-current]{font-weight:650;text-decoration:none}',
    view: ({ style }, context) => {
      const pages = context.site.pages.filter((page) => page.menu);
      if (pages.length === 0) return empty(context, 'Page menu: the pages of your site are listed here');
      return h('nav', { class: cls('b nav', style === 'list' && 'col') }, ...pages.map((page) => h('a', { href: pageHref(page.path), 'aria-current': page.path === context.at.path ? 'page' : undefined }, page.title || 'Home')));
    },
  },
  pager: {
    label: 'Previous and next',
    hint: 'Links to the page before and the page after',
    category: 'site',
    css: PG,
    view: (_props, context) => {
      const order = context.at.kind === 'post' ? [...context.site.posts].reverse() : context.site.pages.filter((page) => page.menu || page.path === context.at.path);
      const index = order.findIndex((entry) => entry.path === context.at.path);
      const before = index > 0 ? order[index - 1] : undefined;
      const after = index >= 0 ? order[index + 1] : undefined;
      if (!before && !after) return empty(context, 'Previous and next: shows once the site has more pages');
      return h(
        'nav',
        { class: 'b pg', 'aria-label': 'Previous and next' },
        before ? h('a', { href: pageHref(before.path), rel: 'prev' }, `← ${before.title || 'Home'}`) : h('span', null),
        after ? h('a', { href: pageHref(after.path), rel: 'next' }, `${after.title || 'Home'} →`) : h('span', null),
      );
    },
  },
  callout: {
    label: 'Note',
    hint: 'A boxed note, tip or warning',
    category: 'basics',
    css: '.call{margin-block:1.6em;padding:16px 18px;border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:var(--r);background:var(--card)}.call p{margin:4px 0 0;white-space:pre-line}.tip{border-left-color:#1f9d55}.warn{border-left-color:#d97706}',
    view: ({ tone, title, text }) => h('aside', { class: cls('b call', tone === 'tip' && 'tip', tone === 'warning' && 'warn') }, present(title) ? h('b', null, title) : null, h('p', null, text)),
  },
  code: {
    label: 'Code',
    hint: 'Text shown exactly as typed',
    category: 'media',
    css: `${FIG}pre{margin:0;padding:16px;overflow:auto;border:1px solid var(--line);border-radius:var(--r);background:var(--card);font:14px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:normal}`,
    view: ({ code, caption }, context) => (str(code) === '' ? empty(context, 'Code: type it in the panel') : h('figure', { class: 'b fig' }, h('pre', null, h('code', null, str(code))), present(caption) ? h('figcaption', null, caption) : null)),
  },
  pay: {
    label: 'Pay with Dash',
    hint: 'A payment button and QR code for your Dash address',
    category: 'dash',
    css: `.pay{display:flex;flex-wrap:wrap;gap:20px;align-items:center;margin-block:2em;padding:20px;border:1px solid var(--line);border-radius:var(--r);background:var(--card)}.qr{flex:none;width:148px;background:#fff;padding:6px;border-radius:6px;line-height:0}.qr svg{display:block;width:100%;height:auto}.pay div{flex:1;min-width:12rem}.pay code{display:block;font-size:.8rem;color:var(--muted);margin-top:4px}.pay p{margin:6px 0 0}.pay .btn{margin-top:8px}.act{margin-block:1.4em}${BTN}`,
    view: ({ to, amount, label, note, look }, context) => {
      const request = payment(str(to), str(amount), str(label));
      if (!request) return empty(context, str(to) ? 'Pay with Dash: that is not a Dash address' : 'Pay with Dash: enter your Dash address in the panel');
      const action = h('a', { class: 'btn', href: request.uri }, request.amount ? `Pay ${request.amount} DASH` : 'Pay with Dash');
      if (look === 'button') return h('p', { class: 'b act' }, action);
      const code = qrShape(request.uri);
      return h(
        'div',
        { class: 'b pay' },
        h('a', { class: 'qr', href: request.uri, 'aria-label': 'Payment code for a Dash wallet' }, h('svg', { viewBox: `0 0 ${code.size} ${code.size}`, role: 'img' }, h('path', { d: code.path, fill: '#000' }))),
        h('div', null, present(label) ? h('b', null, label) : null, present(note) ? h('p', null, note) : null, h('code', null, request.address), h('p', null, action)),
      );
    },
  },
  chain: {
    label: 'Dash network, live',
    hint: 'The latest block and epoch, read from Dash Platform as the page opens',
    category: 'dash',
    css: `.chain{display:block;margin-block:2em}.chain h3{margin:0 0 .2em}${STATS}.chain .stats{grid-template-columns:repeat(2,1fr);margin-block:1em}.chain .stats dd{font-size:clamp(1.5rem,4.2cqi,2.1rem);white-space:nowrap}@container (min-width:36rem){.chain .stats{grid-template-columns:repeat(4,1fr)}}.chain .inline{display:flex;flex-wrap:wrap;gap:4px 28px;text-align:left}.inline div{display:flex;gap:8px;align-items:baseline}.chain .inline dd{font-size:1.1rem;order:2}.inline dt{order:1}`,
    view: ({ title, look }, context) =>
      h(
        'dash-chain',
        { class: 'b wide chain', v: '1', net: context.network },
        present(title) ? h('h3', { class: look === 'cards' ? 'c' : undefined }, title) : null,
        h(
          'dl',
          { class: cls('stats', look === 'line' && 'inline') },
          ...(
            [
              ['block', 'Platform block'],
              ['core', 'Core block'],
              ['epoch', 'Epoch'],
              ['age', 'Last block'],
            ] as const
          ).map(([key, label]) => h('div', null, h('dd', { 'data-k': key }, '…'), h('dt', null, label))),
        ),
      ),
  },
  comments: {
    label: 'Comments',
    hint: 'Visitors comment in public under their Dash name; you choose what this site shows',
    category: 'dash',
    css: WIDGET_CSS,
    view: ({ title, order, count, thread }, context) => {
      if (!socialReady(context.network)) return unavailable(context, 'Comments');
      const state = context.still
        ? { title: str(title), status: 'ready' as const, count: 3, comments: sampleComments(SAMPLE_NOW), more: false, newer: 0, now: SAMPLE_NOW, look: 'still' as const }
        : { title: str(title), status: 'loading' as const, comments: [], more: false, newer: 0, now: 0, look: 'static' as const };
      return h('dash-comments', { class: 'b dw', v: '1', net: context.network, order, size: count, thread: str(thread).trim() || undefined }, ...commentsParts(state));
    },
  },
  poll: {
    label: 'Poll',
    hint: 'A question visitors answer, one vote per Dash identity',
    category: 'dash',
    css: WIDGET_CSS,
    view: (props, context) => {
      if (!socialReady(context.network)) return unavailable(context, 'Polls');
      const poll = pollOfBlock(props);
      if (!poll) return empty(context, 'Poll: write a question and at least two different options');
      const base = { question: poll.question, options: poll.options, closesAt: poll.closesAt };
      const state = context.still
        ? { ...base, status: 'ready' as const, counts: poll.options.map((_, index) => SAMPLE_COUNTS[index] ?? 2), now: Date.now(), look: 'still' as const }
        : { ...base, status: 'loading' as const, now: 0, look: 'static' as const };
      return h('dash-poll', { class: 'b dw dw-poll', v: '1', net: context.network, slug: poll.slug }, ...pollParts(state));
    },
  },
  signin: {
    label: 'Sign in with Dash',
    hint: 'A button that signs visitors in with their Dash name',
    category: 'dash',
    css: WIDGET_CSS,
    view: ({ label }, context) => {
      if (!socialReady(context.network)) return unavailable(context, 'Signing in with Dash');
      return h('dash-login', { class: 'b dw-login', v: '1', net: context.network }, ...loginParts({ label: str(label), look: context.still ? 'still' : 'static' }));
    },
  },
  divider: {
    label: 'Divider',
    hint: 'A line between sections',
    category: 'basics',
    css: 'hr{border:0;border-top:1px solid var(--line);margin-block:2.5em}',
    view: () => h('hr', { class: 'b' }),
  },
  spacer: {
    label: 'Space',
    hint: 'Room between two blocks',
    category: 'basics',
    css: '.sp{height:3rem}.sp-small{height:1.25rem}.sp-large{height:6rem}',
    view: ({ size }) => h('div', { class: cls('b sp', size !== 'medium' && `sp-${size}`) }),
  },
  footer: {
    label: 'Small print',
    hint: 'A quiet line at the end of a page',
    category: 'basics',
    css: '.fine{margin-top:4em;font-size:.8rem;color:var(--muted)}',
    view: ({ text }) => h('footer', { class: 'b fine' }, text),
  },
};

/** How the note that stands in for a frame looks, where frames cannot load. */
export const STILL_CSS = '.ph{display:flex;align-items:center;justify-content:center;text-align:center;padding:16px;border:1.5px dashed var(--line);color:var(--muted);font-size:.9rem}.emb.ph{height:auto;min-height:160px}';

/** Blocks that need the widget script on the page. */
export const SCRIPTED: ReadonlySet<BlockType> = new Set<BlockType>(['chain', 'comments', 'poll', 'signin']);
