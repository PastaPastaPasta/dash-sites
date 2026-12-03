// The write site for comments, polls and signing in on Dash Sites. A page opens it in a tab and
// hands it one request. It shows exactly what will be written, where and as whom, writes only on
// a click, answers the page that asked and closes. The visitor's key lives in this origin's
// storage only, so no site can read it.
import { formatDash, readerConfig, resolveName, type DomainRecord, type Network } from '@dash-sites/core';
import type { EvoSDK } from '@dashevo/evo-sdk';
import { connectSdk, EvoReader, KeyRefused } from '@dash-sites/core/evo';
import { APP_CONNECT_MIN_PROTOCOL, awaitWalletGrant, connectPort, newWalletRequest, PollTrigger, RequestExpired } from '@dash-sites/core/connect';
import { socialConfig, SocialReader, SocialWriter, type Comment, type Hide, type Poll } from '@dash-sites/core/social';
import { explainWriteError, READY, readRequest, WIDGET_VERSION, type WidgetAction, type WidgetRequest, type WidgetResult } from '@dash-sites/core/widgets';
import { actionText, CONFIRM_DELAY_MS, ConfirmGate, decodeKey, describeOrigin, encodeKey, KEY_BUDGET_CREDITS, keyStorageName, NOT_CONFIRMED, refusal, WALLET_LABEL, type Facts, type StoredKey } from './flow.js';
import { qrShape } from './qr.js';

declare const __NETWORK__: Network;
const NETWORK = __NETWORK__;
const SVG = 'http://www.w3.org/2000/svg';
const READY_TRIES = 40;
const READY_EVERY_MS = 300;

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const SCREENS = ['loading', 'framed', 'home', 'waiting', 'signin', 'answered', 'review', 'working', 'done', 'failed'] as const;
type Screen = (typeof SCREENS)[number];
function show(screen: Screen): void {
  for (const name of SCREENS) $(`s-${name}`).hidden = name !== screen;
  window.scrollTo(0, 0);
}

const storage = (): Storage | undefined => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};
const loadKey = (): StoredKey | undefined => decodeKey(storage()?.getItem(keyStorageName(NETWORK)) ?? null, NETWORK);
const saveKey = (key: StoredKey): void => storage()?.setItem(keyStorageName(NETWORK), encodeKey(key));
const dropKey = (): void => storage()?.removeItem(keyStorageName(NETWORK));

function connectionId(): Uint8Array {
  const name = `dash-widgets.connection.${NETWORK}`;
  const saved = storage()?.getItem(name) ?? '';
  if (/^[0-9a-f]{32}$/.test(saved)) return Uint8Array.from(saved.match(/../g) as string[], (pair) => parseInt(pair, 16));
  const fresh = crypto.getRandomValues(new Uint8Array(16));
  storage()?.setItem(name, [...fresh].map((byte) => byte.toString(16).padStart(2, '0')).join(''));
  return fresh;
}

let sdk: Promise<EvoSDK> | undefined;
const connect = (): Promise<EvoSDK> => {
  sdk ??= connectSdk(readerConfig(NETWORK)).catch((error: unknown) => {
    sdk = undefined;
    throw error;
  });
  return sdk;
};
const namesReader = async (): Promise<EvoReader> => new EvoReader(await connect(), readerConfig(NETWORK));
const socialReader = async (): Promise<SocialReader> => new SocialReader(await connect(), socialConfig(NETWORK));

class Cancelled extends Error {}

function renderAccount(): void {
  const key = loadKey();
  $('account').hidden = !key;
  $('account-name').textContent = key ? `Signed in as ${key.name ? `${key.name}.dash` : key.identityId.slice(0, 8) + '…'}` : '';
}

function signOut(): void {
  const key = loadKey();
  dropKey();
  renderAccount();
  show('home');
  $('home-state').textContent = 'Signed out. The key was deleted from this browser.';
  $('home-note').textContent = key ? `Your wallet still lists the key "${WALLET_LABEL}" until ${new Date(key.expiresAt).toLocaleDateString()}; you can remove it there too.` : '';
}

