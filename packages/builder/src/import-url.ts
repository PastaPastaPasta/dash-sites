import { Gunzip, unzipSync } from 'fflate';
import { MAX_FILES, MAX_SITE_BYTES } from '@dash-sites/core';
import type { RawFile } from './files.js';

export interface ImportProgress {
  phase: 'listing' | 'fetching' | 'unpacking';
  /** Files fetched so far. */
  done: number;
  total?: number;
}

export interface ImportOptions {
  fetch?: typeof fetch;
  signal?: AbortSignal;
  onProgress?(progress: ImportProgress): void;
  maxFiles?: number;
  maxBytes?: number;
  concurrency?: number;
}

export type ImportKind = 'zip' | 'tar' | 'github' | 'ipfs' | 'website';

export interface ImportedSite {
  /** Paths are relative to the site's root, with no leading slash. */
  files: RawFile[];
  /** What the address was understood as: `GitHub repository alice/site, branch main, folder docs`. */
  source: string;
  kind: ImportKind;
  /** What the owner should know: files left out, links that led nowhere, a folder chosen for them. */
  notes: string[];
}

export class ImportError extends Error {
  constructor(
    readonly reason: 'invalid' | 'blocked' | 'not-found' | 'too-large' | 'empty' | 'failed',
    message: string,
  ) {
    super(message);
    this.name = 'ImportError';
  }
}

/** Gateways asked for an IPFS folder as one archive, in order. Each serves it to any page. */
export const IPFS_IMPORT_GATEWAYS = ['ipfs.filebase.io', 'gateway.pinata.cloud', '4everland.io', 'ipfs.io', 'dweb.link'];
/** Folders a site generator writes its output to. */
const OUTPUT_FOLDERS = ['docs', 'dist', 'build', 'public', '_site', 'out'];
const MAX_NOTES = 20;
const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,})$/;

type Source =
  | { kind: 'github'; owner: string; repo: string; rest: string[] }
  | { kind: 'ipfs'; cid: string; path: string; gateway?: string }
  | { kind: 'zip' | 'tar' | 'website'; url: URL };

/** A part of an address with its `%20`s read, or nothing when it is not properly written. */
function unescaped(part: string): string | undefined {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
}

const isLocal = (url: URL): boolean => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

function parseSource(input: string): Source | undefined {
  const value = input.trim();
  const ssh = /^git@github\.com:([\w.-]+)\/([\w.-]+?)(?:\.git)?$/i.exec(value);
  if (ssh) return { kind: 'github', owner: ssh[1] as string, repo: ssh[2] as string, rest: [] };
  const ipfs = /^ipfs:\/\/([A-Za-z0-9]+)(\/.*)?$/.exec(value);
  if (ipfs) return CID.test(ipfs[1] as string) ? { kind: 'ipfs', cid: ipfs[1] as string, path: (ipfs[2] ?? '').replace(/^\/+|\/+$/g, '') } : undefined;
  if (value === '' || /\s/.test(value)) return undefined;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return undefined;
  }
  if (url.username || url.password || (!url.hostname.includes('.') && !isLocal(url))) return undefined;
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal(url))) return undefined;
  url.hash = '';
  const parts = url.pathname.split('/').filter(Boolean);
  if (url.hostname === 'github.com' || url.hostname === 'www.github.com') {
    const [owner, repo, marker, ...rest] = parts;
    if (!owner || !repo || (marker !== undefined && marker !== 'tree')) return undefined;
    const decoded = rest.map(unescaped);
    return decoded.includes(undefined) ? undefined : { kind: 'github', owner, repo: repo.replace(/\.git$/, ''), rest: decoded as string[] };
  }
  const subdomain = /^([a-z0-9]+)\.ipfs\.(.+)$/i.exec(url.hostname);
  if (subdomain && CID.test(subdomain[1] as string)) return { kind: 'ipfs', cid: subdomain[1] as string, path: parts.join('/'), gateway: subdomain[2] };
  if (parts[0] === 'ipfs' && CID.test(parts[1] ?? '')) return { kind: 'ipfs', cid: parts[1] as string, path: parts.slice(2).join('/'), gateway: url.host };
  if (/\.zip$/i.test(url.pathname)) return { kind: 'zip', url };
  if (/\.(tar|tar\.gz|tgz)$/i.test(url.pathname)) return { kind: 'tar', url };
  return { kind: 'website', url };
}

