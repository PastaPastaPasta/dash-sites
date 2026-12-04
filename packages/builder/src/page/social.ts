import { pollCredits, SOCIAL_DEPLOYMENTS, SOCIAL_MEASURED, type Network } from '@dash-sites/core';
import { closingTime, pollSlug } from '@dash-sites/core/widgets';
import { normalizeLabel } from '@dash-sites/core';
import type { KeyValue } from '../wallet.js';
import { tidyPageModel, type BlockProps, type PageModel } from './model.js';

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

/** The poll a Poll block asks for, or nothing while it has no question, fewer than two different options, or a last day that is not a date. */
export function pollOfBlock(props: BlockProps<'poll'>): PollSpec | undefined {
  const question = typeof props.question === 'string' ? props.question.trim() : '';
  const options = props.options.map((option) => (typeof option.label === 'string' ? option.label.trim() : '')).filter(Boolean);
  if (!question || options.length < 2 || new Set(options).size !== options.length) return undefined;
  const closesAt = props.closes ? closingTime(props.closes) : undefined;
  // A poll is permanent: one whose last day cannot be read must not open as one that never closes.
  if (props.closes && closesAt === undefined) return undefined;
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
  /** Read for the estimate alone: the editor's settings did not come from it, and it is not kept. */
  unpaired?: true;
}

/** What this builder knows each site holds whose settings the editor took on, by label, the one set last at the end. */
let paired = new Map<string, Published>();
/** What one more site holds, read for the estimate alone. */
let read: Published | undefined;
/** The name the builder is looking at: `currentPublished` is what its site holds. */
let shown: string | undefined;
let store: KeyValue | undefined;
const listeners = new Set<(kept: boolean) => void>();
const KEPT = 8;
/** By site record: the identities whose member record this tab deleted for a new role it has not written yet. */
const unlisted = new Map<string, Set<string>>();

/** The identities this tab took off a site's list to give them a new role, and has not listed again yet. */
export const unlistedOn = (siteId: string): ReadonlySet<string> => unlisted.get(siteId) ?? new Set();

/** Between the delete and the new record of a role change, `gone` is true: a publish that stops there can finish it. */
export function noteUnlisted(siteId: string, identityId: string, gone: boolean): void {
  const set = unlisted.get(siteId) ?? new Set<string>();
  if (gone) set.add(identityId);
  else set.delete(identityId);
  unlisted.set(siteId, set);
}

/**
 * Where the builder keeps what it knows its sites hold, beside the draft and written with it: a
 * reload keeps whose each listed name was, and finds the draft with the baselines of the tab that
 * saved it, not those of another tab.
 */
export const PUBLISHED_KEY = 'dash-sites.page-published';

/** What this builder knows the site at `label` holds on Platform, or nothing while it does not know. */
export function publishedFor(label: string | undefined): Published | undefined {
  if (label === undefined) return undefined;
  const key = normalizeLabel(label);
  return paired.get(key) ?? (read?.label === key ? read : undefined);
}

/** What the site at the name the builder looks at holds, as far as it knows. */
export const currentPublished = (): Published | undefined => publishedFor(shown);

/** Every site whose settings the editor took on. */
export const pairedPublished = (): Published[] => [...paired.values()];

const ROLES: ReadonlySet<unknown> = new Set(['moderator', 'commenter']);
const MODES: ReadonlySet<unknown> = new Set(['open', 'approve', 'invited']);
const isId = (value: unknown): value is string => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);

export function encodePublished(values: readonly Published[]): string {
  return JSON.stringify({
    v: 1,
    sites: values.map((value) => ({ label: value.label, ...(value.siteId ? { siteId: value.siteId } : {}), polls: [...value.polls], mode: value.mode, members: [...value.members], names: [...value.names] })),
  });
}