function drawCode(uri: string): void {
  const shape = qrShape(uri);
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${shape.size} ${shape.size}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', shape.path);
  path.setAttribute('fill', '#000');
  svg.append(path);
  $('qr').replaceChildren(svg);
  $<HTMLAnchorElement>('qr').href = uri;
  $<HTMLAnchorElement>('wallet-link').href = uri;
}

function choice(yes: HTMLElement, no: HTMLElement): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (answer: boolean) => (): void => {
      yes.removeEventListener('click', onYes);
      no.removeEventListener('click', onNo);
      resolve(answer);
    };
    const onYes = done(true);
    const onNo = done(false);
    yes.addEventListener('click', onYes);
    no.addEventListener('click', onNo);
  });
}

/** The wallet flow: one key, limited to the social contract, then "answered as …, continue?". */
async function signIn(): Promise<StoredKey> {
  show('signin');
  const status = $('wallet-status');
  const error = $('wallet-error');
  $('qr').replaceChildren();
  error.textContent = '';
  status.textContent = 'Connecting to Dash Platform…';
  const port = connectPort(await connect());
  const clock = await port.chainClock();
  if (clock.protocolVersion < APP_CONNECT_MIN_PROTOCOL) throw new Error(`Wallet sign-in needs Platform protocol ${APP_CONNECT_MIN_PROTOCOL}; ${NETWORK} runs ${clock.protocolVersion}.`);
  const pending = newWalletRequest({ network: NETWORK, contractId: socialConfig(NETWORK).contractId }, { connectionId: connectionId(), chainNow: clock.timeMs, label: WALLET_LABEL, totalBudget: KEY_BUDGET_CREDITS });
  drawCode(pending.uri);
  status.textContent = 'Waiting for your wallet.';
  const tick = (): void => {
    const left = Math.max(0, Math.ceil((pending.expiresAt - Date.now()) / 1000));
    $('wallet-countdown').textContent = `This code works for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}.`;
  };
  tick();
  const timer = setInterval(tick, 1000);
  const trigger = new PollTrigger();
  const wake = (): void => {
    if (document.visibilityState === 'visible') trigger.fire();
  };
  document.addEventListener('visibilitychange', wake);
  let grant;
  try {
    grant = await awaitWalletGrant(port, pending, {
      trigger,
      onStatus: (poll) => (status.textContent = poll === 'answered' ? 'Your wallet answered. Checking its key.' : poll === 'incomplete-read' ? 'Could not read every answer, trying again.' : 'Waiting for your wallet.'),
    });
  } finally {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', wake);
  }
  for (const extra of grant.more) extra.privateKey.fill(0);
  const names = await (await namesReader()).listOwnedNames(grant.identityId).catch(() => [] as DomainRecord[]);
  show('answered');
  $('answered-name').textContent = names.length > 0 ? names.map((domain) => `${domain.label}.dash`).join(', ') : 'an identity with no Dash name';
  $('answered-identity').textContent = grant.identityId;
  $('answered-terms').textContent = `${formatDash(grant.remainingBudget)} until ${new Date(grant.expiresAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`;
  if (!(await choice($('answered-yes'), $('answered-no')))) {
    grant.privateKey.fill(0);
    throw new Cancelled('Nothing was signed in. If your own wallet approved a request, start again and keep the code private.');
  }
  const key: StoredKey = { network: NETWORK, identityId: grant.identityId, privateKey: grant.privateKey.slice(), keyId: grant.keyId, expiresAt: grant.expiresAt, ...(names[0] ? { name: names[0].label } : {}) };
  grant.privateKey.fill(0);
  saveKey(key);
  renderAccount();
  return key;
}

