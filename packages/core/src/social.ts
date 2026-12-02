import { Document, type EvoSDK, type PutSettings } from '@dashevo/evo-sdk';
import { base58 } from '@scure/base';
import { DEPLOYMENTS, DPNS_CONTRACT_ID, SOCIAL_DEPLOYMENTS, type Network } from './config.js';
import { connectSdk, KeyRefused, signingKey, toMeta, type ConnectOptions, type Credentials, type ProvedDocuments, type SigningKey, type Where } from './evo.js';
import { formatVersion } from './formats.js';
import { DASH_TLD, isValidLabel, normalizeLabel } from './names.js';
import type { ProofMeta, Proved } from './platform.js';
import { SOCIAL_FORMATS, SOCIAL_LIMITS, type SocialType } from './social-limits.js';

export { SOCIAL_FORMATS, SOCIAL_LIMITS, type SocialType } from './social-limits.js';

const THREAD = /^[\x21-\x7e]+$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PAGE = 100;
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
  /** Id of the `dash-sites` contract whose site records comments, hides and polls refer to. */
  sitesContractId: string;
}

/** The social contract of `network`, or the one given. Throws when the network has none. */
export function socialConfig(network: Network, contractId?: string): SocialConfig {
  const id = contractId || SOCIAL_DEPLOYMENTS[network]?.contractId;
  const sitesContractId = DEPLOYMENTS[network]?.contractId;
  if (!id || !sitesContractId) throw new Error(`dash-sites-social has no contract on ${network}; pass a contract id`);
  return { network, contractId: id, sitesContractId };
}

/** The placeholder `contract/dash-sites-social.v1.json` holds where the dash-sites contract id goes. */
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

export interface Hide {
  id: string;
  siteId: string;
  /** The identity that wrote the site record, which is the only one Platform takes a hide from. */
  ownerId: string;
  commentId?: string;
  authorId?: string;
  createdAt: number;
}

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
  /**
   * Documents of the page left out because they are in a format newer than this code reads. Anyone
   * with a name can write a comment or a vote, so one such document must not hide the others.
   */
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
  properties: Record<string, unknown>;
}

