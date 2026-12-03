import { base58 } from '@scure/base';
import { sha256Hex, utf8 } from './bytes.js';
import type { Network } from './config.js';
import { isValidLabel } from './names.js';
import { SOCIAL_LIMITS } from './social-limits.js';

/**
 * Comments, polls and signing in on a Dash Site: the parts the page's script, the builder and the
 * write site share. Free of DOM APIs, so each is tested without a browser.
 */

/** The version of the widget tags (`v="1"`) and of the messages between a page and the write site. */
export const WIDGET_VERSION = 1;

/** Set by a bundle built for one network, so that it carries nothing of the others. */
declare const __ONLY_NETWORK__: Network | undefined;

/**
 * The Dash Site that signs and writes comments, votes and hides, per network. A page opens it at
 * `<name>.<the domain the page is on>`. Not on mainnet: it waits for the social contract there.
 */
export const WIDGET_SITES: Partial<Record<Network, { name: string }>> = {
  ...((typeof __ONLY_NETWORK__ === 'undefined' || __ONLY_NETWORK__ === 'testnet') && {
    testnet: { name: 'widgets-test-2612' },
  }),
};

/**
 * The Dash SDK as one file of its npm package: JavaScript with the WebAssembly inside. A site with
 * a widget names it in its manifest by hash (`ext`), so it is fetched from npm mirrors and stores
 * nothing on Platform. `packages/core/test/widgets.test.ts` checks it against the installed package.
 */
export const WIDGET_SDK = {
  npm: '@dashevo/evo-sdk',
  version: '5.1.0',
  path: 'dist/evo-sdk.module.js',
  integrity: 'sha384-DvHu/GmbV3mrv485GCeduao8iE2Bn3aYfRpIYbEMVlsUtMG0b43bfjtPVdmeY7Yi',
  size: 15_048_880,
  sha256: 'df1386a390cbd4a5707a07e1f55fe3aa826271c31761703a59856eae2104979b',
} as const;

/** Where a site keeps the SDK and the two parts of the widget script that are loaded when needed. */
export const WIDGET_PATHS = { sdk: '/dash-evo-sdk.js', social: '/dash-social.js', read: '/dash-social-read.js' } as const;

const PRINTABLE = /^[\x21-\x7e]{1,63}$/;
const EXTENSION = /\.[A-Za-z0-9]{1,8}$/;

/** A thread key that fits `comment.thread`: kept as it is when it fits, else `~` and 40 hex digits of its SHA-256. */
export function fitThread(key: string): string {
  return PRINTABLE.test(key) ? key : `~${sha256Hex(utf8.encode(key)).slice(0, 40)}`;
}

/**
 * The thread a page's comments belong to. The `thread` attribute when the page's author set one;
 * otherwise the page's path, without a trailing `index.html` and with a trailing `/` unless its last
 * segment has a file extension. The path is taken as the browser has it, percent-encoded.
 */
