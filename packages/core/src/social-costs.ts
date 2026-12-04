import { utf8 } from './bytes.js';

/**
 * What writes to `dash-sites-social` cost, estimated from the fields of the actual document. Each
 * estimate is what the testnet rehearsal measured for a document of known size (docs/SOCIAL.md §4),
 * plus what each further byte of the document's own fields adds: Drive's storage price and the
 * processing that grows with size, as its `documentCreateCost` gives it on the registered contract
 * (`packages/core/test/social-costs.test.ts` checks the rate against it). Platform also charges for
 * the reads its rules make, which only a measurement shows, so the base is measured, not computed.
 */

/** Credits each byte of a document's own fields adds, storage and processing. */
export const SOCIAL_CREDITS_PER_BYTE = 31_700n;

const DASH = 100_000_000_000;
const credits = (dash: number): bigint => BigInt(Math.round(dash * DASH));
const bytes = (value: string): number => utf8.encode(value).length;

/** The rehearsal's measurements, and the sizes of the fields of the documents they were measured on. */
export const SOCIAL_MEASURED = {
  /** A comment that is not the first of its thread; the first of a thread; the first on a site. */
  comment: { later: credits(0.000676), firstInThread: credits(0.000775), firstOnSite: credits(0.000939), fieldBytes: 21 + 19 + 2 * 17 },
  /** A reply names its comment, 32 bytes more, which Platform reads. */
  reply: credits(0.000035),
  poll: { credits: credits(0.00031), fieldBytes: 24 + 4 + 3 + 18 },
  vote: { first: credits(0.000563), later: credits(0.000458) },
  /** A decision on a comment or an author: the first one, a change of one's own, and what withdrawing refunds. */
  decision: { first: credits(0.000456), mute: credits(0.000403), change: credits(0.000041), refund: credits(0.000335) },
  settings: { first: credits(0.000449), change: credits(0.000035) },
  member: { add: credits(0.000499), refund: credits(0.000207) },
  /** Deleting a comment refunds about this. */
  commentRefund: credits(0.000302),
} as const;

const extra = (fieldBytes: number, measuredBytes: number): bigint => BigInt(Math.max(0, fieldBytes - measuredBytes)) * SOCIAL_CREDITS_PER_BYTE;

export interface CommentSize {
  text: string;
  thread: string;
  /** The author's DPNS label as spelled; its normalized form is stored too. */
  label: string;
  reply?: boolean;
}

/** About what a comment costs its author. `position`: whether the thread, or the whole site, has no comment yet. */
export function commentCredits(comment: CommentSize, position: 'later' | 'firstInThread' | 'firstOnSite' = 'later'): bigint {
  const measured = SOCIAL_MEASURED.comment;
  const size = bytes(comment.text) + bytes(comment.thread) + 2 * bytes(comment.label);
  return measured[position] + extra(size, measured.fieldBytes) + (comment.reply ? SOCIAL_MEASURED.reply : 0n);
}

export interface PollSize {
  question: string;
  options: readonly string[];
  slug: string;
  closesAt?: number;
}

/** About what opening a poll costs its site's owner. */
export function pollCredits(poll: PollSize): bigint {
  const size = bytes(poll.question) + poll.options.reduce((sum, option) => sum + bytes(option) + 1, 0) + bytes(poll.slug) + (poll.closesAt === undefined ? 0 : 9);
  return SOCIAL_MEASURED.poll.credits + extra(size, SOCIAL_MEASURED.poll.fieldBytes);
}

/** An amount as "0.00056 DASH": two significant digits, which is all an estimate has. */
export function aboutDash(amount: bigint): string {
  const dash = Number(amount < 0n ? -amount : amount) / DASH;
  return `${dash === 0 ? '0' : String(Number(dash.toPrecision(2)))} DASH`;
}
