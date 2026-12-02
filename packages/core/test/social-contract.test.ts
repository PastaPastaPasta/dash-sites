import { readFileSync } from 'node:fs';
import { DataContract, ensureInitialized } from '@dashevo/evo-sdk';
import { base58 } from '@scure/base';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEPLOYMENTS, DPNS_CONTRACT_ID, SOCIAL_DEPLOYMENTS } from '../src/config.js';
import { sha256Hex } from '../src/index.js';
import { fillSocialSchema, SITES_CONTRACT_PLACEHOLDER, SOCIAL_FORMATS, SOCIAL_LIMITS } from '../src/social.js';

const OWNER = base58.encode(new Uint8Array(32).fill(8));
const ID = base58.encode(new Uint8Array(32).fill(7));
const SITES = DEPLOYMENTS.testnet?.contractId as string;

interface Property {
  position: number;
  refersTo?: unknown;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  items?: Property;
  enum?: string[];
}
type DocumentTypeSchema = Record<string, unknown> & { properties: Record<string, Property>; required: string[] };
type Schemas = Record<string, DocumentTypeSchema>;

const templateText = (): string => readFileSync(new URL('../../../contract/dash-sites-social.v1.json', import.meta.url), 'utf8');
const template = (): Schemas => JSON.parse(templateText()) as Schemas;
const filled = (): Schemas => fillSocialSchema(template(), SITES) as Schemas;
const parse = (schemas: unknown, protocolVersion: number): DataContract =>
  DataContract.fromJSON({ $formatVersion: '1', id: ID, ownerId: OWNER, version: 1, documentSchemas: schemas } as never, true, protocolVersion as never);

/** The registered testnet contract, as `scripts/social-rehearsal.mjs register` left it. */
const registered = (): { id: string; ownerId: string; bytes: string } =>
  JSON.parse(readFileSync(new URL('./fixtures/social-testnet-contract.json', import.meta.url), 'utf8')) as { id: string; ownerId: string; bytes: string };

beforeAll(() => ensureInitialized());