/** What an address would be fetched as, for the builder to say while it is typed. Nothing for what is not an address. */
export function describeSource(input: string): { kind: ImportKind; label: string } | undefined {
  const source = parseSource(input);
  if (!source) return undefined;
  if (source.kind === 'github') return { kind: 'github', label: `GitHub repository ${source.owner}/${source.repo}` };
  if (source.kind === 'ipfs') return { kind: 'ipfs', label: `IPFS ${source.cid.slice(0, 12)}…` };
  return { kind: source.kind, label: source.kind === 'website' ? `the website at ${source.url.host}` : `the archive at ${source.url.host}` };
}

interface Run {
  fetch: typeof fetch;
  signal?: AbortSignal;
  maxFiles: number;
  maxBytes: number;
  concurrency: number;
  notes: string[];
  dropped: number;
  progress(progress: ImportProgress): void;
}

const blocked = (host: string): ImportError =>
  new ImportError('blocked', `${host} does not let other websites read its files, so this page cannot copy it. Use a link to a .zip of the site, a GitHub repository, a GitHub Pages address or an IPFS address instead.`);

function note(run: Run, text: string): void {
  if (run.notes.length < MAX_NOTES) run.notes.push(text);
  else run.dropped += 1;
}

const notesOf = (run: Run): string[] => (run.dropped > 0 ? [...run.notes, `And ${run.dropped} more.`] : run.notes);

function stopIfAborted(run: Run): void {
  if (run.signal?.aborted) throw new ImportError('failed', 'Stopped.');
}

/** Fetches one address. A request the browser refuses outright becomes `undefined`: the server did not allow it to be read. */
async function get(run: Run, url: string, headers?: Record<string, string>): Promise<Response | undefined> {
  stopIfAborted(run);
  try {
    return await run.fetch(url, { signal: run.signal, mode: 'cors', credentials: 'omit', redirect: 'follow', ...(headers ? { headers } : {}) });
  } catch (error) {
    stopIfAborted(run);
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}

function joined(parts: Uint8Array[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

/** The body of a response, given up as soon as it is larger than what the site still has room for. */
async function bytesOf(run: Run, response: Response, held: number): Promise<Uint8Array> {
  const room = run.maxBytes - held;
  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > room) throw tooLarge(run);
    return bytes;
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return joined(parts, size);
    size += value.length;
    if (size > room) {
      void reader.cancel().catch(() => undefined);
      throw tooLarge(run);
    }
    parts.push(value);
  }
}

const tooLarge = (run: Run): ImportError => new ImportError('too-large', `That site is larger than a Dash Site may be: ${Math.round(run.maxBytes / 1048576)} MB and ${run.maxFiles.toLocaleString('en-US')} files at most.`);

/** Runs `work` over `items`, a few at a time. */
async function pool<T>(run: Run, items: T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      stopIfAborted(run);
      try {
        await work(items[next++] as T);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(run.concurrency, items.length) }, worker));
}

/** A path inside an archive as a site path, or nothing when it could not be one. */
function archivePath(path: string): string | undefined {
  const parts = path.replace(/\\/g, '/').split('/').filter((part) => part !== '' && part !== '.');
  if (parts.length === 0 || parts.some((part) => part === '..' || /[\u0000-\u001f\u007f]/.test(part))) return undefined;
  return parts.join('/');
}

const text = new TextDecoder();
const cString = (bytes: Uint8Array, start: number, length: number): string => {
  const field = bytes.subarray(start, start + length);
  const end = field.indexOf(0);
  return text.decode(end < 0 ? field : field.subarray(0, end));
};

/** The `path` of a pax extended header, whose records are `<length> <key>=<value>\n`. */
function paxPath(bytes: Uint8Array): string | undefined {
  let offset = 0;
  while (offset < bytes.length) {
    const space = bytes.indexOf(32, offset);
    if (space < 0) break;
    const length = Number(text.decode(bytes.subarray(offset, space)));
    if (!Number.isInteger(length) || length <= 0 || offset + length > bytes.length) break;
    const record = text.decode(bytes.subarray(space + 1, offset + length - 1));
    if (record.startsWith('path=')) return record.slice(5);
    offset += length;
  }
  return undefined;
}

