import { SOCIAL_DEPLOYMENTS, type Network } from '@dash-sites/core';
import { closingTime, pollSlug, WIDGET_SITES } from '@dash-sites/core/widgets';
import type { BlockProps, PageModel } from './model.js';

/** Comments, polls and signing in work on a network that has the social contract and a write site. */
export const socialReady = (network: Network): boolean => SOCIAL_DEPLOYMENTS[network] !== undefined && WIDGET_SITES[network] !== undefined;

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
