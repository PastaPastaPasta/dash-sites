// Comments, polls and "Sign in with Dash" on a Dash Site. This part holds no key and no SDK: it
// draws the widgets and the dialog, reads through `/dash-social-read.js` (loaded with the SDK when a
// widget comes into view) and signs through `/dash-social-write.js` (loaded when the visitor acts).
import { SOCIAL_DEPLOYMENTS, type Network } from '@dash-sites/core';
import { dashSiteOfHost, explainWriteError, isCommentText, writeOutcomeUnknown, threadKey, walletLabel, WIDGET_PATHS, WIDGET_VERSION } from '@dash-sites/core/widgets';
import type { WriteAction } from './flow.js';
import { Reads } from './reads.js';
import { keyStorageName, viewerOf, type Viewer } from './session.js';
import { DIALOG_CSS, WIDGET_CSS } from './style.js';
import { commentsBody, commentsHead, commentsParts, composerAs, dialogParts, loginParts, pollParts, type CommentItem, type CommentsState, type DialogState, type Kid, type LoginState, type PollState } from './views.js';
import type * as Read from './read.js';
import type * as Write from './write.js';

declare const __NETWORK__: Network;
const NETWORK = __NETWORK__;
const CONTRACT = SOCIAL_DEPLOYMENTS[NETWORK]?.contractId ?? '';
const REFRESH_TRIES = 20;
const REFRESH_MS = 3000;
const NOT_YET = 'Written to Dash Platform. It has not shown up here yet; reload in a minute to see it.';
const UNKNOWN = 'Dash Platform never said whether this was written, and it has not shown up here. If it was written it shows after a reload; check before you try again.';
const FRAMED = 'Open this page in a tab of its own to sign in or write here.';

const plain = (error: unknown): string => String((error as Error)?.message ?? error);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const SVG = 'http://www.w3.org/2000/svg';

/** Builds DOM from a view tree. Text only ever becomes text nodes. */
function toDom(kid: Kid, svg = false): globalThis.Node[] {
  if (kid === null || kid === undefined || kid === false) return [];
  if (typeof kid === 'string') return [document.createTextNode(kid)];
  if (Array.isArray(kid)) return kid.flatMap((child) => toDom(child, svg));
  const inSvg = svg || kid.tag === 'svg';
  const element = inSvg ? document.createElementNS(SVG, kid.tag) : document.createElement(kid.tag);
  for (const [name, value] of Object.entries(kid.attrs)) if (value !== undefined) element.setAttribute(name, value);
  element.append(...kid.children.flatMap((child) => toDom(child, inSvg)));
  return [element];
}

function addStyles(): void {
  if (document.getElementById('dash-widgets-css')) return;
  const style = document.createElement('style');
  style.id = 'dash-widgets-css';
  style.textContent = WIDGET_CSS + DIALOG_CSS;
  document.head.prepend(style);
}

/** A page without the builder's look gets one that follows the system's light or dark setting. */
const ownLook = (element: Element): boolean => getComputedStyle(element).getPropertyValue('--fg').trim() === '';
function adoptLook(element: Element): void {
  if (ownLook(element)) element.classList.add('dw-own');
}

// Who the visitor is on this site: the identity of the key this site keeps for them.
const viewerListeners = new Set<() => void>();
const readViewer = (): Viewer | undefined => {
  try {
    return viewerOf(localStorage.getItem(keyStorageName(NETWORK)), NETWORK, CONTRACT);
  } catch {
    return undefined;
  }
};
let viewer = readViewer();

function viewerChanged(): void {
  for (const listener of viewerListeners) listener();
  document.dispatchEvent(new CustomEvent(viewer ? 'dash:signin' : 'dash:signout', { detail: viewer ? { name: viewer.name, identityId: viewer.identityId } : null }));
}

let expiry: ReturnType<typeof setTimeout> | undefined;

function setViewer(next: Viewer | undefined): void {
  const changed = next?.identityId !== viewer?.identityId || next?.name !== viewer?.name || next?.keyId !== viewer?.keyId;
  viewer = next;
  // A key that runs out changes nothing in storage: look again when it does, so the page stops saying "signed in".
  clearTimeout(expiry);
  if (next?.expiresAt !== undefined) expiry = setTimeout(() => setViewer(readViewer()), Math.min(Math.max(0, next.expiresAt - Date.now()) + 1000, 2 ** 31 - 1));
  if (changed) viewerChanged();
}
setViewer(viewer);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && setViewer(readViewer()));

