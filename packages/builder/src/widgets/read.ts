// The proved reads behind the comments and poll widgets, and the connection the write script signs
// over. Loaded only when a widget comes into view or the visitor acts, with the Dash SDK, which the
// site names by hash in its manifest and keeps nowhere on Platform.
import { readerConfig, resolveName, type Network } from '@dash-sites/core';
import type { EvoSDK } from '@dashevo/evo-sdk';
import { connectSdk, EvoReader, type Credentials } from '@dash-sites/core/evo';
import { commentsFor, socialConfig, SocialReader, SocialWriter, type Comment, type Decision, type Judged, type Poll, type SiteModeration, type Tally, type WriterOptions } from '@dash-sites/core/social';

export { canComment, canModerate, commentsFor, isListed, judge, moderationEffect, usefulActions } from '@dash-sites/core/social';
export type { Comment, CommentStatus, Decision, Judged, ModerationAction, Poll, SiteModeration } from '@dash-sites/core/social';

export interface SiteOnPlatform {
  label: string;
  siteId: string;
  /** The identity that wrote the record: its owner, who sets who may comment and moderate. */
  ownerId: string;
  /** The block the name was proved at: no read of what the site holds may come from an older one. */
  height: number;
}

export interface PollRead {
  poll?: Poll;
  tally?: Tally;
  /** The viewer's choice, when a viewer was given and has voted in a format this page reads. */
  mine?: number;
  /** The viewer has voted, in any format: a vote in a newer one is not counted here. */
  voted?: boolean;
}

/** Why a site has no threads to show. */
export class NoSite extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoSite';
  }
}

export interface Connection {
  sdk: EvoSDK;
  names: EvoReader;
  social: SocialReader;
}

const connections = new Map<Network, Promise<Connection>>();
const sites = new Map<string, Promise<SiteOnPlatform>>();

export function connect(network: Network): Promise<Connection> {
  let found = connections.get(network);
  if (!found) {
    const config = readerConfig(network);
    found = connectSdk(config).then((sdk) => ({ sdk, names: new EvoReader(sdk, config), social: new SocialReader(sdk, socialConfig(network)) }));
    connections.set(network, found);
    found.catch(() => connections.delete(network));
  }
  return found;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const lasting = (error: unknown): boolean => ['NoSite', 'NewerSocialFormatError'].includes((error as Error)?.name);

/** A read answered from an older block than one already relied on. */
export class Behind extends Error {
  constructor(
    readonly what: string,
    readonly height: number,
    readonly floor: number,
  ) {
    super(`${what} was read at block ${height}, older than block ${floor} already read`);
    this.name = 'Behind';
  }
}

/** Reads, and reads again twice after a failure that may pass: a node or a script that did not answer once. */
async function again<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (attempt >= 2 || lasting(error)) throw error;
      await sleep(1500 * (attempt + 1));
    }
  }
}

/** The record a name shows now, proved: the one its current owner wrote. `fresh` reads it again, as every write does. */
export function siteOf(network: Network, label: string, fresh = false): Promise<SiteOnPlatform> {
  const key = `${network} ${label}`;
  let found = fresh ? undefined : sites.get(key);
  if (!found) {
    found = again(async () => {
      const { names } = await connect(network);
      const resolution = await resolveName(names, label);
      if (resolution.status === 'ok' || resolution.status === 'unsupported') return { label: resolution.canonicalLabel, siteId: resolution.site.id, ownerId: resolution.ownerId, height: resolution.meta.height };
      if (resolution.status === 'no-site') throw new NoSite(`${label}.dash has no site record yet, so it has no comments.`);
      throw new NoSite(`${label}.dash is not a registered name on ${network}.`);
    });
    sites.set(key, found);
    const mine = found;
    found.catch(() => sites.get(key) === mine && sites.delete(key));
  }
  return found;
}

/** Who may comment and moderate on a site: its settings and members, as Platform holds them now. */
export async function moderationOf(network: Network, site: SiteOnPlatform): Promise<SiteModeration> {
  const { social } = await connect(network);
  return (await again(() => social.moderation({ id: site.siteId, ownerId: site.ownerId }))).value;
}

/** One comment as Platform holds it now, or nothing once it is deleted. */
export async function readComment(network: Network, id: string): Promise<Comment | undefined> {
  const { social } = await connect(network);
  return (await social.getComment(id)).value;
}

/** The oldest and the newest block a set of reads was proved at. */
export interface Heights {
  /** No part of the answer is older than this. */
  height: number;
  /** Some part is this new: later reads must not be older. */
  top: number;
}

const heightsOf = (reads: ReadonlyArray<{ meta: { height: number }; top?: number }>): Heights => ({
  height: Math.min(...reads.map((read) => read.meta.height)),
  top: Math.max(...reads.map((read) => read.top ?? read.meta.height)),
});

export interface ThreadPage extends Heights {
  /** In the order asked for, every comment of the page, whatever its status. */
  comments: Comment[];
  next?: string;
  newer: number;
  /** On the first page: how many comments the thread holds on Platform, waiting and hidden ones included. */
  count?: number;
}

