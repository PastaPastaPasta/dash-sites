import type { CommentMode } from '@dash-sites/core/social';

/**
 * What a page decides before it signs anything: what a write is called, what it costs, and what is
 * refused before paying. No DOM and no SDK, so each rule is tested on its own.
 */

/** A write on the page's site, signed in the page with the visitor's key for that site. */
export type WriteAction =
  | { kind: 'comment'; thread: string; text: string; replyTo?: string }
  | { kind: 'delete'; comment: string }
  | { kind: 'vote'; slug: string; choice: number }
  | { kind: 'approve' | 'hide' | 'show'; comment: string; thread: string }
  | { kind: 'mute' | 'unmute'; author: string };

export interface ActionText {
  title: string;
  /** The confirm button. */
  verb: string;
  /** Roughly what it costs or refunds, from the testnet measurements in docs/SOCIAL.md §4. */
  cost: string;
}

export function actionText(action: WriteAction): ActionText {
  switch (action.kind) {
    case 'comment':
      return action.replyTo
        ? { title: 'Post a reply', verb: 'Post reply', cost: 'About 0.0007 DASH, paid once from your identity.' }
        : { title: 'Post a comment', verb: 'Post comment', cost: 'About 0.0007 DASH, paid once from your identity; up to 0.001 for the first comment of a thread.' };
    case 'delete':
      return { title: 'Delete your comment', verb: 'Delete it', cost: 'Refunds about 0.0003 DASH to your identity.' };
    case 'vote':
      return { title: 'Vote', verb: 'Cast my vote', cost: 'About 0.0005 DASH, paid once from your identity. A vote cannot be changed or taken back.' };
    case 'approve':
      return { title: 'Approve a comment', verb: 'Approve', cost: 'About 0.0004 DASH, paid by you.' };
    case 'hide':
      return { title: 'Hide a comment', verb: 'Hide it', cost: 'About 0.0004 DASH, paid by you; changing a decision you made costs less.' };
    case 'show':
      return { title: 'Show a comment again', verb: 'Show again', cost: 'About 0.0004 DASH, paid by you, or a small refund when it only takes back your own hide.' };
    case 'mute':
      return { title: 'Mute an author', verb: 'Mute author', cost: 'About 0.0004 DASH, paid by you.' };
    case 'unmute':
      return { title: 'Unmute an author', verb: 'Unmute', cost: 'A small refund when it takes back your own mute; about 0.0004 DASH to overrule a moderator\'s.' };
  }
}

/** What the page read about a write, with proofs, before asking to confirm. */
export interface Facts {
  identityId: string;
  /** The identity's DPNS names, as spelled. */
  names: string[];
  siteId: string;
  mode: CommentMode;
  /** The identity is the site's owner or one of its moderators. */
  moderates: boolean;
  /** The identity is the site's owner or listed in any role. */
  listed: boolean;
  comment?: { authorId: string; siteId: string; thread: string };
  poll?: { closesAt?: number; options: string[] };
  voted?: boolean;
  /** Platform's time, from the proof of the last read. */
  now: number;
}

const MODERATION = new Set(['approve', 'hide', 'show', 'mute', 'unmute']);

/** Why a write cannot go ahead, in plain words, before anything is paid for; nothing when it can. */
export function refusal(action: WriteAction, facts: Facts, siteName: string): string | undefined {
  if ((action.kind === 'comment' || action.kind === 'vote') && facts.names.length === 0) {
    return 'Your identity has no Dash name yet. Comments and votes are signed with one: register a name in your wallet first.';
  }
  if (action.kind === 'comment' && facts.mode === 'invited' && !facts.listed) return `${siteName} takes comments only from people its owner invited, and you are not one of them.`;
  if (MODERATION.has(action.kind) && !facts.moderates) return `Only the owner of ${siteName}, or a moderator it lists, can do this.`;
  if (action.kind === 'delete' || action.kind === 'approve' || action.kind === 'hide' || action.kind === 'show' || (action.kind === 'comment' && action.replyTo)) {
    if (!facts.comment) return action.kind === 'comment' ? 'The comment you are answering is not on Dash Platform any more.' : 'That comment is not on Dash Platform any more.';
    if (facts.comment.siteId !== facts.siteId) return `That comment is not on ${siteName}.`;
    if (action.kind === 'comment' && facts.comment.thread !== action.thread) return 'The comment you are answering is in another thread.';
    if (action.kind === 'delete' && facts.comment.authorId !== facts.identityId) return 'This comment was written by someone else, so only they can delete it.';
    if (action.kind === 'hide' && facts.comment.authorId === facts.identityId) return 'This is your own comment: delete it instead of hiding it.';
  }
  if (action.kind === 'mute' && action.author === facts.identityId) return 'You cannot mute yourself.';
  if (action.kind === 'vote') {
    if (!facts.poll) return 'This poll is not on Dash Platform. Its site may not have been published with it yet.';
    if (facts.poll.closesAt !== undefined && facts.now >= facts.poll.closesAt) return 'This poll has closed, so no more votes are taken.';
    if (action.choice >= facts.poll.options.length) return 'That option is not one this poll has.';
    if (facts.voted) return 'You have already voted in this poll. Each name votes once, and a vote cannot be changed.';
  }
  return undefined;
}