window.addEventListener('storage', (event) => {
  // A null key is the whole storage cleared.
  if (event.key !== null && event.key !== keyStorageName(NETWORK)) return;
  setViewer(readViewer());
});

/** Calls `run` when the page comes back into view, at most once every `gap` ms. */
function onReturn(run: () => void, gap = 10_000): void {
  let last = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - last < gap) return;
    last = Date.now();
    run();
  });
}

let reading: Promise<typeof Read> | undefined;
const loadRead = (): Promise<typeof Read> => {
  const at = WIDGET_PATHS.read;
  reading ??= (import(at) as Promise<typeof Read>).catch((error: unknown) => {
    reading = undefined;
    throw error;
  });
  return reading;
};
let writing: Promise<typeof Write> | undefined;
const loadWrite = (): Promise<typeof Write> => {
  const at = WIDGET_PATHS.write;
  writing ??= (import(at) as Promise<typeof Write>).catch((error: unknown) => {
    writing = undefined;
    throw error;
  });
  return writing;
};

/** The Dash Site this page is, when it is served at a Dash Site address: whose name the wallet is told the key is for. */
const pageSite = (): string => dashSiteOfHost(location.hostname)?.label ?? '';
const framed = (): boolean => {
  try {
    return window.top !== window.self;
  } catch {
    return true;
  }
};

/** The one dialog the widgets share, for signing in and for confirming a write. */
class Dialog {
  private element?: HTMLDialogElement;
  private waiting?: { actions: string[]; resolve: (action: string) => void };

  private ensure(): HTMLDialogElement {
    if (this.element) return this.element;
    const element = document.createElement('dialog');
    element.className = 'dw-dlg';
    if (ownLook(document.body)) element.classList.add('dw-own');
    element.addEventListener('click', (event) => {
      const action = (event.target as Element).closest('[data-act]')?.getAttribute('data-act');
      if (action && this.waiting?.actions.includes(action)) this.settle(action);
      else if (action === 'close') this.settle('close');
    });
    element.addEventListener('cancel', (event) => {
      event.preventDefault();
      this.settle('close');
    });
    document.body.append(element);
    this.element = element;
    return element;
  }

  private settle(action: string): void {
    const waiting = this.waiting;
    const onClose = this.onClose;
    this.waiting = undefined;
    if (!waiting && action === 'close') this.hide();
    waiting?.resolve(action);
    if (!waiting) onClose?.(action);
  }

  /** Called with each button pressed, `close` included, for a flow that is not waiting on `choose`. */
  onClose?: (action: string) => void;

  show(state: DialogState): void {
    const element = this.ensure();
    element.setAttribute('aria-label', 'title' in state ? state.title : 'Sign in with Dash');
    // A redraw replaces every control: the one that had the focus gets it back, by what it does.
    const focused = element.contains(document.activeElement) ? document.activeElement : null;
    const same = focused?.getAttribute('data-act') ? `[data-act="${focused.getAttribute('data-act')}"]` : focused?.tagName === 'A' ? 'a[href]' : focused?.tagName === 'SELECT' ? 'select' : undefined;
    const chosen = focused instanceof HTMLSelectElement ? focused.value : undefined;
    element.replaceChildren(...toDom(dialogParts(state)));
    if (!element.open) element.showModal();
    else if (same) {
      const again = element.querySelector<HTMLElement>(same);
      if (again instanceof HTMLSelectElement && chosen !== undefined && [...again.options].some((option) => option.value === chosen)) again.value = chosen;
      again?.focus({ preventScroll: true });
    }
  }

  /** Resolves with the first of `actions` pressed, or `close` when the dialog is closed. */
  choose(actions: string[]): Promise<string> {
    return new Promise((resolve) => (this.waiting = { actions: [...actions, 'close'], resolve }));
  }

  /** Ends a wait on `choose` with `action`, as if it had been pressed. */
  interrupt(action: string): void {
    const waiting = this.waiting;
    this.waiting = undefined;
    waiting?.resolve(action);
  }

  value(selector: string): string | undefined {
    return (this.element?.querySelector(selector) as HTMLSelectElement | null)?.value;
  }

  hide(): void {
    this.onClose = undefined;
    if (this.element?.open) this.element.close();
  }
}

const dialog = new Dialog();
let signingIn: Promise<Viewer | undefined> | undefined;

