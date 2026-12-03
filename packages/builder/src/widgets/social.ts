// Comments, polls and "Sign in with Dash" on a Dash Site. This part holds no key and no SDK: it
// draws the widgets, reads through `/dash-social-read.js` (loaded with the SDK when a widget comes
// into view), and sends every write to the write site, in a tab of its own.
import { isCommentText, isReady, newNonce, readResult, siteOfHost, threadKey, WIDGET_PATHS, WIDGET_SITES, WIDGET_VERSION, writeOrigin, type SignedIn, type WidgetAction, type WidgetResult } from '@dash-sites/core/widgets';
import type { Network } from '@dash-sites/core';
import { WIDGET_CSS } from './style.js';
import { commentsBody, commentsHead, commentsParts, composerAs, loginParts, pollParts, type CommentItem, type CommentsState, type Kid, type LoginState, type PollState, type Viewer } from './views.js';
import type * as Read from './read.js';

declare const __NETWORK__: Network;
const NETWORK = __NETWORK__;
const SIGNIN_KEY = `dash-widgets.signin.${NETWORK}`;
const REFRESH_TRIES = 20;
const REFRESH_MS = 3000;
const NOT_YET = 'Written to Dash Platform. It has not shown up here yet; reload in a minute to see it.';
const HIDDEN_FROM_OTHERS = 'Posted. The owner of this site hides your comments, so other visitors do not see it.';

const plain = (error: unknown): string => String((error as Error)?.message ?? error);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Builds DOM from a view tree. Text only ever becomes text nodes. */
function toDom(kid: Kid): globalThis.Node[] {
  if (kid === null || kid === undefined || kid === false) return [];
  if (typeof kid === 'string') return [document.createTextNode(kid)];
  if (Array.isArray(kid)) return kid.flatMap(toDom);
  const element = document.createElement(kid.tag);
  for (const [name, value] of Object.entries(kid.attrs)) if (value !== undefined) element.setAttribute(name, value);
  element.append(...kid.children.flatMap(toDom));
  return [element];
}

function addStyles(): void {
  if (document.getElementById('dash-widgets-css')) return;
  const style = document.createElement('style');
  style.id = 'dash-widgets-css';
  style.textContent = WIDGET_CSS;
  document.head.prepend(style);
}

/** A page without the builder's look gets one that follows the system's light or dark setting. */
function adoptLook(element: Element): void {
  if (getComputedStyle(element).getPropertyValue('--fg').trim() === '') element.classList.add('dw-own');
}

// Who the visitor said they are, as the write site told this page. Kept per site in this browser.
// It is what the visitor's own write site answered, not a proof to anyone else.
const viewerListeners = new Set<() => void>();

function readViewer(): Viewer | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(SIGNIN_KEY) ?? 'null') as Record<string, unknown> | null;
    if (saved && typeof saved.name === 'string' && typeof saved.identityId === 'string') return { name: saved.name, identityId: saved.identityId };
  } catch {
    // no storage: signed out
  }
  return undefined;
}

let viewer = readViewer();

function setViewer(next: SignedIn | undefined): void {
  const changed = next?.identityId !== viewer?.identityId || next?.name !== viewer?.name;
  viewer = next ? { name: next.name, identityId: next.identityId } : undefined;
  try {
    if (viewer) localStorage.setItem(SIGNIN_KEY, JSON.stringify(viewer));
    else localStorage.removeItem(SIGNIN_KEY);
  } catch {
    // kept for this page only
  }
  if (!changed) return;
  for (const listener of viewerListeners) listener();
  document.dispatchEvent(new CustomEvent(viewer ? 'dash:signin' : 'dash:signout', { detail: viewer ? { ...viewer } : null }));
}

window.addEventListener('storage', (event) => {
  if (event.key !== SIGNIN_KEY) return;
  const before = viewer;
  viewer = readViewer();
  if (before?.identityId !== viewer?.identityId) {
    for (const listener of viewerListeners) listener();
    document.dispatchEvent(new CustomEvent(viewer ? 'dash:signin' : 'dash:signout', { detail: viewer ? { ...viewer } : null }));
  }
});

/**
 * Opens the write site in a tab and hands it one request. It must be called straight from a click,
 * before anything is awaited, or the browser blocks the tab. Messages are taken only from that tab,
 * at the write site's exact origin, and an answer only with this request's nonce. Resolves with
 * nothing when the tab is closed without an answer.
 */