/** The regular files of a tar archive. Long names are read from GNU and pax headers; everything else is passed over. */
export function untar(bytes: Uint8Array, limits: { maxFiles: number; maxBytes: number }): RawFile[] {
  const files: RawFile[] = [];
  let total = 0;
  let longName: string | undefined;
  for (let offset = 0; offset + 512 <= bytes.length; ) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = parseInt(cString(header, 124, 12).trim() || '0', 8);
    const start = offset + 512;
    if (!Number.isFinite(size) || size < 0 || start + size > bytes.length) throw new ImportError('failed', 'That archive is damaged or incomplete.');
    const data = bytes.subarray(start, start + size);
    const type = String.fromCharCode(header[156] ?? 0);
    if (type === 'L') longName = cString(data, 0, data.length);
    else if (type === 'x') longName = paxPath(data) ?? longName;
    else {
      if (type === '0' || type === '\0' || type === '7') {
        const prefix = cString(header, 345, 155);
        const name = cString(header, 0, 100);
        const path = archivePath(longName ?? (prefix ? `${prefix}/${name}` : name));
        total += size;
        if (files.length >= limits.maxFiles || total > limits.maxBytes) throw new ImportError('too-large', 'That archive unpacks to more than a Dash Site may hold.');
        if (path && !name.endsWith('/')) files.push({ path, bytes: data.slice() });
      }
      if (type !== 'g') longName = undefined;
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  return files;
}

function unzip(bytes: Uint8Array, limits: { maxFiles: number; maxBytes: number }): RawFile[] {
  let count = 0;
  let total = 0;
  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(bytes, {
      filter: (file) => {
        if (file.name.endsWith('/')) return false;
        count += 1;
        total += file.originalSize;
        if (count > limits.maxFiles || total > limits.maxBytes) throw new ImportError('too-large', 'That archive unpacks to more than a Dash Site may hold.');
        return true;
      },
    });
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError('failed', 'That .zip is damaged or is not a .zip.');
  }
  return Object.entries(unpacked).flatMap(([name, data]) => {
    const path = archivePath(name);
    return path ? [{ path, bytes: data }] : [];
  });
}

const GZIP_STEP = 65536;

/** Unpacks gzip a slice at a time, so an archive that expands past `limit` is given up before it fills memory. */
function gunzipWithin(bytes: Uint8Array, limit: number, run: Run): Uint8Array {
  const parts: Uint8Array[] = [];
  let size = 0;
  const stream = new Gunzip((chunk) => {
    size += chunk.length;
    if (size > limit) throw tooLarge(run);
    parts.push(chunk);
  });
  try {
    for (let at = 0; at < bytes.length; at += GZIP_STEP) stream.push(bytes.subarray(at, at + GZIP_STEP), at + GZIP_STEP >= bytes.length);
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError('failed', 'That archive is damaged or incomplete.');
  }
  return joined(parts, size);
}

function unpack(bytes: Uint8Array, kind: 'zip' | 'tar', run: Run): RawFile[] {
  run.progress({ phase: 'unpacking', done: 0 });
  if (kind === 'zip') return unzip(bytes, run);
  let tar = bytes;
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    tar = gunzipWithin(bytes, run.maxBytes * 2, run);
  }
  return untar(tar, run);
}

async function importArchive(run: Run, url: URL, kind: 'zip' | 'tar'): Promise<ImportedSite> {
  const response = await get(run, url.href);
  if (!response) throw blocked(url.host);
  if (response.status === 404) throw new ImportError('not-found', `There is no file at ${url.host}${url.pathname}.`);
  if (!response.ok) throw new ImportError('failed', `${url.host} answered with an error (${response.status}).`);
  const files = unpack(await bytesOf(run, response, 0), kind, run);
  if (files.length === 0) throw new ImportError('empty', 'That archive holds no files.');
  return { files, source: `the archive at ${url.host}${url.pathname}`, kind, notes: notesOf(run) };
}

