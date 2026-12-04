import { base58 } from '@scure/base';
import { sha256Hex, utf8 } from './bytes.js';
import { isValidLabel } from './names.js';
import { SOCIAL_LIMITS } from './social-limits.js';

/**
 * Comments, polls and signing in on a Dash Site: the parts the page's script and the builder share.
 * Free of DOM APIs, so each is tested without a browser.
 */

/** The version of the widget tags (`v="1"`). */
export const WIDGET_VERSION = 1;

/** What a page proposes for the key it asks a visitor's wallet for: 0.01 DASH, in credits, and 30 days. */
export const KEY_BUDGET_CREDITS = 1_000_000_000n;
export const KEY_LIFETIME_MS = 30 * 86_400_000;

/**
 * What the visitor's wallet lists the key as: the site that keeps it, by its Dash name at a Dash Site
 * address and by its host name anywhere else, when that fits App Connect's 64 bytes.
 */
export function walletLabel(hostname: string): string {
  const site = dashSiteOfHost(hostname);
  const label = `Comments and votes, kept by ${site ? `${site.label}.dash` : hostname.toLowerCase()}`;
  return utf8.encode(label).length <= 64 ? label : `Comments and votes, kept by ${site ? 'a Dash Site' : 'a website'}`;
}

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

/** Where a site keeps the SDK and the three parts of the widget script that are loaded when needed. */
export const WIDGET_PATHS = { sdk: '/dash-evo-sdk.js', social: '/dash-social.js', read: '/dash-social-read.js', write: '/dash-social-write.js' } as const;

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

/** The addresses a Dash Site is served at, one name a host: dash.site, the testnet's, the extension's `.dash`, and a shell run on this computer. */
export const DASH_SITE_DOMAINS: readonly string[] = ['dash.site', 'id.dashhq.org', 'dash', 'localhost'];

/** The Dash Site a page is, when its host is a Dash Site address; nothing for any other host. */
export function dashSiteOfHost(hostname: string): PageHost | undefined {
  const host = siteOfHost(hostname);
  return host && DASH_SITE_DOMAINS.includes(host.domain) ? host : undefined;
}

/** A poll's slug from what it asks: changing the question, the options or the closing time makes another poll. */
export function pollSlug(question: string, options: readonly string[], closesAt?: number): string {
  return `p-${sha256Hex(utf8.encode(JSON.stringify([question, options, closesAt ?? null]))).slice(0, 12)}`;
}

/** The end of the last day to vote, `YYYY-MM-DD`, in UTC: the time from which Platform refuses votes. */
export function closingTime(lastDay: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(lastDay);
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return Date.UTC(year, month - 1, day + 1);
}

const characters = (value: string): number => [...value].length;

export function isIdentifier(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) return false;
  try {
    return base58.decode(value).length === 32;
  } catch {
    return false;
  }
}

export function isCommentText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && characters(value) <= SOCIAL_LIMITS.text && utf8.encode(value).length <= SOCIAL_LIMITS.textBytes;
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
  if (says(/invitedOnly/)) return `This site takes comments only from people its owner invited.${tail}`;
  if (says(/pollOpen/)) return `This poll has closed, so no more votes are taken.${tail}`;
  if (says(/choiceOfPoll/)) return `That option is not one this poll has.${tail}`;
  if (says(/duplicate unique properties.*"poll"/)) return `You have already voted in this poll. One vote per Dash identity, however many names it has.${tail}`;
  if (says(/duplicate unique properties.*"(comment|author)"/)) return `You already made a decision on this. Reload the page and try again.${tail}`;
  if (says(/document type member|where on site/) && says(/40120|40127|not found|agree/)) return `Only the owner of this site, or a moderator it lists, can do that.${tail}`;
  if (says(/where on normalizedLabel|is not this identity's name/)) return `That name does not belong to your identity any more, so Platform did not take this.${tail}`;
  if (says(/where on replyTo|not found for path replyTo/)) return `The comment you answered was deleted or is in another thread.${tail}`;
  if (says(/not found for path poll/)) return `This poll does not exist on Platform.${tail}`;
  if (says(/not found for path site/)) return `This site has no record on Platform any more.${tail}`;
  if (code === '40102' || says(/owner ID .* mismatch/)) return `Only the one who wrote it can delete it.${tail}`;
  if (says(/budget/i)) return 'The allowance you gave this sign-in is used up. Sign out, then sign in again with your wallet to give a new one.';
  if (says(/public key \d+ (is )?expired|can no longer sign/i)) return 'Your sign-in has expired. Sign out, then sign in again with your wallet.';
  if (says(/disabled/i)) return 'Your wallet has removed this sign-in. Sign out, then sign in again.';
  if (says(/insufficient|not enough|balance/i)) return 'Your identity does not have enough credit for this. Top it up in your wallet, then try again.';
  if (says(/timed? ?out|no answer|network|fetch|expired|deadline/i)) return sent ? 'Dash Platform did not answer in time, so this may or may not have been written. Trying again checks first.' : 'Dash Platform could not be reached. Nothing was written. Try again in a moment.';
  // Without a Platform code after a send, the error is not a refusal: it does not say what became of the write.
  if (sent && !code) return `Dash Platform did not say whether this was written (${message.slice(0, 160)}). Trying again checks first.`;
  return `Dash Platform did not take this: ${message.slice(0, 200)}`;
}

/** After a send: the error says nothing certain about the write, so it may have been written. */
export const writeOutcomeUnknown = (error: unknown): boolean => /may or may not|did not say whether/.test(explainWriteError(error, true));