/** The baselines `encodePublished` wrote, or nothing when the text does not read as that. */
export function decodePublished(text: string | null): Published[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text ?? 'null');
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || (value as { v?: unknown }).v !== 1 || !Array.isArray((value as { sites?: unknown }).sites)) return undefined;
  const pairs = (list: unknown, ok: (pair: unknown[]) => boolean): Array<[string, string]> | undefined => (Array.isArray(list) && list.every((pair) => Array.isArray(pair) && pair.length === 2 && ok(pair)) ? (list as Array<[string, string]>) : undefined);
  const out: Published[] = [];
  for (const entry of (value as { sites: unknown[] }).sites) {
    if (typeof entry !== 'object' || entry === null) return undefined;
    const saved = entry as Record<string, unknown>;
    const members = pairs(saved.members, ([identity, role]) => isId(identity) && ROLES.has(role));
    const names = pairs(saved.names, ([name, identity]) => typeof name === 'string' && isId(identity));
    const polls = Array.isArray(saved.polls) && saved.polls.every((slug) => typeof slug === 'string') ? (saved.polls as string[]) : undefined;
    if (typeof saved.label !== 'string' || !MODES.has(saved.mode) || !members || !names || !polls || (saved.siteId !== undefined && !isId(saved.siteId))) return undefined;
    out.push({ label: saved.label, ...(saved.siteId ? { siteId: saved.siteId as string } : {}), polls: new Set(polls), mode: saved.mode as Published['mode'], members: new Map(members as Array<[string, Role]>), names: new Map(names) });
  }
  return out;
}

/** `kept`: what the builder keeps in the browser changed, and is to be saved with the draft. */
const changed = (kept = false): void => {
  for (const listener of listeners) listener(kept);
};

const fromNewerBuilder = (text: string | null): boolean => {
  try {
    return Number((JSON.parse(text ?? 'null') as { v?: unknown } | null)?.v) > 1;
  } catch {
    return false;
  }
};

/** Keeps the baselines in `given` from now on, and takes those kept there before. */
export function keepPublishedIn(given: KeyValue | undefined): void {
  store = given;
  let saved: string | null = null;
  try {
    saved = given?.getItem(PUBLISHED_KEY) ?? null;
  } catch {
    saved = null;
  }
  const restored = decodePublished(saved);
  if (!restored) return;
  paired = new Map(restored.map((value) => [value.label, value]));
  shown = restored.at(-1)?.label ?? shown;
  changed();
}

/** The browser holds baselines a newer builder wrote: this one leaves them, and the draft beside them, as they are. */
export function publishedIsNewer(): boolean {
  try {
    return store !== undefined && fromNewerBuilder(store.getItem(PUBLISHED_KEY));
  } catch {
    return false;
  }
}

/**
 * Writes the baselines this tab holds. Called only with a save of the draft that was written, so
 * that the two in the browser are always one tab's.
 */
export function savePublished(): void {
  try {
    if (!store || publishedIsNewer()) return;
    if (paired.size > 0) store.setItem(PUBLISHED_KEY, encodePublished([...paired.values()]));
    else store.removeItem(PUBLISHED_KEY);
  } catch {
    // this browser keeps nothing more; the baselines last until the page is closed
  }
}

export function setPublished(next: Published): void {
  if (next.unpaired) {
    read = next;
  } else {
    paired.delete(next.label);
    paired.set(next.label, next);
    for (const label of [...paired.keys()].slice(0, Math.max(0, paired.size - KEPT))) paired.delete(label);
    if (read?.label === next.label) read = undefined;
    // The editor takes on what the site holds: a role change left half done is no longer this tab's to finish.
    if (next.siteId) unlisted.delete(next.siteId);
  }
  shown ??= next.label;
  changed(!next.unpaired);
}

/** The builder looks at the site of `label` now. */
export function lookAtPublished(label: string | undefined): void {
  shown = label === undefined ? undefined : normalizeLabel(label);
  changed();
}

/** Forgets every baseline, here and in the browser. */
export function forgetPublished(): void {
  paired = new Map();
  read = undefined;
  shown = undefined;
  changed(true);
}