interface TreeEntry {
  path: string;
  type: string;
}

async function github<T>(run: Run, path: string, what: string): Promise<T | 'missing'> {
  const response = await get(run, `https://api.github.com${path}`, { Accept: 'application/vnd.github+json' });
  if (!response) throw new ImportError('failed', 'GitHub could not be reached. Check your connection and try again.');
  if (response.status === 404) return 'missing';
  if (response.status === 403 || response.status === 429) throw new ImportError('failed', 'GitHub is not taking more requests from your network for now. Try again in an hour, or use a link to a .zip of the site.');
  if (!response.ok) throw new ImportError('failed', `GitHub answered with an error (${response.status}) for ${what}.`);
  return (await response.json()) as T;
}

async function importGithub(run: Run, source: Extract<Source, { kind: 'github' }>): Promise<ImportedSite> {
  const { owner, repo } = source;
  const api = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const missing = new ImportError('not-found', `There is no public GitHub repository ${owner}/${repo}.`);
  run.progress({ phase: 'listing', done: 0 });
  let ref: string;
  let folder: string;
  if (source.rest.length === 0) {
    const info = await github<{ default_branch?: string }>(run, api, 'the repository');
    if (info === 'missing' || !info.default_branch) throw missing;
    ref = info.default_branch;
    folder = '';
  } else {
    ref = source.rest[0] as string;
    folder = source.rest.slice(1).join('/');
  }
  const treeOf = (name: string) => github<{ tree?: TreeEntry[]; truncated?: boolean }>(run, `${api}/git/trees/${encodeURIComponent(name)}?recursive=1`, 'the list of files');
  let tree = await treeOf(ref);
  if (tree === 'missing' && source.rest.length > 1) {
    // A branch name may hold slashes: the longest branch that begins the rest of the address is meant.
    const branches = await github<Array<{ name: string }>>(run, `${api}/branches?per_page=100`, 'the list of branches');
    if (branches === 'missing') throw missing;
    const whole = source.rest.join('/');
    const branch = branches.map((one) => one.name).filter((name) => whole === name || whole.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)[0];
    if (branch) {
      ref = branch;
      folder = whole.slice(branch.length + 1);
      tree = await treeOf(ref);
    }
  }
  if (tree === 'missing') throw source.rest.length === 0 ? missing : new ImportError('not-found', `${owner}/${repo} has no branch or tag named ${ref}.`);
  if (tree.truncated) throw new ImportError('too-large', `${owner}/${repo} has too many files to list. Use a link to a .zip of the site instead.`);
  const entries = tree.tree ?? [];
  const under = (dir: string): TreeEntry[] => entries.filter((entry) => dir === '' || entry.path.startsWith(`${dir}/`));
  const hasIndex = (dir: string): boolean => entries.some((entry) => entry.path === (dir ? `${dir}/index.html` : 'index.html'));
  if (folder && under(folder).length === 0) throw new ImportError('not-found', `${owner}/${repo} has no folder ${folder} on ${ref}.`);
  if (!hasIndex(folder)) {
    const built = OUTPUT_FOLDERS.map((name) => (folder ? `${folder}/${name}` : name)).filter(hasIndex);
    if (built.length === 1) {
      folder = built[0] as string;
      note(run, `The ${folder} folder was used, because that is where the index.html is.`);
    }
  }
  for (const entry of under(folder)) if (entry.type === 'commit') note(run, `${entry.path} is another repository (a submodule) and was left out.`);
  const blobs = under(folder).filter((entry) => entry.type === 'blob');
  if (blobs.length === 0) throw new ImportError('empty', `${owner}/${repo} has no files${folder ? ` in ${folder}` : ''}.`);
  if (blobs.length > run.maxFiles) throw tooLarge(run);
  const encoded = (path: string): string => path.split('/').map(encodeURIComponent).join('/');
  const files: RawFile[] = [];
  let held = 0;
  let done = 0;
  await pool(run, blobs, async (entry) => {
    const places = [`https://raw.githubusercontent.com/${owner}/${repo}/${encoded(ref)}/${encoded(entry.path)}`, `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${encoded(ref)}/${encoded(entry.path)}`];
    let response: Response | undefined;
    for (const place of places) {
      response = await get(run, place);
      if (response?.ok) break;
    }
    if (!response?.ok) return note(run, `${entry.path} could not be fetched and was left out.`);
    const bytes = await bytesOf(run, response, held);
    if (bytes.length < 200 && text.decode(bytes).startsWith('version https://git-lfs.github.com/spec/')) return note(run, `${entry.path} is kept in Git LFS, which this cannot read, and was left out.`);
    if (held + bytes.length > run.maxBytes) throw tooLarge(run);
    held += bytes.length;
    files.push({ path: folder ? entry.path.slice(folder.length + 1) : entry.path, bytes });
    run.progress({ phase: 'fetching', done: ++done, total: blobs.length });
  });
  if (files.length === 0) throw new ImportError('empty', `None of the files of ${owner}/${repo} could be fetched.`);
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files, source: `GitHub repository ${owner}/${repo}, branch ${ref}${folder ? `, folder ${folder}` : ''}`, kind: 'github', notes: notesOf(run) };
}