/** The wallet flow in the dialog. Resolves with the visitor, or nothing when they stopped. */
function signIn(): Promise<Viewer | undefined> {
  signingIn ??= (async () => {
    if (framed()) throw new Error(FRAMED);
    const site = pageSite();
    const siteName = site ? `${site}.dash` : location.hostname;
    const controller = new AbortController();
    let shown: Extract<DialogState, { kind: 'signin' }> = { kind: 'signin', step: 'connecting', status: 'Loading…', site: siteName, origin: location.origin };
    const draw = (patch: Partial<typeof shown>): void => {
      shown = { ...shown, ...patch };
      if (!controller.signal.aborted) dialog.show(shown);
    };
    draw({});
    dialog.onClose = () => controller.abort();
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      const write = await loadWrite();
      const signedIn = await write.signIn(NETWORK, location.hostname, {
        signal: controller.signal,
        code: (uri, qr, expiresAt) => {
          const tick = (): void => {
            const left = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
            draw({ left: `This code works for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}.` });
          };
          draw({ step: 'code', uri, qr });
          tick();
          timer = setInterval(tick, 1000);
        },
        status: (text) => draw({ status: text }),
        answered: async (answer) => {
          clearInterval(timer);
          // Closed while the names were looked up: the answer is not shown, and the key is dropped.
          if (controller.signal.aborted) return null;
          dialog.onClose = undefined;
          dialog.show({ kind: 'answered', ...answer, site: siteName, origin: location.origin });
          const choice = await dialog.choose(['keep', 'not-me']);
          if (choice !== 'keep') return null;
          return dialog.value('.dw-sel') ?? answer.names[0] ?? '';
        },
      });
      dialog.hide();
      setViewer(signedIn);
      return signedIn;
    } catch (error) {
      clearInterval(timer);
      if (controller.signal.aborted) {
        dialog.hide();
        return undefined;
      }
      dialog.onClose = undefined;
      dialog.show({ kind: 'failed', title: 'Not signed in', text: (error as Error)?.name === 'Stopped' || (error as Error)?.name === 'RequestExpired' ? plain(error) : explainWriteError(error), retry: false });
      await dialog.choose([]);
      dialog.hide();
      return undefined;
    } finally {
      clearInterval(timer);
    }
  })().finally(() => {
    signingIn = undefined;
  });
  return signingIn;
}

function signOut(): string {
  const until = viewer?.expiresAt;
  try {
    localStorage.removeItem(keyStorageName(NETWORK));
  } catch {
    // nothing kept
  }
  setViewer(undefined);
  const label = `"${walletLabel(location.hostname)}"`;
  return `Signed out: the key was deleted from this browser. Your wallet still lists ${label}${until ? ` until ${new Date(until).toLocaleDateString()}` : ''}; you can remove it there.`;
}

const SESSION_CHANGED = 'The sign-in on this site changed in another tab, so nothing was written. Try again if you still want to.';
const STOPPED_AFTER_SENDING = 'Nothing more was sent. What was sent before may still be written: if it was, it shows here after a reload. Check before you try again.';

/**
 * What became of a write: written, not written, or not known because Dash Platform never answered
 * and the visitor closed the dialog. `id` is the comment's own id, fixed before it was sent.
 */
interface Outcome {
  written: boolean | 'unknown';
  id?: string;
}

/**
 * Signs `action` in the page: signs in first when needed, shows what will be written and what it
 * costs, refuses before paying what cannot succeed, and writes on confirm. A sign-in that changes
 * meanwhile, in another tab, ends it unwritten. `siteId` is the site record the widget shows.
 */
function perform(siteLabel: string, action: WriteAction, context: { siteId?: string; threadCount?: number } = {}): Promise<Outcome> {
  // The widgets share one dialog: a write begun while another is under way waits for it to end.
  const next = turn.then(() => performNow(siteLabel, action, context));
  turn = next.catch(() => undefined);
  return next;
}
let turn: Promise<unknown> = Promise.resolve();