function ask(element: Element, action: WidgetAction): Promise<WidgetResult | undefined> {
  const name = element.getAttribute('writer') || WIDGET_SITES[NETWORK]?.name;
  const origin = name ? writeOrigin(location, name) : undefined;
  if (!origin) return Promise.reject(new Error('This page is not at an address the Dash write site can be opened from.'));
  const tab = window.open(`${origin}/`, '_blank');
  if (!tab) return Promise.reject(new Error('Your browser blocked the Dash tab. Allow pop-ups for this site, then try again.'));
  const request = { type: 'dash-widgets:request', v: WIDGET_VERSION, nonce: newNonce(), action };
  return new Promise((resolve) => {
    const end = (result: WidgetResult | undefined): void => {
      window.removeEventListener('message', listen);
      clearInterval(watch);
      if (result?.signedIn) setViewer(result.signedIn);
      resolve(result);
    };
    const listen = (event: MessageEvent): void => {
      if (event.origin !== origin || event.source !== tab) return;
      if (isReady(event.data)) tab.postMessage(request, origin);
      else {
        const result = readResult(event.data, request.nonce);
        if (result) end(result);
      }
    };
    const watch = setInterval(() => {
      if (tab.closed) end(undefined);
    }, 500);
    window.addEventListener('message', listen);
  });
}

const CLOSED = 'The Dash tab was closed before anything was written.';

let reading: Promise<typeof Read> | undefined;
const loadRead = (): Promise<typeof Read> => {
  const at = WIDGET_PATHS.read;
  reading ??= (import(at) as Promise<typeof Read>).catch((error: unknown) => {
    reading = undefined;
    throw error;
  });
  return reading;
};

interface Place {
  /** The site whose threads are shown: the `name` attribute, else the page's own name. */
  label?: string;
  problem?: string;
}

function placeOf(element: Element): Place {
  if (element.getAttribute('net') !== NETWORK) return { problem: `This was published for ${element.getAttribute('net') ?? 'another network'}, and this script reads ${NETWORK}.` };
  if (!WIDGET_SITES[NETWORK]) return { problem: `Comments and polls are not available on ${NETWORK} yet.` };
  const label = (element.getAttribute('name') || siteOfHost(location.hostname)?.label || '').toLowerCase().replace(/\.dash$/, '');
  return label ? { label } : { problem: 'This page is not at a Dash Site address, so it has no comments.' };
}

const whenVisible = (element: Element, run: () => void): void => {
  if (!('IntersectionObserver' in window)) return run();
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        run();
      }
    },
    { rootMargin: '300px' },
  );
  observer.observe(element);
};

async function siteOrProblem(place: Place): Promise<Read.SiteOnPlatform> {
  const read = await loadRead();
  return read.siteOf(NETWORK, place.label as string);
}

function failure(error: unknown, what: string): { status: 'failed' | 'unavailable'; reason: string } {
  if ((error as Error)?.name === 'NoSite') return { status: 'unavailable', reason: plain(error) };
  return { status: 'failed', reason: `${what} could not be read from Dash Platform just now.` };
}

class CommentsWidget {
  private state: CommentsState;
  private readonly place: Place;
  private readonly thread: string;
  private readonly order: 'asc' | 'desc';
  private readonly limit: number;
  private site?: Read.SiteOnPlatform;
  private next?: string;
  private items: Array<{ comment: Read.ThreadPage['items'][number]['comment']; hide?: Read.ThreadPage['items'][number]['hide'] }> = [];
  private head!: HTMLElement;
  private form!: HTMLFormElement;
  private body!: HTMLElement;

