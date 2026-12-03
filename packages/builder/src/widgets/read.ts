// The proved reads behind the comments and poll widgets. Loaded only when one comes into view,
// with the Dash SDK, which the site names by hash in its manifest and keeps nowhere on Platform.
import { readerConfig, resolveName, type Network } from '@dash-sites/core';
import { connectSdk, EvoReader } from '@dash-sites/core/evo';
import { socialConfig, SocialReader, visibleComments, type Comment, type Hide, type Poll, type Tally } from '@dash-sites/core/social';

export interface SiteOnPlatform {
  label: string;
  siteId: string;
  /** The identity that wrote the record: the only one Platform takes hides and polls from. */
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

interface Connection {
  names: EvoReader;
  social: SocialReader;
}

const connections = new Map<Network, Promise<Connection>>();
const sites = new Map<string, Promise<SiteOnPlatform>>();
const hides = new Map<string, Promise<Hide[]>>();

function connect(network: Network): Promise<Connection> {
  let found = connections.get(network);
  if (!found) {
    const config = readerConfig(network);
    found = connectSdk(config).then((sdk) => ({ names: new EvoReader(sdk, config), social: new SocialReader(sdk, socialConfig(network)) }));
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

function hidesOf(network: Network, site: SiteOnPlatform, fresh: boolean): Promise<Hide[]> {
  const key = `${network} ${site.siteId}`;
  let found = fresh ? undefined : hides.get(key);
  if (!found) {
    found = connect(network).then(({ social }) => social.listHides(site.siteId)).then((proved) => proved.value);
    hides.set(key, found);
    found.catch(() => hides.delete(key));
  }
  return found;
}

/** A site's hides as Platform holds them now. */
export const readHides = (network: Network, site: SiteOnPlatform): Promise<Hide[]> => hidesOf(network, site, true);

/** One comment as Platform holds it now, or nothing once it is deleted. */
export async function readComment(network: Network, id: string): Promise<Comment | undefined> {
  const { social } = await connect(network);
  return (await social.getComment(id)).value;
}

export interface ThreadPage {
  /** In the order asked for. A comment the site's owner hid carries the hide; only the owner is shown those. */
  items: Array<{ comment: Comment; hide?: Hide }>;
  next?: string;
  newer: number;
  /** On the first page: how many comments the thread holds, hidden ones included. */
  count?: number;
}

/** A page of a thread, each comment with the hide that hides it if any, and on the first page the thread's count. */
export async function readThread(network: Network, site: SiteOnPlatform, thread: string, options: { order: 'asc' | 'desc'; limit: number; startAfter?: string; fresh?: boolean }): Promise<ThreadPage> {
  const { social } = await connect(network);
  const first = options.startAfter === undefined;
  const [page, hidden, count] = await Promise.all([
    social.listComments(site.siteId, thread, { order: options.order, limit: options.limit, ...(options.startAfter ? { startAfter: options.startAfter } : {}) }),
    hidesOf(network, site, options.fresh === true),
    first ? social.countComments(site.siteId, thread) : undefined,
  ]);
  const shown = new Set(visibleComments(page.value.items, hidden).map((comment) => comment.id));
  const hideOf = (comment: Comment): Hide | undefined =>
    hidden.find((hide) => hide.siteId === comment.siteId && hide.commentId === comment.id) ?? hidden.find((hide) => hide.siteId === comment.siteId && hide.authorId === comment.authorId);
  return {
    items: page.value.items.map((comment) => {
      const hide = shown.has(comment.id) ? undefined : hideOf(comment);
      return hide ? { comment, hide } : { comment };
    }),
    newer: page.value.newer,
    ...(page.value.next ? { next: page.value.next } : {}),
    ...(count ? { count: count.value } : {}),
  };
}

/** A site's poll by slug, its proved tally and, given a viewer, their vote. */
export async function readPoll(network: Network, site: SiteOnPlatform, slug: string, viewerId?: string): Promise<PollRead> {
  const { social } = await connect(network);
  const poll = (await social.getPoll(site.siteId, slug)).value;
  if (!poll) return {};
  const [tally, vote] = await Promise.all([social.tally(poll), viewerId ? social.voteOf(poll.id, viewerId) : undefined]);
  return { poll, tally: tally.value, ...(vote?.value ? { mine: vote.value.choice } : {}) };
}