async function performNow(siteLabel: string, action: WriteAction, context: { siteId?: string; threadCount?: number }): Promise<Outcome> {
  if (framed()) throw new Error(FRAMED);
  if (!viewer && !(await signIn())) return { written: false };
  const write = await loadWrite();
  const titles: Record<WriteAction['kind'], string> = { comment: 'Post', delete: 'Delete', vote: 'Vote', approve: 'Approve', hide: 'Hide', show: 'Show again', mute: 'Mute', unmute: 'Unmute' };
  const interrupt = (): void => dialog.interrupt('session');
  viewerListeners.add(interrupt);
  let review: Write.Review | undefined;
  /** Something was sent whose answer never came: stopping now leaves it unknown, not unwritten. */
  let sent = false;
  const written = (value: Outcome['written']): Outcome => {
    const id = review?.writtenId();
    return { written: value, ...(id ? { id } : {}) };
  };
  /** The visitor closed the dialog while nothing in it could be pressed: the flow ends as soon as it can, and does not open it again. */
  let closed = false;
  const unattended = (): void => {
    closed = false;
    dialog.onClose = (pressed) => {
      if (pressed === 'close') closed = true;
    };
  };
  /** Stops here. Once something was sent it may still land, so the outcome is unknown, not unwritten. */
  const end = async (title: string, text: string): Promise<Outcome> => {
    const outcome = sent ? written('unknown') : { written: false as const };
    review?.cancel();
    if (closed) return outcome;
    dialog.show({ kind: 'failed', title: sent ? 'Not known yet' : title, text: sent ? STOPPED_AFTER_SENDING : text, retry: false });
    await dialog.choose([]);
    dialog.hide();
    return outcome;
  };
  const current = (): boolean => {
    const stored = readViewer();
    return review !== undefined && stored?.identityId === review.identityId && stored.keyId === review.keyId;
  };
  try {
    const newReview = async (): Promise<Write.Review | string> => {
      try {
        return await write.review(NETWORK, siteLabel, action, context);
      } catch (error) {
        if ((error as Error)?.name === 'Stopped') setViewer(readViewer());
        return (error as Error)?.name === 'Stopped' ? plain(error) : explainWriteError(error);
      }
    };
    dialog.show({ kind: 'checking', title: titles[action.kind] });
    unattended();
    const first = await newReview();
    if (closed) {
      if (typeof first !== 'string') first.cancel();
      return { written: false };
    }
    if (typeof first === 'string') return await end('Nothing was written', first);
    review = first;
    for (;;) {
      if (!current()) return await end('Nothing was written', SESSION_CHANGED);
      const { title, verb, facts, cost, refusal } = review;
      dialog.show({ kind: 'review', title, verb, facts, cost, ...(refusal ? { refusal } : {}) });
      const choice = await dialog.choose(['confirm']);
      if (choice === 'session' || (choice === 'confirm' && !current())) return await end('Nothing was written', SESSION_CHANGED);
      if (choice !== 'confirm') {
        review.cancel();
        dialog.hide();
        return sent ? written('unknown') : { written: false };
      }
      dialog.show({ kind: 'working', title, text: 'Writing to Dash Platform… This takes a few seconds.' });
      unattended();
      try {
        await review.run();
        // Closed meanwhile, the dialog may be another flow's by now, such as a sign-in: it is not this one's to hide.
        if (!closed) dialog.hide();
        return written(true);
      } catch (error) {
        if ((error as Error)?.name === 'Stopped') return await end('Not written', plain(error));
        sent = true;
        if (closed) return await end('', '');
        dialog.show({ kind: 'failed', title: writeOutcomeUnknown(error) ? 'Not known yet' : 'Not written', text: explainWriteError(error, true), retry: true });
      }
      // An answer that never came: ask Platform what it holds before anything is sent again. Closed
      // now, it may still land: the widget keeps looking for it.
      for (;;) {
        if ((await dialog.choose(['retry-write'])) !== 'retry-write') {
          review.cancel();
          dialog.hide();
          return written('unknown');
        }
        dialog.show({ kind: 'working', title, text: 'Checking what Dash Platform holds…' });
        unattended();
        const landed = await review.landed().then(
          (yes) => (yes ? 'yes' : 'no'),
          () => 'unknown',
        );
        if (landed === 'yes') {
          review.cancel();
          if (!closed) dialog.hide();
          return written(true);
        }
        if (closed) return await end('', '');
        if (landed === 'no') break;
        dialog.show({ kind: 'failed', title: 'Not known yet', text: 'Dash Platform could not be asked whether it was written, so nothing more was sent. Try again to ask again.', retry: true });
      }
      if (review.resend) continue;
      review.cancel();
      dialog.show({ kind: 'checking', title });
      unattended();
      const next = await newReview();
      if (closed) {
        if (typeof next !== 'string') next.cancel();
        return await end('', '');
      }
      if (typeof next === 'string') return await end('Nothing was written', next);
      review = next;
    }
  } finally {
    viewerListeners.delete(interrupt);
  }
}