/** A page of a thread, and on the first page the thread's count, none of it older than block `floor`. Its moderation is read with `readModeration`. */
export async function readThread(network: Network, site: SiteOnPlatform, thread: string, options: { order: 'asc' | 'desc'; limit: number; startAfter?: string }, floor = site.height): Promise<ThreadPage> {
  const { social } = await connect(network);
  const first = options.startAfter === undefined;
  return again(async () => {
    const [page, count] = await Promise.all([
      social.listComments(site.siteId, thread, { order: options.order, limit: options.limit, ...(options.startAfter ? { startAfter: options.startAfter } : {}) }),
      first ? social.countComments(site.siteId, thread) : undefined,
    ]);
    const heights = heightsOf([page, ...(count ? [count] : [])]);
    if (heights.height < floor) throw new Behind('the thread', heights.height, floor);
    return { comments: page.value.items, newer: page.value.newer, ...(page.value.next ? { next: page.value.next } : {}), ...(count ? { count: count.value } : {}), ...heights };
  });
}

/** A site's moderation, read again in full, with every decision on the comments given and on their authors. */
export interface Moderated extends Heights {
  moderation: SiteModeration;
  /** Whoever wrote them: `seen` counts only the owner's and the current moderators'. */
  decisions: Decision[];
}

/**
 * Read again until no part of it is older than block `floor`, so that what was hidden at a block
 * already shown stays hidden, and until every part was proved at the same block: parts from
 * different blocks can miss a decision that moved between them, such as a hide on one comment
 * followed by its author's unmuting. When the nodes keep answering from different blocks, a widget
 * that shows nothing yet (`shown` false) draws the last such answer rather than nothing; one that
 * shows a thread keeps what it shows.
 */
export async function readModeration(network: Network, site: SiteOnPlatform, comments: readonly Comment[], floor = site.height, shown = false): Promise<Moderated> {
  const { social } = await connect(network);
  let mixed: Moderated | undefined;
  try {
    return await again(async () => {
      const [moderation, decisions] = await Promise.all([
        social.moderation({ id: site.siteId, ownerId: site.ownerId }),
        social.decisions(site.siteId, { comments: comments.map((comment) => comment.id), authors: comments.map((comment) => comment.authorId) }),
      ]);
      const heights = heightsOf([moderation, ...(comments.length > 0 ? [decisions] : [])]);
      if (heights.height < floor) throw new Behind('who may comment', heights.height, floor);
      const read = { moderation: moderation.value, decisions: decisions.value, ...heights };
      if (heights.top === heights.height) return read;
      mixed = read;
      throw new Behind('part of who may comment', heights.height, heights.top);
    });
  } catch (error) {
    if (mixed && !shown && error instanceof Behind) return mixed;
    throw error;
  }
}

/** The comments of the pages read so far that `viewerId` sees, each with its status. */
export const seen = (moderation: SiteModeration, comments: Comment[], decisions: Decision[], viewerId?: string): Judged[] => commentsFor(moderation, comments, decisions, viewerId);

/**
 * A site's poll by slug, its proved tally and, given a viewer, their vote, none of it older than block
 * `floor`: a poll is never deleted, so one missing from a read older than the site record is read again.
 * The count and the viewer's vote are read until they are one block's; `shown` says the widget
 * already shows the poll.
 */
export async function readPoll(network: Network, site: SiteOnPlatform, slug: string, viewerId?: string, floor = site.height, shown = false): Promise<PollRead & Heights> {
  const { social } = await connect(network);
  let mixed: (PollRead & Heights) | undefined;
  try {
    return await again(async () => {
      const found = await social.getPoll(site.siteId, slug);
      if (found.meta.height < floor) throw new Behind('the poll', found.meta.height, floor);
      const poll = found.value;
      if (!poll) return heightsOf([found]);
      const [tally, vote, voted] = await Promise.all([social.tally(poll), viewerId ? social.voteOf(poll.id, viewerId) : undefined, viewerId ? social.hasVoted(poll.id, viewerId) : undefined]);
      const counted = [tally, ...(vote ? [vote] : []), ...(voted ? [voted] : [])];
      const heights = heightsOf([found, ...counted]);
      if (heights.height < floor) throw new Behind('the votes', heights.height, floor);
      const read = { poll, tally: tally.value, ...(vote?.value ? { mine: vote.value.choice } : {}), ...(voted?.value ? { voted: true } : {}), ...heights };
      // The count and the viewer's vote from different blocks can show "your vote" beside a count
      // without it, or a vote that one read saw and the other did not: read them again as one block's.
      const { height, top } = heightsOf(counted);
      if (top === height) return read;
      mixed = read;
      throw new Behind('part of the votes', height, top);
    });
  } catch (error) {
    // Nodes that keep answering from different blocks: a widget that shows the poll keeps what it
    // shows, and one that shows nothing yet draws the last answer rather than nothing.
    if (mixed && !shown && error instanceof Behind) return mixed;
    throw error;
  }
}

/** A writer for the visitor's key, over the same connection. */
export async function writerFor(network: Network, credentials: Credentials, options?: WriterOptions): Promise<SocialWriter> {
  const { sdk } = await connect(network);
  return SocialWriter.on(sdk, socialConfig(network), credentials, undefined, options);
}