export function threadKey(pathname: string, given?: string | null): string {
  if (given !== undefined && given !== null && given !== '') return fitThread(given);
  let path = pathname.split(/[?#]/)[0] || '/';
  if (!path.startsWith('/')) path = `/${path}`;
  path = path.replace(/(^|\/)index\.html$/, '$1');
  const last = path.slice(path.lastIndexOf('/') + 1);
  if (!path.endsWith('/') && !EXTENSION.test(last)) path = `${path}/`;
  return fitThread(path);
}

export interface PageHost {
  /** The site's DPNS label, e.g. `alice`. */
  label: string;
  /** What follows it, e.g. `dash.site`, `id.dashhq.org` or `dash` through the extension. */
  domain: string;
}

/** The site a page belongs to, from its host name: the first label is the name. */
export function siteOfHost(hostname: string): PageHost | undefined {
  const dot = hostname.indexOf('.');
  if (dot <= 0 || dot === hostname.length - 1) return undefined;
  const label = hostname.slice(0, dot).toLowerCase();
  return isValidLabel(label) ? { label, domain: hostname.slice(dot + 1).toLowerCase() } : undefined;
}

/** The origin of the write site for a page at `location`: the same scheme, domain and port, under the widget name. */
export function writeOrigin(location: { protocol: string; hostname: string; port: string }, widgetName: string): string | undefined {
  const host = siteOfHost(location.hostname);
  if (!host || !isValidLabel(widgetName)) return undefined;
  return `${location.protocol}//${widgetName.toLowerCase()}.${host.domain}${location.port ? `:${location.port}` : ''}`;
}

/** A poll's slug from what it asks: changing the question, the options or the closing time makes another poll. */
export function pollSlug(question: string, options: readonly string[], closesAt?: number): string {
  return `p-${sha256Hex(utf8.encode(JSON.stringify([question, options, closesAt ?? null]))).slice(0, 12)}`;
}

/** The end of the last day to vote, `YYYY-MM-DD`, in UTC: the time from which Platform refuses votes. */
export function closingTime(lastDay: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(lastDay);
  if (!match) return undefined;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1);
  return Number.isFinite(time) ? time : undefined;
}

export type WidgetAction =
  | { kind: 'signin' }
  | { kind: 'comment'; site: string; thread: string; text: string; replyTo?: string }
  | { kind: 'delete'; site: string; comment: string }
  | { kind: 'vote'; site: string; slug: string; choice: number }
  | { kind: 'hide'; site: string; comment: string }
  | { kind: 'mute'; site: string; author: string }
  | { kind: 'unhide'; site: string; hide: string };

export interface WidgetRequest {
  type: 'dash-widgets:request';
  v: typeof WIDGET_VERSION;
  nonce: string;
  action: WidgetAction;
}

export interface SignedIn {
  /** The DPNS name as its owner spells it, e.g. `Alice.dash`. */
  name: string;
  identityId: string;
}

export interface WidgetResult {
  type: 'dash-widgets:result';
  v: typeof WIDGET_VERSION;
  nonce: string;
  ok: boolean;
  /** Who the write site is signed in as, when it is. */
  signedIn?: SignedIn;
  /** What went wrong, in plain words. */
  error?: string;
}

export const READY = { type: 'dash-widgets:ready', v: WIDGET_VERSION } as const;

const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const NAME = /^[A-Za-z0-9-]{3,63}\.dash$/;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const hasOnly = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every((key) => keys.includes(key));
const characters = (value: string): number => [...value].length;

export function isIdentifier(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) return false;
  try {
    return base58.decode(value).length === 32;
  } catch {
    return false;
  }
}

const isLabel = (value: unknown): value is string => typeof value === 'string' && isValidLabel(value);

export function isCommentText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && characters(value) <= SOCIAL_LIMITS.text && utf8.encode(value).length <= SOCIAL_LIMITS.textBytes;
}

function readAction(value: unknown): WidgetAction | undefined {
  if (!isRecord(value) || typeof value.kind !== 'string') return undefined;
  const { kind } = value;
  if (kind === 'signin') return hasOnly(value, ['kind']) ? { kind } : undefined;
  if (!isLabel(value.site)) return undefined;
  const site = value.site.toLowerCase();
  switch (kind) {
    case 'comment':
      if (!hasOnly(value, ['kind', 'site', 'thread', 'text', 'replyTo'])) return undefined;
      if (typeof value.thread !== 'string' || fitThread(value.thread) !== value.thread || !isCommentText(value.text)) return undefined;
      if (value.replyTo !== undefined && !isIdentifier(value.replyTo)) return undefined;
      return { kind, site, thread: value.thread, text: value.text, ...(value.replyTo !== undefined ? { replyTo: value.replyTo as string } : {}) };
    case 'delete':
    case 'hide':
      return hasOnly(value, ['kind', 'site', 'comment']) && isIdentifier(value.comment) ? { kind, site, comment: value.comment } : undefined;
    case 'mute':
      return hasOnly(value, ['kind', 'site', 'author']) && isIdentifier(value.author) ? { kind, site, author: value.author } : undefined;
    case 'unhide':
      return hasOnly(value, ['kind', 'site', 'hide']) && isIdentifier(value.hide) ? { kind, site, hide: value.hide } : undefined;
    case 'vote':
      if (!hasOnly(value, ['kind', 'site', 'slug', 'choice']) || typeof value.slug !== 'string' || !SLUG.test(value.slug)) return undefined;
      return Number.isInteger(value.choice) && (value.choice as number) >= 0 && (value.choice as number) < SOCIAL_LIMITS.maxOptions ? { kind, site, slug: value.slug, choice: value.choice as number } : undefined;
    default:
      return undefined;
  }
}