interface Place {
  /** The site whose threads are shown: the `name` attribute, else the page's own name. */
  label?: string;
  problem?: string;
}

function placeOf(element: Element): Place {
  if (element.getAttribute('net') !== NETWORK) return { problem: `This was published for ${element.getAttribute('net') ?? 'another network'}, and this script reads ${NETWORK}.` };
  if (!CONTRACT) return { problem: `Comments and polls are not available on ${NETWORK} yet.` };
  const label = (element.getAttribute('name') || pageSite()).toLowerCase().replace(/\.dash$/, '');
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

/** For the page's own checks and its tests: the block the widget's reads stand at, and the last read that failed. */
function note(element: HTMLElement, floor: number, error?: unknown): void {
  element.dataset.height = String(floor);
  if (error !== undefined) element.dataset.failed = `${(error as Error)?.name ?? 'Error'}: ${plain(error).slice(0, 160)}`;
  else delete element.dataset.failed;
}

function failure(error: unknown, what: string): { status: 'failed' | 'unavailable'; reason: string } {
  if ((error as Error)?.name === 'NoSite') return { status: 'unavailable', reason: plain(error) };
  if ((error as Error)?.name === 'NewerSocialFormatError') return { status: 'unavailable', reason: 'This site\'s comment settings need a newer version of this page. Its owner can publish it again to update it.' };
  return { status: 'failed', reason: `${what} could not be read from Dash Platform just now.` };
}

interface ThreadData {
  /** Every comment of the pages read so far. */
  comments: Read.Comment[];
  /** The site's moderation and the decisions on all of them, from one read. */
  view: Read.Moderated;
}

class CommentsWidget {
  private state: CommentsState;
  private readonly place: Place;
  private readonly thread: string;
  private readonly order: 'asc' | 'desc';
  private readonly limit: number;
  private site?: Read.SiteOnPlatform;
  private next?: string;
  private data?: ThreadData;
  /** How many comments the thread holds on Platform, waiting, hidden and newer ones included. */
  private stored = 0;
  /** The reads of the first page and of further ones: only the one begun last is drawn, none older than what was shown. */
  private readonly reads = new Reads();
  private read?: typeof Read;
  private head!: HTMLElement;
  private form!: HTMLFormElement;
  private body!: HTMLElement;

  constructor(private readonly element: HTMLElement) {
    this.place = placeOf(element);
    this.thread = threadKey(location.pathname, element.getAttribute('thread'));
    this.order = element.getAttribute('order') === 'oldest' ? 'asc' : 'desc';
    this.limit = Math.min(100, Math.max(1, Number(element.getAttribute('size')) || 10));
    const title = element.querySelector('.dw-h')?.textContent ?? '';
    this.state = { title, status: this.place.problem ? 'unavailable' : 'loading', reason: this.place.problem, comments: [], more: false, newer: 0, viewer, now: Date.now(), look: 'live' };
    adoptLook(element);
    element.replaceChildren(...toDom(commentsParts(this.state)));
    this.head = element.querySelector('.dw-head') as HTMLElement;
    this.form = element.querySelector('.dw-form') as HTMLFormElement;
    this.body = element.querySelector('.dw-body') as HTMLElement;
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.post();
    });
    element.addEventListener('click', (event) => this.click(event));
    viewerListeners.add(() => {
      this.update(this.derived());
      this.refresh();
    });
    onReturn(() => this.refresh());
    if (!this.place.problem) whenVisible(element, () => void this.load());
  }

  /** Reads the site's comments and who may comment again, keeping what is shown meanwhile. */
  private refresh(): void {
    if (this.data && !this.state.busy) void this.load(true).catch(() => undefined);
  }

  /** What the viewer sees of the comments read so far, and what they may do. */
  private derived(): Partial<CommentsState> {
    if (!this.data || !this.read) return { viewer };
    const { comments } = this.data;
    const { decisions, moderation } = this.data.view;
    const read = this.read;
    const items: CommentItem[] = read.seen(moderation, comments, decisions, viewer?.identityId).map(({ comment, status, by }) => {
      const can = read.usefulActions(moderation, comment, decisions, viewer?.identityId);
      return {
        id: comment.id,
        name: `${comment.name.label}.dash`,
        authorId: comment.authorId,
        text: comment.text,
        createdAt: comment.createdAt,
        ...(comment.replyTo ? { replyTo: comment.replyTo } : {}),
        ...(status === 'shown' ? {} : { status }),
        ...(status === 'hidden' && by ? { hiddenBy: by.authorId ? ('author' as const) : ('comment' as const) } : {}),
        ...(can.length > 0 ? { can } : {}),
      };
    });
    const whole = this.next === undefined;
    return {
      viewer,
      mode: moderation.mode,
      moderates: read.canModerate(moderation, viewer?.identityId),
      listed: read.isListed(moderation, viewer?.identityId),
      comments: items,
      count: whole ? items.length : this.stored,
      countStored: !whole,
    };
  }

  private update(patch: Partial<CommentsState>): void {
    this.state = { ...this.state, ...patch, now: Date.now() };
    this.head.replaceWith(...toDom(commentsHead(this.state)));
    this.head = this.element.querySelector('.dw-head') as HTMLElement;
    this.form.querySelector('.dw-as')?.replaceWith(...toDom(composerAs(this.state)));
    const text = this.form.querySelector('textarea') as HTMLTextAreaElement;
    text.disabled = this.state.status === 'unavailable' || this.state.busy !== undefined || (this.state.mode === 'invited' && !this.state.listed);
    this.body.replaceWith(...toDom(commentsBody(this.state)));
    this.body = this.element.querySelector('.dw-body') as HTMLElement;
  }

  /**
   * The site's moderation and the decisions on `comments`, read again in full, from no older a block
   * than any read shown here: what was hidden at a block already shown stays hidden.
   */
  private async moderated(comments: Read.Comment[], floor: number): Promise<Read.Moderated> {
    const read = this.read as typeof Read;
    return read.readModeration(NETWORK, this.site as Read.SiteOnPlatform, comments, floor, this.data !== undefined);
  }

  /** Reads the first page again, with the site's settings, members and decisions. `quiet` keeps what is shown meanwhile. */
  async load(quiet = false): Promise<void> {
    const latest = this.reads.begin();
    if (!quiet) this.update({ status: 'loading', notice: undefined });
    try {
      this.read ??= await loadRead();
      this.site ??= await this.read.siteOf(NETWORK, this.place.label as string);
      const floor = this.reads.raise(this.site.height);
      const page = await this.read.readThread(NETWORK, this.site, this.thread, { order: this.order, limit: this.limit }, floor);
      const view = await this.moderated(page.comments, Math.max(floor, page.top));
      if (!latest()) return;
      note(this.element, this.reads.raise(page.top, view.top));
      this.data = { comments: page.comments, view };
      this.next = page.next;
      this.stored = page.count ?? 0;
      this.update({ status: 'ready', more: page.next !== undefined, newer: page.newer, ...this.derived() });
    } catch (error) {
      note(this.element, this.reads.floor, error);
      if (!quiet) this.update(failure(error, 'Comments'));
      else throw error;
    }
  }

  private async more(): Promise<void> {
    if (!this.site || !this.next || !this.data || !this.read || this.state.loadingMore) return;
    // A refresh begun earlier is dropped: drawn after this, it would show the first page alone again.
    const latest = this.reads.begin();
    this.update({ loadingMore: true });
    try {
      const floor = this.reads.floor;
      const page = await this.read.readThread(NETWORK, this.site, this.thread, { order: this.order, limit: this.limit, startAfter: this.next }, floor);
      const known = new Set(this.data.comments.map((comment) => comment.id));
      const comments = [...this.data.comments, ...page.comments.filter((comment) => !known.has(comment.id))];
      const view = await this.moderated(comments, Math.max(floor, page.top));
      if (!latest()) return this.update({ loadingMore: false });
      note(this.element, this.reads.raise(page.top, view.top));
      this.data = { comments, view };
      this.next = page.next;
      this.update({ loadingMore: false, more: page.next !== undefined, newer: this.state.newer + page.newer, ...this.derived() });
    } catch (error) {
      note(this.element, this.reads.floor, error);
      this.update({ loadingMore: false, notice: { ok: false, text: 'More comments could not be read just now. Try again.' } });
    }
  }

  private click(event: Event): void {
    const target = (event.target as Element).closest('[data-act]');
    if (!target || !this.element.contains(target) || target.tagName === 'FORM') return;
    const id = target.getAttribute('data-id') ?? '';
    const comment = this.state.comments.find((entry) => entry.id === id);
    const item = (check: (entry: CommentItem | undefined) => boolean) => async (): Promise<boolean> => check(this.state.comments.find((entry) => entry.id === id));
    const byAuthor = (hidden: boolean) => async (): Promise<boolean> => this.state.comments.filter((entry) => entry.authorId === id).every((entry) => (entry.hiddenBy === 'author') === hidden);
    switch (target.getAttribute('data-act')) {
      case 'retry':
        return void this.load();
      case 'more':
        return void this.more();
      case 'signin':
        return void signIn().catch((error: unknown) => this.update({ notice: { ok: false, text: plain(error) } }));
      case 'reply':
        if (!comment) return;
        this.update({ replyingTo: comment });
        this.form.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        (this.form.querySelector('textarea') as HTMLTextAreaElement).focus({ preventScroll: true });
        return;
      case 'cancel-reply':
        return this.update({ replyingTo: undefined });
      case 'delete':
        // By the comment itself: one from a further page is absent from the first page whether or not it was deleted.
        return void this.write({ kind: 'delete', comment: id }, async () => (await this.read?.readComment(NETWORK, id).then((found) => found === undefined, () => false)) ?? false, 'Deleted.');
      case 'approve':
        return void this.write({ kind: 'approve', comment: id }, item((entry) => entry?.status === undefined), 'Approved. This site shows it to everyone now.');
      case 'hide':
        return void this.write({ kind: 'hide', comment: id }, item((entry) => entry?.status === 'hidden'), 'Hidden. This site no longer shows it to visitors; it stays public on Dash Platform.');
      case 'show':
        return void this.write({ kind: 'show', comment: id }, item((entry) => entry !== undefined && entry.status !== 'hidden'), 'This site shows it again.');
      case 'mute':
        return void this.write({ kind: 'mute', author: id }, byAuthor(true), 'Muted. This site no longer shows comments by this author.');
      case 'unmute':
        return void this.write({ kind: 'unmute', author: id }, byAuthor(false), 'Unmuted.');
    }
  }

  private async post(): Promise<void> {
    const field = this.form.querySelector('textarea') as HTMLTextAreaElement;
    const text = field.value.trim();
    if (!this.site || this.state.status !== 'ready') return this.update({ notice: { ok: false, text: 'Wait until the comments have been read, then post.' } });
    if (!isCommentText(text)) return this.update({ notice: { ok: false, text: text ? 'A comment is at most 2,000 characters.' : 'Write something first.' } });
    const replyTo = this.state.replyingTo?.id;
    const mine = (id: string | undefined): CommentItem | undefined => (id === undefined ? undefined : this.state.comments.find((entry) => entry.id === id));
    await this.write(
      { kind: 'comment', thread: this.thread, text, ...(replyTo ? { replyTo } : {}) },
      async (id) => mine(id) !== undefined,
      (id) => (mine(id)?.status === 'waiting' ? 'Posted. It is public on Dash Platform now; this site shows it to others once its owner or a moderator approves it.' : 'Posted.'),
      () => {
        field.value = '';
        this.update({ replyingTo: undefined });
      },
    );
  }

  /**
   * Signs one write in the page, then reads the thread again until it shows what was written. A write
   * whose answer never came is looked for all the same, by the comment's own id.
   */
  private async write(action: WriteAction, landed: (id?: string) => Promise<boolean>, done: string | ((id?: string) => string), onDone?: () => void): Promise<void> {
    if (this.state.busy || !this.site) return;
    this.update({ busy: 'Waiting…', notice: undefined });
    let outcome: Outcome;
    try {
      outcome = await perform(this.site.label, action, { siteId: this.site.siteId, ...(this.next === undefined && this.data ? { threadCount: this.data.comments.length } : {}) });
    } catch (error) {
      return this.update({ busy: undefined, notice: { ok: false, text: plain(error) } });
    }
    if (outcome.written === false) return this.update({ busy: undefined, ...this.derived() });
    if (outcome.written === true) onDone?.();
    this.update({ busy: outcome.written === true ? 'Written. Reading it back…' : 'Looking for it on Dash Platform…' });
    let shown = false;
    for (let attempt = 0; attempt < REFRESH_TRIES && !shown; attempt++) {
      await this.load(true).catch(() => undefined);
      shown = await landed(outcome.id);
      if (!shown) await sleep(REFRESH_MS);
    }
    if (shown && outcome.written !== true) onDone?.();
    const text = shown ? (typeof done === 'string' ? done : done(outcome.id)) : outcome.written === true ? NOT_YET : UNKNOWN;
    this.update({ busy: undefined, notice: { ok: shown || outcome.written === true, text } });
  }
}

