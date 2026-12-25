import { ALIAS_SITE_VERSION, parseContentUri, type ContentRef } from './content.js';
import { isNewer, type FormatName } from './formats.js';
import { parseName } from './names.js';
import type { DomainRecord, PlatformReader, ProofMeta, PublishedSite, SiteRecord } from './platform.js';
import type { ChunkSource } from './reader.js';

interface Named {
  normalized: string;
  meta: ProofMeta;
}

interface Owned extends Named {
  /** The one host label a name is served under: the registered label, lowercased. */
  canonicalLabel: string;
  /** The identity that owns the name. A site shown for the name is the record this identity wrote. */
  ownerId: string;
  domain: DomainRecord;
}

/** The name an alias leads to, as Platform held it when the alias was resolved. */
export interface Primary {
  /** Its canonical label, or the normalized one when nobody has registered it. */
  label: string;
  /** Visitors are sent on only to `ok` and `unsupported`; `alias` is a name that is itself an alias, which is never followed. */
  status: 'ok' | 'unsupported' | 'no-site' | 'unregistered' | 'alias';
}

/** What a content URI other than an alias holds. */
export type SiteContent = Exclude<ContentRef, { scheme: 'dash-name' }>;

export type Resolution =
  | { status: 'invalid' }
  | ({ status: 'unregistered' } & Named)
  | ({ status: 'no-site' } & Owned)
  /** `newer`: a later version of this code reads it. `unknown`: content this project does not define. */
  | ({ status: 'unsupported'; reason: 'newer' | 'unknown'; site: PublishedSite } & Owned)
  /** The name has no site of its own: its owner made it an alias of `primary`. */
  | ({ status: 'alias'; site: PublishedSite; primary: Primary } & Owned)
  | ({ status: 'ok'; site: PublishedSite; content: SiteContent } & Owned);

/** Whether `site` is the record a name shows: its owner's, written since the name came to that owner. */
export const isCurrent = (domain: DomainRecord, site: SiteRecord): boolean => site.ownerId === domain.ownerId && site.updatedAt >= domain.transferredAt;

/**
 * Resolves a name with one proved read: its DPNS domain, the site record written by the identity
 * that owns the domain, and with `preload` the first chunks stored under that record. Platform
 * takes a site record only from the name's owner, but the record outlives that ownership, so this
 * read checks the owner again: it looks the record up by the domain's owner, and one proof covers
 * the domain and the record as the same block holds them. A name that changes hands shows nothing of the previous owner from that block on, and a
 * name that comes back to an identity does not bring back what it published before.
 *
 * An alias costs a second proved read, of the name it leads to. That name is not followed further.
 */
export async function resolveName(reader: PlatformReader, input: string, options: { preload?: boolean } = {}): Promise<Resolution> {
  const name = parseName(input);
  if (!name) return { status: 'invalid' };
  const found = await readName(reader, name.normalized, options.preload);
  if (!('alias' in found)) return found;
  const { alias, ...resolution } = found;
  const primary = await readName(reader, alias);
  if ('alias' in primary) return { ...resolution, primary: { label: primary.canonicalLabel, status: 'alias' } };
  return { ...resolution, primary: { label: 'canonicalLabel' in primary ? primary.canonicalLabel : alias, status: primary.status } };
}

type Found = Exclude<Resolution, { status: 'alias' | 'invalid' }>;
type FoundAlias = Omit<Extract<Resolution, { status: 'alias' }>, 'primary'> & { alias: string };

/** One name as one block holds it. An alias comes back with the normalized name it leads to, unread. */
async function readName(reader: PlatformReader, normalized: string, preload?: boolean): Promise<Found | FoundAlias> {
  const { value, meta } = await reader.getName(normalized, preload);
  if (!value) return { status: 'unregistered', normalized, meta };
  const { domain, site } = value;
  if (domain.normalizedLabel !== normalized) throw new Error('DPNS answered with a different name');
  if (site && (site.normalizedLabel !== normalized || site.ownerId !== domain.ownerId)) throw new Error('Platform answered with a different site');
  const base = { normalized, domain, canonicalLabel: domain.label.toLowerCase(), ownerId: domain.ownerId, meta };
  if (!site || !isCurrent(domain, site)) return { status: 'no-site', ...base };
  const published = { ...site, content: site.content ?? '' };
  if (isNewer('site', site.v)) return { status: 'unsupported', reason: 'newer', ...base, site: published };
  if (site.content === undefined) return { status: 'no-site', ...base };
  const content = parseContentUri(site.content);
  if (!content || (content.scheme === 'dash-name' && site.v < ALIAS_SITE_VERSION)) {
    return { status: 'unsupported', reason: contentUriIsNewer(site.content) ? 'newer' : 'unknown', ...base, site: published };
  }
  if (content.scheme === 'dash-name') return { status: 'alias', ...base, site: published, alias: content.name };
  return { status: 'ok', ...base, site: published, content };
}

