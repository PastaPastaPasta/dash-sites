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

let published: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

/** Slugs of the polls the site has on Platform, as far as this builder knows: from publishing it, or opening it again. */
export const publishedPolls = (): ReadonlySet<string> => published;

export function setPublishedPolls(slugs: Iterable<string>): void {
  published = new Set(slugs);
  for (const listener of listeners) listener();
}

export function onPublishedPollsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What opening one poll costs its site's owner: 0.000239 to 0.000243 DASH on testnet (docs/SOCIAL.md §4), rounded up. */
export const POLL_CREDITS = 25_000_000n;

/** The polls a publish would open: those the site asks for that it does not have yet, as far as this builder knows. */
export const newPolls = (model: PageModel): PollSpec[] => sitePolls(model).filter((poll) => !published.has(poll.slug));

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

/** What a site has on Platform: its mode and its members by normalized name. Empty until known. */
export interface PublishedModeration {
  mode: ModerationSpec['mode'];
  members: Map<string, 'moderator' | 'commenter'>;
}

let moderation: PublishedModeration = { mode: 'open', members: new Map() };

export const publishedModeration = (): PublishedModeration => moderation;

export function setPublishedModeration(next: PublishedModeration): void {
  moderation = next;
  for (const listener of listeners) listener();
}

/**
 * What one write of each kind costs the site's owner, rounded up from the testnet measurements in
 * docs/SOCIAL.md §4: settings, a member, and a change to either.
 */
export const SETTINGS_CREDITS = 50_000_000n;
export const MEMBER_CREDITS = 60_000_000n;
export const CHANGE_CREDITS = 30_000_000n;

/** The writes a publish would make so that Platform holds what the model asks, and roughly what they cost. */
export function moderationChanges(spec: ModerationSpec, current: PublishedModeration): { writes: number; credits: bigint; removals: number } {
  let writes = 0;
  let credits = 0n;
  if (spec.mode !== current.mode) {
    writes++;
    credits += current.mode === 'open' && spec.mode !== 'open' ? SETTINGS_CREDITS : CHANGE_CREDITS;
  }
  const wanted = new Map(spec.members.map((member) => [normalizeLabel(member.name), member.role]));
  for (const [key, role] of wanted) {
    const had = current.members.get(key);
    if (had === role) continue;
    writes++;
    credits += had ? CHANGE_CREDITS : MEMBER_CREDITS;
  }
  const removals = [...current.members.keys()].filter((key) => !wanted.has(key)).length;
  return { writes: writes + removals, credits, removals };
}
