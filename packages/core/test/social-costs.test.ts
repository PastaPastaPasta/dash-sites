import { readFileSync } from 'node:fs';
import { DataContract, documentCreateCost, ensureInitialized } from '@dashevo/evo-sdk';
import { base58 } from '@scure/base';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEPLOYMENTS } from '../src/config.js';
import { commentCredits, pollCredits, SOCIAL_CREDITS_PER_BYTE, SOCIAL_MEASURED } from '../src/social-costs.js';
import { fillSocialSchema } from '../src/social.js';

const contract = (): DataContract => {
  const template = JSON.parse(readFileSync(new URL('../../../contract/dash-sites-social.v2.json', import.meta.url), 'utf8')) as unknown;
  const id = base58.encode(new Uint8Array(32).fill(7));
  return DataContract.fromJSON({ $formatVersion: '1', id, ownerId: id, version: 1, documentSchemas: fillSocialSchema(template, DEPLOYMENTS.testnet?.contractId as string) } as never, true, 15 as never);
};
const known = (type: string, fields: Record<string, { length?: number; present?: boolean }>): number => documentCreateCost(contract(), type, { fields }, 15 as never).totalCredits.knownValues;

beforeAll(() => ensureInitialized());

describe('what social writes cost', () => {
  it('adds per byte of a document\'s fields what Drive\'s own estimate adds', () => {
    for (const [type, field] of [
      ['comment', 'text'],
      ['poll', 'question'],
    ] as const) {
      const rate = (known(type, { [field]: { length: 300 } }) - known(type, { [field]: { length: 100 } })) / 200;
      expect(Number(SOCIAL_CREDITS_PER_BYTE) / rate, type).toBeGreaterThan(0.9);
      expect(Number(SOCIAL_CREDITS_PER_BYTE) / rate, type).toBeLessThan(1.15);
    }
  });

  it('estimates from the fields: no less than measured, and more for a longer comment or poll', () => {
    const short = { text: 'A stranger comments.', thread: '/rehearsal/mx8am74d', label: 'rawpath2026' };
    expect(commentCredits(short)).toBe(SOCIAL_MEASURED.comment.later);
    expect(commentCredits(short, 'firstOnSite')).toBe(SOCIAL_MEASURED.comment.firstOnSite);
    const long = commentCredits({ ...short, text: 'x'.repeat(2000) });
    expect(Number(long) / 1e11).toBeGreaterThan(0.00125);
    expect(commentCredits({ ...short, text: '中'.repeat(100) })).toBeGreaterThan(commentCredits({ ...short, text: 'x'.repeat(100) }));
    expect(commentCredits({ ...short, reply: true })).toBeGreaterThan(commentCredits(short));
    const poll = { question: 'Does the rehearsal pass?', options: ['yes', 'no'], slug: 'rehearsal-mx8am74d' };
    expect(pollCredits(poll)).toBe(SOCIAL_MEASURED.poll.credits);
    const options = Array.from({ length: 8 }, (_, i) => `option ${i}`.padEnd(40, '.'));
    const big = pollCredits({ question: 'q'.repeat(300), options, slug: 'p-0123456789ab', closesAt: 1 });
    expect(Number(big)).toBeGreaterThan(known('poll', { question: { length: 300 }, options: { length: 8 }, slug: { length: 14 }, closesAt: { present: true } }));
    expect(Number(long)).toBeGreaterThan(known('comment', { text: { length: 2000 }, thread: { length: 19 }, normalizedLabel: { length: 11 }, label: { length: 11 }, replyTo: { present: false } }));
  });
});
