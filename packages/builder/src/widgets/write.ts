// Signing in and writing, in the page. Loaded only when the visitor acts. The visitor's key for this
// site is kept in the site's own storage, and every write is signed here, after the visitor has seen
// what it writes and what it costs. Uses the connection of `/dash-social-read.js`.
import { aboutDash, commentCredits, formatDash, SOCIAL_DEPLOYMENTS, type DomainRecord, type Network } from '@dash-sites/core';
import { APP_CONNECT_MIN_PROTOCOL, awaitWalletGrant, connectPort, newWalletRequest, PollTrigger } from '@dash-sites/core/connect';
import type { Comment, DecisionTarget, ModerationAction, SignedWrite, SocialWriter } from '@dash-sites/core/social';
import { KEY_BUDGET_CREDITS, KEY_LIFETIME_MS, WIDGET_PATHS, walletLabel } from '@dash-sites/core/widgets';
import { actionText, decisionCost, refusal, type Facts, type WriteAction } from './flow.js';
import { qrShape, type QrShape } from './qr.js';
import { decodeKey, encodeKey, keyStorageName, viewerOf, type StoredKey, type Viewer } from './session.js';
import type * as Read from './read.js';

let reading: Promise<typeof Read> | undefined;
const read = (): Promise<typeof Read> => {
  const at = WIDGET_PATHS.read;
  reading ??= (import(at) as Promise<typeof Read>).catch((error: unknown) => {
    reading = undefined;
    throw error;
  });
  return reading;
};

const storage = (): Storage | undefined => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};
const contractOf = (network: Network): string => SOCIAL_DEPLOYMENTS[network]?.contractId ?? '';
const loadKey = (network: Network): StoredKey | undefined => decodeKey(storage()?.getItem(keyStorageName(network)) ?? null, network, contractOf(network));
const saveKey = (key: StoredKey): void => storage()?.setItem(keyStorageName(key.network), encodeKey(key));

/** 16 random bytes this site keeps: the wallet replaces its previous key for this site, not another site's. */
function connectionId(network: Network): Uint8Array {
  const name = `dash-social.connection.${network}`;
  const saved = storage()?.getItem(name) ?? '';
  if (/^[0-9a-f]{32}$/.test(saved)) return Uint8Array.from(saved.match(/../g) as string[], (pair) => parseInt(pair, 16));
  const fresh = crypto.getRandomValues(new Uint8Array(16));
  storage()?.setItem(name, [...fresh].map((byte) => byte.toString(16).padStart(2, '0')).join(''));
  return fresh;
}

const day = (ms: number): string => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/** A refusal the visitor caused, or chose: shown as it is, never as a Platform error. */
export class Stopped extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Stopped';
  }
}

export interface SignInUi {
  signal: AbortSignal;
  /** The request is ready: show it as a QR code and as a link that opens the wallet. */
  code(uri: string, qr: QrShape, expiresAt: number): void;
  status(text: string): void;
  /** The wallet answered. Resolves with the name to write as (`''` for an identity with none), or `null` when this is not the visitor. */
  answered(answer: { names: string[]; identityId: string; allowance: string; until: string }): Promise<string | null>;
}

/** The wallet flow: one key, limited to the social contract and to this site's storage, then "answered as …, keep it?". `host` is the page's host name, which the wallet is told keeps the key. */
const NOT_KEPT = 'This browser does not let this site keep anything, so it cannot keep you signed in. Allow this site to store data, then sign in again.';

