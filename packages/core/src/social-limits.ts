/**
 * The newest `v` of each `dash-sites-social` document type this code reads and writes. A reader
 * refuses a newer one rather than misreading it. docs/VERSIONING.md lists what each version means.
 */
export const SOCIAL_FORMATS = { comment: 1, hide: 1, poll: 1, vote: 1 } as const;

export type SocialType = keyof typeof SOCIAL_FORMATS;

/** The limits of `contract/dash-sites-social.v1.json`, which Platform enforces too. */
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
} as const;