/** A writer with the kept key, or a fresh sign-in when there is none or it stopped working. */
async function writerFor(): Promise<{ writer: SocialWriter; key: StoredKey }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let key = loadKey();
    if (!key || key.expiresAt <= Date.now() + 5 * 60_000) key = await signIn();
    show('loading');
    try {
      return { writer: await SocialWriter.on(await connect(), socialConfig(NETWORK), { identityId: key.identityId, privateKey: key.privateKey }), key };
    } catch (error) {
      if (!(error instanceof KeyRefused)) throw error;
      dropKey();
      renderAccount();
    }
  }
  throw new Error('Your wallet sign-in could not be used. Sign in again.');
}

interface Review {
  facts: Array<[string, string | HTMLElement]>;
  refusal?: string;
  run(label: string): Promise<void>;
  /** Whether Platform already holds what `run` writes, asked before trying again after a write whose answer never came. */
  landed(): Promise<boolean>;
}

const el = (tag: string, className: string | undefined, text: string, dir = false): HTMLElement => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (dir) node.dir = 'auto';
  node.textContent = text;
  return node;
};
const said = (text: string): HTMLElement => el('span', 'said', text, true);
const withNote = (main: string | HTMLElement, note: string): HTMLElement => {
  const box = document.createElement('span');
  box.append(typeof main === 'string' ? said(main) : main, el('span', 'small', note));
  return box;
};
const commentLine = (comment: Comment): HTMLElement => withNote(comment.text, `by ${comment.name.label}.dash, ${new Date(comment.createdAt).toLocaleString()}`);
const nameList = (names: DomainRecord[]): string => (names.length > 0 ? names.map((domain) => `${domain.label}.dash`).join(', ') : 'an identity with no Dash name');