export async function signIn(network: Network, host: string, ui: SignInUi): Promise<Viewer> {
  if (!storage()) throw new Stopped(NOT_KEPT);
  ui.status('Connecting to Dash Platform…');
  const { connect } = await read();
  const { sdk, names } = await connect(network);
  const port = connectPort(sdk);
  const clock = await port.chainClock();
  if (clock.protocolVersion < APP_CONNECT_MIN_PROTOCOL) throw new Stopped(`Wallet sign-in needs Platform protocol ${APP_CONNECT_MIN_PROTOCOL}; ${network} runs ${clock.protocolVersion}.`);
  const pending = newWalletRequest(
    { network, contractId: contractOf(network) },
    { connectionId: connectionId(network), chainNow: clock.timeMs, label: walletLabel(host), totalBudget: KEY_BUDGET_CREDITS, lifetimeMs: KEY_LIFETIME_MS },
  );
  ui.code(pending.uri, qrShape(pending.uri), pending.expiresAt);
  ui.status('Waiting for your wallet.');
  const trigger = new PollTrigger();
  const wake = (): void => {
    if (document.visibilityState === 'visible') trigger.fire();
  };
  document.addEventListener('visibilitychange', wake);
  let grant;
  try {
    grant = await awaitWalletGrant(port, pending, {
      signal: ui.signal,
      trigger,
      onStatus: (poll) => ui.status(poll === 'answered' ? 'Your wallet answered. Checking its key.' : poll === 'incomplete-read' ? 'Could not read every answer, trying again.' : 'Waiting for your wallet.'),
    });
  } finally {
    document.removeEventListener('visibilitychange', wake);
  }
  for (const extra of grant.more) extra.privateKey.fill(0);
  const owned = await names.listOwnedNames(grant.identityId).catch(() => [] as DomainRecord[]);
  const chosen = await ui.answered({ names: owned.map((domain) => domain.label), identityId: grant.identityId, allowance: formatDash(grant.remainingBudget), until: day(grant.expiresAt) });
  if (chosen === null) {
    grant.privateKey.fill(0);
    throw new Stopped('Not signed in. If your own wallet approved a request, start again and keep the code private.');
  }
  const key: StoredKey = { network, contractId: contractOf(network), identityId: grant.identityId, privateKey: grant.privateKey.slice(), keyId: grant.keyId, expiresAt: grant.expiresAt, ...(chosen ? { name: chosen } : {}) };
  grant.privateKey.fill(0);
  try {
    saveKey(key);
  } catch {
    throw new Stopped(NOT_KEPT);
  } finally {
    key.privateKey.fill(0);
  }
  const kept = viewerOf(storage()?.getItem(keyStorageName(network)) ?? null, network, contractOf(network));
  if (kept?.identityId !== grant.identityId || kept.keyId !== grant.keyId) throw new Stopped(NOT_KEPT);
  return kept;
}

/** Deletes the key from this browser. The wallet still lists it until it expires or its owner removes it there. */
export function signOut(network: Network): { expiresAt?: number } {
  const key = loadKey(network);
  storage()?.removeItem(keyStorageName(network));
  key?.privateKey.fill(0);
  return key ? { expiresAt: key.expiresAt } : {};
}

export const SESSION_CHANGED = 'The sign-in on this site changed in another tab, so nothing was written. Try again if you still want to.';

/**
 * A writer with the key this site keeps. Right before it signs or sends anything it reads the
 * site's storage again, and stops when the visitor signed out or signed in as someone else meanwhile.
 */
async function writer(network: Network): Promise<{ writer: SocialWriter; key: StoredKey }> {
  const key = loadKey(network);
  if (!key || key.expiresAt <= Date.now() + 60_000) throw new Stopped('Your sign-in on this site has expired. Sign in again.');
  const guard = (): void => {
    const now = viewerOf(storage()?.getItem(keyStorageName(network)) ?? null, network, contractOf(network));
    if (now?.identityId !== key.identityId || now.keyId !== key.keyId) throw new Stopped(SESSION_CHANGED);
  };
  try {
    const { writerFor } = await read();
    return { writer: await writerFor(network, { identityId: key.identityId, privateKey: key.privateKey }, { guard }), key };
  } catch (error) {
    if ((error as Error)?.name !== 'KeyRefused') throw error;
    // Only the sign-in that was refused: another tab may have put a new one in its place meanwhile.
    const now = loadKey(network);
    now?.privateKey.fill(0);
    if (now?.identityId === key.identityId && now.keyId === key.keyId) signOut(network);
    throw new Stopped('Your wallet no longer lets this sign-in write: it was removed or replaced. Sign in again.');
  } finally {
    key.privateKey.fill(0);
  }
}

export interface Review {
  title: string;
  verb: string;
  /** What will be written, where and as whom: label and value, both shown as text. */
  facts: Array<[string, string]>;
  cost: string;
  refusal?: string;
  /** Whose key signs, and which key: a confirm is refused once the site's sign-in is another. */
  identityId: string;
  keyId: number;
  /** Writes, after reading the name again: a name that now shows another site record writes nothing. */
  run(): Promise<void>;
  /** Whether Platform already holds what `run` writes, asked before trying again after an answer that never came. Throws when it cannot tell. */
  landed(): Promise<boolean>;
  /** `run` sends the very write it sent before, so it can be confirmed again without a new review. */
  resend: boolean;
  /** The id of the comment `run` writes, fixed once it is signed. */
  writtenId(): string | undefined;
  /** Drops the key from memory without writing. */
  cancel(): void;
}

const quote = (text: string): string => (text.length > 280 ? `${text.slice(0, 280)}…` : text);
const byLine = (comment: Comment): string => `“${quote(comment.text)}” by ${comment.name.label}.dash`;

