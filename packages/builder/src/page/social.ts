import { SOCIAL_DEPLOYMENTS, type Network } from '@dash-sites/core';
import { closingTime, pollSlug } from '@dash-sites/core/widgets';
import { normalizeLabel } from '@dash-sites/core';
import type { BlockProps, PageModel } from './model.js';

/** Comments, polls and signing in work on a network that has the social contract. */
export const socialReady = (network: Network): boolean => SOCIAL_DEPLOYMENTS[network] !== undefined;

/** The block types that need them. */
export const SOCIAL_BLOCKS = new Set(['comments', 'poll', 'signin']);

export interface PollSpec {
  slug: string;
  question: string;
  options: string[];
  closesAt?: number;
}

/** The poll a Poll block asks for, or nothing while it has no question or fewer than two different options. */
export function pollOfBlock(props: BlockProps<'poll'>): PollSpec | undefined {
  const question = typeof props.question === 'string' ? props.question.trim() : '';
  const options = props.options.map((option) => (typeof option.label === 'string' ? option.label.trim() : '')).filter(Boolean);
  if (!question || options.length < 2 || new Set(options).size !== options.length) return undefined;
  const closesAt = props.closes ? closingTime(props.closes) : undefined;
  return { slug: pollSlug(question, options, closesAt), question, options, ...(closesAt === undefined ? {} : { closesAt }) };
}

/** Every poll the site's pages and posts ask for, once each. */
export function sitePolls(model: PageModel): PollSpec[] {
  const out = new Map<string, PollSpec>();
  for (const entry of [...model.pages, ...model.posts]) {
    for (const block of entry.blocks) {
      if (block.type !== 'poll') continue;
      const poll = pollOfBlock(block.props);
      if (poll) out.set(poll.slug, poll);
    }
  }
  return [...out.values()];
}

export const usesSocial = (model: PageModel): boolean => [...model.pages, ...model.posts].some((entry) => entry.blocks.some((block) => SOCIAL_BLOCKS.has(block.type)));

/** Who may comment on the site, as its page model asks: the mode and the names, by their normalized form. */
export interface ModerationSpec {
  mode: 'open' | 'approve' | 'invited';
  /** Labels as written, each with the role it gets. A name in both lists is a moderator. */
  members: Array<{ name: string; role: 'moderator' | 'commenter' }>;
}

export function moderationOfModel(model: PageModel): ModerationSpec {
  const seen = new Set<string>();
  const members: ModerationSpec['members'] = [];
  for (const [list, role] of [
    [model.site.moderators, 'moderator'],
    [model.site.invited, 'commenter'],
  ] as const) {
    for (const { name } of list) {
      const key = normalizeLabel(name);
      if (!name || seen.has(key)) continue;
      seen.add(key);
      members.push({ name, role });
    }
  }
  return { mode: model.site.comments, members };
}

export type Role = 'moderator' | 'commenter';

/** What one site record holds on Platform, as this builder last read or wrote it. */
export interface Published {
  /** The normalized label of the name it is for. */
  label: string;
  /** Absent while the name has no site record. */
  siteId?: string;
  /** Slugs of its polls this builder knows are open. */
  polls: ReadonlySet<string>;
  mode: ModerationSpec['mode'];
  /** Every member, by identity. */
  members: ReadonlyMap<string, Role>;
  /**
   * The members the editor shows, by the normalized name it shows them under. A publish adds, changes
   * and takes off only these; the others (no name, or past the editor's limits) are left as they are.
   */
  names: ReadonlyMap<string, string>;
}

let published: Published | undefined;
const listeners = new Set<() => void>();

/** What this builder knows the site at `label` holds on Platform, or nothing while it does not know. */
export const publishedFor = (label: string | undefined): Published | undefined => (label !== undefined && published?.label === normalizeLabel(label) ? published : undefined);

/** What the builder last read or wrote, for whichever name. */
export const currentPublished = (): Published | undefined => published;

export function setPublished(next: Published | undefined): void {
  published = next;
  for (const listener of listeners) listener();
}

export function onPublishedChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What opening one poll costs its site's owner: 0.000315 DASH on testnet (docs/SOCIAL.md §4), rounded up. */
export const POLL_CREDITS = 35_000_000n;

/**
 * What one write of each kind costs the site's owner, rounded up from the testnet measurements in
 * docs/SOCIAL.md §4: settings, a member, and a change to either.
 */
export const SETTINGS_CREDITS = 50_000_000n;
export const MEMBER_CREDITS = 60_000_000n;
export const CHANGE_CREDITS = 30_000_000n;

/** The polls a publish would open: those the site asks for that `known` does not hold, all of them while it is not known. */
export const newPolls = (model: PageModel, known: Published | undefined): PollSpec[] => sitePolls(model).filter((poll) => !known?.polls.has(poll.slug));