describe('the dash-sites-social contract', () => {
  it('is accepted by Platform on protocols 14 and 15, updatable and not moderated', () => {
    for (const protocolVersion of [14, 15]) {
      const contract = parse(filled(), protocolVersion).toJSON() as { config: Record<string, unknown>; tokens: object; groups: object };
      expect(contract.config).toMatchObject({ readonly: false, canBeDeleted: false, keepsHistory: false, documentsKeepHistoryContractDefault: false });
      expect(contract.config.moderation ?? undefined).toBeUndefined();
      expect(contract.tokens).toEqual({});
      expect(contract.groups).toEqual({});
    }
  });

  it('keeps the terms an update can never change', () => {
    const terms = Object.fromEntries(
      Object.entries(template()).map(([name, { properties, ...rest }]) => [name, { ...rest, positions: Object.fromEntries(Object.entries(properties).map(([key, property]) => [key, property.position])) }]),
    );
    const name = { normalizedParentDomainName: 2, normalizedLabel: 3, label: 4 };
    expect(terms).toEqual({
      comment: {
        type: 'object',
        documentsMutable: false,
        canBeDeleted: true,
        transferable: 0,
        tradeMode: 0,
        additionalProperties: false,
        required: ['site', 'thread', 'normalizedParentDomainName', 'normalizedLabel', 'label', 'text', 'v', '$createdAt'],
        propertyConstraints: { labelOfName: { equal: ['label', { referenced: ['normalizedLabel', 'label'] }] } },
        indices: [
          { name: 'thread', properties: [{ site: 'asc' }, { thread: 'asc' }, { $createdAt: 'asc' }], rangeCountable: true },
          { name: 'site', properties: [{ site: 'asc' }, { $createdAt: 'asc' }] },
          { name: 'author', properties: [{ $ownerId: 'asc' }, { $createdAt: 'asc' }] },
        ],
        positions: { site: 0, thread: 1, ...name, text: 5, replyTo: 6, v: 7 },
      },
      hide: {
        type: 'object',
        documentsMutable: false,
        canBeDeleted: true,
        transferable: 0,
        tradeMode: 0,
        additionalProperties: false,
        required: ['site', 'v', '$createdAt'],
        propertyConstraints: { commentOrAuthor: { equal: [{ countPresent: ['comment', 'author'] }, 1] } },
        indices: [
          { name: 'comment', properties: [{ site: 'asc' }, { comment: 'asc' }], unique: true, skipIfAbsent: true },
          { name: 'author', properties: [{ site: 'asc' }, { author: 'asc' }], unique: true, skipIfAbsent: true },
        ],
        positions: { site: 0, comment: 1, author: 2, v: 3 },
      },
      poll: {
        type: 'object',
        documentsMutable: false,
        canBeDeleted: false,
        transferable: 0,
        tradeMode: 0,
        additionalProperties: false,
        required: ['site', 'slug', 'question', 'options', 'v', '$createdAt'],
        indices: [{ name: 'slug', properties: [{ site: 'asc' }, { slug: 'asc' }], unique: true }],
        positions: { site: 0, slug: 1, question: 2, options: 3, closesAt: 4, v: 5 },
      },
      vote: {
        type: 'object',
        documentsMutable: false,
        canBeDeleted: false,
        transferable: 0,
        tradeMode: 0,
        additionalProperties: false,
        required: ['poll', 'choice', 'normalizedParentDomainName', 'normalizedLabel', 'label', 'v', '$createdAt'],
        propertyConstraints: {
          labelOfName: { equal: ['label', { referenced: ['normalizedLabel', 'label'] }] },
          choiceOfPoll: { lessThan: ['choice', { count: { referenced: ['poll', 'options'] } }] },
          pollOpen: { anyOf: [{ absent: { referenced: ['poll', 'closesAt'] } }, { lessThan: ['$createdAt', { referenced: ['poll', 'closesAt'] }] }] },
        },
        indices: [
          { name: 'voter', properties: [{ poll: 'asc' }, { $ownerId: 'asc' }], unique: true },
          { name: 'tally', properties: [{ poll: 'asc' }, { choice: 'asc' }], countable: 'countable' },
        ],
        positions: { poll: 0, choice: 1, ...name, v: 5 },
      },
    });
  });

  it('checks writers, names and targets with these references, and refers to nothing else', () => {
    const owner = { $ownerId: '$ownerId' };
    const site = { type: 'permanentDocument', contractId: SITES, documentType: 'site' };
    const name = {
      type: 'deletableDocument',
      contractId: DPNS_CONTRACT_ID,
      documentType: 'domain',
      findBy: { normalizedParentDomainName: 'normalizedParentDomainName', normalizedLabel: '.' },
      where: owner,
    };
    const references = Object.fromEntries(
      Object.entries(filled()).flatMap(([type, { properties }]) => Object.entries(properties).flatMap(([key, property]) => (property.refersTo ? [[`${type}.${key}`, property.refersTo]] : []))),
    );
    expect(references).toEqual({
      'comment.site': site,
      'comment.normalizedLabel': name,
      'comment.replyTo': { type: 'deletableDocument', documentType: 'comment', where: { site: 'site', thread: 'thread' } },
      'hide.site': { ...site, where: owner },
      'hide.comment': { type: 'deletableDocument', documentType: 'comment', where: { site: 'site' } },
      'poll.site': { ...site, where: owner },
      'vote.poll': { type: 'permanentDocument', documentType: 'poll' },
      'vote.normalizedLabel': name,
    });
  });

  it('is a template for the dash-sites contract of each network', () => {
    expect(templateText().split(`"${SITES_CONTRACT_PLACEHOLDER}"`)).toHaveLength(4);
    expect(JSON.stringify(filled())).not.toContain(SITES_CONTRACT_PLACEHOLDER);
    expect(() => fillSocialSchema(template(), 'not-an-id')).toThrow();
    expect(() => fillSocialSchema({}, SITES)).toThrow(/names no dash-sites contract/);
  });

  it('is the schema its rules and costs were rehearsed on', () => {
    expect(sha256Hex(new TextEncoder().encode(JSON.stringify(template())))).toBe('23e5789975e21f8bf53659d88e35d679a9ce6725f08ca4fe3e4d1532092b60df');
  });

  it('is the contract registered on testnet, by the owner of the testnet dash-sites contract', () => {
    const { id, ownerId, bytes } = registered();
    expect(SOCIAL_DEPLOYMENTS.testnet?.contractId).toBe(id);
    const contract = DataContract.fromBase64(bytes, false, 14 as never);
    expect(contract.id.toBase58()).toBe(id);
    expect(contract.ownerId.toBase58()).toBe(ownerId);
    expect(ownerId).toBe('AkhihKhRLGjKB1WTdUG7BWrGnTaTTHcMzdSBsKSJ5GNm');
    expect((contract.toJSON() as { documentSchemas: unknown }).documentSchemas).toEqual(filled());
  });

  it('is not on mainnet', () => {
    expect(SOCIAL_DEPLOYMENTS.mainnet).toBeUndefined();
  });

  it('gives every document type a required format version, which nobody can write past the newest this code reads', () => {
    for (const [name, type] of Object.entries(template())) {
      expect(type.properties.v).toMatchObject({ type: 'integer', minimum: 1, maximum: 1 });
      expect(type.required).toContain('v');
      expect(SOCIAL_FORMATS[name as keyof typeof SOCIAL_FORMATS]).toBe(1);
    }
  });

  it('holds the limits the client checks', () => {
    const { comment, poll, vote } = template() as { comment: DocumentTypeSchema; poll: DocumentTypeSchema; vote: DocumentTypeSchema };
    expect(comment.properties.thread?.maxLength).toBe(SOCIAL_LIMITS.thread);
    expect(comment.properties.text?.maxLength).toBe(SOCIAL_LIMITS.text);
    expect(comment.properties.text).toMatchObject({ maxBytes: SOCIAL_LIMITS.textBytes });
    expect(poll.properties.slug?.maxLength).toBe(SOCIAL_LIMITS.slug);
    expect(poll.properties.question?.maxLength).toBe(SOCIAL_LIMITS.question);
    expect(poll.properties.options).toMatchObject({ minItems: SOCIAL_LIMITS.minOptions, maxItems: SOCIAL_LIMITS.maxOptions, items: { maxLength: SOCIAL_LIMITS.option } });
    expect(vote.properties.choice).toMatchObject({ minimum: 0, maximum: SOCIAL_LIMITS.maxOptions - 1 });
    for (const type of [comment, vote]) {
      expect(type.properties.normalizedParentDomainName?.enum).toEqual(['dash']);
      expect(type.properties.normalizedLabel?.maxLength).toBe(63);
    }
  });

  it('cannot give moderators a say without declaring moderation when it is created', () => {
    const moderated = filled();
    (moderated.comment as DocumentTypeSchema).moderatorAbilities = { delete: true };
    expect(() => parse(moderated, 15)).toThrow(/moderation/);
  });
});