async function importIpfs(run: Run, source: Extract<Source, { kind: 'ipfs' }>): Promise<ImportedSite> {
  const gateways = [...new Set([...(source.gateway ? [source.gateway] : []), ...IPFS_IMPORT_GATEWAYS])];
  const where = `${source.cid}${source.path ? `/${source.path}` : ''}`;
  let found = false;
  for (const gateway of gateways) {
    const response = await get(run, `https://${gateway}/ipfs/${where}?format=tar`, { Accept: 'application/x-tar' });
    if (!response?.ok) {
      found ||= response?.status === 404;
      continue;
    }
    if (!/tar/i.test(response.headers.get('content-type') ?? '')) continue;
    // The archive holds everything under one folder, named for what was asked.
    const top = `${where.split('/').pop()}/`;
    const files = unpack(await bytesOf(run, response, 0), 'tar', run).flatMap((file) => (file.path.startsWith(top) ? [{ ...file, path: file.path.slice(top.length) }] : file.path.includes('/') ? [file] : [{ ...file, path: 'index.html' }]));
    if (files.length === 0) throw new ImportError('empty', 'That IPFS address holds no files.');
    return { files, source: `IPFS ${where}`, kind: 'ipfs', notes: notesOf(run) };
  }
  throw found ? new ImportError('not-found', 'No IPFS gateway could find that address.') : new ImportError('failed', 'No IPFS gateway answered for that address just now. Try again in a moment.');
}