const OUTRANKED = {
  owner: (siteName: string) => `The owner of ${siteName} decided on this, and the owner's decision comes first: this would not change what ${siteName} shows.`,
  moderator: (siteName: string) => `Another moderator hid this, and a hide by any moderator comes first. Only the owner of ${siteName} can overrule it.`,
};

/**
 * Reads, with proofs, everything a write touches, and says what it will do. The name is read again:
 * when it shows another site record than `context.siteId`, the one the page read, nothing can be
 * written. `context.threadCount` is how many comments the page read the thread holds, for the cost.
 */
export async function review(network: Network, siteLabel: string, action: WriteAction, context: { siteId?: string; threadCount?: number } = {}): Promise<Review> {
  const shownSiteId = context.siteId;
  const r = await read();
  const site = await r.siteOf(network, siteLabel, true);
  const moderation = await r.moderationOf(network, site);
  const { writer: signer, key } = await writer(network);
  const { names, social } = await r.connect(network);
  const owned = await names.listOwnedNames(key.identityId).catch(() => [] as DomainRecord[]);
  const label = owned.find((domain) => domain.label === key.name)?.label ?? owned[0]?.label ?? '';
  const siteName = `${site.label}.dash`;
  const facts: Facts = {
    identityId: key.identityId,
    names: owned.map((domain) => domain.label),
    siteId: site.siteId,
    mode: moderation.mode,
    moderates: r.canModerate(moderation, key.identityId),
    listed: r.isListed(moderation, key.identityId),
    now: Date.now(),
  };
  const shown: Array<[string, string]> = [['Site', siteName]];
  const text = actionText(action);
  let cost = text.cost;
  let run: () => Promise<unknown> = async () => undefined;
  let landed = async (): Promise<boolean> => false;
  /** Whether the key is still needed after `run`: a comment keeps it until it is signed. */
  let keepKey = (): boolean => false;
  const own = async (target: DecisionTarget) => (await social.decisionOf(site.siteId, key.identityId, target)).value;
  let writtenId = (): string | undefined => undefined;
  let useless: string | undefined;
  /** Judges a moderation action with the rules that draw the thread, says what it does, and writes only that. */
  const moderate = async (comment: Comment, kind: ModerationAction, effectText: string): Promise<void> => {
    const decisions = (await social.decisions(site.siteId, { comments: comment.id ? [comment.id] : [], authors: [comment.authorId] })).value;
    const effect = r.moderationEffect(moderation, comment, decisions, key.identityId, kind);
    const target = effect.write.target;
    const onAuthor = 'authorId' in target;
    const mine = decisions.find((decision) => decision.writerId === key.identityId && (onAuthor ? decision.authorId === target.authorId : decision.commentId === (target as { commentId: string }).commentId));
    if (!effect.useful) useless = effect.outranked ? OUTRANKED[effect.outranked](siteName) : `This would not change what ${siteName} shows: it is so already.`;
    shown.push(['Effect', effect.write.state !== undefined ? effectText : onAuthor ? 'Takes back your mute.' : `Takes back your hide: ${siteName} shows the comment again.`]);
    if (mine?.state) shown.push(['Your earlier decision', mine.state === 'hide' ? (onAuthor ? 'muted' : 'hidden') : 'shown']);
    cost = decisionCost(kind, effect.write, mine !== undefined);
    run = () => signer.moderate(site.siteId, effect.write);
    landed = async () => {
      const now = await own(target);
      return effect.write.state === undefined ? now === undefined : now?.state === effect.write.state;
    };
  };
  switch (action.kind) {
    case 'comment': {
      shown.push(['Thread', action.thread]);
      if (action.replyTo) {
        const parent = (await social.getComment(action.replyTo)).value;
        if (parent) {
          const decisions = (await social.decisions(site.siteId, { comments: [parent.id], authors: [parent.authorId] })).value;
          const status = r.judge(moderation, parent, decisions).status;
          facts.comment = { authorId: parent.authorId, siteId: parent.siteId, thread: parent.thread, shown: status === 'shown' };
          if (status === 'shown') shown.push(['In reply to', byLine(parent)]);
        }
      }
      shown.push(['Your comment', action.text]);
      shown.push(['Public', 'Anyone can read it on Dash Platform as soon as it is written, whatever this site shows.']);
      if (moderation.mode !== 'open' && !facts.listed) shown.push(['On this site', `${siteName} shows it once its owner or a moderator approves it.`]);
      // An empty thread may be the first on the site, which costs most: nothing here says the site has others.
      const first = context.threadCount === 0;
      cost = `About ${aboutDash(commentCredits({ text: action.text, thread: action.thread, label, reply: action.replyTo !== undefined }, first ? 'firstOnSite' : 'later'))}, paid once from your identity${first ? ', as the first comment of this thread' : ''}.`;
      let signed: SignedWrite | undefined;
      run = async () => {
        signed ??= await signer.signComment({ siteId: site.siteId, thread: action.thread, label, text: action.text, ...(action.replyTo ? { replyTo: action.replyTo } : {}) });
        await signed.send();
      };
      landed = async () => signed !== undefined && (await social.getComment(signed.id)).value !== undefined;
      keepKey = () => signed === undefined;
      writtenId = () => signed?.id;
      break;
    }
    case 'delete':
    case 'approve':
    case 'hide':
    case 'show': {
      const read = await social.getComment(action.comment);
      const comment = read.value;
      if (comment) facts.comment = { authorId: comment.authorId, siteId: comment.siteId, thread: comment.thread };
      if (comment) shown.push(['Comment', byLine(comment)]);
      if (action.kind === 'delete') {
        run = () => signer.deleteComment(action.comment);
        // Absent only in a read no older than the one that showed it: an older block may be from before it was written.
        landed = async () => {
          const now = await social.getComment(action.comment);
          if (now.value === undefined && now.meta.height < read.meta.height) throw new Error('read from an older block');
          return now.value === undefined;
        };
        break;
      }
      if (!comment || !facts.moderates) break;
      await moderate(
        comment,
        action.kind,
        action.kind === 'hide'
          ? `${siteName} stops showing this comment. It stays public on Dash Platform, and it can be shown here again.`
          : action.kind === 'approve'
            ? `${siteName} shows this comment to its visitors.`
            : `${siteName} shows this comment again.`,
      );
      break;
    }
    case 'mute':
    case 'unmute': {
      const authorNames = await names.listOwnedNames(action.author).catch(() => [] as DomainRecord[]);
      shown.push(['Author', authorNames.length > 0 ? authorNames.map((domain) => `${domain.label}.dash`).join(', ') : `identity ${action.author}`]);
      if (!facts.moderates) break;
      const author: Comment = { id: '', siteId: site.siteId, thread: '', authorId: action.author, name: { label: '', normalizedLabel: '' }, text: '', createdAt: 0 };
      await moderate(author, action.kind, action.kind === 'mute' ? `${siteName} stops showing every comment by this author, past and future, until they are unmuted. Their comments stay public on Dash Platform.` : `${siteName} shows this author's comments again.`);
      break;
    }
    case 'vote': {
      const found = await social.getPoll(site.siteId, action.slug);
      const poll = found.value;
      facts.now = found.meta.timeMs || facts.now;
      if (poll) {
        facts.poll = { options: poll.options, ...(poll.closesAt !== undefined ? { closesAt: poll.closesAt } : {}) };
        facts.voted = (await social.hasVoted(poll.id, key.identityId)).value;
        shown.push(['Question', poll.question], ['Your choice', poll.options[action.choice] ?? '']);
        run = () => signer.vote(poll, action.choice, label);
        landed = async () => (await social.voteOf(poll.id, key.identityId)).value?.choice === action.choice;
      }
      break;
    }
  }
  if (action.kind === 'comment' || action.kind === 'vote') shown.push(['As', label ? `${label}.dash` : 'an identity with no Dash name']);
  else shown.push(['As', label ? `${label}.dash` : key.identityId]);
  const balance = await names.identityBalance(key.identityId).catch(() => undefined);
  const moved = `${siteName} now shows another site record than the one this page read: its name changed hands. Reload the page.`;
  const why = shownSiteId !== undefined && shownSiteId !== site.siteId ? moved : (refusal(action, facts, siteName) ?? useless);
  return {
    title: text.title,
    verb: text.verb,
    facts: shown,
    cost: `${cost}${balance !== undefined ? ` Your identity has ${formatDash(balance)} of credit.` : ''}`,
    ...(why ? { refusal: why } : {}),
    identityId: key.identityId,
    keyId: key.keyId,
    run: async () => {
      try {
        if ((await r.siteOf(network, siteLabel, true)).siteId !== site.siteId) throw new Stopped(`${moved} Nothing was written.`);
        await run();
      } finally {
        if (!keepKey()) signer.forget();
      }
    },
    landed,
    resend: action.kind === 'comment',
    writtenId: () => writtenId(),
    cancel: () => signer.forget(),
  };
}
