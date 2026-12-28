import { formatDash, parseName, readerConfig, type Network, type PlaceFetchers, type SiteFile } from '@dash-sites/core';
import type { EvoReader } from '@dash-sites/core/evo';
import { findSiteAsset, onSiteAssetsChange, setSiteAssets, siteAssets } from './assets.js';
import { dataUrl } from './files.js';
import { keepOutside, onOutsideChange, outsidePlaces, rememberOutside } from './outside.js';
import { costSplit, currentFees, onFeesChange, pendingCostText, platformPrice, sizeText, type CostSplit } from './page/cost.js';
import { loadPageDraft, savePageDraft } from './page/draft.js';
import { emptyPageModel, imagePaths, isBlankModel, MAX_INVITED, MAX_MODERATORS, tidyPageModel, type PageModel } from './page/model.js';
import { describeSite, renderPreview, renderSite, type SocialScripts } from './page/render.js';
import { starterPage, TEMPLATES, type Template } from './page/templates.js';
import { adopt, keepPublishedIn, moderationChanges, moderationOfModel, publishedIsNewer, savePublished, newPolls, onPublishedChange, pollsCredits, publishedFor, setPublished, sitePolls, socialReady, type HeldModeration, type ModerationSpec, type PollSpec } from './page/social.js';
import { swatch, THEMES, type Theme } from './page/theme.js';
import { mountTemplates } from './templates-ui.js';
import type { KeyValue } from './wallet.js';

/** The script a site with a live Dash block carries, bundled into the builder when it is built. */
declare const __WIDGETS_JS__: string | undefined;
declare const __SOCIAL_JS__: string | undefined;
declare const __SOCIAL_READ_JS__: string | undefined;
declare const __SOCIAL_WRITE_JS__: string | undefined;
const WIDGET_SCRIPT = typeof __WIDGETS_JS__ === 'string' ? __WIDGETS_JS__ : undefined;
/** The parts of the widget script for comments, polls and signing in, bundled for this builder's network. */
export const SOCIAL_SCRIPTS: SocialScripts | undefined =
  typeof __SOCIAL_JS__ === 'string' && typeof __SOCIAL_READ_JS__ === 'string' && typeof __SOCIAL_WRITE_JS__ === 'string' ? { social: __SOCIAL_JS__, read: __SOCIAL_READ_JS__, write: __SOCIAL_WRITE_JS__ } : undefined;

