/**
 * The newest `v` of each `dash-sites-social` document type this code reads and writes. The contract
 * is read-only and takes any `v` from 1 to 255, so readers skip or refuse one they do not know
 * (docs/SOCIAL.md, "Newer formats"). docs/VERSIONING.md lists what each version means.
 */
export const SOCIAL_FORMATS = { comment: 1, settings: 1, member: 1, decision: 1, poll: 1, vote: 1 } as const;

export type SocialType = keyof typeof SOCIAL_FORMATS;

/** The limits of `contract/dash-sites-social.v2.json`, which Platform enforces too. */
export const SOCIAL_LIMITS = {
  thread: 63,
  text: 2000,
  /** UTF-8 bytes of a comment's text: Platform stores no string over 5120 bytes. */
  textBytes: 5120,
  slug: 63,
  question: 300,
  option: 100,
  minOptions: 2,
  maxOptions: 8,
  /** Largest `v` the contract takes: it is stored in one byte. */
  version: 255,
} as const;

/** `settings.mode`: who may comment on a site and what readers show. */
export const COMMENT_MODES = ['open', 'approve', 'invited'] as const;
export type CommentMode = (typeof COMMENT_MODES)[number];

/** `member.role`, from 1. */
export const MEMBER_ROLES = ['moderator', 'commenter'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

/** `decision.state`, from 1. */
export const DECISION_STATES = ['hide', 'show'] as const;
export type DecisionState = (typeof DECISION_STATES)[number];
