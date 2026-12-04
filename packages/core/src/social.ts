import { BatchedTransition, BatchTransition, Document, DocumentCreateTransition, PrivateKey, StateTransition, type EvoSDK, type PutSettings } from '@dashevo/evo-sdk';
import { base58 } from '@scure/base';
import { DEPLOYMENTS, DPNS_CONTRACT_ID, SOCIAL_DEPLOYMENTS, type Network } from './config.js';
import { connectSdk, KeyRefused, signingKey, toMeta, type ConnectOptions, type Credentials, type ProvedDocuments, type SigningKey, type Where } from './evo.js';
import { formatVersion } from './formats.js';
import { DASH_TLD, isValidLabel, normalizeLabel } from './names.js';
import type { ProofMeta, Proved } from './platform.js';
import { COMMENT_MODES, DECISION_STATES, MEMBER_ROLES, SOCIAL_FORMATS, SOCIAL_LIMITS, type CommentMode, type DecisionState, type MemberRole, type SocialType } from './social-limits.js';

export { COMMENT_MODES, DECISION_STATES, MEMBER_ROLES, SOCIAL_FORMATS, SOCIAL_LIMITS, type CommentMode, type DecisionState, type MemberRole, type SocialType } from './social-limits.js';

const THREAD = /^[\x21-\x7e]+$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PAGE = 100;
/** Targets per proved query of decisions. */
const TARGETS = 25;
const READS_AT_ONCE = 4;
/** The proof of a read that asked for nothing: older than any real one. */
const NOTHING_READ: ProofMeta = { height: 0, timeMs: 0, coreChainLockedHeight: 0, protocolVersion: 0 };
const ZERO_ID = base58.encode(new Uint8Array(32));
/** Platform answers a `startAfter` naming a document deleted since with this. */
const START_GONE = /start(After)? document not found/i;

/** A stored document is in a format newer than this code reads. */
export class NewerSocialFormatError extends Error {
  constructor(
    readonly type: SocialType,
    readonly version: number,
  ) {
    super(`${type} format ${version} is newer than this version reads (up to ${SOCIAL_FORMATS[type]})`);
    this.name = 'NewerSocialFormatError';
  }
}

/** A write this client refuses before paying for it: Platform would refuse it too. */
export class SocialInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SocialInputError';
  }
}

export interface SocialConfig {
  network: Network;
  /** Id of the `dash-sites-social` contract. */
  contractId: string;
  /** Id of the `dash-sites` contract whose site records everything here belongs to. */
  sitesContractId: string;
}

/** The social contract of `network`, or the one given. Throws when the network has none. */
export function socialConfig(network: Network, contractId?: string): SocialConfig {
  const id = contractId || SOCIAL_DEPLOYMENTS[network]?.contractId;
  const sitesContractId = DEPLOYMENTS[network]?.contractId;
  if (!id || !sitesContractId) throw new Error(`dash-sites-social has no contract on ${network}; pass a contract id`);
  return { network, contractId: id, sitesContractId };
}

/** The placeholder `contract/dash-sites-social.v2.json` holds where the dash-sites contract id goes. */
export const SITES_CONTRACT_PLACEHOLDER = 'DASH_SITES_CONTRACT_ID';

/** The document schemas to register on a network: the template with that network's dash-sites contract id. */
export function fillSocialSchema(template: unknown, sitesContractId: string): Record<string, unknown> {
  if (base58.decode(sitesContractId).length !== 32) throw new Error('the dash-sites contract id is not a 32-byte id');
  const json = JSON.stringify(template);
  if (!json.includes(`"${SITES_CONTRACT_PLACEHOLDER}"`)) throw new Error('the template names no dash-sites contract');
  return JSON.parse(json.replaceAll(`"${SITES_CONTRACT_PLACEHOLDER}"`, JSON.stringify(sitesContractId))) as Record<string, unknown>;
}

/** A DPNS name as a comment or a vote carries it. */
export interface SocialName {
  /** As its owner spells it, e.g. `Alice`. Show `${label}.dash`. */
  label: string;
  normalizedLabel: string;
}

export interface Comment {
  id: string;
  siteId: string;
  thread: string;
  authorId: string;
  /** Platform took the comment only while `authorId` owned this name. */
  name: SocialName;
  text: string;
  replyTo?: string;
  createdAt: number;
}

/** A site's comment settings. A site without any is `open`. */
export interface Settings {
  id: string;
  siteId: string;
  ownerId: string;
  mode: CommentMode;
  revision: number;
  updatedAt: number;
}

/**
 * An identity a site's owner lists. A member record never changes: a new role is a new record, so its
 * `id` names one appointment.
 */
export interface Member {
  id: string;
  siteId: string;
  ownerId: string;
  identityId: string;
  /** Absent for a role this code does not know: the record gives no powers here, but it holds the identity's place on the list. */
  role?: MemberRole;
}

/** One writer's decision on a comment, or on every comment of an author, on one site. */
export interface Decision {
  id: string;
  siteId: string;
  /** Who wrote it: Platform took it only from the site's owner or a member whose role was moderator. */
  writerId: string;
  /** Absent for a state this code does not know: it counts as not made, but it holds the writer's place on the target. */
  state?: DecisionState;
  commentId?: string;
  authorId?: string;
  /** The writer's member record it was made under: a moderator's decision counts only while that record is their current one. */
  memberId?: string;
  revision: number;
  updatedAt: number;
}

export type DecisionTarget = { commentId: string } | { authorId: string };

export interface Poll {
  id: string;
  siteId: string;
  ownerId: string;
  slug: string;
  question: string;
  options: string[];
  /** Block time in ms from which Platform refuses votes; absent for a poll that never closes. */
  closesAt?: number;
  createdAt: number;
}

export interface Vote {
  id: string;
  pollId: string;
  voterId: string;
  choice: number;
  name: SocialName;
  createdAt: number;
}

export interface Tally {
  pollId: string;
  /** Votes for each option, by index. */
  counts: number[];
  total: number;
  /** Whether the block the tally was proved at is at or past `closesAt`: the counts are then final. */
  closed: boolean;
}

export interface Page<T> {
  items: T[];
  /** Pass as `startAfter` for the next page; absent on the last one. */
  next?: string;
  /** Documents of the page left out because they are in a format newer than this code reads. */
  newer: number;
}

export interface PageOptions {
  limit?: number;
  /** The `next` of the page before. */
  startAfter?: string;
}

/** A stored document: its system fields and its properties as the SDK decodes them. */
export interface StoredDocument {
  id: string;
  ownerId: string;
  createdAt: number;
  updatedAt?: number;
  revision?: number;
  properties: Record<string, unknown>;
}