  constructor(private readonly element: HTMLElement) {
    this.place = placeOf(element);
    this.thread = threadKey(location.pathname, element.getAttribute('thread'));
    this.order = element.getAttribute('order') === 'oldest' ? 'asc' : 'desc';
    this.limit = Math.min(100, Math.max(1, Number(element.getAttribute('size')) || 10));
    const title = element.querySelector('.dw-h')?.textContent ?? '';
    this.state = { title, status: this.place.problem ? 'unavailable' : 'loading', reason: this.place.problem, comments: [], more: false, newer: 0, viewer, now: Date.now(), mode: 'live' };
    adoptLook(element);
    element.replaceChildren(...toDom(commentsParts(this.state)));
    this.head = element.querySelector('.dw-head') as HTMLElement;
    this.form = element.querySelector('.dw-form') as HTMLFormElement;
    this.body = element.querySelector('.dw-body') as HTMLElement;
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.post();
    });
    element.addEventListener('click', (event) => this.click(event));
    viewerListeners.add(() => this.update({ viewer, owner: viewer !== undefined && viewer.identityId === this.site?.ownerId, comments: this.visible() }));
    if (!this.place.problem) whenVisible(element, () => void this.load());
  }

  /**
   * The count to show. Platform's count includes hidden comments; once the whole thread has been
   * read, the comments visitors see are counted instead.
   */
  private shownCount(platform: number): number {
    return this.next === undefined ? this.items.filter((item) => !item.hide).length : platform;
  }

  private visible(): CommentItem[] {
    const owner = viewer !== undefined && viewer.identityId === this.site?.ownerId;
    return this.items.flatMap(({ comment, hide }) => {
      if (hide && !owner) return [];
      const item: CommentItem = { id: comment.id, name: `${comment.name.label}.dash`, authorId: comment.authorId, text: comment.text, createdAt: comment.createdAt, ...(comment.replyTo ? { replyTo: comment.replyTo } : {}) };
      return [hide ? { ...item, hidden: { by: hide.commentId === comment.id ? 'comment' : 'author', hideId: hide.id } } : item];
    });
  }

  private update(patch: Partial<CommentsState>): void {
    this.state = { ...this.state, ...patch, now: Date.now() };
    this.head.replaceWith(...toDom(commentsHead(this.state)));
    this.head = this.element.querySelector('.dw-head') as HTMLElement;
    this.form.querySelector('.dw-as')?.replaceWith(...toDom(composerAs(this.state)));
    const text = this.form.querySelector('textarea') as HTMLTextAreaElement;
    text.disabled = this.state.status === 'unavailable' || this.state.busy !== undefined;
    this.body.replaceWith(...toDom(commentsBody(this.state)));
    this.body = this.element.querySelector('.dw-body') as HTMLElement;
  }

  async load(fresh = false): Promise<void> {
    if (!fresh) this.update({ status: 'loading', notice: undefined });
    try {
      this.site ??= await siteOrProblem(this.place);
      const read = await loadRead();
      const page = await read.readThread(NETWORK, this.site, this.thread, { order: this.order, limit: this.limit, fresh });
      this.items = page.items;
      this.next = page.next;
      this.update({ status: 'ready', count: this.shownCount(page.count ?? 0), more: page.next !== undefined, newer: page.newer, comments: this.visible(), owner: viewer !== undefined && viewer.identityId === this.site.ownerId });
    } catch (error) {
      if (!fresh) this.update(failure(error, 'Comments'));
      else throw error;
    }
  }

  private async more(): Promise<void> {
    if (!this.site || !this.next || this.state.loadingMore) return;
    this.update({ loadingMore: true });
    try {
      const read = await loadRead();
      const page = await read.readThread(NETWORK, this.site, this.thread, { order: this.order, limit: this.limit, startAfter: this.next });
      const known = new Set(this.items.map((item) => item.comment.id));
      this.items = [...this.items, ...page.items.filter((item) => !known.has(item.comment.id))];
      this.next = page.next;
      this.update({ loadingMore: false, more: page.next !== undefined, newer: this.state.newer + page.newer, comments: this.visible(), count: this.shownCount(this.state.count ?? 0) });
    } catch {
      this.update({ loadingMore: false, notice: { ok: false, text: 'More comments could not be read just now. Try again.' } });
    }
  }

  private click(event: Event): void {
    const target = (event.target as Element).closest('[data-act]');
    if (!target || !this.element.contains(target) || target.tagName === 'FORM') return;
    const id = target.getAttribute('data-id') ?? '';
    const comment = this.state.comments.find((entry) => entry.id === id);
    switch (target.getAttribute('data-act')) {
      case 'retry':
        return void this.load();
      case 'more':
        return void this.more();
      case 'reply':
        if (!comment) return;
        this.update({ replyingTo: comment });
        this.form.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        (this.form.querySelector('textarea') as HTMLTextAreaElement).focus({ preventScroll: true });
        return;
      case 'cancel-reply':
        return this.update({ replyingTo: undefined });
      case 'delete':
        if (comment) this.write({ kind: 'delete', site: this.site?.label ?? '', comment: id }, 'Deleting in the Dash tab…', async (read) => !(await read.readComment(NETWORK, id)), 'Deleted.');
        return;
      case 'hide':
        this.write({ kind: 'hide', site: this.site?.label ?? '', comment: id }, 'Hiding in the Dash tab…', async (read, site) => (await read.readHides(NETWORK, site)).some((hide) => hide.commentId === id), 'Hidden. Visitors no longer see it.');
        return;
      case 'mute':
        this.write({ kind: 'mute', site: this.site?.label ?? '', author: id }, 'Muting in the Dash tab…', async (read, site) => (await read.readHides(NETWORK, site)).some((hide) => hide.authorId === id), 'Muted. Visitors no longer see comments by this author.');
        return;
      case 'unhide':
        this.write({ kind: 'unhide', site: this.site?.label ?? '', hide: id }, 'Showing it again in the Dash tab…', async (read, site) => !(await read.readHides(NETWORK, site)).some((hide) => hide.id === id), 'Visitors see it again.');
        return;
    }
  }

  private post(): void {
    const field = this.form.querySelector('textarea') as HTMLTextAreaElement;
    const text = field.value.trim();
    if (!this.site || this.state.status !== 'ready') return this.update({ notice: { ok: false, text: 'Wait until the comments have been read, then post.' } });
    if (!isCommentText(text)) return this.update({ notice: { ok: false, text: text ? 'A comment is at most 2,000 characters.' : 'Write something first.' } });
    const replyTo = this.state.replyingTo?.id;
    const posted = async (read: typeof Read, site: Read.SiteOnPlatform, result: WidgetResult): Promise<boolean | string> => {
      const author = result.signedIn?.identityId ?? viewer?.identityId;
      const newest = await read.readThread(NETWORK, site, this.thread, { order: 'desc', limit: 10, fresh: true });
      const mine = newest.items.find((item) => item.comment.authorId === author && item.comment.text === text && item.comment.replyTo === replyTo);
      return mine?.hide ? HIDDEN_FROM_OTHERS : mine !== undefined;
    };
    this.write({ kind: 'comment', site: this.site.label, thread: this.thread, text, ...(replyTo ? { replyTo } : {}) }, 'Waiting for the Dash tab…', posted, 'Posted.', () => {
      field.value = '';
      this.update({ replyingTo: undefined });
    });
  }

  /** Sends one write to the write site, then asks Platform until it holds it. `landed` may answer with its own words for the notice. */
  private write(action: WidgetAction, busy: string, landed: (read: typeof Read, site: Read.SiteOnPlatform, result: WidgetResult) => Promise<boolean | string>, done: string, onDone?: () => void): void {
    if (this.state.busy) return;
    const asked = ask(this.element, action);
    this.update({ busy, notice: undefined });
    void asked.then(
      async (result) => {
        if (!result) return this.update({ busy: undefined, notice: { ok: false, text: CLOSED } });
        if (!result.ok) return this.update({ busy: undefined, notice: { ok: false, text: result.error ?? 'The Dash tab could not write this.' } });
        onDone?.();
        this.update({ busy: 'Written. Reading it back from Dash Platform…' });
        const site = this.site;
        let shown: boolean | string = false;
        for (let attempt = 0; site && attempt < REFRESH_TRIES && !shown; attempt++) {
          shown = await loadRead()
            .then((read) => landed(read, site, result))
            .catch(() => false);
          if (!shown) await sleep(REFRESH_MS);
        }
        await this.load(true).catch(() => undefined);
        this.update({ busy: undefined, notice: { ok: true, text: typeof shown === 'string' ? shown : shown ? done : NOT_YET } });
      },
      (error: unknown) => this.update({ busy: undefined, notice: { ok: false, text: plain(error) } }),
    );
  }
}

