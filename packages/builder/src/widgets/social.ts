// Comments, polls and "Sign in with Dash" on a Dash Site. This part holds no key and no SDK: it
// draws the widgets and the dialog, reads through `/dash-social-read.js` (loaded with the SDK when a
// widget comes into view) and signs through `/dash-social-write.js` (loaded when the visitor acts).
import { SOCIAL_DEPLOYMENTS, type Network } from '@dash-sites/core';
import { explainWriteError, isCommentText, siteOfHost, threadKey, walletLabel, WIDGET_PATHS, WIDGET_VERSION } from '@dash-sites/core/widgets';
import type { WriteAction } from './flow.js';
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

function setViewer(next: Viewer | undefined): void {
  const changed = next?.identityId !== viewer?.identityId || next?.name !== viewer?.name || next?.keyId !== viewer?.keyId;
  viewer = next;
  if (changed) viewerChanged();
}

window.addEventListener('storage', (event) => {
  if (event.key !== keyStorageName(NETWORK)) return;
  setViewer(readViewer());
});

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

/** The site this page is: whose name the wallet is told the key is for. */
const pageSite = (): string => siteOfHost(location.hostname)?.label ?? '';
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
    element.replaceChildren(...toDom(dialogParts(state)));
    if (!element.open) element.showModal();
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
    const siteName = site ? `${site}.dash` : 'This site';
    const controller = new AbortController();
    let shown: Extract<DialogState, { kind: 'signin' }> = { kind: 'signin', step: 'connecting', status: 'Loading…', site: siteName };
    const draw = (patch: Partial<typeof shown>): void => {
      shown = { ...shown, ...patch };
      if (!controller.signal.aborted) dialog.show(shown);
    };
    draw({});
    dialog.onClose = () => controller.abort();
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      const write = await loadWrite();
      const signedIn = await write.signIn(NETWORK, site, {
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
          dialog.onClose = undefined;
          dialog.show({ kind: 'answered', ...answer, site: siteName });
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
  const site = pageSite();
  const label = site ? `"${walletLabel(site)}"` : 'the key this site kept';
  return `Signed out: the key was deleted from this browser. Your wallet still lists ${label}${until ? ` until ${new Date(until).toLocaleDateString()}` : ''}; you can remove it there.`;
}

const SESSION_CHANGED = 'The sign-in on this site changed in another tab, so nothing was written. Try again if you still want to.';

/**
 * Signs `action` in the page: signs in first when needed, shows what will be written and what it
 * costs, refuses before paying what cannot succeed, and writes on confirm. A sign-in that changes
 * meanwhile, in another tab, ends it unwritten. `siteId` is the site record the widget shows.
 * Resolves with whether anything was written.
 */
async function perform(siteLabel: string, action: WriteAction, siteId?: string): Promise<boolean> {
  if (framed()) throw new Error(FRAMED);
  if (!viewer && !(await signIn())) return false;
  const write = await loadWrite();
  const titles: Record<WriteAction['kind'], string> = { comment: 'Post', delete: 'Delete', vote: 'Vote', approve: 'Approve', hide: 'Hide', show: 'Show again', mute: 'Mute', unmute: 'Unmute' };
  const interrupt = (): void => dialog.interrupt('session');
  viewerListeners.add(interrupt);
  let review: Write.Review | undefined;
  const end = async (title: string, text: string): Promise<false> => {
    review?.cancel();
    dialog.show({ kind: 'failed', title, text, retry: false });
    await dialog.choose([]);
    dialog.hide();
    return false;
  };
  const current = (): boolean => review !== undefined && viewer?.identityId === review.identityId && viewer.keyId === review.keyId;
  try {
    const newReview = async (): Promise<Write.Review | string> => {
      try {
        return await write.review(NETWORK, siteLabel, action, siteId);
      } catch (error) {
        if ((error as Error)?.name === 'Stopped') setViewer(readViewer());
        return (error as Error)?.name === 'Stopped' ? plain(error) : explainWriteError(error);
      }
    };
    dialog.show({ kind: 'checking', title: titles[action.kind] });
    const first = await newReview();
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
        return false;
      }
      dialog.show({ kind: 'working', title, text: 'Writing to Dash Platform… This takes a few seconds.' });
      try {
        await review.run();
        dialog.hide();
        return true;
      } catch (error) {
        if ((error as Error)?.name === 'Stopped') return await end('Not written', plain(error));
        dialog.show({ kind: 'failed', title: 'Not written', text: explainWriteError(error, true), retry: true });
      }
      // An answer that never came: ask Platform what it holds before anything is sent again.
      for (;;) {
        if ((await dialog.choose(['retry-write'])) !== 'retry-write') {
          review.cancel();
          dialog.hide();
          return false;
        }
        dialog.show({ kind: 'working', title, text: 'Checking what Dash Platform holds…' });
        const landed = await review.landed().then(
          (yes) => (yes ? 'yes' : 'no'),
          () => 'unknown',
        );
        if (landed === 'yes') {
          review.cancel();
          dialog.hide();
          return true;
        }
        if (landed === 'no') break;
        dialog.show({ kind: 'failed', title: 'Not known yet', text: 'Dash Platform could not be asked whether it was written, so nothing more was sent. Try again to ask again.', retry: true });
      }
      if (review.resend) continue;
      review.cancel();
      dialog.show({ kind: 'checking', title });
      const next = await newReview();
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
  /** Counts reads of the first page: a page read before the latest one is dropped. */
  private generation = 0;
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
    viewerListeners.add(() => this.update(this.derived()));
    if (!this.place.problem) whenVisible(element, () => void this.load());
  }

  /** What the viewer sees of the comments read so far, and what they may do. */
  private derived(): Partial<CommentsState> {
    if (!this.data || !this.read) return { viewer };
    const { comments } = this.data;
    const { decisions, moderation } = this.data.view;
    const read = this.read;
    const items: CommentItem[] = read.seen(moderation, comments, decisions, viewer?.identityId).map(({ comment, status, by }) => ({
      id: comment.id,
      name: `${comment.name.label}.dash`,
      authorId: comment.authorId,
      text: comment.text,
      createdAt: comment.createdAt,
      ...(comment.replyTo ? { replyTo: comment.replyTo } : {}),
      ...(status === 'shown' ? {} : { status }),
      ...(status === 'hidden' && by ? { hiddenBy: by.authorId ? ('author' as const) : ('comment' as const) } : {}),
    }));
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
   * The site's moderation and the decisions on `comments`, read again in full. An answer proved at an
   * older block than the one shown is read again, and never replaces it: what was hidden stays hidden.
   */
  private async moderated(comments: Read.Comment[]): Promise<Read.Moderated> {
    const read = this.read as typeof Read;
    for (let attempt = 0; ; attempt++) {
      const view = await read.readModeration(NETWORK, this.site as Read.SiteOnPlatform, comments);
      if (!this.data || view.height >= this.data.view.height) return view;
      if (attempt >= 3) throw new Error('Dash Platform answered from an older block than the one shown.');
      await sleep(1500);
    }
  }

  /** Reads the first page again, with the site's settings, members and decisions. `quiet` keeps what is shown meanwhile. */
  async load(quiet = false): Promise<void> {
    const generation = ++this.generation;
    if (!quiet) this.update({ status: 'loading', notice: undefined });
    try {
      this.read ??= await loadRead();
      this.site ??= await this.read.siteOf(NETWORK, this.place.label as string);
      const page = await this.read.readThread(NETWORK, this.site, this.thread, { order: this.order, limit: this.limit });
      const view = await this.moderated(page.comments);
      if (generation !== this.generation) return;
      this.data = { comments: page.comments, view };
      this.next = page.next;
      this.stored = page.count ?? 0;
      this.update({ status: 'ready', more: page.next !== undefined, newer: page.newer, ...this.derived() });
    } catch (error) {
      if (!quiet) this.update(failure(error, 'Comments'));
      else throw error;
    }
  }

  private async more(): Promise<void> {
    if (!this.site || !this.next || !this.data || !this.read || this.state.loadingMore) return;
    const generation = this.generation;
    this.update({ loadingMore: true });
    try {
      const page = await this.read.readThread(NETWORK, this.site, this.thread, { order: this.order, limit: this.limit, startAfter: this.next });
      const known = new Set(this.data.comments.map((comment) => comment.id));
      const comments = [...this.data.comments, ...page.comments.filter((comment) => !known.has(comment.id))];
      const view = await this.moderated(comments);
      if (generation !== this.generation) return this.update({ loadingMore: false });
      this.data = { comments, view };
      this.next = page.next;
      this.update({ loadingMore: false, more: page.next !== undefined, newer: this.state.newer + page.newer, ...this.derived() });
    } catch {
      this.update({ loadingMore: false, notice: { ok: false, text: 'More comments could not be read just now. Try again.' } });
    }
  }

  private click(event: Event): void {
    const target = (event.target as Element).closest('[data-act]');
    if (!target || !this.element.contains(target) || target.tagName === 'FORM') return;
    const id = target.getAttribute('data-id') ?? '';
    const comment = this.state.comments.find((entry) => entry.id === id);
    const item = (check: (entry: CommentItem | undefined) => boolean) => async (): Promise<boolean> => {
      const found = this.state.comments.find((entry) => entry.id === id);
      return check(found);
    };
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
        return void this.write({ kind: 'delete', comment: id }, item((entry) => entry === undefined), 'Deleted.');
      case 'approve':
        return void this.write({ kind: 'approve', comment: id }, item((entry) => entry?.status === undefined), 'Approved. This site shows it to everyone now.');
      case 'hide':
        return void this.write({ kind: 'hide', comment: id }, item((entry) => entry?.status === 'hidden'), 'Hidden. This site no longer shows it to visitors; it stays public on Dash Platform.');
      case 'show':
        return void this.write({ kind: 'show', comment: id }, item((entry) => entry?.status !== 'hidden'), 'This site shows it again.');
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
    const mine = (): CommentItem | undefined => this.state.comments.find((entry) => entry.authorId === viewer?.identityId && entry.text === text && entry.replyTo === replyTo);
    const posted = async (): Promise<boolean> => mine() !== undefined;
    await this.write({ kind: 'comment', thread: this.thread, text, ...(replyTo ? { replyTo } : {}) }, posted, () => (mine()?.status === 'waiting' ? 'Posted. It is public on Dash Platform now; this site shows it to others once its owner or a moderator approves it.' : 'Posted.'), () => {
      field.value = '';
      this.update({ replyingTo: undefined });
    });
  }

  /** Signs one write in the page, then reads the thread again until it shows what was written. */
  private async write(action: WriteAction, landed: () => Promise<boolean>, done: string | (() => string), onDone?: () => void): Promise<void> {
    if (this.state.busy || !this.site) return;
    this.update({ busy: 'Waiting…', notice: undefined });
    let written: boolean;
    try {
      written = await perform(this.site.label, action, this.site.siteId);
    } catch (error) {
      return this.update({ busy: undefined, notice: { ok: false, text: plain(error) } });
    }
    if (!written) return this.update({ busy: undefined, ...this.derived() });
    onDone?.();
    this.update({ busy: 'Written. Reading it back…' });
    let shown = false;
    for (let attempt = 0; attempt < REFRESH_TRIES && !shown; attempt++) {
      await this.load(true).catch(() => undefined);
      shown = await landed();
      if (!shown) await sleep(REFRESH_MS);
    }
    this.update({ busy: undefined, notice: { ok: true, text: shown ? (typeof done === 'string' ? done : done()) : NOT_YET } });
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
    this.state = { status: this.place.problem ? 'unavailable' : 'loading', reason: this.place.problem, question, options, viewer, now: Date.now(), look: 'live' };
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
      const read = await loadRead();
      this.site ??= await read.siteOf(NETWORK, this.place.label as string);
      const found = await read.readPoll(NETWORK, this.site, this.slug, viewer?.identityId);
      if (!found.poll || !found.tally) {
        this.draw({ status: 'missing' });
        return false;
      }
      this.draw({ status: 'ready', question: found.poll.question, options: found.poll.options, counts: found.tally.counts, closesAt: found.poll.closesAt, closed: found.tally.closed, mine: found.mine, voted: found.voted, viewer });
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
    const site = this.site;
    this.draw({ busy: 'Waiting…', notice: undefined });
    void perform(site.label, { kind: 'vote', slug: this.slug, choice }, site.siteId).then(
      async (written) => {
        if (!written) return this.draw({ busy: undefined, viewer });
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