export function onPublishedChange(listener: (kept: boolean) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** About what opening these polls costs the site's owner, from their questions and options. */
export const pollsCredits = (polls: readonly PollSpec[]): bigint => polls.reduce((sum, poll) => sum + pollCredits(poll), 0n);

/**
 * About what one write of each kind costs the site's owner, from the testnet measurements in
 * docs/SOCIAL.md §4: the settings, a change of mode, a member, and a member's new role, which is
 * a delete (refunded) and a new record.
 */
const { settings: SETTINGS, member: MEMBER } = SOCIAL_MEASURED;
const ROLE_CHANGE = MEMBER.add - MEMBER.refund;

/** The polls a publish would open: those the site asks for that `known` does not hold, all of them while it is not known. */
export const newPolls = (model: PageModel, known: Published | undefined): PollSpec[] => sitePolls(model).filter((poll) => !known?.polls.has(poll.slug));

/**
 * The writes a publish would make so that Platform holds who may comment as the model asks, and
 * about what they cost. While what the site holds is not known, every name counts as new.
 */
export function moderationChanges(spec: ModerationSpec, known: Published | undefined): { writes: number; credits: bigint; removals: number } {
  let writes = 0;
  let credits = 0n;
  const mode = known?.mode ?? 'open';
  if (spec.mode !== mode) {
    writes++;
    credits += known?.siteId === undefined || mode === 'open' ? SETTINGS.first : SETTINGS.change;
  }
  const wanted = new Set<string>();
  for (const member of spec.members) {
    const identity = known?.names.get(normalizeLabel(member.name));
    if (identity) wanted.add(identity);
    const had = identity ? known?.members.get(identity) : undefined;
    if (had === member.role) continue;
    writes++;
    credits += had ? ROLE_CHANGE : MEMBER.add;
  }
  const removals = known ? [...new Set(known.names.values())].filter((identity) => !wanted.has(identity)).length : 0;
  return { writes: writes + removals, credits, removals };
}

/** Who may comment as Platform holds it, each member under a name its identity owns, when it has one. */
export interface HeldModeration {
  mode: ModerationSpec['mode'];
  members: Array<{ identityId: string; role: Role; name?: string }>;
}

/**
 * The model showing who may comment as Platform holds it, and the baseline that goes with it: the
 * two change together, so that a later publish writes only what the owner edits after this. Also
 * how many listed identities the editor does not show (no name, or past its limits).
 */
export function adopt(model: PageModel, siteLabel: string, siteId: string, polls: ReadonlySet<string>, held: HeldModeration): { model: PageModel; published: Published; unshown: number } {
  const named = (role: Role) => held.members.filter((member) => member.role === role && member.name).map(({ name }) => ({ name: name as string }));
  const next = tidyPageModel({ ...model, site: { ...model.site, comments: held.mode, moderators: named('moderator'), invited: named('commenter') } });
  const shown = new Set([...next.site.moderators, ...next.site.invited].map(({ name }) => normalizeLabel(name)));
  const isShown = (member: HeldModeration['members'][number]): boolean => member.name !== undefined && shown.has(normalizeLabel(member.name));
  return {
    model: next,
    published: {
      label: normalizeLabel(siteLabel),
      siteId,
      polls,
      mode: held.mode,
      members: new Map(held.members.map((member) => [member.identityId, member.role])),
      names: new Map(held.members.filter(isShown).map((member) => [normalizeLabel(member.name as string), member.identityId])),
    },
    unshown: held.members.filter((member) => !isShown(member)).length,
  };
}

export interface ResolvedMember {
  name: string;
  role: Role;
  /** The identity the name belongs to now, proved. */
  identityId: string;
}

/** A member record as Platform holds it: `role` is absent for a role this builder does not know. */
export interface MemberRecord {
  id: string;
  role?: Role;
}

/** Who may comment on a site record as Platform holds it now, with the records a write must name. */
export interface LiveModeration<R extends MemberRecord = MemberRecord, S = unknown> {
  mode: ModerationSpec['mode'];
  /** The settings record, written over at the revision read; absent while the site has none. */
  settings?: S;
  /** Every member record, by identity. */
  records: ReadonlyMap<string, R>;
}

/** The roles a live read gives, for those this builder knows. */
export const rolesOf = (records: ReadonlyMap<string, MemberRecord>): Map<string, Role> => new Map([...records].flatMap(([identity, record]) => (record.role ? [[identity, record.role] as [string, Role]] : [])));

/** What a publish writes so that Platform holds who may comment as the page asks, and what Platform holds after. */
export interface ModerationPlan<R extends MemberRecord = MemberRecord> {
  /** The mode to write, when it is to change. */
  mode?: ModerationSpec['mode'];
  /** Each with the record it replaces, as read. */
  put: Array<ResolvedMember & { current?: R }>;
  /** Records to delete. */
  remove: Array<{ identityId: string; record: R }>;
  after: Published;
  /** Platform held changes from elsewhere that this publish keeps: the editor takes them on. */
  foreign: boolean;
}

/** Why a publish cannot write who may comment as the page asks: the owner must look first. */
export class ModerationConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModerationConflict';
  }
}