class PollWidget {
  private state: PollState;
  private readonly place: Place;
  private readonly slug: string;
  private site?: Read.SiteOnPlatform;

  constructor(private readonly element: HTMLElement) {
    this.place = placeOf(element);
    this.slug = element.getAttribute('slug') ?? '';
    const question = element.querySelector('.dw-q')?.textContent ?? '';
    const options = [...element.querySelectorAll('.dw-lab')].map((label) => label.textContent ?? '');
    this.state = { status: this.place.problem ? 'unavailable' : 'loading', reason: this.place.problem, question, options, viewer, now: Date.now(), mode: 'live' };
    adoptLook(element);
    this.draw();
    element.addEventListener('click', (event) => this.click(event));
    viewerListeners.add(() => void this.load(true));
    if (!this.place.problem) whenVisible(element, () => void this.load());
  }

  private draw(patch: Partial<PollState> = {}): void {
    this.state = { ...this.state, ...patch, now: Date.now() };
    this.element.replaceChildren(...toDom(pollParts(this.state)));
  }

  async load(quiet = false): Promise<boolean> {
    if (!quiet) this.draw({ status: 'loading' });
    try {
      this.site ??= await siteOrProblem(this.place);
      const read = await loadRead();
      const found = await read.readPoll(NETWORK, this.site, this.slug, viewer?.identityId);
      if (!found.poll || !found.tally) {
        this.draw({ status: 'missing' });
        return false;
      }
      this.draw({ status: 'ready', question: found.poll.question, options: found.poll.options, counts: found.tally.counts, closesAt: found.poll.closesAt, closed: found.tally.closed, mine: found.mine, viewer });
      return true;
    } catch (error) {
      if (!quiet) this.draw(failure(error, 'The poll'));
      return false;
    }
  }