function refuseNewer(type: SocialType, properties: Record<string, unknown>): void {
  const v = formatVersion(properties.v);
  if (Number.isSafeInteger(v) && v > SOCIAL_FORMATS[type]) throw new NewerSocialFormatError(type, v);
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

export function decodeHide(document: StoredDocument): Hide {
  const { properties } = document;
  refuseNewer('hide', properties);
  const commentId = optionalId(properties.comment);
  const authorId = optionalId(properties.author);
  return { id: document.id, siteId: id(properties.site), ownerId: document.ownerId, ...(commentId ? { commentId } : {}), ...(authorId ? { authorId } : {}), createdAt: document.createdAt };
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
  if (!THREAD.test(comment.thread) || comment.thread.length > SOCIAL_LIMITS.thread) throw new SocialInputError(`a thread is 1 to ${SOCIAL_LIMITS.thread} printable ASCII characters`);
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

export type HideTarget = { commentId: string } | { authorId: string };

export function hideProperties(siteId: string, target: HideTarget): Record<string, unknown> {
  const which = 'commentId' in target ? { comment: checkId(target.commentId, 'the comment') } : { author: checkId(target.authorId, 'the author') };
  return { site: checkId(siteId, 'the site'), ...which, v: SOCIAL_FORMATS.hide };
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

/** The comments a site's owner has not hidden on that site: neither the comment nor its author. */
export function visibleComments(comments: Comment[], hides: Hide[]): Comment[] {
  const comment = new Set(hides.flatMap((hide) => (hide.commentId ? [`${hide.siteId} ${hide.commentId}`] : [])));
  const author = new Set(hides.flatMap((hide) => (hide.authorId ? [`${hide.siteId} ${hide.authorId}`] : [])));
  return comments.filter((entry) => !comment.has(`${entry.siteId} ${entry.id}`) && !author.has(`${entry.siteId} ${entry.authorId}`));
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
  return { id: entryId, ownerId: document.ownerId.toBase58(), createdAt: Number(document.createdAt ?? 0), properties: document.toObject() as Record<string, unknown> };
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
   * for comments and votes, which anyone with a name writes, it is left out and counted instead.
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
        if (!(skipNewer && error instanceof NewerSocialFormatError)) throw error;
        out.newer++;
      }
    }
    return out;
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

  /** One hide by its id, if it exists. */
  async getHide(hideId: string): Promise<Proved<Hide | undefined>> {
    const { items, meta } = await this.fetch('hide', [['$id', '==', hideId]], [], decodeHide, 1);
    return { value: items[0], meta };
  }

  /** How many comments a thread holds, hidden ones included, from the thread index's count. */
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

  /** The newest comments on a site across its threads, for its owner's moderation view. */
  recentComments(siteId: string, options: PageOptions = {}): Promise<Proved<Page<Comment>>> {
    return this.comments([['site', '==', siteId]], 'desc', options);
  }

  /** An identity's comments on every site, newest first. */
  commentsBy(authorId: string, options: PageOptions = {}): Promise<Proved<Page<Comment>>> {
    return this.comments([['$ownerId', '==', authorId]], 'desc', options);
  }

  /**
   * Every hide of a site: hidden comments, then muted authors, each list read in full. Each page
   * starts after the last value read, which a hide deleted meanwhile does not disturb.
   */
  async listHides(siteId: string): Promise<Proved<Hide[]>> {
    const out: Hide[] = [];
    let oldest: ProofMeta | undefined;
    for (const field of ['comment', 'author'] as const) {
      let after = base58.encode(new Uint8Array(32));
      for (;;) {
        const where: Where[] = [
          ['site', '==', siteId],
          [field, '>', after],
        ];
        const page = await this.fetch('hide', where, [[field, 'asc']], decodeHide, PAGE);
        out.push(...page.items);
        if (!oldest || page.meta.height < oldest.height) oldest = page.meta;
        const last = page.items[page.items.length - 1];
        if (page.returned < PAGE || !last) break;
        after = (field === 'comment' ? last.commentId : last.authorId) as string;
      }
    }
    return { value: out, meta: oldest as ProofMeta };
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
   * Votes per option, one proved count query over the tally index grouped by choice. Platform refuses
   * a vote at or after `closesAt`, so every counted vote was cast while the poll was open.
   */
  async tally(poll: Poll): Promise<Proved<Tally>> {
    const where: Where[] = [
      ['poll', '==', poll.id],
      ['choice', 'in', poll.options.map((_, index) => index)],
    ];
    const { value, meta } = await this.count('vote', where, ['choice']);
    return { value: tallyFrom(poll, value, meta.timeMs), meta };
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

/** Writes to the social contract as one identity, with a key that may be bound to the contract. */
export class SocialWriter extends SocialReader {
  private constructor(
    sdk: EvoSDK,
    config: SocialConfig,
    readonly identityId: string,
    private readonly key: SigningKey,
    private readonly settings?: PutSettings,
  ) {
    super(sdk, config);
  }

  static async connectAs(config: SocialConfig, credentials: Credentials, options?: ConnectOptions): Promise<SocialWriter> {
    return SocialWriter.on(await connectSdk({ network: config.network, contractId: config.sitesContractId }, options), config, credentials);
  }

  /**
   * As `connectAs`, over a connection that is already open. `settings` go with every write, e.g.
   * `identityNonceStaleTimeS: 0` when something else writes as the same identity meanwhile.
   */
  static async on(sdk: EvoSDK, config: SocialConfig, credentials: Credentials, settings?: PutSettings): Promise<SocialWriter> {
    const key = await signingKey(sdk, { network: config.network, contractId: config.contractId }, credentials, ['HIGH', 'CRITICAL'], 'comment or vote');
    return new SocialWriter(sdk, config, credentials.identityId, key, settings);
  }

  /** Drops the signing key held in the SDK's memory. */
  forget(): void {
    try {
      this.key.signer.free();
    } catch {
      // already freed
    }
  }

  private async create(type: SocialType, properties: Record<string, unknown>): Promise<string> {
    const base = new Document({ properties: {}, documentTypeName: type, dataContractId: this.config.contractId, ownerId: this.identityId } as never);
    const document = Document.fromObject({ ...(base.toObject() as object), ...properties } as never, this.sdk.wasm.version() as never);
    const created = await this.sdk.documents.create({ document, ...this.key, ...(this.settings ? { settings: this.settings } : {}) });
    return created.id.toBase58();
  }

  private async remove(type: SocialType, documentId: string): Promise<void> {
    const document = { id: documentId, ownerId: this.identityId, dataContractId: this.config.contractId, documentTypeName: type };
    await this.sdk.documents.delete({ document, ...this.key, ...(this.settings ? { settings: this.settings } : {}) });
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

  /** Posts a comment under one of this identity's names. Returns its id. */
  async postComment(comment: NewComment): Promise<string> {
    const properties = commentProperties(comment);
    return this.create('comment', { ...properties, label: await this.ownName(comment.label) });
  }

  /** Deletes one of this identity's comments; Platform refuses anyone else's. */
  deleteComment(commentId: string): Promise<void> {
    return this.remove('comment', commentId);
  }

  /** Hides a comment, or every comment of an author, on a site this identity wrote the record of. */
  hide(siteId: string, target: HideTarget): Promise<string> {
    return this.create('hide', hideProperties(siteId, target));
  }

  /** Deletes a hide, which shows the comment or the author again. */
  unhide(hideId: string): Promise<void> {
    return this.remove('hide', hideId);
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