const quoted = `(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`;
const ATTRIBUTE = new RegExp(`\\s(?:href|src|poster|data)\\s*=\\s*${quoted}`, 'gi');
const SRCSET = new RegExp(`\\s(?:srcset|imagesrcset)\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'gi');
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']+))\s*\)/gi;
const CSS_IMPORT = /@import\s+(?:"([^"]*)"|'([^']*)')/gi;
// Each tag is read for a bounded length, so a page of unclosed tags is still scanned in linear time.
const REFRESH = /<meta[^>]{1,2000}?http-equiv\s*=\s*["']?refresh["']?[^>]{0,2000}?content\s*=\s*["'][^"']{0,2000}?url\s*=\s*([^"'\s;>]+)/gi;
const BASE = new RegExp(`<base\\s[^>]{0,2000}?href\\s*=\\s*${quoted}`, 'i');
const entities = (value: string): string => value.replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));
const first = (match: RegExpMatchArray): string => match[1] ?? match[2] ?? match[3] ?? '';

/** Addresses a page or a stylesheet refers to, as written. */
export function references(body: string, kind: 'html' | 'css' | 'sitemap' | 'manifest'): string[] {
  if (kind === 'sitemap') return [...body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((match) => entities(match[1] as string));
  if (kind === 'manifest') return [...body.matchAll(/"src"\s*:\s*"([^"]+)"/g)].map((match) => match[1] as string);
  const css = [...body.matchAll(CSS_URL), ...body.matchAll(CSS_IMPORT)].map(first);
  if (kind === 'css') return css;
  body = body.replace(/<base\s[^>]{0,4000}>/gi, '');
  const sets = [...body.matchAll(SRCSET)].flatMap((match) => (match[1] ?? match[2] ?? '').split(',').map((candidate) => candidate.trim().split(/\s+/)[0] ?? ''));
  return [...[...body.matchAll(ATTRIBUTE)].map(first), ...sets, ...[...body.matchAll(REFRESH)].map((match) => match[1] as string), ...css].map(entities).filter(Boolean);
}

/** Each byte as one character and back, so a page is searched and rewritten in whatever encoding it came in. */
function bytewise(bytes: Uint8Array): string {
  let out = '';
  for (let at = 0; at < bytes.length; at += 8192) out += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return out;
}
const fromBytewise = (body: string): Uint8Array => Uint8Array.from(body, (character) => character.charCodeAt(0));

/** The encoding a fetched text is in: its byte order mark, else what its server says, else what its own first lines say. */
function encodingOf(type: string, bytes: Uint8Array, kind: 'html' | 'css' | undefined): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  const named = /charset\s*=\s*"?([\w.:-]+)/.exec(type)?.[1];
  if (named) return named;
  const head = bytewise(bytes.subarray(0, 1024));
  const own = kind === 'html' ? /<meta[^>]{0,200}?charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head) : kind === 'css' ? /^@charset "([\w.:-]+)"/.exec(head) : null;
  return own?.[1] ?? 'utf-8';
}

/** A text as UTF-8, which is how a Dash Site serves every page, stylesheet and script; as fetched when it already is, or names an encoding nobody knows. */
function asUtf8(bytes: Uint8Array, encoding: string): Uint8Array {
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(encoding);
  } catch {
    return bytes;
  }
  return decoder.encoding === 'utf-8' ? bytes : new TextEncoder().encode(decoder.decode(bytes));
}

const TEXTUAL = /^\s*(text\/|application\/(javascript|json|xml|xhtml|[\w.+-]*\+(xml|json)))/;

/**
 * A page or stylesheet taken from a folder of a website, with every reference that names that
 * folder (`/blog/site.css`, `https://host/blog/about`) written for the root it is published at.
 * Relative references already hold, since the files keep their places under the folder.
 */
export function rebased(body: string, kind: 'html' | 'css', origin: string, scope: string): string {
  const folder = scope.slice(0, -1);
  const host = origin.slice(origin.indexOf('//'));
  const moved = (reference: string): string => {
    const lower = reference.toLowerCase();
    const site = lower.startsWith(origin) ? origin.length : lower.startsWith(host) ? host.length : 0;
    const path = reference.slice(site);
    if (path.startsWith(scope)) return `/${path.slice(scope.length)}`;
    return path === folder || (path.startsWith(folder) && /^[?#]/.test(path.slice(folder.length))) ? `/${path.slice(folder.length)}` : reference;
  };
  const swap = (match: string, value: string | undefined, to: (value: string) => string): string => {
    if (!value) return match;
    const at = match.lastIndexOf(value);
    return `${match.slice(0, at)}${to(value)}${match.slice(at + value.length)}`;
  };
  const one = (match: string, ...found: unknown[]): string => swap(match, found.slice(0, 3).find((group): group is string => typeof group === 'string' && group !== ''), moved);
  const styled = (source: string): string => source.replace(CSS_URL, one).replace(CSS_IMPORT, one);
  if (kind === 'css') return styled(body);
  const candidates = (set: string): string => set.split(',').map((candidate) => candidate.replace(/\S+/, moved)).join(',');
  return styled(body)
    .replace(ATTRIBUTE, one)
    .replace(SRCSET, (match, double?: string, single?: string) => swap(match, double ?? single, candidates))
    .replace(REFRESH, one);
}

const PINNED = /<(?:link|script)(?=\s)[^>]{0,4000}?\sintegrity\s*=[^>]{0,4000}>/gi;
const REFERENCE = new RegExp(`\\s(?:href|src)\\s*=\\s*${quoted}`, 'i');
const INTEGRITY = new RegExp(`\\sintegrity\\s*=\\s*${quoted}`, 'i');

/**
 * A page without the `integrity` digest on each stylesheet and script that `ours` says the site
 * itself holds. Fetching may store such a file in other bytes (as UTF-8, or with its references
 * written for the root), and the browser would then refuse it. A file of the site is checked
 * against the site's own record, so the digest adds nothing there. One at another host is kept.
 */
export function unpinned(body: string, ours: (reference: string) => boolean): string {
  return body.replace(PINNED, (tag) => {
    const found = REFERENCE.exec(tag);
    return found && ours(entities(first(found))) ? tag.replace(INTEGRITY, '') : tag;
  });
}

/** The address turned out to be an archive, not a page. */
class Packed extends Error {
  constructor(
    readonly kind: 'zip' | 'tar',
    readonly bytes: Uint8Array,
  ) {
    super('archive');
  }
}

const hasExtension = (path: string): boolean => /\.[A-Za-z0-9]{1,8}$/.test(path.split('/').pop() ?? '');

async function importWebsite(run: Run, start: URL): Promise<ImportedSite> {
  const scope = start.pathname.endsWith('/') ? start.pathname : hasExtension(start.pathname) ? start.pathname.slice(0, start.pathname.lastIndexOf('/') + 1) : `${start.pathname}/`;
  const inScope = (url: URL): boolean => url.origin === start.origin && (url.pathname.startsWith(scope) || `${url.pathname}/` === scope);
  const files = new Map<string, { bytes: Uint8Array; query: string }>();
  const seen = new Set<string>([start.href]);
  let held = 0;
  let scripted = false;
  let refused = 0;
  let wave: Array<{ url: URL; optional?: boolean }> = [{ url: start }, { url: new URL(`${scope}sitemap.xml`, start), optional: true }];
  const within = (reference: string, base: URL): boolean => {
    try {
      return inScope(new URL(reference, base));
    } catch {
      return false;
    }
  };
  /** A page or stylesheet as it is stored: its bytes as fetched unless something in it had to change. */
  const kept = (bytes: Uint8Array, kind: 'html' | 'css', base: URL): Uint8Array => {
    const body = bytewise(bytes);
    const loose = kind === 'html' ? unpinned(body, (reference) => within(reference, base)) : body;
    const moved = scope === '/' ? loose : rebased(loose, kind, start.origin, scope);
    return moved === body ? bytes : fromBytewise(moved);
  };

  const visit = async ({ url, optional }: { url: URL; optional?: boolean }, next: Array<{ url: URL }>): Promise<void> => {
    const home = url === start;
    const response = await get(run, url.href);
    if (!response) {
      if (home) throw blocked(start.host);
      if (!optional) refused += 1;
      return;
    }
    const landed = response.url ? new URL(response.url) : url;
    if (landed.origin !== start.origin) {
      if (home) throw new ImportError('failed', `${start.host} sends visitors on to ${landed.host}. Use that address instead.`);
      return optional ? undefined : note(run, `${url.pathname} leads to another website and was left out.`);
    }
    if (response.status === 404) {
      if (home) throw new ImportError('not-found', `There is no page at ${start.host}${start.pathname}.`);
      return optional ? undefined : note(run, `${url.pathname} is linked to but does not exist.`);
    }
    if (!response.ok) {
      if (home) throw new ImportError('failed', `${start.host} answered with an error (${response.status}).`);
      return optional ? undefined : note(run, `${url.pathname} could not be fetched (error ${response.status}) and was left out.`);
    }
    const type = (response.headers.get('content-type') ?? '').toLowerCase();
    const html = /\b(text\/html|application\/xhtml)/.test(type);
    const fetched = await bytesOf(run, response, held);
    const bytes = TEXTUAL.test(type) ? asUtf8(fetched, encodingOf(type, fetched, html ? 'html' : /\btext\/css/.test(type) ? 'css' : undefined)) : fetched;
    if (home && !html) {
      const packed = bytes[0] === 0x50 && bytes[1] === 0x4b ? 'zip' : bytes[0] === 0x1f && bytes[1] === 0x8b ? 'tar' : undefined;
      if (packed) throw new Packed(packed, bytes);
    }
    const inside = landed.pathname.startsWith(scope) ? landed.pathname.slice(scope.length) : '';
    let path = unescaped(inside) ?? inside;
    if (path === '' || path.endsWith('/')) path += 'index.html';
    else if (html && !hasExtension(path)) path += '.html';
    const had = files.get(path);
    if (had) {
      if (had.query !== landed.search) note(run, `${path} is linked to with different endings after "?"; the first copy was kept.`);
      return;
    }
    if (files.size >= run.maxFiles || held + bytes.length > run.maxBytes) throw tooLarge(run);
    const kind = html ? 'html' : /\btext\/css/.test(type) ? 'css' : /\bxml/.test(type) && path.endsWith('sitemap.xml') ? 'sitemap' : /\bjson/.test(type) && /manifest/.test(path) ? 'manifest' : undefined;
    const body = kind ? text.decode(bytes) : '';
    const declared = html ? BASE.exec(body) : null;
    let base = landed;
    if (declared) {
      const wanted = new URL(first(declared), landed);
      if (wanted.origin === start.origin) base = wanted;
    }
    const stored = kind === 'html' || kind === 'css' ? kept(bytes, kind, base) : bytes;
    held += stored.length;
    files.set(path, { bytes: stored, query: landed.search });
    run.progress({ phase: 'fetching', done: files.size });
    if (!kind) return;
    if (html && (/<script[^>]{1,2000}?type\s*=\s*["']?module/i.test(body) || /<(div|main)\s[^>]{0,2000}?id\s*=\s*["']?(root|app|__next|__nuxt)["']?[^>]{0,2000}>\s*<\/\1>/i.test(body))) scripted = true;
    for (const reference of references(body, kind)) {
      if (/^(#|mailto:|tel:|javascript:|data:|blob:|about:)/i.test(reference)) continue;
      let target: URL;
      try {
        target = new URL(reference, base);
      } catch {
        continue;
      }
      target.hash = '';
      if (!inScope(target) || seen.has(target.href)) continue;
      seen.add(target.href);
      next.push({ url: target });
    }
  };

  try {
    while (wave.length > 0) {
      const next: Array<{ url: URL }> = [];
      await pool(run, wave, (item) => visit(item, next));
      wave = next;
    }
  } catch (error) {
    if (!(error instanceof Packed)) throw error;
    const unpacked = unpack(error.bytes, error.kind, run);
    if (unpacked.length === 0) throw new ImportError('empty', 'That archive holds no files.');
    return { files: unpacked, source: `the archive at ${start.host}${start.pathname}`, kind: error.kind, notes: notesOf(run) };
  }
  if (refused > 0) note(run, `${refused === 1 ? 'One linked file' : `${refused} linked files`} could not be read from this page and ${refused === 1 ? 'was' : 'were'} left out.`);
  if (scripted) note(run, 'This site loads files with scripts as it runs. Files that only its scripts ask for may be missing: check the preview.');
  const list = [...files].map(([path, file]) => ({ path, bytes: file.bytes })).sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files: list, source: `the website at ${start.host}${scope === '/' ? '' : scope}`, kind: 'website', notes: notesOf(run) };
}

/**
 * Fetches a whole static site from an address: a GitHub repository, a link to a .zip or a .tar,
 * an IPFS address, or a live website that lets other pages read it. Throws an `ImportError` whose
 * message can be shown as it is.
 */
export async function importSite(input: string, options: ImportOptions = {}): Promise<ImportedSite> {
  const source = parseSource(input);
  if (!source) throw new ImportError('invalid', 'That is not an address this can fetch. Use an https address, a GitHub repository or an ipfs:// address.');
  let over = false;
  const run: Run = {
    fetch: options.fetch ?? ((...args) => fetch(...args)),
    signal: options.signal,
    maxFiles: options.maxFiles ?? MAX_FILES,
    maxBytes: options.maxBytes ?? MAX_SITE_BYTES,
    concurrency: Math.max(1, options.concurrency ?? 6),
    notes: [],
    dropped: 0,
    progress: (progress) => {
      if (!over) options.onProgress?.(progress);
    },
  };
  try {
    stopIfAborted(run);
    if (source.kind === 'github') return await importGithub(run, source);
    if (source.kind === 'ipfs') return await importIpfs(run, source);
    if (source.kind === 'website') return await importWebsite(run, source.url);
    return await importArchive(run, source.url, source.kind);
  } finally {
    over = true;
  }
}