  private click(event: Event): void {
    const target = (event.target as Element).closest('[data-act]');
    if (!target || !this.element.contains(target)) return;
    if (target.getAttribute('data-act') === 'retry') return void this.load();
    if (target.getAttribute('data-act') !== 'vote' || !this.site || this.state.busy) return;
    const choice = Number(target.getAttribute('data-id'));
    const asked = ask(this.element, { kind: 'vote', site: this.site.label, slug: this.slug, choice });
    this.draw({ busy: 'Waiting for the Dash tab…', notice: undefined });
    void asked.then(
      async (result) => {
        if (!result) return this.draw({ busy: undefined, notice: { ok: false, text: CLOSED } });
        if (!result.ok) return this.draw({ busy: undefined, notice: { ok: false, text: result.error ?? 'The Dash tab could not vote.' } });
        this.draw({ busy: 'Voted. Reading the new count from Dash Platform…' });
        // The vote and the count are two reads, and a node a block behind can answer the second.
        const counted = (): boolean => this.state.mine !== undefined && (this.state.counts?.[this.state.mine] ?? 0) > 0;
        for (let attempt = 0; attempt < REFRESH_TRIES && !counted(); attempt++) {
          await this.load(true);
          if (!counted()) await sleep(REFRESH_MS);
        }
        this.draw({ busy: undefined, notice: { ok: true, text: counted() ? 'Your vote is counted.' : NOT_YET } });
      },
      (error: unknown) => this.draw({ busy: undefined, notice: { ok: false, text: plain(error) } }),
    );
  }
}

class LoginWidget {
  private state: LoginState;

  constructor(private readonly element: HTMLElement) {
    const label = element.querySelector('.dw-btn')?.textContent ?? '';
    const problem = placeOf(element).problem;
    this.state = { label, viewer, mode: 'live', ...(problem ? { notice: { ok: false, text: problem } } : {}) };
    adoptLook(element);
    this.draw();
    element.addEventListener('click', (event) => this.click(event));
    viewerListeners.add(() => this.draw({ viewer, notice: undefined }));
  }

  private draw(patch: Partial<LoginState> = {}): void {
    this.state = { ...this.state, ...patch };
    this.element.replaceChildren(...toDom(loginParts(this.state)));
  }

  private click(event: Event): void {
    const action = (event.target as Element).closest('[data-act]')?.getAttribute('data-act');
    if (action === 'signout') return setViewer(undefined);
    if (action !== 'signin' || this.state.busy) return;
    const asked = ask(this.element, { kind: 'signin' });
    this.draw({ busy: true, notice: undefined });
    void asked.then(
      (result) => this.draw({ busy: false, viewer, notice: result?.ok ? undefined : { ok: false, text: result?.error ?? 'The sign-in tab was closed before you signed in.' } }),
      (error: unknown) => this.draw({ busy: false, notice: { ok: false, text: plain(error) } }),
    );
  }
}

const WIDGETS: Record<string, new (element: HTMLElement) => unknown> = { 'dash-comments': CommentsWidget, 'dash-poll': PollWidget, 'dash-login': LoginWidget };
const started = new WeakSet<Element>();

export function start(): void {
  addStyles();
  for (const [tag, Widget] of Object.entries(WIDGETS)) {
    for (const element of document.querySelectorAll<HTMLElement>(`${tag}[v="${WIDGET_VERSION}"]`)) {
      if (started.has(element)) continue;
      started.add(element);
      new Widget(element);
    }
  }
}

start();
