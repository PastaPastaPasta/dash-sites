import { isHash } from './bytes.js';
import { MAX_CONTENT_URI_LENGTH, MAX_MANIFEST_CHUNKS } from './limits.js';
import { isValidLabel, normalizeLabel } from './names.js';

export type ContentRef =
  | { scheme: 'dash-manifest'; chunks: string[] }
  | { scheme: 'ipfs'; cid: string }
  /** The name is an alias: its site is the one of the primary name `name`, a DPNS normalizedLabel. */
  | { scheme: 'dash-name'; name: string };

const MANIFEST_PREFIX = 'dash-manifest:v1:';
const IPFS_PREFIX = 'ipfs://';
const NAME_PREFIX = 'dash-name:v1:';
const CID = /^[a-zA-Z0-9]{46,128}$/;

export function formatContentUri(ref: ContentRef): string {
  const uri = encode(ref);
  if (parseContentUri(uri) === undefined) throw new Error('content reference cannot be encoded');
  return uri;
}

function encode(ref: ContentRef): string {
  if (ref.scheme === 'ipfs') return `${IPFS_PREFIX}${ref.cid}`;
  if (ref.scheme === 'dash-name') return `${NAME_PREFIX}${ref.name}`;
  return `${MANIFEST_PREFIX}${ref.chunks.join(',')}`;
}

/** The site record version that added aliases. A record of an earlier version cannot be one. */
export const ALIAS_SITE_VERSION = 2;

/** The lowest site record version that holds `content`. */
export const siteVersion = (content?: string): number => (content !== undefined && parseContentUri(content)?.scheme === 'dash-name' ? ALIAS_SITE_VERSION : 1);

/** What a site record holds; undefined for content this version does not understand, or that the record is too old to hold. */
export function contentOf(site: { v: number; content: string }): ContentRef | undefined {
  const ref = parseContentUri(site.content);
  return ref?.scheme === 'dash-name' && site.v < ALIAS_SITE_VERSION ? undefined : ref;
}

/** Returns undefined for a URI this version does not understand. */
export function parseContentUri(uri: string): ContentRef | undefined {
  if (uri.length === 0 || uri.length > MAX_CONTENT_URI_LENGTH) return undefined;
  if (uri.startsWith(MANIFEST_PREFIX)) {
    const chunks = uri.slice(MANIFEST_PREFIX.length).split(',');
    if (chunks.length === 0 || chunks.length > MAX_MANIFEST_CHUNKS) return undefined;
    if (!chunks.every(isHash)) return undefined;
    if (new Set(chunks).size !== chunks.length) return undefined;
    return { scheme: 'dash-manifest', chunks };
  }
  if (uri.startsWith(IPFS_PREFIX)) {
    const cid = uri.slice(IPFS_PREFIX.length);
    if (!CID.test(cid)) return undefined;
    return { scheme: 'ipfs', cid };
  }
  if (uri.startsWith(NAME_PREFIX)) {
    const name = uri.slice(NAME_PREFIX.length);
    if (!isValidLabel(name) || normalizeLabel(name) !== name) return undefined;
    return { scheme: 'dash-name', name };
  }
  return undefined;
}
