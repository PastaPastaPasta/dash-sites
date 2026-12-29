import { createContext, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { createUsePuck, Puck, useGetPuck, type Config, type Data, type Fields } from '@puckeditor/core';
import puckCss from '@puckeditor/core/no-external.css';
import { formatDash, normalizeLabel } from '@dash-sites/core';
import { BLOCKS, CATEGORIES, type Category, type ViewContext } from '../page/blocks.js';
import type { DashNetwork } from '../page/dash.js';
import { addPage, addPost, entryAt, movePage, removeEntry, withEntry, type At } from '../page/edit.js';
import { currentPublished, moderationChanges, moderationOfModel, newPolls, onPublishedChange, pollsCredits, publishedFor, SOCIAL_BLOCKS, socialReady } from '../page/social.js';
import { BLOCK_TYPES, dashName, MAX_BLOCKS, MAX_INVITED, MAX_MODERATORS, MAX_PAGES, MAX_POSTS, tidyPageModel, type Block, type BlockType, type Page, type PageModel, type Post } from '../page/model.js';
import { pageChrome, pageStylesheet, renderPreview, renderSite, siteView, viewBlock, type SocialScripts } from '../page/render.js';
import { FONT_LABELS, swatch, THEMES, type Font, type Theme } from '../page/theme.js';
import { costSplit, currentFees, feesVersion, onFeesChange, pendingCostText } from '../page/cost.js';
import { keepOutside } from '../outside.js';
import { toReact } from './react-view.js';
import { DEFAULTS, FIELDS, image } from './fields.js';
import { BlockIcon, GLYPHS, Icon } from './icons.js';
import { ImageField, imageUrl, useAssets } from './image-field.js';
import { EDITOR_CSS, scopeCss } from './style.js';
import { useLiveNumbers } from './live.js';

export interface EditorOptions {
  model: PageModel;
  network: DashNetwork;
  /** The script published with a site that has a live Dash block, so the cost shown includes it. */
  widgetScript?: string;
  socialScripts?: SocialScripts;
  siteName(): string;
  onChange(model: PageModel): void;
  onClose(): void;
}

type Width = 'desktop' | 'tablet' | 'phone';
const WIDTHS: Record<Width, { label: string; max: string }> = { desktop: { label: 'Computer', max: 'none' }, tablet: { label: 'Tablet', max: '820px' }, phone: { label: 'Phone', max: '390px' } };

interface Site {
  model: PageModel;
  at: At;
  siteName: string;
  network: DashNetwork;
  width: Width;
}

const CANVAS = 'dsp';
const ZONE = 'root:default-zone';
const ROOM = { insert: true, duplicate: true };
const FULL = { insert: false, duplicate: false };
const SiteContext = createContext<Site | undefined>(undefined);
const usePuck = createUsePuck();

function useSite(): Site {
  const site = useContext(SiteContext);
  if (!site) throw new Error('the editor is not open');
  return site;
}

function viewContext(site: Site): ViewContext {
  return { src: imageUrl, site: siteView(site.model), at: { path: entryPath(site.model, site.at), kind: site.at.kind, postsPage: 1 }, network: site.network, editing: true, still: true };
}

function entryPath(model: PageModel, at: At): string {
  const entry = entryAt(model, at);
  return at.kind === 'post' ? `/blog/${(entry as Post | undefined)?.slug ?? ''}` : ((entry as Page | undefined)?.path ?? '/');
}

function BlockView({ type, props }: { type: BlockType; props: Record<string, unknown> }) {
  useAssets();
  return <>{toReact(viewBlock({ type, props } as Block, viewContext(useSite())))}</>;
}

/** The page as it will look: the site's own header and footer, and a post's heading, around the blocks. */
function Canvas({ children }: { children?: ReactNode }) {
  const site = useSite();
  useAssets();
  const { model, at, siteName, width } = site;
  const css = useMemo(() => scopeCss(pageStylesheet({ theme: model.theme, accent: model.site.accent, font: model.site.font }, BLOCK_TYPES), `.${CANVAS}`), [model.theme, model.site.accent, model.site.font]);
  const chrome = pageChrome(model, siteName, viewContext(site), at.kind === 'post' ? (entryAt(model, at) as Post | undefined) : undefined);
  const canvas = useLiveNumbers(site.network);
  return (
    <div ref={canvas} className={`${CANVAS} ${CANVAS}-${width}`} style={{ maxWidth: WIDTHS[width].max }}>
      <style>{css}</style>
      <div className="dsp-chrome">{toReact(chrome.top)}</div>
      <main>
        {chrome.head ? <div className="dsp-chrome">{toReact(chrome.head)}</div> : null}
        {children}
        {chrome.foot.length > 0 ? <div className="dsp-chrome">{toReact(chrome.foot)}</div> : null}
      </main>
      <div className="dsp-chrome">{toReact(chrome.bottom)}</div>
    </div>
  );
}

const field = (label: string, multiline = false) => ({ type: multiline ? 'textarea' : 'text', label }) as const;
const dateField = {
  type: 'custom',
  label: 'Date',
  render: ({ value, onChange, id }: { value: string; onChange: (value: string) => void; id: string }) => (
    <label className="ed-image ed-size">
      <span className="ed-label">Date</span>
      <input id={id} type="date" value={value ?? ''} onChange={(event) => onChange(event.target.value)} />
    </label>
  ),
} as const;

const ROOT_FIELDS: Record<'home' | 'page' | 'post', Fields> = {
  home: { title: field('Page title, for the browser tab and search results'), description: field('What the page is about, for search results', true) },
  page: {
    title: field('Page title'),
    path: field('Address, such as /about'),
    menu: { type: 'radio', label: 'In the menu', options: [{ label: 'Shown', value: 'show' }, { label: 'Hidden', value: 'hide' }] },
    description: field('What the page is about, for search results', true),
  },
  post: { title: field('Title'), date: dateField, summary: field('Summary, shown in lists', true), cover: image('Cover picture (optional)'), tags: field('Tags, separated by commas'), author: field('Author (optional)'), slug: field('Short name in the address') },
};

const components = Object.fromEntries(
  BLOCK_TYPES.map((type) => [
    type,
    {
      label: BLOCKS[type].label,
      fields: FIELDS[type],
      defaultProps: DEFAULTS[type],
      render: (props: Record<string, unknown>) => <BlockView type={type} props={props} />,
    },
  ]),
);

/** The blocks offered on a network: comments, polls and signing in only where they work. A page that has one still opens and shows it. */
const offered = (network: DashNetwork): BlockType[] => BLOCK_TYPES.filter((type) => !SOCIAL_BLOCKS.has(type) || socialReady(network));

function configsFor(network: DashNetwork): Record<'home' | 'page' | 'post', Config> {
  const types = offered(network);
  const categories = {
    ...Object.fromEntries((Object.keys(CATEGORIES) as Category[]).map((category) => [category, { title: CATEGORIES[category], components: types.filter((type) => BLOCKS[type].category === category) }])),
    other: { visible: false },
  };
  const configFor = (kind: 'home' | 'page' | 'post'): Config => ({ categories, components, root: { fields: ROOT_FIELDS[kind], render: Canvas } });
  return { home: configFor('home'), page: configFor('page'), post: configFor('post') };
}
const CONFIGS = new Map<DashNetwork, Record<'home' | 'page' | 'post', Config>>();
const configs = (network: DashNetwork): Record<'home' | 'page' | 'post', Config> => {
  let found = CONFIGS.get(network);
  if (!found) CONFIGS.set(network, (found = configsFor(network)));
  return found;
};

const rootKind = (at: At): 'home' | 'page' | 'post' => (at.kind === 'post' ? 'post' : at.index === 0 ? 'home' : 'page');

function toPuck(entry: Page | Post | undefined): Data {
  const { blocks = [], ...props } = entry ?? { blocks: [] };
  return { root: { props }, content: blocks.map((block, index) => ({ type: block.type, props: { id: `${block.type}-${index}`, ...structuredClone(block.props) } })) };
}

const fromPuck = (data: Data): Partial<Page & Post> & { blocks: Block[] } => ({ ...(data.root.props as Partial<Page & Post>), blocks: (data.content ?? []).map((item) => ({ type: item.type, props: item.props }) as Block) });

function Meter({ model, siteName, network, widgetScript, socialScripts }: { model: PageModel; siteName: string; network: DashNetwork; widgetScript?: string; socialScripts?: SocialScripts }) {
  const assets = useAssets();
  const fees = useSyncExternalStore(onFeesChange, feesVersion);
  const published = useSyncExternalStore(onPublishedChange, currentPublished);
  const settled = useDeferredValue(model);
  const social = useMemo(() => {
    if (!socialReady(network)) return { polls: 0, credits: 0n };
    const known = publishedFor(siteName.replace(/\.dash$/, ''));
    const fresh = newPolls(settled, known);
    return { polls: fresh.length, credits: pollsCredits(fresh) + moderationChanges(moderationOfModel(settled), known).credits };
  }, [settled, network, published, siteName]);
  const polls = social.polls;
  const split = useMemo(() => {
    const files = costSplit(keepOutside(renderSite(settled, siteName, assets, { network, widgetScript, socialScripts })));
    return files && { ...files, total: files.total + social.credits };
  }, [settled, siteName, assets, network, widgetScript, socialScripts, fees, social]);
  if (!split) return <span className="ed-cost">{currentFees() ? 'Nothing to publish yet' : pendingCostText()}</span>;
  return (
    <span className="ed-cost" aria-live="polite" title="Upper estimate for storing this site from scratch, plus about what its new polls and who may comment add. You pay it once.">
      <b>{formatDash(split.total)}</b>
      <span className="ed-split">{polls > 0 ? `with ${polls === 1 ? 'a new poll' : `${polls} new polls`}` : split.imageCount === 0 ? 'to publish, paid once' : `pictures ${formatDash(split.images)}`}</span>
    </span>
  );
}

/** Adds a block after the selected one, or at the end: a way to add blocks without dragging. */
function AddBlock({ full }: { full: boolean }) {
  const getPuck = useGetPuck();
  const types = offered(useSite().network);
  const add = (type: string): void => {
    const { appState, dispatch, selectedItem, getSelectorForId } = getPuck();
    const content = appState.data.content ?? [];
    const selected = selectedItem ? getSelectorForId(selectedItem.props.id as string) : undefined;
    const footer = content.findLastIndex((item) => item.type === 'footer');
    const index = selected?.zone === ZONE ? selected.index + 1 : footer >= 0 && type !== 'footer' ? footer : content.length;
    dispatch({ type: 'insert', componentType: type, destinationIndex: index, destinationZone: ZONE });
    dispatch({ type: 'setUi', ui: { itemSelector: { index, zone: ZONE } } });
  };
  return (
    <select
      className="ed-add"
      aria-label="Add a block"
      value=""
      disabled={full}
      title={full ? `A page holds ${MAX_BLOCKS} blocks at most` : undefined}
      onChange={(event) => {
        if (event.target.value) add(event.target.value);
        event.target.value = '';
      }}
    >
      <option value="">{full ? `${MAX_BLOCKS} blocks is the most` : '+ Add a block'}</option>
      {(Object.keys(CATEGORIES) as Category[]).map((category) => (
        <optgroup key={category} label={CATEGORIES[category]}>
          {types.filter((type) => BLOCKS[type].category === category).map((type) => (
            <option key={type} value={type}>
              {BLOCKS[type].label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

/**
 * A panel that drops from a button in the bar and closes on a click outside it or on Escape. It is
 * drawn at the top of the editor, not inside the bar, which clips what hangs out of it.
 */
function Popover({ label, glyph, text, children, wide }: { label: string; glyph: string; text?: string; children: (close: () => void) => ReactNode; wide?: boolean }) {
  const [place, setPlace] = useState<{ top: number; left?: number; right?: number } | undefined>(undefined);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const open = place !== undefined;
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setPlace(undefined);
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPlace(undefined);
    };
    const resized = (): void => setPlace(undefined);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', resized);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', resized);
    };
  }, [open]);
  const toggle = (): void => {
    const rect = button.current?.getBoundingClientRect();
    if (open || !rect) return setPlace(undefined);
    const fromRight = rect.left > window.innerWidth / 2;
    setPlace(fromRight ? { top: rect.bottom + 8, right: Math.max(8, window.innerWidth - rect.right) } : { top: rect.bottom + 8, left: Math.max(8, rect.left) });
  };
  return (
    <>
      <button ref={button} type="button" className="ed-btn" aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label} onClick={toggle}>
        <Icon d={glyph} size={18} />
        {text ? <span className="ed-btn-text">{text}</span> : null}
      </button>
      {open && host
        ? createPortal(
            <div ref={panel} className={wide ? 'ed-panel ed-panel-wide' : 'ed-panel'} role="dialog" aria-label={label} style={place}>
              {children(() => setPlace(undefined))}
            </div>,
            host,
          )
        : null}
    </>
  );
}

interface Actions {
  go(at: At): void;
  /** Says something in passing, at the bottom of the editor. */
  say(text: string): void;
  /** Replaces the model, or makes the next one from the model as it is now. With `remount`, the page being edited is read again from it. */
  change(model: PageModel | ((now: PageModel) => PageModel), options?: { at?: At; remount?: boolean }): void;
}

function PagesMenu({ site, actions, close }: { site: Site; actions: Actions; close: () => void }) {
  const { model, at } = site;
  const is = (kind: At['kind'], index: number): boolean => at.kind === kind && at.index === index;
  const open = (next: At): void => {
    actions.go(next);
    close();
  };
  const remove = (target: At, name: string): void => {
    if (!confirm(`Delete "${name}"? This cannot be undone.`)) return;
    const stays = at.kind !== target.kind ? at : at.index === target.index ? { kind: 'page' as const, index: 0 } : { kind: at.kind, index: at.index > target.index ? at.index - 1 : at.index };
    actions.change(removeEntry(model, target), { at: stays, remount: true });
  };
  const move = (index: number, by: -1 | 1): void => {
    const follows = at.kind === 'page' && at.index === index ? index + by : at.kind === 'page' && at.index === index + by ? index : at.index;
    actions.change(movePage(model, index, by), { at: { kind: at.kind, index: follows }, remount: true });
  };
  return (
    <>
      <p className="ed-head">Pages</p>
      <ul className="ed-list">
        {model.pages.map((page, index) => (
          <li key={page.path} className={is('page', index) ? 'on' : undefined}>
            <button type="button" className="ed-row-main" aria-current={is('page', index) ? 'page' : undefined} onClick={() => open({ kind: 'page', index })}>
              <Icon d={index === 0 ? GLYPHS.home : GLYPHS.pages} size={16} />
              <span>{page.title || (index === 0 ? 'Home' : page.path)}</span>
              <small>{page.path}</small>
            </button>
            {index > 0 ? (
              <span className="ed-row-tools">
                <button type="button" aria-label={`Move ${page.title} up`} title="Move up" disabled={index === 1} onClick={() => move(index, -1)}>
                  <Icon d={GLYPHS.up} size={15} />
                </button>
                <button type="button" aria-label={`Move ${page.title} down`} title="Move down" disabled={index === model.pages.length - 1} onClick={() => move(index, 1)}>
                  <Icon d={GLYPHS.down} size={15} />
                </button>
                <button type="button" aria-label={`Delete ${page.title}`} title="Delete" onClick={() => remove({ kind: 'page', index }, page.title || page.path)}>
                  <Icon d={GLYPHS.trash} size={15} />
                </button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="ed-new"
        disabled={model.pages.length >= MAX_PAGES}
        onClick={() => {
          const added = addPage(model);
          if (added) actions.change(added.model, { at: added.at, remount: true });
          close();
        }}
      >
        <Icon d={GLYPHS.plus} size={15} /> Add a page
      </button>
      <p className="ed-head">Blog posts</p>
      {model.posts.length === 0 ? <p className="ed-note">No posts yet. Posts get a page each, and a list with pages of its own.</p> : null}
      <ul className="ed-list">
        {model.posts.map((post, index) => (
          <li key={post.slug} className={is('post', index) ? 'on' : undefined}>
            <button type="button" className="ed-row-main" aria-current={is('post', index) ? 'page' : undefined} onClick={() => open({ kind: 'post', index })}>
              <Icon d={GLYPHS.post} size={16} />
              <span>{post.title || 'Untitled'}</span>
              <small>{post.date}</small>
            </button>
            <span className="ed-row-tools">
              <button type="button" aria-label={`Delete ${post.title}`} title="Delete" onClick={() => remove({ kind: 'post', index }, post.title || 'this post')}>
                <Icon d={GLYPHS.trash} size={15} />
              </button>
            </span>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="ed-new"
        disabled={model.posts.length >= MAX_POSTS}
        onClick={() => {
          const added = addPost(model, new Date().toISOString().slice(0, 10));
          if (!added) return;
          actions.change(added.model, { at: added.at, remount: true });
          if (added.addedBlog) actions.say('A Blog page was added to your menu. It lists your posts.');
          close();
        }}
      >
        <Icon d={GLYPHS.plus} size={15} /> Write a post
      </button>
    </>
  );
}

/**
 * A text field of the design panel. It shows what was typed, not what the model made of it, while
 * the cursor is in it: the model trims text, which would eat a space before the next word is typed.
 */
function Typed({ value, onChange, multiline, ...rest }: { value: string; onChange: (value: string) => void; multiline?: boolean; placeholder?: string; maxLength?: number; 'aria-label'?: string }) {
  const [typed, setTyped] = useState(value);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setTyped(value);
  }, [value, focused]);
  const props = {
    ...rest,
    value: typed,
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    onChange: (event: { target: { value: string } }) => {
      setTyped(event.target.value);
      onChange(event.target.value);
    },
  };
  return multiline ? <textarea rows={2} {...props} /> : <input type="text" {...props} />;
}

const MODES: Array<{ value: PageModel['site']['comments']; label: string; note: string }> = [
  { value: 'open', label: 'Anyone with a Dash name', note: 'This site shows comments at once. You and your moderators can hide a comment here or mute an author.' },
  { value: 'approve', label: 'Anyone, once approved', note: 'This site shows a comment to others once you or a moderator approves it; until then its author sees it marked as waiting. The comment is public on Dash Platform from the start.' },
  { value: 'invited', label: 'Only people you invite', note: 'Dash Platform takes comments only from you, your moderators and the people you invite.' },
];

/** Dash names, added one at a time and checked as names; publishing finds whose each one is. */
function NamesField({ label, note, names, others, max, set }: { label: string; note: string; names: Array<{ name: string }>; others: Array<{ name: string }>; max: number; set: (names: Array<{ name: string }>) => void }) {
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState('');
  const add = (): void => {
    const name = dashName(typed);
    if (!name) return setProblem('Enter a Dash name such as alice or alice.dash.');
    if (names.length >= max) return setProblem(`This list holds at most ${max} names.`);
    const same = (entry: { name: string }): boolean => normalizeLabel(entry.name) === normalizeLabel(name);
    if (names.some(same)) return setProblem(`${name}.dash is already listed.`);
    if (others.some(same)) return setProblem(`${name}.dash is already on the other list. Take it off there first.`);
    set([...names, { name }]);
    setTyped('');
    setProblem('');
  };
  return (
    <div className="ed-names">
      <p className="ed-sub">{label}</p>
      <p className="ed-note">{note}</p>
      {names.length > 0 ? (
        <ul className="ed-chips">
          {names.map((entry, index) => (
            <li key={entry.name}>
              <span dir="auto">{entry.name}.dash</span>
              <button type="button" aria-label={`Remove ${entry.name}.dash`} title="Remove" onClick={() => set(names.filter((_, at) => at !== index))}>
                <Icon d={GLYPHS.close} size={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="ed-namerow">
        <input
          type="text"
          aria-label={`Add to ${label.toLowerCase()}`}
          placeholder="alice.dash"
          value={typed}
          autoCapitalize="off"
          spellCheck={false}
          onChange={(event) => {
            setTyped(event.target.value);
            setProblem('');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            }
          }}
        />
        <button type="button" className="ed-addname" disabled={names.length >= max || !typed.trim()} onClick={add}>
          Add
        </button>
      </div>
      {problem ? (
        <p className="ed-note ed-problem" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

function CommentSettings({ model, set }: { model: PageModel; set: (patch: Partial<PageModel['site']>) => void }) {
  return (
    <>
      <p className="ed-head">Comments</p>
      <p className="ed-note">Who may comment on this site's Comments blocks, and what it shows. Publishing writes it to Dash Platform with your key, and every visitor's page reads it from there. A comment is public on Dash Platform as soon as it is written: approving, hiding and muting decide only what this site shows.</p>
      <div className="ed-modes" role="radiogroup" aria-label="Who may comment">
        {MODES.map((mode) => (
          <label key={mode.value} className="ed-mode">
            <input type="radio" name="comment-mode" checked={model.site.comments === mode.value} onChange={() => set({ comments: mode.value })} />
            <span>
              <b>{mode.label}</b>
              <span className="ed-note">{mode.note}</span>
            </span>
          </label>
        ))}
      </div>
      <NamesField label="Moderators" note="They can hide, mute and approve comments here, as you can. Taking someone off the list undoes what they decided, and listing them again does not bring it back." names={model.site.moderators} others={model.site.invited} max={MAX_MODERATORS} set={(moderators) => set({ moderators })} />
      <NamesField
        label="Invited commenters"
        note={model.site.comments === 'invited' ? 'Only they, your moderators and you can comment.' : 'Their comments show without waiting for approval. They are the ones invited if you choose "Only people you invite".'}
        names={model.site.invited}
        others={model.site.moderators}
        max={MAX_INVITED}
        set={(invited) => set({ invited })}
      />
    </>
  );
}

function DesignPanel({ site, actions }: { site: Site; actions: Actions }) {
  const { model } = site;
  const set = (patch: Partial<PageModel['site']>): void => actions.change((now) => ({ ...now, site: { ...now.site, ...patch } }));
  const links = model.site.links;
  return (
    <>
      <p className="ed-head">Look</p>
      <div className="ed-looks" role="group" aria-label="Look">
        {(Object.keys(THEMES) as Theme[]).map((name) => (
          <button key={name} type="button" aria-pressed={model.theme === name} title={THEMES[name].hint} onClick={() => actions.change((now) => ({ ...now, theme: name }))}>
            <span className="ed-swatch" aria-hidden="true">
              {swatch(name).map((colors, index) => (
                <span key={index} style={{ background: colors.bg, color: colors.fg }}>
                  A<i style={{ background: colors.accent }} />
                </span>
              ))}
            </span>
            {THEMES[name].label}
          </button>
        ))}
      </div>
      <div className="ed-two">
        <label className="ed-size">
          <span>Accent colour</span>
          <span className="ed-color">
            <input type="color" value={model.site.accent || '#0b5cad'} aria-label="Accent colour" onChange={(event) => set({ accent: event.target.value })} />
            <button type="button" className="ed-link" disabled={!model.site.accent} onClick={() => set({ accent: '' })}>
              Reset
            </button>
          </span>
        </label>
        <label className="ed-size">
          <span>Type</span>
          <select value={model.site.font} onChange={(event) => set({ font: event.target.value as Font })}>
            {(Object.keys(FONT_LABELS) as Font[]).map((font) => (
              <option key={font} value={font}>
                {FONT_LABELS[font]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="ed-head">Site</p>
      <label className="ed-size">
        <span>Site name, shown in the menu and the browser tab</span>
        <Typed value={model.site.title} maxLength={80} placeholder={site.siteName} onChange={(title) => set({ title })} />
      </label>
      <ImageField value={model.site.logo} onChange={(logo) => set({ logo })} kind="picture" label="Logo, shown small beside the name (optional)" />
      <label className="ed-check">
        <input type="checkbox" checked={model.site.nav === 'auto'} onChange={(event) => set({ nav: event.target.checked ? 'auto' : 'none' })} />
        <span>Show a menu at the top of every page</span>
      </label>
      <p className="ed-note">The menu lists your pages. Add links to other places here.</p>
      {links.map((link, index) => (
        <div className="ed-linkrow" key={index}>
          <Typed aria-label="Label" placeholder="Label" value={link.label} onChange={(label) => set({ links: links.map((old, at) => (at === index ? { ...old, label } : old)) })} />
          <Typed aria-label="Address" placeholder="https://…" value={link.url} onChange={(url) => set({ links: links.map((old, at) => (at === index ? { ...old, url } : old)) })} />
          <button type="button" aria-label="Remove this link" title="Remove" onClick={() => set({ links: links.filter((_, at) => at !== index) })}>
            <Icon d={GLYPHS.close} size={14} />
          </button>
        </div>
      ))}
      <button type="button" className="ed-new" disabled={links.length >= 8} onClick={() => set({ links: [...links, { label: '', url: '' }] })}>
        <Icon d={GLYPHS.plus} size={15} /> Add a menu link
      </button>
      <label className="ed-size">
        <span>Footer, shown at the bottom of every page</span>
        <Typed multiline value={model.site.footer} maxLength={400} onChange={(footer) => set({ footer })} />
      </label>
      {socialReady(site.network) ? <CommentSettings model={model} set={set} /> : null}
    </>
  );
}

function WidthPicker({ width, choose }: { width: Width; choose: (width: Width) => void }) {
  return (
    <div className="ed-seg" role="group" aria-label="Screen size">
      {(Object.keys(WIDTHS) as Width[]).map((name) => (
        <button key={name} type="button" aria-pressed={width === name} aria-label={WIDTHS[name].label} title={WIDTHS[name].label} onClick={() => choose(name)}>
          <Icon d={GLYPHS[name]} size={18} />
        </button>
      ))}
    </div>
  );
}

/** The site as visitors will get it, in a frame where scripts do not run: every page, with working links between them. */
function Preview({ site, close }: { site: Site; close: () => void }) {
  useAssets();
  const [width, setWidth] = useState<Width>(site.width);
  const start = entryPath(site.model, site.at);
  const html = useMemo(() => renderPreview(site.model, site.siteName, imageUrl, start, site.network), [site.model, site.siteName, start, site.network]);
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [close]);
  return (
    <div className="ed-preview" role="dialog" aria-modal="true" aria-label="Preview of your site">
      <div className="ed-bar">
        <b className="ed-title">Preview</b>
        <WidthPicker width={width} choose={setWidth} />
        <button type="button" className="ed-done" onClick={close}>
          Back to editing
        </button>
      </div>
      <div className="ed-preview-stage">
        <iframe title="Preview of your site" sandbox="" srcDoc={html} style={{ maxWidth: WIDTHS[width].max }} />
      </div>
      <p className="ed-note ed-preview-note">Links between your pages work here. Videos, embeds and live Dash blocks show on the published site.</p>
    </div>
  );
}

/** What the bar does besides showing the site, kept apart from it so that the bar is one component for as long as the editor is open. */
interface Controls {
  actions: Actions;
  setWidth(width: Width): void;
  preview(): void;
  done(): void;
  widgetScript?: string;
  socialScripts?: SocialScripts;
}

const ControlsContext = createContext<Controls | undefined>(undefined);

function Bar() {
  const site = useSite();
  const controls = useContext(ControlsContext);
  if (!controls) throw new Error('the editor is not open');
  const { actions, setWidth, preview, done, widgetScript, socialScripts } = controls;
  const history = usePuck((state) => state.history);
  const entry = entryAt(site.model, site.at);
  const name = site.at.kind === 'post' ? (entry as Post | undefined)?.title || 'Untitled post' : (entry as Page | undefined)?.title || (site.at.index === 0 ? 'Home' : 'Page');
  return (
    <div className="ed-bar">
      <div className="ed-group">
        <Popover label="Pages and posts" glyph={GLYPHS.pages} text={name} wide>
          {(close) => <PagesMenu site={site} actions={actions} close={close} />}
        </Popover>
        <button type="button" className="ed-icon" onClick={history.back} disabled={!history.hasPast} aria-label="Undo" title="Undo">
          <Icon d={GLYPHS.undo} size={18} />
        </button>
        <button type="button" className="ed-icon" onClick={history.forward} disabled={!history.hasFuture} aria-label="Redo" title="Redo">
          <Icon d={GLYPHS.redo} size={18} />
        </button>
        <AddBlock full={(entry?.blocks.length ?? 0) >= MAX_BLOCKS} />
      </div>
      <WidthPicker width={site.width} choose={setWidth} />
      <div className="ed-group">
        <Popover label="Design and site settings" glyph={GLYPHS.design} text="Design" wide>
          {() => <DesignPanel site={site} actions={actions} />}
        </Popover>
        <Meter model={site.model} siteName={site.siteName} network={site.network} widgetScript={widgetScript} socialScripts={socialScripts} />
        <button type="button" className="ed-btn" aria-label="Preview" title="Preview your site" onClick={preview}>
          <Icon d={GLYPHS.eye} size={18} />
          <span className="ed-btn-text">Preview</span>
        </button>
        <button type="button" className="ed-done" onClick={done} title="Return to your draft to review and publish">
          Review →
        </button>
      </div>
    </div>
  );
}

function Tile({ name }: { name: string }) {
  const type = name as BlockType;
  if (!BLOCKS[type]) return <div className="ed-tile">{name}</div>;
  return (
    <div className="ed-tile" title={BLOCKS[type].hint}>
      <span className="ed-tile-icon">
        <BlockIcon type={type} />
      </span>
      <span className="ed-tile-text">
        <b>{BLOCKS[type].label}</b>
        <small>{BLOCKS[type].hint}</small>
      </span>
    </div>
  );
}

/** Fixed for the life of the page: Puck draws a new bar, losing what is typed in its panels, whenever an override changes identity. */
const OVERRIDES = { header: Bar, drawerItem: Tile };

function Editor({ options, close }: { options: EditorOptions; close: () => void }) {
  const [model, setModel] = useState(options.model);
  const [at, setAt] = useState<At>({ kind: 'page', index: 0 });
  const [mount, setMount] = useState(0);
  const [width, setWidth] = useState<Width>('desktop');
  const [previewing, setPreviewing] = useState(false);
  const latest = useRef(model);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The page being edited is handed to Puck once per visit to it; Puck keeps its own state from there.
  const initial = useMemo(() => toPuck(entryAt(latest.current, at)), [at, mount]);

  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const report = useCallback(
    (next: PageModel, now = false) => {
      if (!live.current) return;
      latest.current = next;
      setModel(next);
      clearTimeout(timer.current);
      if (now) options.onChange(next);
      else timer.current = setTimeout(() => options.onChange(next), 250);
    },
    [options],
  );

  const [toast, setToast] = useState('');
  useEffect(() => {
    if (!toast) return undefined;
    const hide = setTimeout(() => setToast(''), 6000);
    return () => clearTimeout(hide);
  }, [toast]);

  const actions = useMemo<Actions>(
    () => ({
      go: (next) => setAt(next),
      say: setToast,
      change: (next, how = {}) => {
        report(tidyPageModel(typeof next === 'function' ? next(latest.current) : next), Boolean(how.at ?? how.remount));
        if (how.at) setAt(how.at);
        if (how.remount) setMount((count) => count + 1);
      },
    }),
    [report],
  );

  const done = (): void => {
    clearTimeout(timer.current);
    options.onChange(latest.current);
    live.current = false;
    close();
  };

  const site: Site = { model, at, siteName: options.siteName(), network: options.network, width };
  const blocks = entryAt(model, at)?.blocks.length ?? 0;
  const controls: Controls = { actions, setWidth, preview: () => setPreviewing(true), done, widgetScript: options.widgetScript, socialScripts: options.socialScripts };

  return (
    <SiteContext.Provider value={site}>
      <ControlsContext.Provider value={controls}>
      <Puck
        key={`${at.kind}-${at.index}-${mount}`}
        config={configs(options.network)[rootKind(at)]}
        data={initial}
        iframe={{ enabled: false }}
        permissions={blocks >= MAX_BLOCKS ? FULL : ROOM}
        height="100%"
        onChange={(data) => report(withEntry(latest.current, at, fromPuck(data)))}
        overrides={OVERRIDES}
      />
      {previewing ? <Preview site={site} close={() => setPreviewing(false)} /> : null}
      {toast ? (
        <div className="ed-toast" role="status">
          {toast}
        </div>
      ) : null}
      </ControlsContext.Provider>
    </SiteContext.Provider>
  );
}

let root: Root | undefined;
let host: HTMLElement | undefined;

/** Opens the editor over the builder. Changes reach `onChange` as they happen. */
export function openEditor(options: EditorOptions): void {
  if (!document.getElementById('editor-style')) {
    const style = document.createElement('style');
    style.id = 'editor-style';
    style.textContent = puckCss + EDITOR_CSS;
    document.head.append(style);
  }
  root?.unmount();
  host?.remove();
  const element = document.createElement('div');
  element.className = 'ed';
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-modal', 'true');
  element.setAttribute('aria-label', 'Site editor');
  document.body.append(element);
  for (const area of document.querySelectorAll<HTMLElement>('body > header, body > main, body > aside')) area.inert = true;
  document.documentElement.classList.add('editing');
  host = element;
  root = createRoot(element);
  const close = (): void => {
    root?.unmount();
    root = undefined;
    element.remove();
    for (const area of document.querySelectorAll<HTMLElement>('body > header, body > main, body > aside')) area.inert = false;
    host = undefined;
    document.documentElement.classList.remove('editing');
    options.onClose();
  };
  root.render(<Editor options={options} close={close} />);
}
