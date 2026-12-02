import { gunzipSync, unzipSync } from 'fflate';
import { MAX_FILES, MAX_SITE_BYTES } from '@dash-sites/core';
import type { RawFile } from './files.js';

export interface ImportProgress {
  phase: 'listing' | 'fetching' | 'unpacking';
  done: number;
  total?: number;
  current?: string;
}

export interface ImportOptions {
  fetch?: typeof fetch;
  signal?: AbortSignal;
  onProgress?(progress: ImportProgress): void;
  maxFiles?: number;
  maxBytes?: number;
  concurrency?: number;
}

export interface ImportedSite {
  files: RawFile[];
  source: string;
  kind: 'zip' | 'tar' | 'github' | 'ipfs' | 'website';
  notes: string[];
}

export class ImportError extends Error {
  readonly reason: 'invalid' | 'blocked' | 'not-found' | 'too-large' | 'empty' | 'failed';

  constructor(reason: ImportError['reason'], message: string) {
    super(message);
    this.name = 'ImportError';
    this.reason = reason;
  }
}

type Kind = ImportedSite['kind'];
type Fetcher = typeof fetch;
type Limits = { maxFiles: number; maxBytes: number };

function classifyUrl(input: string): { url?: URL; kind?: Kind; label?: string } {
  const value = input.trim();
  if (!value) return {};
  let candidate = value;
  if (/^git@github\.com:/i.test(candidate)) {
    const match = /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(candidate);
    if (!match) return {};
    try { return { url: new URL(`https://github.com/${match[1]}/${match[2]}`), kind: 'github', label: `GitHub repository ${match[1]}/${match[2]}` }; } catch { return {}; }
  }
  if (!/^[a-z][a-z\d+.-]*:/i.test(candidate)) candidate = `https://${candidate}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return {};
  }
  const lowerPath = url.pathname.toLowerCase();
  if (url.protocol === 'ipfs:') return { url, kind: 'ipfs', label: `IPFS ${url.hostname}` };
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return {};
  if (url.hostname === 'github.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    const owner = parts[0];
    const repo = parts[1];
    if (owner && repo && (parts.length === 2 || parts[2] === 'tree')) return { url, kind: 'github', label: `GitHub repository ${owner}/${repo.replace(/\.git$/, '')}` };
  }
  if (url.pathname.includes('/ipfs/')) return { url, kind: 'ipfs', label: `IPFS ${url.pathname.split('/ipfs/')[1]?.split('/')[0] ?? ''}` };
  if (/^https?:\/\/[^/]+\.ipfs\.[^/]+/i.test(url.href)) return { url, kind: 'ipfs', label: `IPFS ${url.hostname.split('.')[0]}` };
  const archive = /\.(?:zip|tar|tar\.gz|tgz)$/i.test(lowerPath);
  return { url, kind: archive ? (lowerPath.endsWith('.zip') ? 'zip' : 'tar') : 'website', label: archive ? 'Archive' : url.origin };
}

export function describeSource(input: string): { kind: Kind; label: string } | undefined {
  const result = classifyUrl(input);
  return result.kind && result.label ? { kind: result.kind, label: result.label } : undefined;
}

function normalizedInput(input: string): { url: URL; kind: Kind } {
  const value = input.trim();
  if (!value) throw new ImportError('invalid', 'Enter a website, archive, GitHub repository or IPFS address.');
  const classified = classifyUrl(value);
  if (!classified.url || !classified.kind) throw new ImportError('invalid', 'That is not a usable web address.');
  const url = classified.url;
  if (url.username || url.password) throw new ImportError('invalid', 'Addresses with usernames or passwords are not supported.');
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new ImportError('invalid', 'Use an https address. Plain HTTP is only allowed for local testing.');
  }
  url.hash = '';
  return { url, kind: classified.kind };
}

function limitsOf(options: ImportOptions): Limits {
  return { maxFiles: options.maxFiles ?? MAX_FILES, maxBytes: options.maxBytes ?? MAX_SITE_BYTES };
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ImportError('failed', 'The import was cancelled.');
}

function addNote(notes: string[], message: string): void {
  if (notes.length < 20) notes.push(message);
  else if (notes.length === 20) notes.push('+N more notes.');
}

function ensureLimits(files: RawFile[], limits: Limits): void {
  if (files.length > limits.maxFiles || files.reduce((sum, file) => sum + file.bytes.byteLength, 0) > limits.maxBytes) {
    throw new ImportError('too-large', 'This site is larger than the import limits.');
  }
}

async function responseBytes(response: Response): Promise<Uint8Array> {
  return new Uint8Array(await response.arrayBuffer());
}

async function request(fetcher: Fetcher, url: string | URL, init: RequestInit, first: boolean): Promise<Response> {
  try {
    return await fetcher(url, init);
  } catch (error) {
    if (first && error instanceof TypeError) {
      const host = new URL(String(url)).host;
      throw new ImportError('blocked', `${host} does not let other websites read its files, so this page cannot copy it. Use a link to a .zip of the site, a GitHub repository, a GitHub Pages address or an IPFS address instead.`);
    }
    throw error;
  }
}

function responseError(response: Response, context: string): ImportError {
  if (response.status === 404) return new ImportError('not-found', `${context} was not found.`);
  if (response.status === 403) return new ImportError('failed', `${context} is rate limited or refused (403). Try again in an hour or use a .zip link.`);
  return new ImportError('failed', `${context} could not be fetched (${response.status}).`);
}

function cleanPath(path: string): string | undefined {
  const value = path.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = value.split('/').filter(Boolean);
  if (!parts.length || parts.some((part) => part === '.' || part === '..' || /[\u0000-\u001f\u007f]/.test(part))) return undefined;
  return parts.join('/');
}

function archiveFiles(bytes: Uint8Array, kind: 'zip' | 'tar', limits: Limits): RawFile[] {
  if (kind === 'zip') {
    try {
      const files = Object.entries(unzipSync(bytes)).filter(([path]) => !path.endsWith('/')).flatMap(([path, data]) => {
        const clean = cleanPath(path);
        return clean ? [{ path: clean, bytes: data }] : [];
      });
      ensureLimits(files, limits);
      return files;
    } catch (error) {
      if (error instanceof ImportError) throw error;
      throw new ImportError('failed', 'The zip archive is damaged or cannot be read.');
    }
  }
  return parseTar(bytes, limits);
}

function octal(bytes: Uint8Array): number {
  const text = new TextDecoder().decode(bytes).replace(/\0.*$/, '').trim();
  return text ? Number.parseInt(text, 8) : 0;
}

function field(bytes: Uint8Array, start: number, length: number): string {
  return new TextDecoder().decode(bytes.subarray(start, start + length)).replace(/\0.*$/, '');
}

function parsePax(bytes: Uint8Array): Record<string, string> {
  const result: Record<string, string> = {};
  let offset = 0;
  while (offset < bytes.length) {
    const end = bytes.indexOf(10, offset);
    if (end < 0) break;
    const line = new TextDecoder().decode(bytes.subarray(offset, end));
    const space = line.indexOf(' ');
    const equals = line.indexOf('=', space + 1);
    if (space > 0 && equals > space) result[line.slice(space + 1, equals)] = line.slice(equals + 1);
    offset = end + 1;
  }
  return result;
}

function parseTar(bytes: Uint8Array, limits: Limits): RawFile[] {
  const files: RawFile[] = [];
  let offset = 0;
  let longName: string | undefined;
  let pax: Record<string, string> = {};
  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = octal(header.subarray(124, 12));
    const type = String.fromCharCode(header[156] ?? 0);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.length) throw new ImportError('failed', 'The tar archive is damaged or incomplete.');
    const data = bytes.subarray(dataStart, dataEnd);
    const name = field(header, 0, 100);
    const prefix = field(header, 345, 155);
    const fullName = longName ?? pax.path ?? (prefix ? `${prefix}/${name}` : name);
    if (type === 'L') longName = new TextDecoder().decode(data).replace(/\0.*$/, '');
    else if (type === 'x' || type === 'g') pax = parsePax(data);
    else if (type === '0' || type === '\0') {
      const clean = cleanPath(fullName);
      if (clean) files.push({ path: clean, bytes: data.slice() });
      longName = undefined;
      pax = {};
      ensureLimits(files, limits);
    } else {
      longName = undefined;
      pax = {};
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  ensureLimits(files, limits);
  if (!files.length) throw new ImportError('empty', 'The archive does not contain any files.');
  return files;
}

async function importArchive(url: URL, guessedKind: 'zip' | 'tar', fetcher: Fetcher, options: ImportOptions, limits: Limits): Promise<ImportedSite> {
  const response = await request(fetcher, url, { signal: options.signal, credentials: 'omit', redirect: 'follow' }, true);
  if (!response.ok) throw responseError(response, 'The archive');
  const bytes = await responseBytes(response);
  const type = response.headers.get('content-type')?.toLowerCase() ?? '';
  let kind: 'zip' | 'tar' = guessedKind;
  if (/zip/.test(type)) kind = 'zip';
  if (/tar|gzip|x-gzip/.test(type)) kind = 'tar';
  let payload = bytes;
  if (kind === 'tar' && (/gzip|x-gzip/.test(type) || /\.(?:tar\.gz|tgz)$/i.test(url.pathname))) {
    try { payload = gunzipSync(payload); } catch { throw new ImportError('failed', 'The gzip archive is damaged or cannot be read.'); }
  }
  options.onProgress?.({ phase: 'unpacking', done: 0, current: url.href });
  const files = archiveFiles(payload, kind, limits);
  if (!files.length) throw new ImportError('empty', 'The archive does not contain any files.');
  options.onProgress?.({ phase: 'unpacking', done: files.length, total: files.length });
  return { files, source: url.href, kind, notes: [] };
}

function githubInput(url: URL): { owner: string; repo: string; ref?: string; folder: string } | undefined {
  if (url.protocol === 'git:') return undefined;
  const parts = url.pathname.split('/').filter(Boolean);
  if (url.hostname !== 'github.com' || parts.length < 2) return undefined;
  const owner = parts[0] as string;
  const repo = (parts[1] as string).replace(/\.git$/, '');
  if (!owner || !repo) return undefined;
  if (parts[2] !== 'tree') return { owner, repo, folder: '' };
  const rest = parts.slice(3);
  return { owner, repo, folder: '', ref: rest[0] };
}

async function githubJson(fetcher: Fetcher, url: string, options: ImportOptions): Promise<any> {
  const response = await request(fetcher, url, { signal: options.signal, credentials: 'omit', headers: { accept: 'application/vnd.github+json' } }, false);
  if (!response.ok) throw responseError(response, 'GitHub');
  return response.json();
}

async function importGithub(url: URL, fetcher: Fetcher, options: ImportOptions, limits: Limits): Promise<ImportedSite> {
  const parsed = githubInput(url);
  if (!parsed) throw new ImportError('invalid', 'That GitHub address is not a repository address.');
  const base = `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;
  const repoInfo = await githubJson(fetcher, base, options);
  let ref = parsed.ref ?? repoInfo.default_branch;
  const pathParts = url.pathname.split('/').filter(Boolean).slice(3);
  let folder = '';
  if (parsed.ref) {
    const rest = pathParts.slice(1);
    folder = rest.join('/');
  }
  let tree: any;
  try {
    tree = await githubJson(fetcher, `${base}/git/trees/${encodeURIComponent(ref)}?recursive=1`, options);
  } catch (error) {
    if (!(error instanceof ImportError) || error.reason !== 'not-found' || !parsed.ref) throw error;
    const branches = await githubJson(fetcher, `${base}/branches?per_page=100`, options);
    const candidates = (branches as any[]).map((branch) => branch.name as string).filter((name) => url.pathname.split('/').slice(4).join('/').startsWith(name));
    ref = candidates.sort((a, b) => b.length - a.length)[0] ?? ref;
    const consumed = url.pathname.split('/').slice(4).join('/');
    folder = consumed.startsWith(ref) ? consumed.slice(ref.length).replace(/^\//, '') : folder;
    tree = await githubJson(fetcher, `${base}/git/trees/${encodeURIComponent(ref)}?recursive=1`, options);
  }
  if (tree.truncated) throw new ImportError('failed', 'GitHub returned an incomplete file list. Open the repository and use a .zip link instead.');
  const entries = (tree.tree as any[]).filter((entry) => entry.type === 'blob' || entry.type === 'commit');
  const prefix = folder ? `${folder.replace(/\/$/, '')}/` : '';
  let chosenFolder = folder.replace(/\/$/, '');
  const inFolder = (entry: any) => !prefix || entry.path.startsWith(prefix);
  let selected = entries.filter(inFolder).filter((entry) => entry.type === 'blob');
  if (!selected.some((entry) => entry.path === `${prefix}index.html`)) {
    const candidates = ['docs', 'dist', 'build', 'public', '_site', 'out'].filter((dir) => entries.some((entry) => entry.path === `${prefix}${dir}/index.html`));
    if (candidates.length === 1) {
      chosenFolder = `${chosenFolder ? `${chosenFolder}/` : ''}${candidates[0]}`;
      selected = entries.filter((entry) => entry.type === 'blob' && entry.path.startsWith(`${chosenFolder}/`));
    }
  }
  if (!selected.length) throw new ImportError('empty', 'The GitHub folder does not contain any files.');
  const notes: string[] = [];
  const files: RawFile[] = [];
  let done = 0;
  options.onProgress?.({ phase: 'listing', done: 0, total: selected.length });
  const concurrency = Math.max(1, options.concurrency ?? 6);
  let cursor = 0;
  const worker = async () => {
    while (cursor < selected.length) {
      checkAbort(options.signal);
      const entry = selected[cursor++] as any;
      if (entry.type === 'commit') { addNote(notes, `Skipped the Git submodule ${entry.path}.`); continue; }
      const rawUrl = `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${encodeURIComponent(ref).replace(/%2F/g, '/')}/${entry.path.split('/').map(encodeURIComponent).join('/')}`;
      let response = await request(fetcher, rawUrl, { signal: options.signal, credentials: 'omit' }, false);
      if (!response.ok) response = await request(fetcher, `https://cdn.jsdelivr.net/gh/${parsed.owner}/${parsed.repo}@${encodeURIComponent(ref).replace(/%2F/g, '/')}/${entry.path.split('/').map(encodeURIComponent).join('/')}`, { signal: options.signal, credentials: 'omit' }, false);
      if (!response.ok) { addNote(notes, `Could not fetch ${entry.path}.`); continue; }
      const data = await responseBytes(response);
      if (data.length < 200 && new TextDecoder().decode(data).startsWith('version https://git-lfs.github.com/spec/v1')) { addNote(notes, `Skipped the Git LFS pointer ${entry.path}.`); continue; }
      const path = entry.path.slice(chosenFolder ? chosenFolder.length + 1 : 0);
      if (path) files.push({ path, bytes: data });
      done++;
      options.onProgress?.({ phase: 'fetching', done, total: selected.length, current: entry.path });
      ensureLimits(files, limits);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, selected.length) }, worker));
  if (!files.length) throw new ImportError('empty', 'The GitHub folder does not contain downloadable files.');
  if (chosenFolder !== folder.replace(/\/$/, '')) addNote(notes, `Used the ${chosenFolder} folder because it contains index.html.`);
  return { files, source: `GitHub repository ${parsed.owner}/${parsed.repo}, branch ${ref}${chosenFolder ? `, folder ${chosenFolder}` : ''}`, kind: 'github', notes };
}

