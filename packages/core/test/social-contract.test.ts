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

const templateText = (): string => readFileSync(new URL('../../../contract/dash-sites-social.v2.json', import.meta.url), 'utf8');
const template = (): Schemas => JSON.parse(templateText()) as Schemas;
const filled = (): Schemas => fillSocialSchema(template(), SITES) as Schemas;
const parse = (schemas: unknown, protocolVersion: number): DataContract =>
  DataContract.fromJSON({ $formatVersion: '1', id: ID, ownerId: OWNER, version: 1, documentSchemas: schemas } as never, true, protocolVersion as never);

/** The registered testnet contract, as `scripts/social-rehearsal.mjs register` left it. */
const registered = (): { id: string; ownerId: string; bytes: string } =>
  JSON.parse(readFileSync(new URL('./fixtures/social-testnet-contract.json', import.meta.url), 'utf8')) as { id: string; ownerId: string; bytes: string };

beforeAll(() => ensureInitialized());

describe('the dash-sites-social contract', () => {
  it('is accepted by Platform on protocols 14 and 15, read-only when registered, and not moderated', () => {
    for (const protocolVersion of [14, 15]) {
      const contract = parse(filled(), protocolVersion).toJSON() as { config: Record<string, unknown>; tokens: object; groups: object };
      expect(contract.config).toMatchObject({ canBeDeleted: false, keepsHistory: false, documentsKeepHistoryContractDefault: false });
      expect(contract.config.moderation ?? undefined).toBeUndefined();
      expect(contract.tokens).toEqual({});
      expect(contract.groups).toEqual({});
      const locked = DataContract.fromJSON({ $formatVersion: '1', id: ID, ownerId: OWNER, version: 1, documentSchemas: filled(), config: { $formatVersion: '1', readonly: true } } as never, true, protocolVersion as never);
      expect((locked.toJSON() as { config: { readonly: boolean } }).config.readonly).toBe(true);
    }
  });

  it('keeps the terms nobody can ever change', () => {
    const terms = Object.fromEntries(
      Object.entries(template()).map(([name, { properties, ...rest }]) => [name, { ...rest, positions: Object.fromEntries(Object.entries(properties).map(([key, property]) => [key, property.position])) }]),
    );
    const name = { normalizedParentDomainName: 2, normalizedLabel: 3, label: 4 };
    const owned = { transferable: 0, tradeMode: 0, additionalProperties: false, type: 'object' };
    const labelOfName = { equal: ['label', { referenced: ['normalizedLabel', 'label'] }] };
    expect(terms).toEqual({
      comment: {
        ...owned,
        documentsMutable: false,
        canBeDeleted: true,
        required: ['site', 'thread', 'normalizedParentDomainName', 'normalizedLabel', 'label', 'text', 'v', '$createdAt'],
        propertyConstraints: {
          labelOfName,
          invitedOnly: {
            ifThen: [
              { greaterThan: [{ countOf: ['settings', { site: 'site', mode: 2 }] }, 0] },
              {
                anyOf: [
                  { equal: ['$ownerId', { referenced: ['site', '$ownerId'] }] },
                  { greaterThan: [{ add: [{ countOf: ['member', { site: 'site', identity: '$ownerId', role: 1 }] }, { countOf: ['member', { site: 'site', identity: '$ownerId', role: 2 }] }] }, 0] },
                ],
              },
            ],
          },
        },
        indices: [
          { name: 'thread', properties: [{ site: 'asc' }, { thread: 'asc' }, { $createdAt: 'asc' }], rangeCountable: true },
          { name: 'site', properties: [{ site: 'asc' }, { $createdAt: 'asc' }] },
          { name: 'author', properties: [{ $ownerId: 'asc' }, { $createdAt: 'asc' }] },
        ],
        positions: { site: 0, thread: 1, ...name, text: 5, replyTo: 6, v: 7 },
      },
      settings: {
        ...owned,
        documentsMutable: true,
        canBeDeleted: true,
        required: ['site', 'mode', 'v', '$createdAt', '$updatedAt'],
        indices: [
          { name: 'site', properties: [{ site: 'asc' }], unique: true },
          { name: 'mode', properties: [{ site: 'asc' }, { mode: 'asc' }], countable: 'countable' },
        ],
        positions: { site: 0, mode: 1, v: 2 },
      },
      member: {
        ...owned,
        documentsMutable: true,
        canBeDeleted: true,
        immutable: ['site', 'identity'],
        required: ['site', 'identity', 'role', 'v', '$createdAt', '$updatedAt'],
        indices: [
          { name: 'identity', properties: [{ site: 'asc' }, { identity: 'asc' }], unique: true },
          { name: 'role', properties: [{ site: 'asc' }, { identity: 'asc' }, { role: 'asc' }], countable: 'countable' },
        ],
        positions: { site: 0, identity: 1, role: 2, v: 3 },
      },
      decision: {
        ...owned,
        documentsMutable: true,
        canBeDeleted: true,
        required: ['site', 'state', 'v', '$createdAt', '$updatedAt'],
        dependentRequired: { comment: ['thread'], thread: ['comment'] },
        propertyConstraints: { commentOrAuthor: { equal: [{ countPresent: ['comment', 'author'] }, 1] } },
        indices: [
          { name: 'comment', properties: [{ site: 'asc' }, { thread: 'asc' }, { $ownerId: 'asc' }, { comment: 'asc' }], unique: true, skipIfAbsent: true },
          { name: 'author', properties: [{ site: 'asc' }, { $ownerId: 'asc' }, { author: 'asc' }], unique: true, skipIfAbsent: true },
        ],
        positions: { site: 0, thread: 1, comment: 2, author: 3, state: 4, v: 5 },
      },
      poll: {
        ...owned,
        documentsMutable: false,
        canBeDeleted: false,
        required: ['site', 'slug', 'question', 'options', 'v', '$createdAt'],
        indices: [{ name: 'slug', properties: [{ site: 'asc' }, { slug: 'asc' }], unique: true }],
        positions: { site: 0, slug: 1, question: 2, options: 3, closesAt: 4, v: 5 },
      },
      vote: {
        ...owned,
        documentsMutable: false,
        canBeDeleted: false,
        required: ['poll', 'choice', 'normalizedParentDomainName', 'normalizedLabel', 'label', 'v', '$createdAt'],
        propertyConstraints: {
          labelOfName,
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
      'settings.site': { ...site, where: owner },
      'member.site': { ...site, where: owner },
      'member.identity': { type: 'identity' },
      'decision.site': { anyOf: [{ ...site, where: owner }, { type: 'deletableDocument', documentType: 'member', findBy: { site: '.', identity: '$ownerId' }, where: { role: { const: 1 } } }] },
      'decision.comment': { type: 'deletableDocument', documentType: 'comment', where: { site: 'site', thread: 'thread' } },
      'poll.site': { ...site, where: owner },
      'vote.poll': { type: 'permanentDocument', documentType: 'poll' },
      'vote.normalizedLabel': name,
    });
  });

  it('is a template for the dash-sites contract of each network', () => {
    expect(templateText().split(`"${SITES_CONTRACT_PLACEHOLDER}"`)).toHaveLength(6);
    expect(JSON.stringify(filled())).not.toContain(SITES_CONTRACT_PLACEHOLDER);
    expect(() => fillSocialSchema(template(), 'not-an-id')).toThrow();
    expect(() => fillSocialSchema({}, SITES)).toThrow(/names no dash-sites contract/);
  });

  it('is the schema its rules and costs were rehearsed on', () => {
    expect(sha256Hex(new TextEncoder().encode(JSON.stringify(template())))).toBe('c40d0d66dd2538572750aa9c326515ebcd7912f3ffcf03af7d42d5ef50a2ba82');
  });

  it('is the contract registered on testnet, read-only, by the owner of the testnet dash-sites contract', () => {
    const { id, ownerId, bytes } = registered();
    expect(SOCIAL_DEPLOYMENTS.testnet?.contractId).toBe(id);
    const contract = DataContract.fromBase64(bytes, false, 14 as never);
    expect(contract.id.toBase58()).toBe(id);
    expect(contract.ownerId.toBase58()).toBe(ownerId);
    expect(ownerId).toBe('AkhihKhRLGjKB1WTdUG7BWrGnTaTTHcMzdSBsKSJ5GNm');
    const json = contract.toJSON() as { documentSchemas: unknown; version: number; config: { readonly: boolean } };
    expect(json.documentSchemas).toEqual(filled());
    expect(json.config.readonly).toBe(true);
    expect(json.version).toBe(1);
  });

  it('is not on mainnet', () => {
    expect(SOCIAL_DEPLOYMENTS.mainnet).toBeUndefined();
  });

  it('gives every document type a required format version, which the contract does not cap below what one byte holds', () => {
    for (const [name, type] of Object.entries(template())) {
      expect(type.properties.v).toMatchObject({ type: 'integer', minimum: 1, maximum: SOCIAL_LIMITS.version });
      expect(type.required).toContain('v');
      expect(SOCIAL_FORMATS[name as keyof typeof SOCIAL_FORMATS]).toBe(1);
    }
    expect(Object.keys(SOCIAL_FORMATS).sort()).toEqual(Object.keys(template()).sort());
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