const oldestOf = (metas: readonly ProofMeta[]): ProofMeta | undefined => metas.reduce<ProofMeta | undefined>((oldest, meta) => (!oldest || meta.height < oldest.height ? meta : oldest), undefined);
const newestOf = (reads: readonly { meta: ProofMeta; top?: number }[]): number => reads.reduce((newest, read) => Math.max(newest, read.top ?? read.meta.height), 0);

/** Runs `tasks`, at most `limit` at a time, and resolves with their results in order. */
async function bounded<T>(tasks: ReadonlyArray<() => Promise<T>>, limit: number): Promise<T[]> {
  const out: T[] = new Array<T>(tasks.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const index = next++;
      out[index] = await (tasks[index] as () => Promise<T>)();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return out;
}

function versionOf(type: SocialType, properties: Record<string, unknown>): number {
  const v = formatVersion(properties.v);
  return Number.isSafeInteger(v) ? v : 1;
}

function refuseNewer(type: SocialType, properties: Record<string, unknown>): void {
  const v = versionOf(type, properties);
  if (v > SOCIAL_FORMATS[type]) throw new NewerSocialFormatError(type, v);
}

function id(value: unknown): string {
  if (value instanceof Uint8Array) return base58.encode(value);
  if (typeof value === 'string') return value;
  if (value && typeof (value as { toBase58?: unknown }).toBase58 === 'function') return (value as { toBase58(): string }).toBase58();
  throw new Error('expected an identifier');
}

const optionalId = (value: unknown): string | undefined => (value === undefined || value === null ? undefined : id(value));
const text = (value: unknown): string => String(value);
const name = (properties: Record<string, unknown>): SocialName => ({ label: text(properties.label), normalizedLabel: text(properties.normalizedLabel) });
/** The name of stored value `n` in a list numbered from `from`, or nothing when this code does not know it. */
const named = <T extends string>(list: readonly T[], n: unknown, from: number): T | undefined => (Number.isInteger(n) ? list[(n as number) - from] : undefined);

export function decodeComment(document: StoredDocument): Comment {
  const { properties } = document;
  refuseNewer('comment', properties);
  const replyTo = optionalId(properties.replyTo);
  return {
    id: document.id,
    siteId: id(properties.site),
    thread: text(properties.thread),
    authorId: document.ownerId,
    name: name(properties),
    text: text(properties.text),
    ...(replyTo ? { replyTo } : {}),
    createdAt: document.createdAt,
  };
}

/** Settings in a newer version, or with a mode this code does not know, are refused as a whole: the site may mean something stricter. */
export function decodeSettings(document: StoredDocument): Settings {
  const { properties } = document;
  refuseNewer('settings', properties);
  const mode = named(COMMENT_MODES, Number(properties.mode), 0);
  if (!mode) throw new NewerSocialFormatError('settings', SOCIAL_FORMATS.settings + 1);
  return { id: document.id, siteId: id(properties.site), ownerId: document.ownerId, mode, revision: document.revision ?? 1, updatedAt: document.updatedAt ?? document.createdAt };
}

/**
 * Roles 1 and 2 mean moderator and commenter in every version, since Platform grants their powers
 * whatever `v` says. A member with a role this code does not know has no `role`: it gets no powers
 * here, and writers still see that the identity is listed.
 */
export function decodeMember(document: StoredDocument): Member {
  const { properties } = document;
  const role = named(MEMBER_ROLES, Number(properties.role), 1);
  return { id: document.id, siteId: id(properties.site), ownerId: document.ownerId, identityId: id(properties.identity), ...(role ? { role } : {}) };
}

/**
 * States 1 and 2 mean hide and show in every version. A decision with a state this code does not know
 * has no `state`: it counts as not made, and its writer still replaces it rather than writing a second.
 */
export function decodeDecision(document: StoredDocument): Decision {
  const { properties } = document;
  const state = named(DECISION_STATES, Number(properties.state), 1);
  const commentId = optionalId(properties.comment);
  const authorId = optionalId(properties.author);
  const memberId = optionalId(properties.member);
  return {
    id: document.id,
    siteId: id(properties.site),
    writerId: document.ownerId,
    ...(state ? { state } : {}),
    ...(commentId ? { commentId } : {}),
    ...(authorId ? { authorId } : {}),
    ...(memberId ? { memberId } : {}),
    revision: document.revision ?? 1,
    updatedAt: document.updatedAt ?? document.createdAt,
  };
}

export function decodePoll(document: StoredDocument): Poll {
  const { properties } = document;
  refuseNewer('poll', properties);
  const closesAt = properties.closesAt === undefined || properties.closesAt === null ? undefined : Number(properties.closesAt);
  return {
    id: document.id,
    siteId: id(properties.site),
    ownerId: document.ownerId,
    slug: text(properties.slug),
    question: text(properties.question),
    options: (properties.options as unknown[]).map(text),
    ...(closesAt === undefined ? {} : { closesAt }),
    createdAt: document.createdAt,
  };
}

export function decodeVote(document: StoredDocument): Vote {
  const { properties } = document;
  refuseNewer('vote', properties);
  return { id: document.id, pollId: id(properties.poll), voterId: document.ownerId, choice: Number(properties.choice), name: name(properties), createdAt: document.createdAt };
}

function checkId(value: string, what: string): Uint8Array {
  let bytes: Uint8Array;
  try {
    bytes = base58.decode(value);
  } catch {
    throw new SocialInputError(`${what} is not an identifier`);
  }
  if (bytes.length !== 32) throw new SocialInputError(`${what} is not an identifier`);
  return bytes;
}

function nameProperties(label: string): Record<string, unknown> {
  if (!isValidLabel(label)) throw new SocialInputError(`${label} is not a DPNS label`);
  return { normalizedParentDomainName: DASH_TLD, normalizedLabel: normalizeLabel(label), label };
}

/** Characters as Platform counts them for `maxLength`: Unicode code points. */
const length = (value: string): number => [...value].length;

function checkThread(thread: string): void {
  if (!THREAD.test(thread) || thread.length > SOCIAL_LIMITS.thread) throw new SocialInputError(`a thread is 1 to ${SOCIAL_LIMITS.thread} printable ASCII characters`);
}

export interface NewComment {
  siteId: string;
  thread: string;
  /** The author's DPNS label as registered, e.g. `Alice`. */
  label: string;
  text: string;
  replyTo?: string;
}

/** The properties of a comment document, after the checks Platform would refuse it for without a read. */
export function commentProperties(comment: NewComment): Record<string, unknown> {
  checkThread(comment.thread);
  if (length(comment.text) < 1 || length(comment.text) > SOCIAL_LIMITS.text) throw new SocialInputError(`a comment is 1 to ${SOCIAL_LIMITS.text} characters`);
  if (new TextEncoder().encode(comment.text).length > SOCIAL_LIMITS.textBytes) throw new SocialInputError(`a comment is at most ${SOCIAL_LIMITS.textBytes} bytes of UTF-8`);
  return {
    site: checkId(comment.siteId, 'the site'),
    thread: comment.thread,
    ...nameProperties(comment.label),
    text: comment.text,
    ...(comment.replyTo ? { replyTo: checkId(comment.replyTo, 'the comment replied to') } : {}),
    v: SOCIAL_FORMATS.comment,
  };
}

export function settingsProperties(siteId: string, mode: CommentMode): Record<string, unknown> {
  const index = COMMENT_MODES.indexOf(mode);
  if (index < 0) throw new SocialInputError(`${String(mode)} is not a comment mode`);
  return { site: checkId(siteId, 'the site'), mode: index, v: SOCIAL_FORMATS.settings };
}

export function memberProperties(siteId: string, identityId: string, role: MemberRole): Record<string, unknown> {
  const index = MEMBER_ROLES.indexOf(role);
  if (index < 0) throw new SocialInputError(`${String(role)} is not a role`);
  return { site: checkId(siteId, 'the site'), identity: checkId(identityId, 'the member'), role: index + 1, v: SOCIAL_FORMATS.member };
}

/** `memberId`: the writer's own moderator record on the site; the site's owner gives none. */
export function decisionProperties(siteId: string, target: DecisionTarget, state: DecisionState, memberId?: string): Record<string, unknown> {
  const index = DECISION_STATES.indexOf(state);
  if (index < 0) throw new SocialInputError(`${String(state)} is not a decision`);
  if ('commentId' in target && 'authorId' in target) throw new SocialInputError('a decision is on one comment or on one author, not both');
  const which = 'commentId' in target ? { comment: checkId(target.commentId, 'the comment') } : { author: checkId(target.authorId, 'the author') };
  return { site: checkId(siteId, 'the site'), ...which, state: index + 1, v: SOCIAL_FORMATS.decision, ...(memberId ? { member: checkId(memberId, 'the member record') } : {}) };
}

export interface NewPoll {
  siteId: string;
  slug: string;
  question: string;
  options: string[];
  closesAt?: number;
}

export function pollProperties(poll: NewPoll): Record<string, unknown> {
  if (!SLUG.test(poll.slug)) throw new SocialInputError(`a slug is 1 to ${SOCIAL_LIMITS.slug} of a-z, 0-9 and -, starting with a letter or digit`);
  if (length(poll.question) < 1 || length(poll.question) > SOCIAL_LIMITS.question) throw new SocialInputError(`a question is 1 to ${SOCIAL_LIMITS.question} characters`);
  const { options } = poll;
  if (options.length < SOCIAL_LIMITS.minOptions || options.length > SOCIAL_LIMITS.maxOptions) throw new SocialInputError(`a poll has ${SOCIAL_LIMITS.minOptions} to ${SOCIAL_LIMITS.maxOptions} options`);
  if (options.some((option) => length(option) < 1 || length(option) > SOCIAL_LIMITS.option)) throw new SocialInputError(`an option is 1 to ${SOCIAL_LIMITS.option} characters`);
  if (new Set(options).size !== options.length) throw new SocialInputError('two options are the same');
  if (poll.closesAt !== undefined && (!Number.isSafeInteger(poll.closesAt) || poll.closesAt < 0)) throw new SocialInputError('closesAt is a time in milliseconds');
  return {
    site: checkId(poll.siteId, 'the site'),
    slug: poll.slug,
    question: poll.question,
    options: [...options],
    ...(poll.closesAt === undefined ? {} : { closesAt: poll.closesAt }),
    v: SOCIAL_FORMATS.poll,
  };
}

export function voteProperties(poll: Pick<Poll, 'id' | 'options'>, choice: number, label: string): Record<string, unknown> {
  if (!Number.isInteger(choice) || choice < 0 || choice >= poll.options.length) throw new SocialInputError(`the poll has no option ${choice}`);
  return { poll: checkId(poll.id, 'the poll'), choice, ...nameProperties(label), v: SOCIAL_FORMATS.vote };
}

/**
 * A proved count per option, as the count query grouped by `choice` returns it, as counts by index.
 * Each key is the hex of the index key: `choice` is stored in one byte, so `"00"` to `"07"`.
 */
export function tallyFrom(poll: Pick<Poll, 'id' | 'options' | 'closesAt'>, counts: Map<string, bigint>, provedAtMs: number): Tally {
  const out = poll.options.map(() => 0);
  for (const [key, count] of counts) {
    const index = /^[0-9a-f]{2}$/i.test(key) ? Number.parseInt(key, 16) : Number.NaN;
    if (!(index < out.length)) throw new Error(`the tally holds option key ${key}, which the poll does not have`);
    out[index] = Number(count);
  }
  return { pollId: poll.id, counts: out, total: out.reduce((sum, count) => sum + count, 0), closed: poll.closesAt !== undefined && provedAtMs >= poll.closesAt };
}

/** Who may do what on one site, from its owner, its settings and its members as Platform holds them now. */
export interface SiteModeration {
  siteId: string;
  /** The identity that wrote the site record. */
  ownerId: string;
  mode: CommentMode;
  moderators: ReadonlySet<string>;
  commenters: ReadonlySet<string>;
  /** Each moderator's current member record: a decision of theirs counts only if it names that record. */
  appointments: ReadonlyMap<string, string>;
}

export function moderationOf(site: { id: string; ownerId: string }, settings: Settings | undefined, members: readonly Member[]): SiteModeration {
  const own = (entry: { siteId: string; ownerId: string }): boolean => entry.siteId === site.id && entry.ownerId === site.ownerId;
  const listed = members.filter(own);
  const moderators = listed.filter((member) => member.role === 'moderator');
  return {
    siteId: site.id,
    ownerId: site.ownerId,
    mode: settings && own(settings) ? settings.mode : 'open',
    moderators: new Set(moderators.map((member) => member.identityId)),
    commenters: new Set(listed.filter((member) => member.role === 'commenter').map((member) => member.identityId)),
    appointments: new Map(moderators.map((member) => [member.identityId, member.id])),
  };
}

/** The owner and the current moderators: whose decisions count. */
export const canModerate = (site: SiteModeration, identityId: string | undefined): boolean => identityId !== undefined && (identityId === site.ownerId || site.moderators.has(identityId));

/** Whose comments show under every mode without an approval: the owner and everyone listed. */
export const isListed = (site: SiteModeration, identityId: string | undefined): boolean => canModerate(site, identityId) || (identityId !== undefined && site.commenters.has(identityId));

/** Whether Platform takes a comment from `identityId` on this site now. */
export const canComment = (site: SiteModeration, identityId: string | undefined): boolean => site.mode !== 'invited' || isListed(site, identityId);

/**
 * The decisions that count on this site: its owner's, and those of its current moderators that name
 * their current member record. A moderator who was removed, or made a commenter, and appointed again
 * has a new record, so what they decided before does not come back until they decide it again.
 */
export const countedDecisions = (site: SiteModeration, decisions: readonly Decision[]): Decision[] =>
  decisions.filter(
    (decision) =>
      decision.state !== undefined &&
      decision.siteId === site.siteId &&
      (decision.writerId === site.ownerId || (decision.memberId !== undefined && site.appointments.get(decision.writerId) === decision.memberId)),
  );

export type CommentStatus = 'shown' | 'waiting' | 'hidden';

export interface Judged {
  comment: Comment;
  status: CommentStatus;
  /** The decision that hides or approves it, when one does. */
  by?: Decision;
}

/**
 * What one comment's status is on its site. The owner's decision on the comment, then the owner's
 * decision on its author, then the moderators': any moderator's hide wins over another's approval.
 * Under `approve` and `invited` a comment shows once approved, or at once when its author is listed.
 */
export function judge(site: SiteModeration, comment: Comment, decisions: readonly Decision[]): Judged {
  const counted = countedDecisions(site, decisions);
  const onComment = counted.filter((decision) => decision.commentId === comment.id);
  const onAuthor = counted.filter((decision) => decision.authorId === comment.authorId);
  const owner = (list: Decision[]): Decision | undefined => list.find((decision) => decision.writerId === site.ownerId);
  const ownerOnComment = owner(onComment);
  if (ownerOnComment) return { comment, status: ownerOnComment.state === 'hide' ? 'hidden' : 'shown', by: ownerOnComment };
  const ownerOnAuthor = owner(onAuthor);
  if (ownerOnAuthor?.state === 'hide') return { comment, status: 'hidden', by: ownerOnAuthor };
  const hide = onComment.find((decision) => decision.state === 'hide') ?? (ownerOnAuthor ? undefined : onAuthor.find((decision) => decision.state === 'hide'));
  if (hide) return { comment, status: 'hidden', by: hide };
  const approval = onComment.find((decision) => decision.state === 'show');
  if (site.mode === 'open' || isListed(site, comment.authorId)) return approval ? { comment, status: 'shown', by: approval } : { comment, status: 'shown' };
  return approval ? { comment, status: 'shown', by: approval } : { comment, status: 'waiting' };
}

/** Whether `viewerId` sees a comment of this status: everyone sees what is shown; its author and the site's moderators also see the rest. */
export const seenBy = (site: SiteModeration, judged: Judged, viewerId: string | undefined): boolean => judged.status === 'shown' || viewerId === judged.comment.authorId || canModerate(site, viewerId);

/** The comments `viewerId` sees, in the order given, each with its status. */
export function commentsFor(site: SiteModeration, comments: readonly Comment[], decisions: readonly Decision[], viewerId?: string): Judged[] {
  return comments.filter((comment) => comment.siteId === site.siteId).map((comment) => judge(site, comment, decisions)).filter((judged) => seenBy(site, judged, viewerId));
}

export type ModerationAction = 'approve' | 'hide' | 'show' | 'mute' | 'unmute';

/** What a moderation action writes: the writer's one decision on a target, or, without `state`, taking back their own. */
export interface ModerationWrite {
  target: DecisionTarget;
  state?: DecisionState;
}

export interface ModerationEffect {
  write: ModerationWrite;
  /** The action changes what the site shows: it is worth offering and paying for. */
  useful: boolean;
  /** Whose decision keeps it from changing anything, when it does not: the owner's, or another moderator's hide or mute. */
  outranked?: 'owner' | 'moderator';
}

const own = (decisions: readonly Decision[], writerId: string, target: DecisionTarget): Decision | undefined =>
  decisions.find((decision) => decision.writerId === writerId && ('commentId' in target ? decision.commentId === target.commentId : decision.authorId === target.authorId));

/** The decisions as they would be once `writerId` wrote `write`, counted as a decision of their current term. */
function written(site: SiteModeration, decisions: readonly Decision[], writerId: string, write: ModerationWrite): Decision[] {
  const mine = own(decisions, writerId, write.target);
  const rest = decisions.filter((decision) => decision !== mine);
  if (write.state === undefined) return rest;
  const memberId = writerId === site.ownerId ? undefined : site.appointments.get(writerId);
  return [...rest, { id: mine?.id ?? '', siteId: site.siteId, writerId, state: write.state, ...write.target, ...(memberId ? { memberId } : {}), revision: 1, updatedAt: 0 }];
}

/** How a comment of `authorId` that nobody decided on would stand: muted or not. */
const authorStatus = (site: SiteModeration, authorId: string, decisions: readonly Decision[]): Judged =>
  judge(site, { id: '', siteId: site.siteId, thread: '', authorId, name: { label: '', normalizedLabel: '' }, text: '', createdAt: 0 }, decisions);

/**
 * What `action` by `writerId` on `comment` (or its author) writes, and whether it changes what the
 * site shows, judged with the same rules that draw the thread. "Show" and "unmute" take back the
 * writer's own hide or mute when that is enough, and write a decision otherwise.
 */
export function moderationEffect(site: SiteModeration, comment: Comment, decisions: readonly Decision[], writerId: string, action: ModerationAction): ModerationEffect {
  const onComment: DecisionTarget = { commentId: comment.id };
  const onAuthor: DecisionTarget = { authorId: comment.authorId };
  const author = action === 'mute' || action === 'unmute';
  const status = (list: readonly Decision[]): Judged => (author ? authorStatus(site, comment.authorId, list) : judge(site, comment, list));
  const before = status(decisions);
  const mine = own(decisions, writerId, author ? onAuthor : onComment);
  const withdraw = (action === 'show' && mine?.state === 'hide') || (action === 'unmute' && mine) ? { target: author ? onAuthor : onComment } : undefined;
  const state: DecisionState = action === 'hide' || action === 'mute' ? 'hide' : 'show';
  const enough = (judged: Judged): boolean => (author ? judged.status !== 'hidden' : judged.status === 'shown');
  const write: ModerationWrite = withdraw && enough(status(written(site, decisions, writerId, withdraw))) ? withdraw : { target: author ? onAuthor : onComment, state };
  const after = status(written(site, decisions, writerId, write));
  const wanted = (judged: Judged): boolean => (action === 'approve' ? judged.status === 'shown' : state === 'hide' ? judged.status === 'hidden' : judged.status !== 'hidden');
  const starts = action === 'approve' ? before.status === 'waiting' : !wanted(before);
  if (starts && wanted(after)) return { write, useful: true };
  const blocker = wanted(after) ? undefined : action === 'mute' ? countedDecisions(site, decisions).find((decision) => decision.writerId === site.ownerId && decision.authorId === comment.authorId) : after.by;
  return { write, useful: false, ...(starts && blocker && blocker.writerId !== writerId ? { outranked: blocker.writerId === site.ownerId ? ('owner' as const) : ('moderator' as const) } : {}) };
}

/** The moderation actions `viewerId` can take on `comment` that would change what the site shows. */
export function usefulActions(site: SiteModeration, comment: Comment, decisions: readonly Decision[], viewerId: string | undefined): ModerationAction[] {
  if (!canModerate(site, viewerId) || viewerId === comment.authorId) return [];
  return (['approve', 'show', 'hide', 'unmute', 'mute'] as const).filter((action) => moderationEffect(site, comment, decisions, viewerId as string, action).useful);
}

function parseCursor(value: string): { createdAt: number; id: string } {
  const match = /^(\d{1,16})\.([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(value);
  if (!match) throw new SocialInputError('not a page cursor');
  checkId(match[2] as string, 'the page cursor');
  return { createdAt: Number(match[1]), id: match[2] as string };
}

/** Byte order of two ids, which is the order Platform keeps documents of the same time in. */
function compareIds(a: string, b: string): number {
  const x = base58.decode(a);
  const y = base58.decode(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return (x[i] as number) - (y[i] as number);
  return x.length - y.length;
}

function stored(entryId: string, document: Document): StoredDocument {
  const updatedAt = document.updatedAt === undefined || document.updatedAt === null ? undefined : Number(document.updatedAt);
  return {
    id: entryId,
    ownerId: document.ownerId.toBase58(),
    createdAt: Number(document.createdAt ?? 0),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    revision: Number(document.revision ?? 1),
    properties: document.toObject() as Record<string, unknown>,
  };
}

const limitOf = (options: PageOptions = {}): number => (Number.isInteger(options.limit) ? Math.max(1, Math.min(PAGE, options.limit as number)) : PAGE);

interface Fetched<T> {
  items: T[];
  /** Documents left out for a newer format. */
  newer: number;
  /** How many documents the query returned, the left-out ones included. */
  returned: number;
  last?: StoredDocument;
  meta: ProofMeta;
}

/** Proved reads of the social contract. Free of DOM APIs: runs in a page, a worker and Node. */
export class SocialReader {
  constructor(
    protected readonly sdk: EvoSDK,
    readonly config: SocialConfig,
  ) {}

  static async connect(config: SocialConfig, options?: ConnectOptions): Promise<SocialReader> {
    return new SocialReader(await connectSdk({ network: config.network, contractId: config.sitesContractId }, options), config);
  }

  /**
   * One proved query. A document in a newer format is refused as a whole, except where `skipNewer`:
   * for documents many identities write, it is left out and counted instead.
   */
  private async fetch<T>(
    type: SocialType,
    where: Where[],
    orderBy: Array<[string, 'asc' | 'desc']>,
    decode: (document: StoredDocument) => T,
    limit: number,
    startAfter?: string,
    skipNewer = false,
    keep: (document: StoredDocument) => boolean = () => true,
  ): Promise<Fetched<T>> {
    const query = { dataContractId: this.config.contractId, documentTypeName: type, where, orderBy, limit, ...(startAfter ? { startAfter } : {}) };
    const result = (await this.sdk.documents.queryWithProof(query as never)) as unknown as ProvedDocuments;
    const out: Fetched<T> = { items: [], newer: 0, returned: 0, meta: toMeta(result.metadata) };
    for (const [entryId, document] of result.data) {
      if (!document) continue;
      const entry = stored(entryId, document);
      out.returned++;
      out.last = entry;
      if (!keep(entry)) continue;
      try {
        out.items.push(decode(entry));
      } catch (error) {
        if (skipNewer && error instanceof NewerSocialFormatError) out.newer++;
        else throw error;
      }
    }
    return out;
  }

  /** Every document of a query, read a page at a time, each page starting after the last value of `field` read. */
  private async every<T>(type: SocialType, where: Where[], field: string, decode: (document: StoredDocument) => T, valueOf: (document: StoredDocument) => string): Promise<Proved<T[]>> {
    const out: T[] = [];
    const pages: Array<{ meta: ProofMeta }> = [];
    let after = ZERO_ID;
    for (;;) {
      const page = await this.fetch(type, [...where, [field, '>', after]], [[field, 'asc']], decode, PAGE);
      out.push(...page.items);
      pages.push(page);
      if (page.returned < PAGE || !page.last) break;
      after = valueOf(page.last);
    }
    return { value: out, meta: oldestOf(pages.map((page) => page.meta)) as ProofMeta, top: newestOf(pages) };
  }

  /**
   * A page of comments in time order. The cursor is the last comment's time and id: if that comment
   * was deleted before the next page is read, the next page starts from its time instead.
   */
  private async comments(where: Where[], order: 'asc' | 'desc', options: PageOptions): Promise<Proved<Page<Comment>>> {
    const limit = limitOf(options);
    const orderBy: Array<[string, 'asc' | 'desc']> = [['$createdAt', order]];
    const from = options.startAfter ? parseCursor(options.startAfter) : undefined;
    let page: Fetched<Comment>;
    try {
      page = await this.fetch('comment', where, orderBy, decodeComment, limit, from?.id, true);
    } catch (error) {
      if (!from || !START_GONE.test(String((error as Error)?.message ?? error))) throw error;
      // Comments of one block share a time and come in id order (reversed for desc), so those of the
      // cursor's time up to its id were on earlier pages. Read past them, a page at a time.
      const bound: Where[] = [...where, ['$createdAt', order === 'asc' ? '>=' : '<=', from.createdAt]];
      const direction = order === 'asc' ? 1 : -1;
      const past = (document: StoredDocument): boolean => document.createdAt !== from.createdAt || direction * compareIds(document.id, from.id) > 0;
      page = await this.fetch('comment', bound, orderBy, decodeComment, limit, undefined, true, past);
      while (page.returned === limit && page.last && !past(page.last)) {
        page = await this.fetch('comment', bound, orderBy, decodeComment, limit, page.last.id, true, past);
      }
    }
    const next = page.returned === limit && page.last ? `${page.last.createdAt}.${page.last.id}` : undefined;
    return { value: { items: page.items, newer: page.newer, ...(next ? { next } : {}) }, meta: page.meta };
  }

  private async count(type: SocialType, where: Where[], groupBy?: string[]): Promise<Proved<Map<string, bigint>>> {
    const query = { dataContractId: this.config.contractId, documentTypeName: type, where, ...(groupBy ? { groupBy } : {}) };
    const result = await this.sdk.documents.countWithProof(query as never);
    return { value: result.data as Map<string, bigint>, meta: toMeta(result.metadata as ProvedDocuments['metadata']) };
  }

  /** A thread's comments, oldest first (`asc`) or newest first, a page at a time. */
  listComments(siteId: string, thread: string, options: PageOptions & { order?: 'asc' | 'desc' } = {}): Promise<Proved<Page<Comment>>> {
    const where: Where[] = [
      ['site', '==', siteId],
      ['thread', '==', thread],
    ];
    return this.comments(where, options.order ?? 'asc', options);
  }

  /** One comment by its id, if it exists and is in a format this code reads. */
  async getComment(commentId: string): Promise<Proved<Comment | undefined>> {
    const { items, meta } = await this.fetch('comment', [['$id', '==', commentId]], [], decodeComment, 1, undefined, true);
    return { value: items[0], meta };
  }

  /** How many comments a thread holds, waiting and hidden ones included, from the thread index's count. */
  async countComments(siteId: string, thread: string): Promise<Proved<number>> {
    const where: Where[] = [
      ['site', '==', siteId],
      ['thread', '==', thread],
      ['$createdAt', '>=', 0],
    ];
    const { value, meta } = await this.count('comment', where);
    let total = 0n;
    for (const count of value.values()) total += count;
    return { value: Number(total), meta };
  }

  /** The newest comments on a site across its threads, for its moderators. */
  recentComments(siteId: string, options: PageOptions = {}): Promise<Proved<Page<Comment>>> {
    return this.comments([['site', '==', siteId]], 'desc', options);
  }

  /** An identity's comments on every site, newest first. */
  commentsBy(authorId: string, options: PageOptions = {}): Promise<Proved<Page<Comment>>> {
    return this.comments([['$ownerId', '==', authorId]], 'desc', options);
  }

  /** A site's comment settings, if its owner wrote any. Platform takes them from no one else. */
  async getSettings(siteId: string): Promise<Proved<Settings | undefined>> {
    const { items, meta } = await this.fetch('settings', [['site', '==', siteId]], [], decodeSettings, 1);
    return { value: items[0], meta };
  }

  /** Every identity a site's owner lists, in a role this code knows. */
  listMembers(siteId: string): Promise<Proved<Member[]>> {
    return this.every('member', [['site', '==', siteId]], 'identity', decodeMember, (document) => id(document.properties.identity));
  }

  /** The member record of `identityId` on a site, if its owner lists them in a role this code knows. */
  async memberOf(siteId: string, identityId: string): Promise<Proved<Member | undefined>> {
    const where: Where[] = [
      ['site', '==', siteId],
      ['identity', '==', identityId],
    ];
    const { items, meta } = await this.fetch('member', where, [], decodeMember, 1);
    return { value: items[0], meta };
  }

  /** A site's settings and members as one moderation context, proved at the oldest of the reads. */
  async moderation(site: { id: string; ownerId: string }): Promise<Proved<SiteModeration>> {
    const [settings, members] = await Promise.all([this.getSettings(site.id), this.listMembers(site.id)]);
    return { value: moderationOf(site, settings.value, members.value), meta: oldestOf([settings.meta, members.meta]) as ProofMeta, top: newestOf([settings, members]) };
  }

  /**
   * Every decision on `comments` and on `authors`, whoever wrote it, through the indexes keyed by target:
   * one proved query per 25 targets of each kind, at most four at a time. The writers are few (the
   * owner and those who are or were moderators), and `countedDecisions` keeps the ones that count.
   */
  async decisions(siteId: string, targets: { comments?: readonly string[]; authors?: readonly string[] }): Promise<Proved<Decision[]>> {
    const reads: Array<() => Promise<Proved<Decision[]>>> = [];
    for (const [field, ids] of [
      ['comment', targets.comments ?? []],
      ['author', targets.authors ?? []],
    ] as const) {
      const unique = [...new Set(ids)];
      for (let i = 0; i < unique.length; i += TARGETS) reads.push(() => this.decisionsOn(siteId, field, unique.slice(i, i + TARGETS)));
    }
    const all = await bounded(reads, READS_AT_ONCE);
    return { value: all.flatMap((read) => read.value), meta: oldestOf(all.map((read) => read.meta)) ?? NOTHING_READ, top: newestOf(all) };
  }

  private async decisionsOn(siteId: string, field: 'comment' | 'author', ids: string[]): Promise<Proved<Decision[]>> {
    const out: Decision[] = [];
    const pages: Array<{ meta: ProofMeta }> = [];
    let after: string | undefined;
    for (;;) {
      const page = await this.fetch('decision', [['site', '==', siteId], [field, 'in', ids]], [[field, 'asc']], decodeDecision, PAGE, after);
      out.push(...page.items);
      pages.push(page);
      if (page.returned < PAGE || !page.last) break;
      after = page.last.id;
    }
    return { value: out, meta: oldestOf(pages.map((page) => page.meta)) as ProofMeta, top: newestOf(pages) };
  }

  /** The decision `writerId` made on one comment or author, if any. */
  async decisionOf(siteId: string, writerId: string, target: DecisionTarget): Promise<Proved<Decision | undefined>> {
    const which: Where = 'commentId' in target ? ['comment', '==', target.commentId] : ['author', '==', target.authorId];
    const { items, meta } = await this.fetch('decision', [['site', '==', siteId], which, ['$ownerId', '==', writerId]], [], decodeDecision, 1);
    return { value: items[0], meta };
  }

  /** The poll a site's owner opened under `slug`, if any. */
  async getPoll(siteId: string, slug: string): Promise<Proved<Poll | undefined>> {
    const where: Where[] = [
      ['site', '==', siteId],
      ['slug', '==', slug],
    ];
    const { items, meta } = await this.fetch('poll', where, [], decodePoll, 1);
    return { value: items[0], meta };
  }

  /** The polls of a site, by slug. Polls are never deleted, so a page starts after the last poll's id. */
  async listPolls(siteId: string, options: PageOptions = {}): Promise<Proved<Page<Poll>>> {
    const limit = limitOf(options);
    const { items, returned, last, meta } = await this.fetch('poll', [['site', '==', siteId]], [['slug', 'asc']], decodePoll, limit, options.startAfter);
    return { value: { items, newer: 0, ...(returned === limit && last ? { next: last.id } : {}) }, meta };
  }

  /**
   * Votes per option, one proved count query per vote version this code knows, over the tally index
   * grouped by choice: a vote in a newer version is not counted. Platform refuses a vote at or after
   * `closesAt`, so every counted vote was cast while the poll was open.
   */
  async tally(poll: Poll): Promise<Proved<Tally>> {
    const reads = await Promise.all(
      Array.from({ length: SOCIAL_FORMATS.vote }, (_, index) =>
        this.count(
          'vote',
          [
            ['poll', '==', poll.id],
            ['v', '==', index + 1],
            ['choice', 'in', poll.options.map((_, choice) => choice)],
          ],
          ['choice'],
        ),
      ),
    );
    const counts = new Map<string, bigint>();
    for (const read of reads) for (const [key, count] of read.value) counts.set(key, (counts.get(key) ?? 0n) + count);
    const meta = oldestOf(reads.map((read) => read.meta)) as ProofMeta;
    return { value: tallyFrom(poll, counts, meta.timeMs), meta, top: newestOf(reads) };
  }

  /** The vote `voterId` cast in `pollId`, if any and in a format this code reads: there is at most one. */
  async voteOf(pollId: string, voterId: string): Promise<Proved<Vote | undefined>> {
    const { items, meta } = await this.fetch('vote', this.voter(pollId, voterId), [], decodeVote, 1, undefined, true);
    return { value: items[0], meta };
  }

  /** Whether `voterId` voted in `pollId`, in any format. */
  async hasVoted(pollId: string, voterId: string): Promise<Proved<boolean>> {
    const { returned, meta } = await this.fetch('vote', this.voter(pollId, voterId), [], decodeVote, 1, undefined, true);
    return { value: returned > 0, meta };
  }

  private voter(pollId: string, voterId: string): Where[] {
    return [
      ['poll', '==', pollId],
      ['$ownerId', '==', voterId],
    ];
  }
}

/** A write signed once, with the id it will have: sending it again lands it at most once. */
export interface SignedWrite {
  /** The id the document has once it lands. */
  readonly id: string;
  /** Sends the signed write and waits for Platform's answer. Each later call sends the same bytes. */
  send(): Promise<void>;
}

/** A node answered with a nonce an earlier write of this identity already used. */
const NONCE_TAKEN = /nonce already present/;
/** An answer that does not say what became of the write: the SDK's wrapping of an attempt it could not confirm. */
const UNSURE = /unconfirm|not confirmed|time ?out|timed out|deadline|may have/i;

/** The one node a write was sent to refused it for its nonce before taking it: those bytes can never land. */
const refusedForNonce = (error: unknown): boolean => {
  const message = String((error as Error)?.message ?? error);
  return NONCE_TAKEN.test(message) && !UNSURE.test(message);
};

export interface WriterOptions {
  /** Called right before anything is signed or sent; throws to stop the write, e.g. once the visitor signed out in another tab. */
  guard?: () => void;
}

/** Writes to the social contract as one identity, with a key that may be bound to the contract. */
export class SocialWriter extends SocialReader {
  private constructor(
    sdk: EvoSDK,
    config: SocialConfig,
    readonly identityId: string,
    private readonly key: SigningKey,
    private readonly privateKey: PrivateKey,
    private readonly settings?: PutSettings,
    private readonly options: WriterOptions = {},
  ) {
    super(sdk, config);
  }

  static async connectAs(config: SocialConfig, credentials: Credentials, options?: ConnectOptions): Promise<SocialWriter> {
    return SocialWriter.on(await connectSdk({ network: config.network, contractId: config.sitesContractId }, options), config, credentials);
  }

  /**
   * As `connectAs`, over a connection that is already open. `settings` go with every write.
   */
  static async on(sdk: EvoSDK, config: SocialConfig, credentials: Credentials, settings?: PutSettings, options?: WriterOptions): Promise<SocialWriter> {
    const key = await signingKey(sdk, { network: config.network, contractId: config.contractId }, credentials, ['HIGH', 'CRITICAL'], 'comment or vote');
    const privateKey = credentials.privateKey ? PrivateKey.fromBytes(credentials.privateKey, config.network) : PrivateKey.fromWIF(credentials.privateKeyWif ?? '');
    return new SocialWriter(sdk, config, credentials.identityId, key, privateKey, settings, options);
  }

  /** Drops the signing key held in the SDK's memory. */
  forget(): void {
    for (const held of [this.key.signer, this.privateKey]) {
      try {
        held.free();
      } catch {
        // already freed
      }
    }
  }

  /**
   * One identity writes here from several places at once (the builder, its own site's page, other
   * sites), so each write asks Platform for the identity's nonce rather than trusting a count this
   * connection kept, which another page may have used meanwhile.
   */
  private put(): { settings: PutSettings } {
    return { settings: { identityNonceStaleTimeS: 0, ...this.settings } };
  }

  private async create(type: SocialType, properties: Record<string, unknown>): Promise<string> {
    this.options.guard?.();
    const base = new Document({ properties: {}, documentTypeName: type, dataContractId: this.config.contractId, ownerId: this.identityId } as never);
    const document = Document.fromObject({ ...(base.toObject() as object), ...properties } as never, this.sdk.wasm.version() as never);
    const created = await this.sdk.documents.create({ document, ...this.key, ...this.put() });
    return created.id.toBase58();
  }

  /** Replaces one of this identity's documents, at the revision after `revision`. */
  private async replace(type: SocialType, documentId: string, revision: number, properties: Record<string, unknown>): Promise<string> {
    const base = new Document({ properties: {}, documentTypeName: type, dataContractId: this.config.contractId, ownerId: this.identityId } as never);
    const object = { ...(base.toObject() as object), ...properties, $id: documentId, $revision: BigInt(revision + 1) };
    this.options.guard?.();
    await this.sdk.documents.replace({ document: Document.fromObject(object as never, this.sdk.wasm.version() as never), ...this.key, ...this.put() });
    return documentId;
  }

  private async remove(type: SocialType, documentId: string): Promise<void> {
    const document = { id: documentId, ownerId: this.identityId, dataContractId: this.config.contractId, documentTypeName: type };
    this.options.guard?.();
    await this.sdk.documents.delete({ document, ...this.key, ...this.put() });
  }

  /** The label of a name this identity owns now, as DPNS spells it. Callers check `label` first, with `nameProperties`. */
  private async ownName(label: string): Promise<string> {
    const where: Where[] = [
      ['normalizedParentDomainName', '==', DASH_TLD],
      ['normalizedLabel', '==', normalizeLabel(label)],
    ];
    const domains = await this.sdk.documents.query({ dataContractId: DPNS_CONTRACT_ID, documentTypeName: 'domain', where, limit: 1 } as never);
    const domain = [...domains.values()].find((document): document is Document => document !== undefined);
    if (!domain || domain.ownerId.toBase58() !== this.identityId) throw new KeyRefused(`${normalizeLabel(label)}.dash is not this identity's name`);
    return text((domain.toObject() as Record<string, unknown>).label);
  }

  /**
   * A comment under one of this identity's names, signed now and sent by `send`. Its id is fixed, so
   * an answer that never came is settled by sending the same bytes again, or by `getComment(id)`.
   * Bytes are signed again, at the next nonce and so with another id, only when the one node they
   * were first sent to refused them for their nonce: then they were never taken anywhere.
   */
  async signComment(comment: NewComment): Promise<SignedWrite> {
    const properties = { ...commentProperties(comment), label: await this.ownName(comment.label) };
    const base = new Document({ properties: {}, documentTypeName: 'comment', dataContractId: this.config.contractId, ownerId: this.identityId } as never);
    const object = { ...(base.toObject() as object), ...properties };
    const signAt = (nonce: bigint): { id: string; bytes: Uint8Array } => {
      this.options.guard?.();
      const document = Document.fromObject(object as never, this.sdk.wasm.version() as never);
      const create = new DocumentCreateTransition({ document, identityContractNonce: nonce });
      const transition = BatchTransition.fromBatchedTransitions([new BatchedTransition(create.toDocumentTransition())], this.identityId, 0).toStateTransition();
      transition.sign(this.privateKey, this.key.identityKey);
      return { id: document.id.toBase58(), bytes: transition.toBytes() };
    };
    let nonce = (((await this.sdk.identities.contractNonce(this.identityId, this.config.contractId)) ?? 0n) & 0xffffffffffn) + 1n;
    let signed = signAt(nonce);
    let sent = false;
    let bumps = 0;
    return {
      get id() {
        return signed.id;
      },
      send: async () => {
        for (;;) {
          this.options.guard?.();
          const transition = StateTransition.fromBytes(signed.bytes);
          const first = !sent;
          sent = true;
          try {
            await this.sdk.stateTransitions.broadcastStateTransition(transition, first ? { ...this.settings, retries: 0 } : this.settings);
          } catch (error) {
            if (first && bumps++ < 3 && refusedForNonce(error)) {
              signed = signAt(++nonce);
              sent = false;
              continue;
            }
            throw error;
          }
          await this.sdk.stateTransitions.waitForResponse(transition, this.settings);
          return;
        }
      },
    };
  }

  /** Posts a comment under one of this identity's names. Returns its id. */
  async postComment(comment: NewComment): Promise<string> {
    const properties = commentProperties(comment);
    return this.create('comment', { ...properties, label: await this.ownName(comment.label) });
  }

  /** Deletes one of this identity's comments; Platform refuses anyone else's. */
  deleteComment(commentId: string): Promise<void> {
    return this.remove('comment', commentId);
  }

  /**
   * Sets the comment mode of a site whose record this identity wrote. `observed` is the settings
   * record as the caller read it (`null` for none): written over at that revision, so that a change
   * made since is refused by Platform rather than undone.
   */
  async setMode(siteId: string, mode: CommentMode, observed?: Settings | null): Promise<string> {
    const properties = settingsProperties(siteId, mode);
    const current = observed === undefined ? (await this.getSettings(siteId)).value : (observed ?? undefined);
    if (current?.mode === mode) return current.id;
    return current ? this.replace('settings', current.id, current.revision, properties) : this.create('settings', properties);
  }

  /**
   * Lists `identityId` on a site whose record this identity wrote, in `role`. A member record never
   * changes, so a new role for someone listed (`current`, as the caller read it) deletes their record
   * and writes a new one: each record is one appointment.
   */
  async putMember(siteId: string, identityId: string, role: MemberRole, current?: Member): Promise<string> {
    const properties = memberProperties(siteId, identityId, role);
    if (current?.role === role) return current.id;
    if (current) await this.remove('member', current.id);
    return this.create('member', properties);
  }

  /** Takes a member off the list. Their decisions stop counting at once. */
  removeMember(memberId: string): Promise<void> {
    return this.remove('member', memberId);
  }

  /**
   * Hides or shows a comment, or hides every comment of an author, on a site this identity owns or
   * moderates. One decision per writer and target: a later one replaces it. A moderator's decision
   * names their current member record; one made under an earlier record, which readers do not count,
   * is written again.
   */
  async decide(siteId: string, target: DecisionTarget, state: DecisionState): Promise<string> {
    const [current, member] = await Promise.all([this.decisionOf(siteId, this.identityId, target), this.memberOf(siteId, this.identityId)]);
    const memberId = member.value?.role === 'moderator' ? member.value.id : undefined;
    const properties = decisionProperties(siteId, target, state, memberId);
    if (current.value?.state === state && current.value.memberId === memberId) return current.value.id;
    return current.value ? this.replace('decision', current.value.id, current.value.revision, properties) : this.create('decision', properties);
  }

  /** Writes what `moderationEffect` said an action writes: a decision, or taking back this identity's own. */
  async moderate(siteId: string, write: ModerationWrite): Promise<void> {
    if (write.state !== undefined) {
      await this.decide(siteId, write.target, write.state);
      return;
    }
    const mine = (await this.decisionOf(siteId, this.identityId, write.target)).value;
    if (mine) await this.withdraw(mine.id);
  }

  /** Deletes one of this identity's decisions, as if it had never been made. */
  withdraw(decisionId: string): Promise<void> {
    return this.remove('decision', decisionId);
  }

  /** Opens a poll on a site this identity wrote the record of. Polls are never changed or deleted. */
  createPoll(poll: NewPoll): Promise<string> {
    return this.create('poll', pollProperties(poll));
  }

  /** Votes in a poll under one of this identity's names. Platform takes one vote per identity per poll. */
  async vote(poll: Pick<Poll, 'id' | 'options'>, choice: number, label: string): Promise<string> {
    const properties = voteProperties(poll, choice, label);
    return this.create('vote', { ...properties, label: await this.ownName(label) });
  }
}