class PollWidget {
  private state: PollState;
  private readonly place: Place;
  private readonly slug: string;
  private site?: Read.SiteOnPlatform;
  private readonly reads = new Reads();

  constructor(private readonly element: HTMLElement) {
    this.place = placeOf(element);
    this.slug = element.getAttribute('slug') ?? '';
    const question = element.querySelector('.dw-q')?.textContent ?? '';
    const options = [...element.querySelectorAll('.dw-lab')].map((label) => label.textContent ?? '');
    this.state = { status: this.place.problem ? 'unavailable' : 'loading', reason: this.place.problem, question, options, viewer, now: Date.now(), look: 'live' };
    adoptLook(element);
    this.draw();
    element.addEventListener('click', (event) => this.click(event));
    viewerListeners.add(() => void this.load(true));
    onReturn(() => {
      if (this.state.status === 'ready' && !this.state.busy) void this.load(true);
    });
    if (!this.place.problem) whenVisible(element, () => void this.load());
  }

  private draw(patch: Partial<PollState> = {}): void {
    this.state = { ...this.state, ...patch, now: Date.now() };
    this.element.replaceChildren(...toDom(pollParts(this.state)));
  }

  async load(quiet = false): Promise<boolean> {
    if (!quiet) this.draw({ status: 'loading' });
    const latest = this.reads.begin();
    const asked = viewer;
    try {
      const read = await loadRead();
      this.site ??= await read.siteOf(NETWORK, this.place.label as string);
      const found = await read.readPoll(NETWORK, this.site, this.slug, asked?.identityId, this.reads.raise(this.site.height), this.state.status === 'ready');
      // A read begun for an earlier viewer, or passed by a later read, would show that viewer's vote.
      if (!latest()) return false;
      note(this.element, this.reads.raise(found.top));
      if (!found.poll || !found.tally) {
        this.draw({ status: 'missing' });
        return false;
      }
      this.draw({ status: 'ready', question: found.poll.question, options: found.poll.options, counts: found.tally.counts, closesAt: found.poll.closesAt, closed: found.tally.closed, mine: found.mine, voted: found.voted, viewer: asked });
      return true;
    } catch (error) {
      note(this.element, this.reads.floor, error);
      if (!quiet && latest()) this.draw(failure(error, 'The poll'));
      return false;
    }
  }