/**
 * The writes that apply the owner's edits since `base` (what the builder read or wrote when the
 * page was opened or last published) to what Platform holds now (`live`). Each edit is checked on
 * its own: one already on Platform is not written again, one whose record changed elsewhere since
 * `base` stops the publish, and changes made elsewhere to what the owner did not edit are kept.
 * Names are resolved to identities; one identity listed under two names is listed once, as moderator
 * if either says so. Members the editor does not show are kept. `unlisted` are the identities whose
 * record this builder deleted to give them a new role without writing the new one yet: their absence
 * is its own doing, not a change made elsewhere. Throws `ModerationConflict`.
 */
export function planModeration<R extends MemberRecord>(
  siteLabel: string,
  siteId: string,
  spec: ModerationSpec,
  resolved: readonly ResolvedMember[],
  base: Published,
  live: LiveModeration<R>,
  unlisted: ReadonlySet<string> = new Set(),
): ModerationPlan<R> {
  const site = `${siteLabel}.dash`;
  const changedElsewhere = (what: string): ModerationConflict =>
    new ModerationConflict(`${what} on ${site} was changed on Dash Platform since this builder read it, from another tab or browser. Open the site again to see what it holds now, make your changes, then publish.`);
  const wanted = new Map<string, ResolvedMember>();
  for (const member of resolved) {
    const shown = base.names.get(normalizeLabel(member.name));
    if (shown !== undefined && shown !== member.identityId) {
      throw new ModerationConflict(`${member.name}.dash belongs to another identity than when ${site} was opened here, so it was not listed. If you mean its new owner, take the name off in the Design panel and publish, then add it again and publish once more.`);
    }
    const had = wanted.get(member.identityId);
    if (!had || (had.role === 'commenter' && member.role === 'moderator')) wanted.set(member.identityId, member);
  }
  const put: ModerationPlan<R>['put'] = [];
  for (const member of wanted.values()) {
    const before = base.members.get(member.identityId);
    const now = live.records.get(member.identityId);
    if (before === member.role || now?.role === member.role) continue;
    if (now && now.role === undefined) throw new ModerationConflict(`${member.name}.dash is listed on ${site} in a way a newer builder wrote. Reload the builder to get the latest version, then publish.`);
    if (now?.role !== before && !(now === undefined && unlisted.has(member.identityId))) throw changedElsewhere(`Whether ${member.name}.dash may comment`);
    put.push({ ...member, ...(now ? { current: now } : {}) });
  }
  const remove: ModerationPlan<R>['remove'] = [];
  for (const identityId of new Set(base.names.values())) {
    if (wanted.has(identityId)) continue;
    const now = live.records.get(identityId);
    if (!now) continue;
    if (now.role !== base.members.get(identityId)) throw changedElsewhere('Who may comment');
    remove.push({ identityId, record: now });
  }
  const modeEdited = spec.mode !== base.mode;
  if (modeEdited && live.mode !== spec.mode && live.mode !== base.mode) throw changedElsewhere('Who may comment');
  const mode = modeEdited && spec.mode !== live.mode ? spec.mode : undefined;
  const members = rolesOf(live.records);
  for (const { identityId } of remove) members.delete(identityId);
  for (const member of put) members.set(member.identityId, member.role);
  const names = new Map<string, string>();
  for (const member of resolved) if (wanted.has(member.identityId)) names.set(normalizeLabel(member.name), member.identityId);
  const touched = new Set([...put.map((member) => member.identityId), ...remove.map((entry) => entry.identityId)]);
  const liveRoles = rolesOf(live.records);
  const foreign =
    (!modeEdited && live.mode !== base.mode) ||
    [...new Set([...liveRoles.keys(), ...base.members.keys()])].some((identity) => !touched.has(identity) && liveRoles.get(identity) !== base.members.get(identity) && wanted.get(identity)?.role !== liveRoles.get(identity));
  return {
    ...(mode ? { mode } : {}),
    put,
    remove,
    after: { label: normalizeLabel(siteLabel), siteId, polls: base.polls, mode: modeEdited ? spec.mode : live.mode, members, names },
    foreign,
  };
}