/** Reads, with proofs, everything the action touches, and says what it will do. */
async function prepare(action: Exclude<WidgetAction, { kind: 'signin' }>, writer: SocialWriter, key: StoredKey, names: DomainRecord[]): Promise<Review> {
  const reader = await namesReader();
  const social = await socialReader();
  const resolution = await resolveName(reader, action.site);
  if (resolution.status !== 'ok' && resolution.status !== 'unsupported') throw new Error(resolution.status === 'no-site' ? `${action.site}.dash has no site record, so there is nothing to write to.` : `${action.site}.dash is not a registered name on ${NETWORK}.`);
  const siteName = `${resolution.canonicalLabel}.dash`;
  const siteId = resolution.site.id;
  const facts: Facts = { identityId: key.identityId, siteOwnerId: resolution.ownerId, siteId, now: resolution.meta.timeMs || Date.now(), names: names.map((domain) => domain.label) };
  const shown: Review['facts'] = [['Site', withNote(siteName, `Its site record ${siteId.slice(0, 10)}…, owned by the name's owner, proved at block ${resolution.meta.height}.`)]];
  let poll: Poll | undefined;
  let hide: Hide | undefined;
  let run: (label: string) => Promise<unknown>;
  let landed = async (): Promise<boolean> => false;
  switch (action.kind) {
    case 'comment': {
      shown.push(['Thread', el('code', undefined, action.thread)]);
      if (action.replyTo) {
        const parent = (await social.getComment(action.replyTo)).value;
        if (parent) facts.comment = { authorId: parent.authorId, siteId: parent.siteId, thread: parent.thread };
        if (parent) shown.push(['In reply to', commentLine(parent)]);
      }
      shown.push(['Text', said(action.text)]);
      run = (label) => writer.postComment({ siteId, thread: action.thread, label, text: action.text, ...(action.replyTo ? { replyTo: action.replyTo } : {}) });
      const since = facts.now;
      landed = async () => (await social.listComments(siteId, action.thread, { order: 'desc', limit: 20 })).value.items.some((comment) => comment.authorId === key.identityId && comment.text === action.text && comment.replyTo === action.replyTo && comment.createdAt >= since);
      break;
    }
    case 'delete':
    case 'hide': {
      const comment = (await social.getComment(action.comment)).value;
      if (comment) facts.comment = { authorId: comment.authorId, siteId: comment.siteId, thread: comment.thread };
      if (comment) shown.push(['Comment', commentLine(comment)]);
      if (action.kind === 'hide') shown.push(['Effect', 'Visitors of the site stop seeing this comment. It stays on Dash Platform, and you can show it again.']);
      run = () => (action.kind === 'delete' ? writer.deleteComment(action.comment) : writer.hide(siteId, { commentId: action.comment }));
      if (action.kind === 'delete') landed = async () => (await social.getComment(action.comment)).value === undefined;
      break;
    }
    case 'mute': {
      const authorNames = await reader.listOwnedNames(action.author).catch(() => [] as DomainRecord[]);
      shown.push(['Author', withNote(nameList(authorNames), `Identity ${action.author}`)]);
      shown.push(['Effect', `Visitors of ${siteName} stop seeing every comment by this author, past and future. You can unmute them.`]);
      run = () => writer.hide(siteId, { authorId: action.author });
      break;
    }
    case 'unhide': {
      hide = (await social.getHide(action.hide)).value;
      if (!hide || hide.siteId !== siteId) throw new Error(`That hide is not on ${siteName} any more.`);
      if (hide.commentId) {
        const comment = (await social.getComment(hide.commentId)).value;
        shown.push(['Comment', comment ? commentLine(comment) : 'A comment that has since been deleted']);
      } else if (hide.authorId) {
        shown.push(['Author', withNote(nameList(await reader.listOwnedNames(hide.authorId).catch(() => [])), `Identity ${hide.authorId}`)]);
      }
      shown.push(['Effect', 'Visitors see it again.']);
      run = () => writer.unhide(action.hide);
      landed = async () => (await social.getHide(action.hide)).value === undefined;
      break;
    }
    case 'vote': {
      const found = await social.getPoll(siteId, action.slug);
      poll = found.value;
      facts.now = found.meta.timeMs || facts.now;
      if (poll) {
        facts.poll = { options: poll.options, ...(poll.closesAt !== undefined ? { closesAt: poll.closesAt } : {}) };
        facts.voted = (await social.hasVoted(poll.id, key.identityId)).value;
        shown.push(['Question', said(poll.question)], ['Your choice', said(poll.options[action.choice] ?? '')]);
      }
      run = (label) => writer.vote(poll as Poll, action.choice, label);
      landed = async () => poll !== undefined && (await social.hasVoted(poll.id, key.identityId)).value;
      break;
    }
  }
  const why = refusal(action, facts, siteName);
  return { facts: shown, ...(why ? { refusal: why } : {}), run: async (label) => void (await run(label)), landed };
}

function nameField(names: DomainRecord[], key: StoredKey): HTMLElement {
  if (names.length <= 1) return said(names[0] ? `${names[0].label}.dash` : 'an identity with no Dash name');
  const select = document.createElement('select');
  select.id = 'review-name';
  for (const domain of names) {
    const option = document.createElement('option');
    option.value = domain.label;
    option.textContent = `${domain.label}.dash`;
    option.selected = domain.label === key.name;
    select.append(option);
  }
  return select;
}

