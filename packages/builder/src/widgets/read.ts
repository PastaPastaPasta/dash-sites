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
  /** The viewer's choice, when a viewer was given and has voted. */
  mine?: number;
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
const moderations = new Map<string, Promise<SiteModeration>>();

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

/** The record a name shows now, proved: the one its current owner wrote. */
export function siteOf(network: Network, label: string): Promise<SiteOnPlatform> {
  const key = `${network} ${label}`;
  let found = sites.get(key);
  if (!found) {
    found = (async () => {
      const { names } = await connect(network);
      const resolution = await resolveName(names, label);
      if (resolution.status === 'ok' || resolution.status === 'unsupported') return { label: resolution.canonicalLabel, siteId: resolution.site.id, ownerId: resolution.ownerId };
      if (resolution.status === 'no-site') throw new NoSite(`${label}.dash has no site record yet, so it has no comments.`);
      throw new NoSite(`${label}.dash is not a registered name on ${network}.`);
    })();
    sites.set(key, found);
    found.catch(() => sites.delete(key));
  }
  return found;
}

/** Who may comment and moderate on a site: its settings and members, as Platform holds them now. */
export function moderationOf(network: Network, site: SiteOnPlatform, fresh = false): Promise<SiteModeration> {
  const key = `${network} ${site.siteId}`;
  let found = fresh ? undefined : moderations.get(key);
  if (!found) {
    found = connect(network).then(({ social }) => social.moderation({ id: site.siteId, ownerId: site.ownerId })).then((proved) => proved.value);
    moderations.set(key, found);
    found.catch(() => moderations.delete(key));
  }
  return found;
}

/** One comment as Platform holds it now, or nothing once it is deleted. */
export async function readComment(network: Network, id: string): Promise<Comment | undefined> {
  const { social } = await connect(network);
  return (await social.getComment(id)).value;
}

export interface ThreadPage {
  /** In the order asked for, every comment of the page, whatever its status. */
  comments: Comment[];
  /** The decisions of the site's owner and current moderators on the thread and its authors. */
  decisions: Decision[];
  moderation: SiteModeration;
  next?: string;
  newer: number;
  /** On the first page: how many comments the thread holds, waiting and hidden ones included. */
  count?: number;
}

/** A page of a thread, with the site's moderation and the decisions that count, and on the first page the thread's count. */
export async function readThread(network: Network, site: SiteOnPlatform, thread: string, options: { order: 'asc' | 'desc'; limit: number; startAfter?: string; fresh?: boolean }): Promise<ThreadPage> {
  const { social } = await connect(network);
  const first = options.startAfter === undefined;
  const moderation = await moderationOf(network, site, options.fresh === true);
  const [page, decisions, count] = await Promise.all([
    social.listComments(site.siteId, thread, { order: options.order, limit: options.limit, ...(options.startAfter ? { startAfter: options.startAfter } : {}) }),
    social.decisions(site.siteId, thread, [moderation.ownerId, ...moderation.moderators]),
    first ? social.countComments(site.siteId, thread) : undefined,
  ]);
  return {
    comments: page.value.items,
    decisions: decisions.value,
    moderation,
    newer: page.value.newer,
    ...(page.value.next ? { next: page.value.next } : {}),
    ...(count ? { count: count.value } : {}),
  };
}

/** The comments of the pages read so far that `viewerId` sees, each with its status. */
export const seen = (moderation: SiteModeration, comments: Comment[], decisions: Decision[], viewerId?: string): Judged[] => commentsFor(moderation, comments, decisions, viewerId);

/** A site's poll by slug, its proved tally and, given a viewer, their vote. */
export async function readPoll(network: Network, site: SiteOnPlatform, slug: string, viewerId?: string): Promise<PollRead> {
  const { social } = await connect(network);
  const poll = (await social.getPoll(site.siteId, slug)).value;
  if (!poll) return {};
  const [tally, vote] = await Promise.all([social.tally(poll), viewerId ? social.voteOf(poll.id, viewerId) : undefined]);
  return { poll, tally: tally.value, ...(vote?.value ? { mine: vote.value.choice } : {}) };
}

/** A writer for the visitor's key, over the same connection. */
export async function writerFor(network: Network, credentials: Credentials): Promise<SocialWriter> {
  const { sdk } = await connect(network);
  return SocialWriter.on(sdk, socialConfig(network), credentials);
}
