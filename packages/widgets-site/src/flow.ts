import { fromHex, isHash, toHex, type Network } from '@dash-sites/core';
import { isIdentifier, type WidgetAction } from '@dash-sites/core/widgets';

/**
 * What the write site decides before it shows or sends anything: what an action is called, what
 * it costs, and what is refused before paying. No DOM, so each rule is tested on its own.
 */

/** The limit proposed for the key a visitor's wallet grants: 0.05 DASH, in credits. */
export const KEY_BUDGET_CREDITS = 5_000_000_000n;
export const WALLET_LABEL = 'Dash Sites comments';

export interface ActionText {
  title: string;
  /** The confirm button. */
  verb: string;
  /** Roughly what it costs or refunds, from the testnet measurements in docs/SOCIAL.md §4. */
  cost: string;
}

export function actionText(action: WidgetAction): ActionText {
  switch (action.kind) {
    case 'signin':
      return { title: 'Tell this page your Dash name', verb: 'Tell the page', cost: 'Free: nothing is written.' };
    case 'comment':
      return action.replyTo
        ? { title: 'Post a reply', verb: 'Post reply', cost: 'About 0.0006 DASH, paid once from your identity.' }
        : { title: 'Post a comment', verb: 'Post comment', cost: 'About 0.0007 DASH, paid once from your identity.' };
    case 'delete':
      return { title: 'Delete your comment', verb: 'Delete it', cost: 'Refunds about 0.0003 DASH to your identity.' };
    case 'vote':
      return { title: 'Vote', verb: 'Cast my vote', cost: 'About 0.0005 DASH, paid once from your identity. A vote cannot be changed or taken back.' };
    case 'hide':
      return { title: 'Hide a comment', verb: 'Hide it', cost: 'About 0.00025 DASH, paid by you as the site owner.' };
    case 'mute':
      return { title: 'Mute an author', verb: 'Mute author', cost: 'About 0.0003 DASH, paid by you as the site owner.' };
    case 'unhide':
      return { title: 'Show again', verb: 'Show again', cost: 'Refunds about 0.00013 DASH to you.' };
  }
}

/** What the write site read about the action, with proofs, before asking to confirm. */
export interface Facts {
  identityId: string;
  /** The identity that wrote the site record, and so may hide, mute and open polls. */
  siteOwnerId: string;
  comment?: { authorId: string; siteId: string; thread: string };
  siteId: string;
  poll?: { closesAt?: number; options: string[] };
  voted?: boolean;
  /** Platform's time, from the proof of the last read. */
  now: number;
  /** The identity's DPNS names, as spelled. */
  names: string[];
}

/** Why an action cannot go ahead, in plain words, before anything is paid for; nothing when it can. */
export function refusal(action: WidgetAction, facts: Facts, siteName: string): string | undefined {
  if (action.kind !== 'signin' && action.kind !== 'delete' && action.kind !== 'unhide' && action.kind !== 'hide' && action.kind !== 'mute' && facts.names.length === 0) {
    return 'Your identity has no Dash name yet. Comments and votes are signed with one: register a name in your wallet first.';
  }
  if (action.kind === 'signin' && facts.names.length === 0) return 'Your identity has no Dash name yet. Register one in your wallet, then sign in again.';
  if ((action.kind === 'hide' || action.kind === 'mute' || action.kind === 'unhide') && facts.identityId !== facts.siteOwnerId) {
    return `Only the owner of ${siteName} can do this, and you are signed in as someone else.`;
  }
  if (action.kind === 'delete' || action.kind === 'hide' || (action.kind === 'comment' && action.replyTo)) {
    if (!facts.comment) return action.kind === 'comment' ? 'The comment you are answering is not on Dash Platform any more.' : 'That comment is not on Dash Platform any more.';
    if (facts.comment.siteId !== facts.siteId) return `That comment is not on ${siteName}.`;
    if (action.kind === 'comment' && facts.comment.thread !== action.thread) return 'The comment you are answering is in another thread.';
    if (action.kind === 'delete' && facts.comment.authorId !== facts.identityId) return 'This comment was written by someone else, so only they can delete it.';
    if (action.kind === 'hide' && facts.comment.authorId === facts.identityId) return 'This is your own comment: delete it instead of hiding it.';
  }
  if (action.kind === 'mute' && action.author === facts.identityId) return 'You cannot mute yourself on your own site.';
  if (action.kind === 'vote') {
    if (!facts.poll) return 'This poll is not on Dash Platform. Its site may not have been published with it yet.';
    if (facts.poll.closesAt !== undefined && facts.now >= facts.poll.closesAt) return 'This poll has closed, so no more votes are taken.';
    if (action.choice >= facts.poll.options.length) return 'That option is not one this poll has.';
    if (facts.voted) return 'You have already voted in this poll. Each name votes once, and a vote cannot be changed.';
  }
  return undefined;
}