/** Where the chunks of a resolved site are read from. */
export const siteChunks = (reader: PlatformReader, resolution: Extract<Resolution, { status: 'ok' }>): ChunkSource => (hashes) => reader.getChunks(resolution.site.id, hashes);

const URI_FORMATS: Record<string, FormatName> = { manifest: 'contentUri', name: 'aliasUri' };

/** Whether a content URI is a `dash-manifest` or `dash-name` form of a later version than this code reads. */
function contentUriIsNewer(uri: string): boolean {
  const [, form = '', version] = /^dash-(manifest|name):v([1-9][0-9]{0,8}):/.exec(uri) ?? [];
  const format = URI_FORMATS[form];
  return format !== undefined && isNewer(format, Number(version));
}

/** The label a visitor of an alias is sent to; undefined for any other name, and for an alias that leads to no site. */
export function aliasTarget(resolution: Resolution): string | undefined {
  if (resolution.status !== 'alias') return undefined;
  const { label, status } = resolution.primary;
  return status === 'ok' || status === 'unsupported' ? label : undefined;
}

/** Why an alias leads to no site, as plain text. */
export function brokenAlias(primary: Primary): string {
  const name = `${primary.label}.dash`;
  if (primary.status === 'unregistered') return `It is an alias of ${name}, which is not registered.`;
  if (primary.status === 'alias') return `It is an alias of ${name}, which is itself an alias. An alias has to name the site directly.`;
  return `It is an alias of ${name}, which has no site.`;
}

/**
 * What a browser's storage for a name belongs to. When it changes, the name has changed hands, and
 * a host clears what the previous owner's site stored.
 */
export const ownerEpoch = (resolution: Resolution): string => ('ownerId' in resolution ? `${resolution.ownerId}.${resolution.domain.transferredAt}` : '');

/**
 * What a host tells a site about a name: the answer of `site.json` and `resolve/<name>` under
 * `HOST_API`, the same whether a gateway or the visitor's own browser did the proving.
 */
export function describeResolution(resolution: Resolution, network: string): Record<string, unknown> {
  if (resolution.status === 'invalid') return { status: 'invalid' };
  const out: Record<string, unknown> = {
    status: resolution.status,
    network,
    normalized: resolution.normalized,
    proof: { height: resolution.meta.height, timeMs: resolution.meta.timeMs },
  };
  if (resolution.status === 'unregistered') return out;
  out.name = `${resolution.canonicalLabel}.dash`;
  out.ownerId = resolution.ownerId;
  out.domainId = resolution.domain.id;
  out.transferredAt = resolution.domain.transferredAt;
  if (resolution.status === 'no-site') return out;
  if (resolution.status === 'unsupported') out.reason = resolution.reason;
  if (resolution.status === 'alias') out.primary = { name: `${resolution.primary.label}.dash`, status: resolution.primary.status };
  out.site = { id: resolution.site.id, revision: resolution.site.revision, updatedAt: resolution.site.updatedAt, content: resolution.site.content };
  return out;
}

/** The proved facts a host attaches to every file of a site. The extension compares them with its own answer. */
export function dashHeaders(resolution: Extract<Resolution, { status: 'ok' }>): Record<string, string> {
  return {
    'X-Dash-Name': `${resolution.canonicalLabel}.dash`,
    'X-Dash-Owner': resolution.ownerId,
    'X-Dash-Site-Revision': String(resolution.site.revision),
    'X-Dash-Content': resolution.site.content,
    'X-Dash-Proof-Height': String(resolution.meta.height),
  };
}
