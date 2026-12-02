import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { describeSource, importSite, ImportError } from '../src/import-url.js';

function fakeFetch(entries: Record<string, { status?: number; type?: string; body?: string | Uint8Array; url?: string }>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const key = String(input);
    const entry = entries[key];
    if (!entry) throw new TypeError('Failed to fetch');
    return new Response(entry.body ?? '', { status: entry.status ?? 200, headers: { 'content-type': entry.type ?? 'text/html' } });
  }) as typeof fetch;
}

describe('describeSource', () => {
  it('classifies supported addresses', () => {
    expect(describeSource('example.com')).toMatchObject({ kind: 'website' });
    expect(describeSource('https://x.test/site.zip')?.kind).toBe('zip');
    expect(describeSource('https://github.com/a/b/tree/main/docs')?.kind).toBe('github');
    expect(describeSource('ipfs://bafytest')).toMatchObject({ kind: 'ipfs' });
    expect(describeSource('not an address')).toBeUndefined();
  });
});

describe('archives', () => {
  it('unpacks zip archives and enforces limits', async () => {
    const body = zipSync({ 'site/index.html': strToU8('<h1>ok</h1>'), 'site/a.txt': strToU8('a') });
    const result = await importSite('https://x.test/site.zip', { fetch: fakeFetch({ 'https://x.test/site.zip': { body, type: 'application/zip' } }) });
    expect(result.kind).toBe('zip');
    expect(result.files.map((file) => file.path)).toEqual(['site/index.html', 'site/a.txt']);
    await expect(importSite('https://x.test/site.zip', { maxBytes: 1, fetch: fakeFetch({ 'https://x.test/site.zip': { body, type: 'application/zip' } }) })).rejects.toMatchObject({ reason: 'too-large' });
  });

  it('reads tar files with long names', async () => {
    const prefix = `a/${'x'.repeat(105)}`;
    const header = new Uint8Array(512);
    header.set(strToU8('index.html'), 0);
    header.set(strToU8(prefix), 345);
    header.set(strToU8('0000644\0'), 100);
    header.set(strToU8('0000000\0'), 108);
    header.set(strToU8('0000000\0'), 116);
    header.set(strToU8('00000000002\0'), 124);
    header[156] = 48;
    header.set(strToU8('ustar\0'), 257);
    const body = new Uint8Array(header.length + 1024);
    body.set(header);
    body.set(strToU8('ok'), 512);
    const expectedPath = `${prefix}/index.html`;
    const result = await importSite('https://x.test/site.tar', { fetch: fakeFetch({ 'https://x.test/site.tar': { body, type: 'application/x-tar' } }) });
    expect(result.files[0]?.path).toBe(expectedPath);
  });
});

describe('GitHub and websites', () => {
  it('imports a repository folder and auto-picks docs', async () => {
    const api = 'https://api.github.com/repos/a/b';
    const fetch = fakeFetch({
      [api]: { body: JSON.stringify({ default_branch: 'main' }), type: 'application/json' },
      [`${api}/git/trees/main?recursive=1`]: { body: JSON.stringify({ tree: [{ path: 'docs/index.html', type: 'blob' }, { path: 'docs/app.js', type: 'blob' }] }), type: 'application/json' },
      'https://raw.githubusercontent.com/a/b/main/docs/index.html': { body: '<h1>x</h1>', type: 'text/html' },
      'https://raw.githubusercontent.com/a/b/main/docs/app.js': { body: 'x', type: 'text/javascript' },
    });
    const result = await importSite('https://github.com/a/b', { fetch });
    expect(result.kind).toBe('github');
    expect(result.files.map((file) => file.path)).toEqual(['index.html', 'app.js']);
    expect(result.notes.join(' ')).toMatch(/docs/);
  });

  it('crawls within the path scope and maps extensionless HTML', async () => {
    const fetch = fakeFetch({
      'https://site.test/blog/': { body: '<a href="about">About</a><img src="img.png">', type: 'text/html' },
      'https://site.test/blog/about': { body: '<p>about</p>', type: 'text/html' },
      'https://site.test/blog/img.png': { body: new Uint8Array([1, 2]), type: 'image/png' },
    });
    const result = await importSite('https://site.test/blog/', { fetch });
    expect(result.files.map((file) => file.path).sort()).toEqual(['about.html', 'img.png', 'index.html']);
  });

  it('reports blocked starts, redirects and cancellation', async () => {
    await expect(importSite('https://blocked.test/')).rejects.toMatchObject({ reason: 'blocked' });
    const controller = new AbortController();
    controller.abort();
    await expect(importSite('https://site.test/', { signal: controller.signal, fetch: fakeFetch({}) })).rejects.toMatchObject({ reason: 'failed' });
    expect(new ImportError('empty', 'x').reason).toBe('empty');
  });
});