/** A request from a page, or nothing when anything about it is not exactly as this version sends it. */
export function readRequest(value: unknown): WidgetRequest | undefined {
  if (!isRecord(value) || !hasOnly(value, ['type', 'v', 'nonce', 'action'])) return undefined;
  if (value.type !== 'dash-widgets:request' || value.v !== WIDGET_VERSION || typeof value.nonce !== 'string' || !NONCE.test(value.nonce)) return undefined;
  const action = readAction(value.action);
  return action ? { type: value.type, v: WIDGET_VERSION, nonce: value.nonce, action } : undefined;
}

function readSignedIn(value: unknown): SignedIn | undefined {
  if (!isRecord(value) || !hasOnly(value, ['name', 'identityId'])) return undefined;
  return typeof value.name === 'string' && NAME.test(value.name) && isIdentifier(value.identityId) ? { name: value.name, identityId: value.identityId } : undefined;
}

/** The write site's answer to the request with `nonce`, or nothing when it is not one. */
export function readResult(value: unknown, nonce: string): WidgetResult | undefined {
  if (!isRecord(value) || !hasOnly(value, ['type', 'v', 'nonce', 'ok', 'signedIn', 'error'])) return undefined;
  if (value.type !== 'dash-widgets:result' || value.v !== WIDGET_VERSION || value.nonce !== nonce || typeof value.ok !== 'boolean') return undefined;
  const signedIn = value.signedIn === undefined ? undefined : readSignedIn(value.signedIn);
  if (value.signedIn !== undefined && !signedIn) return undefined;
  if (value.error !== undefined && (typeof value.error !== 'string' || value.error.length > 600)) return undefined;
  return { type: value.type, v: WIDGET_VERSION, nonce, ok: value.ok, ...(signedIn ? { signedIn } : {}), ...(typeof value.error === 'string' ? { error: value.error } : {}) };
}

export const isReady = (value: unknown): boolean => isRecord(value) && value.type === READY.type && value.v === WIDGET_VERSION;

/** A fresh nonce for one request. */
export function newNonce(): string {
  return base58.encode(crypto.getRandomValues(new Uint8Array(18)));
}

/**
 * What a refused write means, in plain words. Platform's consensus code is kept at the end, so that
 * it can be looked up, but never given alone. `sent` says the write had gone out when it failed, so
 * an answer that never came does not mean nothing was written.
 */
export function explainWriteError(error: unknown, sent = false): string {
  const message = String((error as Error)?.message ?? error).replace(/\s+/g, ' ');
  const code = /\b(10[0-9]{3}|40[0-9]{3})\b/.exec(message)?.[1];
  const tail = code ? ` (Platform code ${code})` : '';
  const says = (pattern: RegExp): boolean => pattern.test(message);
  if (says(/pollOpen/)) return `This poll has closed, so no more votes are taken.${tail}`;
  if (says(/choiceOfPoll/)) return `That option is not one this poll has.${tail}`;
  if (says(/duplicate unique properties.*"poll"/)) return `You have already voted in this poll. Each name votes once.${tail}`;
  if (says(/duplicate unique properties.*"comment"/)) return `This comment is already hidden.${tail}`;
  if (says(/duplicate unique properties.*"author"/)) return `This author is already muted on this site.${tail}`;
  if (says(/where on normalizedLabel|is not this identity's name/)) return `That name does not belong to your identity any more, so Platform did not take this.${tail}`;
  if (says(/where on site/)) return `Only the owner of this site can do that.${tail}`;
  if (says(/where on replyTo|not found for path replyTo/)) return `The comment you answered was deleted or is in another thread.${tail}`;
  if (says(/not found for path poll/)) return `This poll does not exist on Platform.${tail}`;
  if (says(/not found for path site/)) return `This site has no record on Platform any more.${tail}`;
  if (code === '40102' || says(/owner ID .* mismatch/)) return `Only the one who wrote it can delete it.${tail}`;
  if (says(/budget/i)) return 'The allowance you gave this sign-in is used up. Sign out, then sign in again with your wallet to give a new one.';
  if (says(/expire/i)) return 'Your sign-in has expired. Sign out, then sign in again with your wallet.';
  if (says(/disabled/i)) return 'Your wallet has removed this sign-in. Sign out, then sign in again.';
  if (says(/insufficient|not enough|balance/i)) return 'Your identity does not have enough credit for this. Top it up in your wallet, then try again.';
  if (says(/timed? ?out|no answer|network|fetch/i)) return sent ? 'Dash Platform did not answer in time, so this may or may not have been written. Trying again checks first.' : 'Dash Platform could not be reached. Nothing was written. Try again in a moment.';
  return `Dash Platform did not take this: ${message.slice(0, 200)}`;
}