/**
 * The writes a publish would make so that Platform holds who may comment as the model asks, and
 * roughly what they cost. While what the site holds is not known, every name counts as new: an upper bound.
 */
export function moderationChanges(spec: ModerationSpec, known: Published | undefined): { writes: number; credits: bigint; removals: number } {
  let writes = 0;
  let credits = 0n;
  const mode = known?.mode ?? 'open';
  if (spec.mode !== mode) {
    writes++;
    credits += known?.siteId === undefined || mode === 'open' ? SETTINGS_CREDITS : CHANGE_CREDITS;
  }
  const wanted = new Set<string>();
  for (const member of spec.members) {
    const identity = known?.names.get(normalizeLabel(member.name));
    if (identity) wanted.add(identity);
    const had = identity ? known?.members.get(identity) : undefined;
    if (had === member.role) continue;
    writes++;
    credits += had ? CHANGE_CREDITS : MEMBER_CREDITS;
  }
  const removals = known ? [...new Set(known.names.values())].filter((identity) => !wanted.has(identity)).length : 0;
  return { writes: writes + removals, credits, removals };
}

export interface ResolvedMember {
  name: string;
  role: Role;
  /** The identity the name belongs to now, proved. */
  identityId: string;
}

/** What a publish writes so that Platform holds who may comment as the page asks, and what Platform holds after. */
export interface ModerationPlan {
  /** The mode to write, when it is to change. */
  mode?: ModerationSpec['mode'];
  put: ResolvedMember[];
  /** Identities to take off the list. */
  remove: string[];
  after: Published;
}

/** Why a publish cannot write who may comment as the page asks: the owner must look first. */
export class ModerationConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModerationConflict';
  }
}

const sameMembers = (a: ReadonlyMap<string, Role>, b: ReadonlyMap<string, Role>): boolean => a.size === b.size && [...a].every(([identity, role]) => b.get(identity) === role);

/**
 * The writes that apply the owner's edits since `base` (what the builder read or wrote when the
 * page was opened or last published) to what Platform holds now (`live`). Names are resolved to
 * identities; one identity listed under two names is listed once, as moderator if either says so.
 * Members the editor does not show are kept. Throws `ModerationConflict` when a name now belongs to
 * another identity than in `base`, or when what the owner edited was changed on Platform since `base`.
 */
export function planModeration(siteLabel: string, siteId: string, spec: ModerationSpec, resolved: readonly ResolvedMember[], base: Published, live: { mode: ModerationSpec['mode']; members: ReadonlyMap<string, Role> }): ModerationPlan {
  const site = `${siteLabel}.dash`;
  const wanted = new Map<string, ResolvedMember>();
  for (const member of resolved) {
    const shown = base.names.get(normalizeLabel(member.name));
    if (shown !== undefined && shown !== member.identityId) {
      throw new ModerationConflict(`${member.name}.dash belongs to another identity than when ${site} was opened here, so it was not listed. If you mean its new owner, take the name off in the Design panel, add it again, then publish.`);
    }
    const had = wanted.get(member.identityId);
    if (!had || (had.role === 'commenter' && member.role === 'moderator')) wanted.set(member.identityId, member);
  }
  const shownIdentities = new Set(base.names.values());
  const removed = [...shownIdentities].filter((identity) => !wanted.has(identity));
  const changed = [...wanted.values()].filter((member) => base.members.get(member.identityId) !== member.role);
  const modeEdited = spec.mode !== base.mode;
  if ((removed.length > 0 || changed.length > 0) && !sameMembers(base.members, live.members)) {
    throw new ModerationConflict(`Who may comment on ${site} was changed on Dash Platform since this builder read it, from another tab or browser. Open the site again to see what it holds now, make your changes, then publish.`);
  }
  if (modeEdited && live.mode !== base.mode) {
    throw new ModerationConflict(`Who may comment on ${site} was changed on Dash Platform since this builder read it, from another tab or browser. Open the site again to see what it holds now, make your changes, then publish.`);
  }
  const put = changed.filter((member) => live.members.get(member.identityId) !== member.role);
  const remove = removed.filter((identity) => live.members.has(identity));
  const members = new Map(live.members);
  for (const identity of remove) members.delete(identity);
  for (const member of put) members.set(member.identityId, member.role);
  const mode = modeEdited && spec.mode !== live.mode ? spec.mode : undefined;
  const names = new Map<string, string>();
  for (const member of resolved) if (wanted.has(member.identityId)) names.set(normalizeLabel(member.name), member.identityId);
  return {
    ...(mode ? { mode } : {}),
    put,
    remove,
    after: { label: normalizeLabel(siteLabel), siteId, polls: base.polls, mode: modeEdited ? spec.mode : live.mode, members, names },
  };
}