export interface PageTabOptions {
  network: Network;
  storage: KeyValue | undefined;
  siteName(): string;
  /** The identity that is signed in, if any. */
  identity(): string | undefined;
  /** How files kept outside Platform are fetched when a published page is opened again. */
  places: PlaceFetchers;
  /** Which of these polls, by slug, a site record has open on Platform. */
  pollsOpen(siteId: string, slugs: string[]): Promise<string[]>;
  /** Who may comment on a site record as Platform holds it: every member, by identity, under a name it owns if any, preferring the names given. */
  moderationOpen(siteId: string, preferred: string[]): Promise<HeldModeration>;
  /** A publish is under way: the editor stays closed, since the publish may put what Platform holds into the page. */
  publishing(): boolean;
  /** Called whenever the page or its images change. */
  onChange(): void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const message = (error: unknown): string => String((error as Error)?.message ?? error);

let options: PageTabOptions;
let model: PageModel;
let draftNote = '';
let reader: Promise<EvoReader> | undefined;
let revision = 0;
let reopening: symbol | undefined;
let editing = false;

/** The files of the site being built, or none while it is empty. */
export function pageFiles(siteName: string): SiteFile[] {
  return isBlankModel(model) ? [] : renderSite(model, siteName, siteAssets(), { network: options.network, widgetScript: WIDGET_SCRIPT, socialScripts: SOCIAL_SCRIPTS });
}

const assetUrl = (path: string): string | undefined => {
  const asset = findSiteAsset(path);
  return asset && dataUrl(asset.bytes, asset.type);
};

/**
 * Makes the editor show who may comment as Platform holds it, and makes that the baseline a publish
 * applies the owner's edits to. Returns how many listed identities the editor does not show.
 */
export function adoptModeration(siteLabel: string, siteId: string, polls: ReadonlySet<string>, held: HeldModeration): number {
  const adopted = adopt(model, siteLabel, siteId, polls, held);
  setPageModel(adopted.model);
  setPublished(adopted.published);
  return adopted.unshown;
}

/** The names the site being built lists for comments, as typed. */
export const listedNames = (): string[] => [...model.site.moderators, ...model.site.invited].map(({ name }) => name);

/** Who may comment is a setting of the site, not of its pages: a template or a fresh start keeps it. */
const keepingComments = (next: PageModel): PageModel => ({ ...next, site: { ...next.site, comments: model.site.comments, moderators: model.site.moderators, invited: model.site.invited } });

/** The polls the site being built asks for, which publishing opens where they are missing. */
export function pagePolls(): PollSpec[] {
  return socialReady(options.network) ? sitePolls(model) : [];
}

/** Who may comment, as the site being built asks: publishing writes it where Platform differs. */
export function pageModeration(): ModerationSpec | undefined {
  return socialReady(options.network) ? moderationOfModel(model) : undefined;
}

/** The site being built as one document for the builder's preview, where scripts do not run; nothing while it is empty. */
export function pagePreview(siteName: string): string | undefined {
  return isBlankModel(model) ? undefined : renderPreview(model, siteName, assetUrl, '/', options.network);
}

function costText(split: CostSplit | undefined): string {
  if (!split) return '';
  const images = split.imageCount === 0 ? '' : ` Of that, ${split.imageCount === 1 ? 'one picture' : `${split.imageCount} pictures`} (${sizeText(split.imageBytes)}) ${split.imageCount === 1 ? 'is' : 'are'} about ${formatDash(split.images)}.`;
  const outside = split.outsideCount === 0 ? '' : ` ${split.outsideCount === 1 ? 'One picture is kept outside Platform and costs' : `${split.outsideCount} pictures are kept outside Platform and cost`} nothing to store on it.`;
  return `About ${formatDash(split.total)} to publish, paid once.${images}${outside}${socialCostText()}`;
}

/** About what publishing adds for the site's polls and who may comment, at the name it goes to; while what it holds is not known, everything counts as new. */
export function socialCostText(): string {
  if (!socialReady(options.network)) return '';
  const known = publishedFor(options.siteName().replace(/\.dash$/, ''));
  const fresh = newPolls(model, known);
  const polls = fresh.length;
  const opened = polls === 0 ? '' : ` Opening ${polls === 1 ? 'its new poll' : `its ${polls} new polls`} adds about ${formatDash(pollsCredits(fresh))}.`;
  const changes = moderationChanges(moderationOfModel(model), known);
  const settings =
    changes.writes === 0
      ? ''
      : ` Writing who may comment takes ${known ? '' : 'about '}${changes.writes === 1 ? 'one record' : `${changes.writes} records`}${changes.credits > 0n ? `, about ${formatDash(changes.credits)}` : ''}${changes.removals > 0 ? `; taking ${changes.removals === 1 ? 'a name' : `${changes.removals} names`} off the list refunds a little` : ''}.`;
  return `${opened}${settings}`;
}

const DRAFT_NOTES = {
  saved: 'Your draft is kept in this browser.',
  'without-images': 'Your draft is kept in this browser, but its pictures are too large to keep: if you reload, add them again.',
  failed: 'This browser does not keep drafts, so the site lasts only while this tab is open.',
  newer: 'This browser holds a draft made with a newer builder, and it is left as it is. Reload to get the latest builder. A site built here lasts only while this tab is open.',
};

function save(): void {
  // A draft written beside baselines this builder cannot read would be taken, after a reload, for one made against them.
  if (socialReady(options.network) && publishedIsNewer()) {
    draftNote = DRAFT_NOTES.newer;
    return;
  }
  const saved = savePageDraft(options.storage, model, siteAssets());
  // With the draft, and only when it was written, so that a reload never pairs a draft with what another tab knows.
  if (socialReady(options.network) && (saved === 'saved' || saved === 'without-images')) savePublished();
  draftNote = DRAFT_NOTES[saved];
}

function changed(): void {
  revision += 1;
  save();
  render();
  options.onChange();
}

export function setPageModel(next: PageModel): void {
  model = tidyPageModel(next);
  changed();
}

function renderThemes(): void {
  const group = $('themes');
  if (!group.childElementCount) {
    for (const theme of Object.keys(THEMES) as Theme[]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.value = theme;
      button.setAttribute('role', 'radio');
      button.title = THEMES[theme].hint;
      button.textContent = THEMES[theme].label;
      const colors = swatch(theme)[0]!;
      button.style.setProperty('--sample', colors.bg);
      button.style.setProperty('--accent', colors.accent);
      button.addEventListener('click', () => setPageModel({ ...model, theme }));
      group.append(button);
    }
  }
  for (const button of group.querySelectorAll('button')) button.setAttribute('aria-checked', String(button.value === model.theme));
}

function render(): void {
  const blank = isBlankModel(model);
  $('start').hidden = !blank;
  $('site-card').hidden = blank;
  const title = $('site-title');
  if (blank) {
    title.className = 'address';
    title.replaceChildren(Object.assign(document.createElement('span'), { className: 'address-name', textContent: 'yourname' }), Object.assign(document.createElement('span'), { className: 'address-tld', textContent: '.dash' }));
  } else {
    title.className = '';
    title.textContent = 'Your draft';
  }
  $('blank-page').hidden = !blank;
  $('choose-template').hidden = !blank;
  $('edit-page').hidden = blank;
  $('compare').hidden = blank;
  $('page-summary').textContent = blank ? '' : describeSite(model);
  if (!blank) renderThemes();
  const stored = new Map(siteAssets().map((asset) => [asset.path, asset]));
  const used = imagePaths(model);
  const missing = used.filter((path) => !stored.has(path)).length;
  $('page-images').replaceChildren(
    ...used.flatMap((path) => {
      const asset = stored.get(path);
      if (!asset) return [];
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = path;
      const size = document.createElement('span');
      size.textContent = `${sizeText(asset.bytes.length)}, ${outsidePlaces(asset.bytes).length > 0 ? 'outside Platform' : (platformPrice(asset) ?? (currentFees() ? 'too large for Platform' : 'cost not known yet'))}`;
      item.append(name, size);
      return [item];
    }),
  );
  const files = keepOutside(pageFiles(options.siteName()));
  $('page-cost').textContent = files.length > 0 && !currentFees() ? pendingCostText() : costText(costSplit(files));
  $('page-draft').textContent = blank ? '' : [missing > 0 ? `${missing === 1 ? 'One picture was' : `${missing} pictures were`} not kept with the draft; add ${missing === 1 ? 'it' : 'them'} again in the editor.` : '', draftNote].filter(Boolean).join(' ');
}

/** The editor is open, or a published site is being read into the page: a publish must not change the page under either. */
export const pageEditing = (): boolean => editing || !!reopening;

async function openEditor(button: HTMLButtonElement): Promise<void> {
  if (pageEditing()) return;
  if (options.publishing()) {
    $('page-error').textContent = 'Your site is being published. Open the editor when that is done.';
    return;
  }
  const caption = button.querySelector('span')!;
  const text = caption.textContent;
  button.disabled = true;
  caption.textContent = 'Opening…';
  $('page-error').textContent = '';
  try {
    const editor = await import('./editor/editor.js');
    if (pageEditing() || options.publishing() || $('panel-write').hidden || document.querySelector('dialog[open]')) return;
    if (isBlankModel(model)) setPageModel(starterPage(model.theme));
    editor.openEditor({
      model,
      network: options.network,
      widgetScript: WIDGET_SCRIPT,
      socialScripts: SOCIAL_SCRIPTS,
      siteName: options.siteName,
      onChange: setPageModel,
      onClose: () => {
        editing = false;
        $(isBlankModel(model) ? 'blank-page' : 'edit-page').focus();
      },
    });
    editing = true;
  } catch (error) {
    $('page-error').textContent = `The editor did not load: ${message(error)}`;
  } finally {
    button.disabled = false;
    caption.textContent = text;
  }
}

function useTemplate(template: Template): void {
  if (options.publishing() || pageEditing()) return;
  if (!isBlankModel(model) && !confirm(`Replace your draft with the ${template.name} template? This cannot be undone.`)) return;
  $('opened-site').textContent = '';
  setSiteAssets([]);
  setPageModel(keepingComments(template.build(options.network)));
  void openEditor($<HTMLButtonElement>('edit-page'));
}

async function reopen(input: string): Promise<void> {
  const status = $('reopen-status');
  const name = parseName(input);
  if (!name) {
    status.textContent = 'Enter a name such as alice.dash.';
    return;
  }
  if (editing || reopening) return;
  if (options.publishing()) {
    status.textContent = 'Your site is being published. Open another when that is done.';
    return;
  }
  if (!isBlankModel(model) && !confirm(`Replace the site you are building with the one published at ${name.label}.dash?`)) return;
  const button = $<HTMLFormElement>('reopen-form').querySelector('button') as HTMLButtonElement;
  button.disabled = true;
  const request = Symbol();
  reopening = request;
  const started = revision;
  status.textContent = `Reading ${name.label}.dash from Dash Platform…`;
  try {
    reader ??= import('@dash-sites/core/evo').then((evo) => evo.EvoReader.connect(readerConfig(options.network)));
    const connected = await reader.catch((error: unknown) => {
      reader = undefined;
      throw error;
    });
    const { readPublishedPage, trustedOutside } = await import('./page/reopen.js');
    const opened = await readPublishedPage(connected, `${name.label}.dash`, options.places);
    const asked = socialReady(options.network) ? sitePolls(opened.model).map((poll) => poll.slug) : [];
    const open = asked.length > 0 ? await options.pollsOpen(opened.siteId, asked).catch(() => [] as string[]) : [];
    const preferred = [...opened.model.site.moderators, ...opened.model.site.invited].map(({ name }) => name);
    const moderation = socialReady(options.network) ? await options.moderationOpen(opened.siteId, preferred) : undefined;
    const dialog = $<HTMLDialogElement>('reopen');
    if (!dialog.open || reopening !== request) return;
    if (revision !== started) {
      status.textContent = `The site you are building changed while ${opened.name} was being read, so it was not replaced. Open ${opened.name} again to load it.`;
      return;
    }
    const trusted = trustedOutside(opened, options.identity());
    for (const file of trusted) rememberOutside(file.sha256, file.places);
    setSiteAssets(opened.assets);
    setPageModel(opened.model);
    const kept = adoptModeration(name.label, opened.siteId, new Set(open), moderation ?? { mode: 'open', members: [] });
    const outside = opened.outside.length - trusted.length;
    const unkept = outside === 0 ? '' : ` ${outside === 1 ? 'One image is' : `${outside} images are`} kept outside Platform. Publishing would store ${outside === 1 ? 'it' : 'them'} on Platform: to keep ${outside === 1 ? 'it' : 'them'} outside, sign in as the owner and open the site again.`;
    const dropped = trusted.length === 0 || opened.unknownPlaces === 0 ? '' : ` Its images also list ${opened.unknownPlaces === 1 ? 'a place' : `${opened.unknownPlaces} places`} of a kind this builder does not know, and publishing from here leaves ${opened.unknownPlaces === 1 ? 'it' : 'them'} out: reload to get the latest builder first.`;
    const lost = opened.lost.length === 0 ? '' : ` ${opened.lost.length === 1 ? 'One image is' : `${opened.lost.length} images are`} kept outside Platform and could not be fetched (${opened.lost.join(', ')}); add ${opened.lost.length === 1 ? 'it' : 'them'} again in the editor.`;
    const unnamed = kept > 0 ? ` ${kept === 1 ? 'One identity it lists for comments is' : `${kept} identities it lists for comments are`} not shown in the editor (no Dash name now, or past its limits of ${MAX_MODERATORS} moderators and ${MAX_INVITED} invited); publishing from here leaves ${kept === 1 ? 'it' : 'them'} on the list as ${kept === 1 ? 'it is' : 'they are'}.` : '';
    status.textContent = `Opened the site published at ${opened.name}${moderation ? ', with who may comment as Dash Platform holds it' : ''}. Publishing again stores only what changed.${unkept}${dropped}${lost}${unnamed}`;
    $('opened-site').textContent = status.textContent;
    dialog.close();
  } catch (error) {
    if (reopening === request) status.textContent = message(error);
  } finally {
    if (reopening === request) {
      reopening = undefined;
      button.disabled = false;
    }
  }
}

export function mountPageTab(given: PageTabOptions): void {
  options = given;
  const draft = loadPageDraft(options.storage);
  model = draft.model;
  if (draft.newer) draftNote = DRAFT_NOTES.newer;
  window.addEventListener('beforeunload', (event) => {
    if (draftNote && draftNote !== DRAFT_NOTES.saved && !isBlankModel(model)) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
  if (socialReady(options.network)) keepPublishedIn(options.storage);
  setSiteAssets(draft.assets);
  onSiteAssetsChange(changed);
  onOutsideChange(render);
  onFeesChange(render);
  onPublishedChange((kept) => {
    if (kept) save();
    render();
  });
  mountTemplates($('templates'), { templates: TEMPLATES, siteName: options.siteName, network: options.network, use: useTemplate });
  render();
  for (const id of ['edit-page', 'blank-page']) $(id).addEventListener('click', (event) => void openEditor(event.currentTarget as HTMLButtonElement));
  $('clear-page').addEventListener('click', () => {
    if (confirm('Throw this site away and start over with a template? This cannot be undone.')) {
      $('opened-site').textContent = '';
      setSiteAssets([]);
      setPageModel(keepingComments(emptyPageModel(model.theme)));
      $('blank-page').focus();
    }
  });
  $('open-existing').addEventListener('click', () => {
    $('reopen-status').textContent = '';
    $<HTMLDialogElement>('reopen').showModal();
  });
  $('reopen').addEventListener('close', () => {
    reopening = undefined;
    $('reopen-form').querySelector('button')!.disabled = false;
  });
  $('reopen-name').addEventListener('input', (event) => delete (event.target as HTMLElement).dataset.suggested);
  $<HTMLFormElement>('reopen-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void reopen($<HTMLInputElement>('reopen-name').value);
  });
}

/** Suggests the chosen name for reopening, unless the owner typed another. */
export function suggestReopen(label: string | undefined): void {
  const input = $<HTMLInputElement>('reopen-name');
  if (label && (!input.value || input.dataset.suggested === 'true')) {
    input.value = `${label}.dash`;
    input.dataset.suggested = 'true';
  }
}