/** A visitor's key, kept in this site's own storage and nowhere else. */
export interface StoredKey {
  network: Network;
  identityId: string;
  privateKey: Uint8Array;
  keyId: number;
  expiresAt: number;
  /** The name the visitor chose to write as, as spelled. */
  name?: string;
}

export const keyStorageName = (network: Network): string => `dash-widgets.key.${network}`;

export function encodeKey(key: StoredKey): string {
  return JSON.stringify({ network: key.network, identityId: key.identityId, key: toHex(key.privateKey), keyId: key.keyId, expiresAt: key.expiresAt, ...(key.name ? { name: key.name } : {}) });
}

/** The key kept for `network`, or nothing when there is none or it does not read as one. */
export function decodeKey(text: string | null, network: Network): StoredKey | undefined {
  let saved: Record<string, unknown>;
  try {
    saved = JSON.parse(text ?? 'null') as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (!saved || saved.network !== network || !isIdentifier(saved.identityId) || !isHash(saved.key) || !Number.isInteger(saved.keyId) || !Number.isSafeInteger(saved.expiresAt)) return undefined;
  return {
    network,
    identityId: saved.identityId,
    privateKey: fromHex(saved.key as string),
    keyId: saved.keyId as number,
    expiresAt: saved.expiresAt as number,
    ...(typeof saved.name === 'string' && /^[A-Za-z0-9-]{3,63}$/.test(saved.name) ? { name: saved.name } : {}),
  };
}

/** The page that asked, as the browser reports it: its site name when it is a Dash Site. */
export function describeOrigin(origin: string): string {
  try {
    const url = new URL(origin);
    return url.host;
  } catch {
    return origin;
  }
}

/** How long the confirm button waits after it appears, so a click meant for the page that opened this tab cannot land on it. */
export const CONFIRM_DELAY_MS = 1200;

/**
 * When a click on confirm counts. The tab has to be in view for `CONFIRM_DELAY_MS` with no key or
 * pointer going down, and the click has to come from a press that began after that. So a visitor
 * who is clicking fast on the page that opened this tab cannot confirm by clicking on.
 */
export class ConfirmGate {
  private readyAt = Infinity;
  private early = false;

  constructor(private readonly delayMs = CONFIRM_DELAY_MS) {}

  /** The wait starts over: the review appeared, or the tab went out of view or came back. */
  rest(now: number, visible: boolean): void {
    this.readyAt = visible ? now + this.delayMs : Infinity;
  }

  ready(now: number): boolean {
    return now >= this.readyAt;
  }

  /** A key or pointer went down. Says whether it came too early, which starts the wait over. */
  press(now: number, visible: boolean): boolean {
    this.early = !this.ready(now);
    if (this.early) this.rest(now, visible);
    return this.early;
  }

  /** The press ended, and any click it made has been seen. */
  release(): void {
    this.early = false;
  }

  accepts(now: number): boolean {
    return this.ready(now) && !this.early;
  }
}

/** What the asking page is told when nothing was confirmed: the same words whatever the reason, so it learns nothing about the visitor from them. */
export const NOT_CONFIRMED = 'Nothing was written.';