/** Shows the review and waits for a click on confirm, which becomes possible only after a short pause with the tab in view. */
function confirm(title: string, verb: string, facts: Review['facts'], cost: string, why?: string): Promise<boolean> {
  show('review');
  $('review-title').textContent = title;
  const detail = (value: string | HTMLElement): HTMLElement => {
    const dd = document.createElement('dd');
    dd.append(value);
    return dd;
  };
  $('review-facts').replaceChildren(...facts.flatMap(([term, value]) => [el('dt', undefined, term), detail(value)]));
  $('review-cost').textContent = cost;
  $('review-refusal').textContent = why ?? '';
  const yes = $<HTMLButtonElement>('review-yes');
  yes.textContent = verb;
  yes.hidden = why !== undefined;
  yes.disabled = true;
  $('review-no').textContent = why ? 'Back to the page' : 'Cancel';
  const gate = new ConfirmGate();
  const visible = (): boolean => document.visibilityState === 'visible';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (): void => {
    clearTimeout(timer);
    yes.disabled = true;
    if (visible()) timer = setTimeout(() => (yes.disabled = !gate.ready(performance.now())), CONFIRM_DELAY_MS + 20);
  };
  const rest = (): void => {
    gate.rest(performance.now(), visible());
    wait();
  };
  const press = (): void => {
    if (gate.press(performance.now(), visible())) wait();
  };
  const release = (): void => void setTimeout(() => gate.release(), 0);
  const guard = (event: Event): void => {
    if (gate.accepts(performance.now())) return;
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  rest();
  // The window's own blur and focus only: capturing them would also catch every element's.
  const tab: Array<[EventTarget, string]> = [
    [document, 'visibilitychange'],
    [window, 'blur'],
    [window, 'focus'],
  ];
  const input: Array<[string, () => void]> = [
    ['pointerdown', press],
    ['keydown', press],
    ['pointerup', release],
    ['pointercancel', release],
    ['keyup', release],
  ];
  for (const [target, type] of tab) target.addEventListener(type, rest);
  for (const [type, listener] of input) document.addEventListener(type, listener, true);
  yes.addEventListener('click', guard, true);
  return choice(yes, $('review-no')).finally(() => {
    clearTimeout(timer);
    for (const [target, type] of tab) target.removeEventListener(type, rest);
    for (const [type, listener] of input) document.removeEventListener(type, listener, true);
    yes.removeEventListener('click', guard, true);
  });
}

let answered = false;
/** The visitor confirmed a write. Until then the asking page is told nothing about why nothing happened. */
let confirmed = false;

function answer(request: WidgetRequest, origin: string, result: Omit<WidgetResult, 'type' | 'v' | 'nonce'>): void {
  if (answered) return;
  answered = true;
  window.opener?.postMessage({ type: 'dash-widgets:result', v: WIDGET_VERSION, nonce: request.nonce, ...result }, origin);
}

function finish(title: string, text: string): void {
  show('done');
  $('done-title').textContent = title;
  $('done-text').textContent = `${text} This tab closes by itself.`;
  setTimeout(() => {
    window.close();
    $('done-text').textContent = `${text} You can close this tab.`;
  }, 1500);
}

async function handle(request: WidgetRequest, origin: string): Promise<void> {
  const { action } = request;
  const asker = describeOrigin(origin);
  const { writer, key } = await writerFor();
  const names = await (await namesReader()).listOwnedNames(key.identityId);
  const text = actionText(action);
  if (action.kind === 'signin') {
    const why = names.length === 0 ? 'Your identity has no Dash name yet. Register one in your wallet, then sign in again.' : undefined;
    const ok = await confirm(text.title, text.verb, [['Page', asker], ['Your name', nameField(names, key)]], `${asker} will know you as this name. That is what you say, not a proof it can show others.`, why);
    const label = (document.getElementById('review-name') as HTMLSelectElement | null)?.value ?? names[0]?.label;
    writer.forget();
    if (!ok || !label) throw new Cancelled(why ?? 'Cancelled. The page was not told your name.');
    saveKey({ ...key, name: label });
    renderAccount();
    answer(request, origin, { ok: true, signedIn: { name: `${label}.dash`, identityId: key.identityId } });
    return finish('Signed in', `${asker} now shows you as ${label}.dash.`);
  }
  show('loading');
  const review = await prepare(action, writer, key, names);
  const facts: Review['facts'] = [['Asked by', withNote(asker, 'The page that opened this tab.')], ...review.facts];
  if (action.kind === 'comment' || action.kind === 'vote') facts.push(['As', nameField(names, key)]);
  else facts.push(['As', said(key.name ? `${key.name}.dash` : key.identityId)]);
  const balance = await (await namesReader()).identityBalance(key.identityId).catch(() => undefined);
  const cost = `${text.cost}${balance !== undefined ? ` Your identity has ${formatDash(balance)} of credit.` : ''}`;
  for (;;) {
    const ok = await confirm(text.title, text.verb, facts, cost, review.refusal);
    if (!ok) {
      writer.forget();
      throw new Cancelled(review.refusal ?? 'Cancelled. Nothing was written.');
    }
    confirmed = true;
    const label = (document.getElementById('review-name') as HTMLSelectElement | null)?.value ?? key.name ?? names[0]?.label ?? '';
    if (label && label !== key.name) saveKey({ ...key, name: label });
    show('working');
    $('working-title').textContent = 'Writing to Dash Platform…';
    try {
      await review.run(label);
    } catch (error) {
      show('failed');
      $('failed-text').textContent = explainWriteError(error, true);
      if (!(await choice($('failed-retry'), $('failed-back')))) {
        writer.forget();
        throw new Cancelled(explainWriteError(error, true));
      }
      show('working');
      $('working-title').textContent = 'Checking what Dash Platform holds…';
      if (!(await review.landed().catch(() => false))) continue;
    }
    writer.forget();
    renderAccount();
    const spelled = label || names[0]?.label;
    answer(request, origin, { ok: true, ...(spelled ? { signedIn: { name: `${spelled}.dash`, identityId: key.identityId } } : {}) });
    return finish('Done', 'Written to Dash Platform. The page reads it back now.');
  }
}

/** Waits for the one request of the page that opened this tab: from that window only, and the first only. */
function awaitRequest(): Promise<{ request: WidgetRequest; origin: string } | undefined> {
  return new Promise((resolve) => {
    let tries = 0;
    const timer = setInterval(() => {
      if (++tries > READY_TRIES || !window.opener) {
        clearInterval(timer);
        window.removeEventListener('message', listen);
        resolve(undefined);
        return;
      }
      window.opener.postMessage(READY, '*');
    }, READY_EVERY_MS);
    const listen = (event: MessageEvent): void => {
      if (event.source !== window.opener || !/^https?:\/\//.test(event.origin)) return;
      const request = readRequest(event.data);
      if (!request) return;
      clearInterval(timer);
      window.removeEventListener('message', listen);
      resolve({ request, origin: event.origin });
    };
    window.addEventListener('message', listen);
    window.opener?.postMessage(READY, '*');
  });
}

function home(note = ''): void {
  show('home');
  const key = loadKey();
  $('home-state').textContent = key ? `You are signed in as ${key.name ? `${key.name}.dash` : key.identityId}, until ${new Date(key.expiresAt).toLocaleDateString()}.` : 'You are not signed in on this browser.';
  $('home-note').textContent = note;
  $('home-signin').hidden = key !== undefined;
}

async function main(): Promise<void> {
  if (window.top !== window.self) return show('framed');
  $('net').textContent = NETWORK === 'mainnet' ? '' : NETWORK;
  renderAccount();
  $('signout').addEventListener('click', signOut);
  $('home-signin').addEventListener('click', () => {
    void signIn().then(
      () => home('Signed in. Sites you comment on will use this name.'),
      (error: unknown) => home(error instanceof Cancelled ? error.message : `Not signed in: ${explainWriteError(error)}`),
    );
  });
  if (!window.opener) return home();
  show('waiting');
  const asked = await awaitRequest();
  if (!asked) return home('The page that opened this tab did not ask for anything, so nothing will be written.');
  try {
    await handle(asked.request, asked.origin);
  } catch (error) {
    const text = error instanceof Cancelled ? error.message : error instanceof RequestExpired ? 'The sign-in code expired before your wallet answered.' : explainWriteError(error);
    answer(asked.request, asked.origin, { ok: false, error: confirmed ? text : NOT_CONFIRMED });
    if (error instanceof Cancelled) window.close();
    show('failed');
    $('failed-text').textContent = text;
    $('failed-retry').hidden = true;
    $('failed-back').addEventListener('click', () => window.close());
  }
}

void main();