function ipfsAddress(url: URL): { gateway: string; cid: string; path: string } | undefined {
  if (url.protocol === 'ipfs:') return { gateway: 'ipfs.io', cid: url.hostname, path: url.pathname.replace(/^\//, '') };
  const marker = url.pathname.indexOf('/ipfs/');
  if (marker >= 0) {
    const rest = url.pathname.slice(marker + 6).split('/');
    return { gateway: url.host, cid: rest.shift() ?? '', path: rest.join('/') };
  }
  const match = /^([^./]+)\.ipfs\.(.+)$/i.exec(url.hostname);
  return match ? { gateway: match[2] as string, cid: match[1] as string, path: url.pathname.replace(/^\//, '') } : undefined;
}

async function importIpfs(url: URL, fetcher: Fetcher, options: ImportOptions, limits: Limits): Promise<ImportedSite> {
  const parsed = ipfsAddress(url);
  if (!parsed?.cid) throw new ImportError('invalid', 'That IPFS address does not contain a content ID.');
  const gateways = url.protocol === 'ipfs:' ? ['ipfs.io', 'dweb.link', 'w3s.link'] : [parsed.gateway];
  let last: unknown;
  for (const gateway of gateways) {
    const target = `https://${gateway}/ipfs/${parsed.cid}${parsed.path ? `/${parsed.path}` : ''}?format=tar`;
    try {
      const response = await request(fetcher, target, { signal: options.signal, credentials: 'omit', headers: { accept: 'application/x-tar' } }, true);
      if (!response.ok) { last = responseError(response, 'The IPFS content'); continue; }
      const files = archiveFiles(await responseBytes(response), 'tar', limits).map((file) => {
        const prefix = `${parsed.cid}/`;
        return { ...file, path: file.path.startsWith(prefix) ? file.path.slice(prefix.length) : file.path };
      });
      if (!files.length) throw new ImportError('empty', 'The IPFS content does not contain any files.');
      return { files, source: `IPFS ${parsed.cid}${parsed.path ? `/${parsed.path}` : ''}`, kind: 'ipfs', notes: [] };
    } catch (error) { last = error; }
  }
  if (last instanceof ImportError) throw last;
  throw new ImportError('failed', 'The IPFS content could not be fetched.');
}

function relativePath(pathname: string, scope: string): string {
  const value = pathname === scope.slice(0, -1) ? '' : pathname.startsWith(scope) ? pathname.slice(scope.length) : pathname.replace(/^\//, '');
  return value.replace(/^\/+/, '') || 'index.html';
}

function references(text: string, base: URL): string[] {
  const found: string[] = [];
  const add = (value: string) => { if (value) found.push(value.replace(/^['"]|['"]$/g, '').trim()); };
  for (const match of text.matchAll(/\b(?:href|src|poster|data)\s*=\s*["']([^"']+)["']/gi)) add(match[1] ?? '');
  for (const match of text.matchAll(/\bsrcset\s*=\s*["']([^"']+)["']/gi)) for (const candidate of (match[1] ?? '').split(',')) add(candidate.trim().split(/\s+/)[0] ?? '');
  for (const match of text.matchAll(/url\(\s*["']?([^)'"\s]+)["']?\s*\)/gi)) add(match[1] ?? '');
  for (const match of text.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/gi)) add(match[1] ?? '');
  for (const match of text.matchAll(/"src"\s*:\s*"([^"]+)"/gi)) add(match[1] ?? '');
  for (const match of text.matchAll(/<meta[^>]+http-equiv\s*=\s*["']refresh["'][^>]+content\s*=\s*["'][^"']*?url=([^"';]+)[^"']*["']/gi)) add(match[1] ?? '');
  return found.map((value) => { try { return new URL(value, base).href; } catch { return ''; } }).filter(Boolean);
}

async function importWebsite(url: URL, fetcher: Fetcher, options: ImportOptions, limits: Limits): Promise<ImportedSite> {
  const startResponse = await request(fetcher, url, { signal: options.signal, mode: 'cors', credentials: 'omit', redirect: 'follow' }, true);
  if (!startResponse.ok) throw responseError(startResponse, 'The starting page');
  if (startResponse.url && new URL(startResponse.url).origin !== url.origin) throw new ImportError('failed', 'The page redirected to a different website.');
  const startType = startResponse.headers.get('content-type')?.toLowerCase() ?? '';
  if (/zip/.test(startType) || /tar|gzip|x-gzip/.test(startType)) {
    const bytes = await responseBytes(startResponse);
    const archiveKind: 'zip' | 'tar' = /zip/.test(startType) ? 'zip' : 'tar';
    const payload = archiveKind === 'tar' && /gzip|x-gzip/.test(startType) ? gunzipSync(bytes) : bytes;
    const files = archiveFiles(payload, archiveKind, limits);
    return { files, source: url.href, kind: archiveKind, notes: [] };
  }
  const scope = url.pathname.endsWith('/') ? url.pathname : (/\.[^/]+$/.test(url.pathname) ? url.pathname.slice(0, url.pathname.lastIndexOf('/') + 1) : `${url.pathname}/`);
  const notes: string[] = [];
  const files: RawFile[] = [];
  const queue: URL[] = [url];
  const seen = new Set<string>();
  const pathQueries = new Map<string, string>();
  let first = true;
  let done = 0;
  const sitemap = new URL(`${scope}sitemap.xml`, url.origin);
  if (sitemap.href !== url.href) queue.push(sitemap);
  while (queue.length) {
    const batch = queue.splice(0, Math.max(1, options.concurrency ?? 6));
    await Promise.all(batch.map(async (target) => {
      checkAbort(options.signal);
      const key = target.href;
      if (seen.has(key)) return;
      seen.add(key);
      let response: Response;
      try { response = first ? startResponse : await request(fetcher, target, { signal: options.signal, mode: 'cors', credentials: 'omit', redirect: 'follow' }, false); } catch (error) {
        if (!target.pathname.endsWith('/sitemap.xml')) {
          if (error instanceof TypeError) addNote(notes, `Could not read ${target.href} because the website does not allow it to be copied.`);
          else addNote(notes, `Could not read ${target.href}.`);
        }
        return;
      } finally { first = false; }
      if (response.url && new URL(response.url).origin !== url.origin) { addNote(notes, `Skipped ${target.href} because it redirected to a different website.`); return; }
      if (response.status === 404) { if (target.href !== url.href && !target.pathname.endsWith('/sitemap.xml')) addNote(notes, `The linked file ${target.pathname} was not found.`); return; }
      if (!response.ok) { addNote(notes, `Could not read ${target.pathname} (${response.status}).`); return; }
      const bytes = await responseBytes(response);
      const type = response.headers.get('content-type')?.toLowerCase() ?? '';
      let path = relativePath(new URL(target.href).pathname, scope);
      if (/html/.test(type) && !/\.[^/]+$/.test(path)) path += '.html';
      const oldQuery = pathQueries.get(path);
      if (pathQueries.has(path) && oldQuery !== new URL(target.href).search) addNote(notes, `Different query strings pointed to ${path}; the first file was kept.`);
      if (!pathQueries.has(path)) { pathQueries.set(path, new URL(target.href).search); files.push({ path, bytes }); done++; options.onProgress?.({ phase: 'fetching', done, current: target.href }); ensureLimits(files, limits); }
      const text = /html|css|javascript|json/.test(type) ? new TextDecoder().decode(bytes) : '';
      if (/html/.test(type)) {
        if (/<script\b[^>]*type=["']module["']/i.test(text) || (/<script\b/i.test(text) && /<[^>]+id=["'][^"']+["'][^>]*>\s*<\/[^>]+>/i.test(text))) addNote(notes, 'Some files may be loaded by scripts at run time and were not discovered.');
      }
      if (text) {
        let referenceBase = new URL(target.href);
        const baseMatch = /<base\b[^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(text);
        if (baseMatch?.[1]) {
          try {
            const candidate = new URL(baseMatch[1], referenceBase);
            if (candidate.origin === url.origin) referenceBase = candidate;
          } catch { /* ignore an invalid base */ }
        }
        for (const href of references(text, referenceBase)) {
          const next = new URL(href);
          next.hash = '';
          if (next.origin !== url.origin || /^(mailto:|tel:|javascript:|data:|blob:)/i.test(href) || !next.pathname.startsWith(scope)) continue;
          if (!seen.has(next.href)) queue.push(next);
        }
      }
    }));
  }
  if (!files.length) throw new ImportError('empty', 'The website did not contain any readable files.');
  return { files, source: url.href, kind: 'website', notes };
}

export async function importSite(input: string, options: ImportOptions = {}): Promise<ImportedSite> {
  const { url, kind } = normalizedInput(input);
  checkAbort(options.signal);
  const fetcher = options.fetch ?? globalThis.fetch;
  if (!fetcher) throw new ImportError('failed', 'This browser does not provide fetch.');
  const limits = limitsOf(options);
  if (kind === 'github') return importGithub(url, fetcher, options, limits);
  if (kind === 'ipfs') return importIpfs(url, fetcher, options, limits);
  if (kind === 'zip' || kind === 'tar') return importArchive(url, kind, fetcher, options, limits);
  return importWebsite(url, fetcher, options, limits);
}