  private click(event: Event): void {
    const target = (event.target as Element).closest('[data-act]');
    if (!target || !this.element.contains(target)) return;
    if (target.getAttribute('data-act') === 'retry') return void this.load();
    if (target.getAttribute('data-act') !== 'vote' || !this.site || this.state.busy) return;
    const choice = Number(target.getAttribute('data-id'));
    const site = this.site;
    this.draw({ busy: 'Waiting…', notice: undefined });
    void perform(site.label, { kind: 'vote', slug: this.slug, choice }, { siteId: site.siteId }).then(
      async ({ written }) => {
        if (written === false) return this.draw({ busy: undefined, viewer });
        this.draw({ busy: written === true ? 'Voted. Reading the new count from Dash Platform…' : 'Looking for your vote on Dash Platform…' });
        // The vote and the count are two reads, and a node a block behind can answer the second.
        const counted = (): boolean => this.state.mine !== undefined && (this.state.counts?.[this.state.mine] ?? 0) > 0;
        for (let attempt = 0; attempt < REFRESH_TRIES && !counted(); attempt++) {
          await this.load(true);
          if (!counted()) await sleep(REFRESH_MS);
        }
        this.draw({ busy: undefined, notice: { ok: counted() || written === true, text: counted() ? 'Your vote is counted.' : written === true ? NOT_YET : UNKNOWN } });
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
    this.state = { label, viewer, look: 'live', ...(problem ? { notice: { ok: false, text: problem } } : {}) };
    adoptLook(element);
    this.draw();
    element.addEventListener('click', (event) => this.click(event));
    viewerListeners.add(() => this.draw({ viewer }));
  }

  private draw(patch: Partial<LoginState> = {}): void {
    this.state = { ...this.state, ...patch };
    this.element.replaceChildren(...toDom(loginParts(this.state)));
  }

  private click(event: Event): void {
    const action = (event.target as Element).closest('[data-act]')?.getAttribute('data-act');
    if (action === 'signout') return this.draw({ notice: { ok: true, text: signOut() } });
    if (action !== 'signin' || this.state.busy) return;
    this.draw({ busy: true, notice: undefined });
    void signIn().then(
      (signedIn) => this.draw({ busy: false, viewer, ...(signedIn ? { notice: undefined } : {}) }),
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
