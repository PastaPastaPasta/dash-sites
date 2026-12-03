// The proved reads behind the comments and poll widgets, and the connection the write script signs
// over. Loaded only when a widget comes into view or the visitor acts, with the Dash SDK, which the
// site names by hash in its manifest and keeps nowhere on Platform.
import { readerConfig, resolveName, type Network } from '@dash-sites/core';
import type { EvoSDK } from '@dashevo/evo-sdk';
import { connectSdk, EvoReader, type Credentials } from '@dash-sites/core/evo';
import { commentsFor, socialConfig, SocialReader, SocialWriter, type Comment, type Decision, type Judged, type Poll, type SiteModeration, type Tally } from '@dash-sites/core/social';

export { canComment, canModerate, commentsFor, isListed, judge } from '@dash-sites/core/social';
export type { Comment, CommentStatus, Decision, Judged, Poll, SiteModeration } from '@dash-sites/core/social';

export interface SiteOnPlatform {
  label: string;
  siteId: string;
  /** The identity that wrote the record: its owner, who sets who may comment and moderate. */
  ownerId: string;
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
      if (resolution.status === 'ok' || resolution.status === 'unsupported') return { label: resolution.canonicalLabel, siteId: resolution.site.id, ownerId: resolution.ownerId };
      if (resolution.status === 'no-site') throw new NoSite(`${label}.dash has no site record yet, so it has no comments.`);
      throw new NoSite(`${label}.dash is not a registered name on ${network}.`);
    });
    sites.set(key, found);
    found.catch(() => sites.delete(key));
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

export interface ThreadPage {
  /** In the order asked for, every comment of the page, whatever its status. */
  comments: Comment[];
  next?: string;
  newer: number;
  /** On the first page: how many comments the thread holds on Platform, waiting and hidden ones included. */
  count?: number;
}

/** A page of a thread, and on the first page the thread's count. Its moderation is read with `readModeration`. */
export async function readThread(network: Network, site: SiteOnPlatform, thread: string, options: { order: 'asc' | 'desc'; limit: number; startAfter?: string }): Promise<ThreadPage> {
  const { social } = await connect(network);
  const first = options.startAfter === undefined;
  const [page, count] = await again(() =>
    Promise.all([
      social.listComments(site.siteId, thread, { order: options.order, limit: options.limit, ...(options.startAfter ? { startAfter: options.startAfter } : {}) }),
      first ? social.countComments(site.siteId, thread) : undefined,
    ]),
  );
  return { comments: page.value.items, newer: page.value.newer, ...(page.value.next ? { next: page.value.next } : {}), ...(count ? { count: count.value } : {}) };
}

/** A site's moderation, read again in full, with every decision on the comments given and on their authors. */
export interface Moderated {
  moderation: SiteModeration;
  /** Whoever wrote them: `seen` counts only the owner's and the current moderators'. */
  decisions: Decision[];
  /** The oldest block these reads were proved at: an answer from an older block never replaces a newer one. */
  height: number;
}

export async function readModeration(network: Network, site: SiteOnPlatform, comments: readonly Comment[]): Promise<Moderated> {
  const { social } = await connect(network);
  const [moderation, decisions] = await again(() =>
    Promise.all([social.moderation({ id: site.siteId, ownerId: site.ownerId }), social.decisions(site.siteId, { comments: comments.map((comment) => comment.id), authors: comments.map((comment) => comment.authorId) })]),
  );
  const heights = [moderation.meta.height, ...(comments.length > 0 ? [decisions.meta.height] : [])];
  return { moderation: moderation.value, decisions: decisions.value, height: Math.min(...heights) };
}

/** The comments of the pages read so far that `viewerId` sees, each with its status. */
export const seen = (moderation: SiteModeration, comments: Comment[], decisions: Decision[], viewerId?: string): Judged[] => commentsFor(moderation, comments, decisions, viewerId);

/** A site's poll by slug, its proved tally and, given a viewer, their vote. */
export async function readPoll(network: Network, site: SiteOnPlatform, slug: string, viewerId?: string): Promise<PollRead> {
  const { social } = await connect(network);
  return again(async () => {
    const poll = (await social.getPoll(site.siteId, slug)).value;
    if (!poll) return {};
    const [tally, vote, voted] = await Promise.all([social.tally(poll), viewerId ? social.voteOf(poll.id, viewerId) : undefined, viewerId ? social.hasVoted(poll.id, viewerId) : undefined]);
    return { poll, tally: tally.value, ...(vote?.value ? { mine: vote.value.choice } : {}), ...(voted?.value ? { voted: true } : {}) };
  });
}

/** A writer for the visitor's key, over the same connection. */
export async function writerFor(network: Network, credentials: Credentials): Promise<SocialWriter> {
  const { sdk } = await connect(network);
  return SocialWriter.on(sdk, socialConfig(network), credentials);
}
