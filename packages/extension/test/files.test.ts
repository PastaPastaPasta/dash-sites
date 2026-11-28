import { describe, expect, it, vi } from 'vitest';
import type { Manifest, Resolution } from '@dash-sites/core';
import { ipfsThrough, loadFiles, mergeRetry, outsideBudgetMs, outsidePaths, planCheck } from '../src/files.js';

const entry = (extra: Record<string, unknown> = {}) => ({ type: 'text/plain', size: 3, sha256: '00', parts: [], ...extra });
const manifest = {
  files: {
    '/index.html': entry({ type: 'text/html' }),
    '/vendor/sdk.js': entry({ ext: { npm: 'sdk', version: '1.0.0', path: 'sdk.js', integrity: 'sha384-x' } }),
    '/big.mp4': entry({ src: ['https://media.example/big.mp4'] }),
    '/new.bin': entry({ unread: 'is stored in a form this version cannot read' }),
  },
} as unknown as Manifest;
const bytes = new Uint8Array([1, 2, 3]);
const ok = async () => ({ file: manifest.files['/index.html']!, bytes, stored: bytes });
const options = { label: 'alice', outside: {}, progress: () => undefined };

describe('loading a site', () => {
  it('leaves out a file kept outside Platform that no place serves, and says so', async () => {
    const read = vi.fn(async (_m: Manifest, path: string) => {
      if (path === '/big.mp4') throw new Error('it answered 503');
      return ok();
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const loaded = await loadFiles(manifest, Object.keys(manifest.files), async () => new Map(), { ...options, read });
    expect(loaded.files.map((f) => f.path).sort()).toEqual(['/index.html', '/vendor/sdk.js']);
    expect(loaded.skipped.sort()).toEqual(['/big.mp4', '/new.bin']);
    expect(loaded.missingOutside).toBe(true);
  });

  it('gives a file kept outside Platform a time budget', async () => {
    const read = vi.fn((_m: Manifest, path: string) => (path === '/vendor/sdk.js' ? new Promise<never>(() => undefined) : ok()));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const loaded = await loadFiles(manifest, ['/index.html', '/vendor/sdk.js'], async () => new Map(), { ...options, read, budgetMs: 20 });
    expect(loaded.skipped).toEqual(['/vendor/sdk.js']);
    expect(loaded.missingOutside).toBe(true);
  });

  it('keeps the size limit for files from Platform, and leaves out a file kept outside that does not fit', async () => {
    const sized = {
      files: {
        '/index.html': entry({ size: 25 << 20 }),
        '/film.mp4': entry({ size: 40 << 20, src: ['https://media.example/film.mp4'] }),
      },
    } as unknown as Manifest;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const read = vi.fn(ok);
    const loaded = await loadFiles(sized, ['/film.mp4', '/index.html'], async () => new Map(), { ...options, read });
    expect(read.mock.calls.map(([, path]) => path)).toEqual(['/index.html']);
    expect(loaded.files.map((f) => f.path)).toEqual(['/index.html']);
    expect(loaded.skipped).toEqual(['/film.mp4']);
    expect(loaded.missingOutside).toBe(false);
    const tooBig = { files: { '/a.bin': entry({ size: 40 << 20 }), '/b.bin': entry({ size: 30 << 20 }) } } as unknown as Manifest;
    await expect(loadFiles(tooBig, ['/a.bin', '/b.bin'], async () => new Map(), { ...options, read: ok })).rejects.toThrow('larger than this extension opens');
  });

  it('fails the site when a file from Platform fails', async () => {
    const read = vi.fn(async (_m: Manifest, path: string) => {
      if (path === '/index.html') throw new Error('chunk does not match its hash');
      return ok();
    });
    await expect(loadFiles(manifest, Object.keys(manifest.files), async () => new Map(), { ...options, read })).rejects.toThrow('does not match');
  });

  it('gives each place time to answer, and big files time to arrive', () => {
    const ext = outsideBudgetMs(manifest.files['/vendor/sdk.js']!);
    const twoPlaces = outsideBudgetMs(entry({ src: ['https://a.example/x', 'https://b.example/x'] }) as Manifest['files'][string]);
    const ipfs = outsideBudgetMs(entry({ src: ['ipfs://bafy'] }) as Manifest['files'][string]);
    const big = outsideBudgetMs(entry({ size: 15_000_000, ext: {} }) as Manifest['files'][string]);
    expect(twoPlaces).toBe(ext);
    expect(ipfs).toBeGreaterThan(twoPlaces);
    expect(big - ext).toBeGreaterThan(100_000);
  });

  it('merges what loaded on a retry, and changes the site only if something did', () => {
    const site = { files: [{ path: '/index.html', type: 'text/html', bytes }], skipped: ['/new.bin', '/big.mp4', '/vendor/sdk.js'] };
    const some = mergeRetry(site, ['/big.mp4', '/vendor/sdk.js'], { files: [{ path: '/vendor/sdk.js', type: 'text/javascript', bytes }], skipped: ['/big.mp4'], missingOutside: true });
    expect(some.files.map((f) => f.path)).toEqual(['/index.html', '/vendor/sdk.js']);
    expect(some.skipped).toEqual(['/new.bin', '/big.mp4']);
    expect(some.changed).toBe(true);
    const none = mergeRetry(site, ['/big.mp4', '/vendor/sdk.js'], { files: [], skipped: ['/big.mp4', '/vendor/sdk.js'], missingOutside: true });
    expect(none.skipped.sort()).toEqual(['/big.mp4', '/new.bin', '/vendor/sdk.js']);
    expect(none.changed).toBe(false);
  });

  it('asks again only for files kept outside Platform', () => {
    expect(outsidePaths(manifest, ['/big.mp4', '/new.bin', '/vendor/sdk.js', '/gone'])).toEqual(['/big.mp4', '/vendor/sdk.js']);
  });
});

describe('IPFS gateways', () => {
  it('moves on from a gateway that serves other bytes, and from one that fails', async () => {
    const good = new Uint8Array([104, 105]);
    const file = { size: 2, sha256: '8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4' } as Parameters<typeof ipfsThrough>[2];
    const asked: string[] = [];
    const https = vi.fn(async (uri: string) => {
      asked.push(new URL(uri).host);
      if (uri.startsWith('https://a.example/')) return new TextEncoder().encode('no');
      if (uri.startsWith('https://b.example/')) throw new Error('it answered 429');
      return good;
    });
    const fetch = ipfsThrough(['https://a.example/ipfs/', 'https://b.example/ipfs/', 'https://c.example/ipfs/'], https, file);
    expect(await fetch('ipfs://bafy/x', 2)).toBe(good);
    expect(asked).toEqual(['a.example', 'b.example', 'c.example']);
    expect(https).toHaveBeenLastCalledWith('https://c.example/ipfs/bafy/x', 2);
  });
});

describe('checking a stored site', () => {
  const record = (content: string) => ({ status: 'ok', ownerId: 'owner', site: { content } }) as unknown as Extract<Resolution, { status: 'ok' }>;

  it('reads a site it has not stored, or a different record, in full', () => {
    expect(planCheck(undefined, record('a'), 0)).toBe('read');
    expect(planCheck({ resolution: record('a') }, record('b'), 0)).toBe('read');
  });

  it('keeps a complete copy of the same record', () => {
    expect(planCheck({ resolution: record('a') }, record('a'), 10_000_000)).toBe('current');
  });

  it('asks again for missing outside files only once they are due', () => {
    expect(planCheck({ resolution: record('a'), retryAt: 1000 }, record('a'), 999)).toBe('current');
    expect(planCheck({ resolution: record('a'), retryAt: 1000 }, record('a'), 1000)).toBe('retry-outside');
  });
});
