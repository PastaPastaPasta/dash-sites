import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { base58 } from '@scure/base';
import { buildSite, decodeManifest, encodeManifest, integrityOf } from '../src/index.js';
import {
  closingTime,
  explainWriteError,
  fitThread,
  isCommentText,
  pollSlug,
  readRequest,
  readResult,
  siteOfHost,
  threadKey,
  WIDGET_PATHS,
  WIDGET_SDK,
  writeOrigin,
} from '../src/widgets.js';

const id = (fill: number): string => base58.encode(new Uint8Array(32).fill(fill));

describe('the thread key', () => {
  it('is the page path, with index.html dropped and a trailing slash unless the page is a file', () => {
    expect(threadKey('/')).toBe('/');
    expect(threadKey('/index.html')).toBe('/');
    expect(threadKey('/blog/my-post')).toBe('/blog/my-post/');
    expect(threadKey('/blog/my-post/')).toBe('/blog/my-post/');
    expect(threadKey('/blog/my-post/index.html')).toBe('/blog/my-post/');
    expect(threadKey('/notes.html')).toBe('/notes.html');
    expect(threadKey('/a/b.txt')).toBe('/a/b.txt');
    expect(threadKey('/blog/v1.2-notes')).toBe('/blog/v1.2-notes/');
    expect(threadKey('/myindex.html')).toBe('/myindex.html');
    expect(threadKey('')).toBe('/');
  });

  it('never carries a query or a fragment', () => {
    expect(threadKey('/about?ref=x#top')).toBe('/about/');
  });

  it('takes the page author\'s key as it is when it fits', () => {
    expect(threadKey('/anything', 'guestbook')).toBe('guestbook');
    expect(threadKey('/anything', '')).toBe('/anything/');
    expect(threadKey('/anything', null)).toBe('/anything/');
  });

  it('hashes a key that is too long or not printable ASCII, the same way every time', () => {
    const long = `/${'a'.repeat(70)}`;
    const hashed = threadKey(long);
    expect(hashed).toMatch(/^~[0-9a-f]{40}$/);
    expect(hashed).toBe(`~${createHash('sha256').update(`${long}/`).digest('hex').slice(0, 40)}`);
    expect(threadKey('/caf%C3%A9')).toBe('/caf%C3%A9/');
    expect(threadKey('/x', 'café')).toBe(`~${createHash('sha256').update('café').digest('hex').slice(0, 40)}`);
    expect(threadKey('/x', 'two words')).toMatch(/^~/);
    expect(fitThread('a'.repeat(63))).toBe('a'.repeat(63));
    expect(fitThread('a'.repeat(64))).toMatch(/^~/);
  });
});

describe('where a page is', () => {
  it('takes the site from the first label of the host, wherever the shell runs', () => {
    expect(siteOfHost('alice.dash.site')).toEqual({ label: 'alice', domain: 'dash.site' });
    expect(siteOfHost('alice.id.dashhq.org')).toEqual({ label: 'alice', domain: 'id.dashhq.org' });
    expect(siteOfHost('Alice.dash')).toEqual({ label: 'alice', domain: 'dash' });
    expect(siteOfHost('alice.sites.example.net')).toEqual({ label: 'alice', domain: 'sites.example.net' });
    expect(siteOfHost('localhost')).toBeUndefined();
    expect(siteOfHost('a.dash.site')).toBeUndefined();
    expect(siteOfHost('.dash.site')).toBeUndefined();
  });

  it('opens the write site on the same domain, scheme and port', () => {
    expect(writeOrigin({ protocol: 'https:', hostname: 'alice.dash.site', port: '' }, 'widgets-test-2612')).toBe('https://widgets-test-2612.dash.site');
    expect(writeOrigin({ protocol: 'http:', hostname: 'alice.localhost', port: '8123' }, 'mywidgets')).toBe('http://mywidgets.localhost:8123');
    expect(writeOrigin({ protocol: 'https:', hostname: 'alice.dash', port: '' }, 'w-1234')).toBe('https://w-1234.dash');
    expect(writeOrigin({ protocol: 'https:', hostname: 'localhost', port: '' }, 'w-1234')).toBeUndefined();
    expect(writeOrigin({ protocol: 'https:', hostname: 'alice.dash.site', port: '' }, 'evil.com/x')).toBeUndefined();
  });
});

describe('polls', () => {
  it('derive their slug from what they ask, so an edit makes another poll', () => {
    const slug = pollSlug('Tea or coffee?', ['Tea', 'Coffee']);
    expect(slug).toMatch(/^p-[0-9a-f]{12}$/);
    expect(pollSlug('Tea or coffee?', ['Tea', 'Coffee'])).toBe(slug);
    expect(pollSlug('Tea or coffee? ', ['Tea', 'Coffee'])).not.toBe(slug);
    expect(pollSlug('Tea or coffee?', ['Coffee', 'Tea'])).not.toBe(slug);
    expect(pollSlug('Tea or coffee?', ['Tea', 'Coffee'], 1)).not.toBe(slug);
    expect(pollSlug('Tea or coffee?', ['Tea', 'Coffee'])).toBe('p-' + createHash('sha256').update(JSON.stringify(['Tea or coffee?', ['Tea', 'Coffee'], null])).digest('hex').slice(0, 12));
  });

  it('close at the end of the last day to vote, in UTC', () => {
    expect(closingTime('2026-12-31')).toBe(Date.UTC(2027, 0, 1));
    expect(closingTime('2026-02-28')).toBe(Date.UTC(2026, 2, 1));
    expect(closingTime('')).toBeUndefined();
    expect(closingTime('tomorrow')).toBeUndefined();
  });
});

describe('messages between a page and the write site', () => {
  const nonce = 'abcdefghijklmnop1234';
  const request = (action: unknown, extra: Record<string, unknown> = {}) => ({ type: 'dash-widgets:request', v: 1, nonce, action, ...extra });

  it('takes each action this version sends', () => {
    expect(readRequest(request({ kind: 'signin' }))?.action).toEqual({ kind: 'signin' });
    expect(readRequest(request({ kind: 'comment', site: 'Alice', thread: '/blog/x/', text: 'Hello' }))?.action).toEqual({ kind: 'comment', site: 'alice', thread: '/blog/x/', text: 'Hello' });
    expect(readRequest(request({ kind: 'comment', site: 'alice', thread: '/', text: 'Yes', replyTo: id(1) }))?.action).toMatchObject({ replyTo: id(1) });
    expect(readRequest(request({ kind: 'delete', site: 'alice', comment: id(2) }))?.action).toEqual({ kind: 'delete', site: 'alice', comment: id(2) });
    expect(readRequest(request({ kind: 'vote', site: 'alice', slug: 'p-0123456789ab', choice: 7 }))?.action).toMatchObject({ choice: 7 });
    expect(readRequest(request({ kind: 'hide', site: 'alice', comment: id(3) }))).toBeDefined();
    expect(readRequest(request({ kind: 'mute', site: 'alice', author: id(4) }))).toBeDefined();
    expect(readRequest(request({ kind: 'unhide', site: 'alice', hide: id(5) }))).toBeDefined();
  });

  it('refuses anything else, however close', () => {
    const bad: unknown[] = [
      null,
      'dash-widgets:request',
      request({ kind: 'signin' }, { v: 2 }),
      request({ kind: 'signin' }, { extra: 1 }),
      request({ kind: 'signin', site: 'alice' }),
      { ...request({ kind: 'signin' }), nonce: 'short' },
      { ...request({ kind: 'signin' }), nonce: 'has spaces in it, many' },
      request({ kind: 'publish', site: 'alice' }),
      request({ kind: 'comment', site: 'al', thread: '/', text: 'x' }),
      request({ kind: 'comment', site: 'alice.dash', thread: '/', text: 'x' }),
      request({ kind: 'comment', site: 'alice', thread: 'two words', text: 'x' }),
      request({ kind: 'comment', site: 'alice', thread: 'a'.repeat(64), text: 'x' }),
      request({ kind: 'comment', site: 'alice', thread: '/', text: '' }),
      request({ kind: 'comment', site: 'alice', thread: '/', text: '   ' }),
      request({ kind: 'comment', site: 'alice', thread: '/', text: 'x'.repeat(2001) }),
      request({ kind: 'comment', site: 'alice', thread: '/', text: '€'.repeat(1800) }),
      request({ kind: 'comment', site: 'alice', thread: '/', text: 'x', replyTo: 'not-an-id' }),
      request({ kind: 'comment', site: 'alice', thread: '/', text: 'x', html: '<b>' }),
      request({ kind: 'delete', site: 'alice', comment: base58.encode(new Uint8Array(31)) }),
      request({ kind: 'vote', site: 'alice', slug: 'Bad Slug', choice: 0 }),
      request({ kind: 'vote', site: 'alice', slug: 'p-1', choice: 8 }),
      request({ kind: 'vote', site: 'alice', slug: 'p-1', choice: 1.5 }),
      request({ kind: 'vote', site: 'alice', slug: 'p-1', choice: '1' }),
      request({ kind: 'hide', site: 'alice', author: id(1) }),
    ];
    for (const value of bad) expect(readRequest(value), JSON.stringify(value)).toBeUndefined();
  });

  it('takes an answer only for its own request', () => {
    const answer = { type: 'dash-widgets:result', v: 1, nonce, ok: true, signedIn: { name: 'Alice.dash', identityId: id(9) } };
    expect(readResult(answer, nonce)).toEqual(answer);
    expect(readResult(answer, 'another-nonce-1234')).toBeUndefined();
    expect(readResult({ ...answer, signedIn: { name: '<img>.dash', identityId: id(9) } }, nonce)).toBeUndefined();
    expect(readResult({ ...answer, signedIn: { name: 'Alice.dash', identityId: 'x' } }, nonce)).toBeUndefined();
    expect(readResult({ ...answer, more: 1 }, nonce)).toBeUndefined();
    expect(readResult({ type: 'dash-widgets:result', v: 1, nonce, ok: false, error: 'Nope' }, nonce)).toMatchObject({ ok: false, error: 'Nope' });
    expect(readResult({ type: 'dash-widgets:result', v: 1, nonce, ok: false, error: 'x'.repeat(601) }, nonce)).toBeUndefined();
  });

  it('counts comment text as Platform does, in characters and in bytes', () => {
    expect(isCommentText('😀'.repeat(1280))).toBe(true);
    expect(isCommentText('😀'.repeat(1281))).toBe(false);
    expect(isCommentText('a'.repeat(2000))).toBe(true);
  });
});

describe('refused writes', () => {
  it('are said in plain words, with the code kept', () => {
    expect(explainWriteError(new Error('10422: A document of type "vote" breaks its propertyConstraints rule "pollOpen": it does not hold'))).toBe('This poll has closed, so no more votes are taken. (Platform code 10422)');
    expect(explainWriteError(new Error('40105: Document x has duplicate unique properties ["poll", "$ownerId"] with other documents'))).toMatch(/^You have already voted/);
    expect(explainWriteError(new Error('40127: the document\'s $ownerId does not agree (where on site)'))).toMatch(/^Only the owner of this site/);
    expect(explainWriteError(new Error('Insufficient identity balance 10 required 20'))).toMatch(/enough credit/);
    expect(explainWriteError(new Error('alice.dash is not this identity\'s name'))).toMatch(/does not belong to your identity/);
    expect(explainWriteError(new Error('something odd'))).toBe('Dash Platform did not take this: something odd');
    expect(explainWriteError(new Error('no answer from 1.2.3.4:1443 within 30000 ms'))).toMatch(/Nothing was written/);
    expect(explainWriteError(new Error('no answer from 1.2.3.4:1443 within 30000 ms'), true)).toMatch(/may or may not have been written/);
  });
});

describe('the SDK a widget names', () => {
  it('is the installed package file, by size and both hashes', () => {
    const file = readFileSync(fileURLToPath(new URL(`../../../node_modules/${WIDGET_SDK.npm}/${WIDGET_SDK.path}`, import.meta.url)));
    expect(file.length).toBe(WIDGET_SDK.size);
    expect(createHash('sha256').update(file).digest('hex')).toBe(WIDGET_SDK.sha256);
    expect(integrityOf(new Uint8Array(file))).toBe(WIDGET_SDK.integrity);
  });

  it('goes into a manifest by hash, stored nowhere', () => {
    const { sha256, size, ...asset } = WIDGET_SDK;
    const site = buildSite([
      { path: '/index.html', bytes: new TextEncoder().encode('<p>hi') },
      { path: WIDGET_PATHS.sdk, bytes: new Uint8Array(0), type: 'text/javascript', npm: WIDGET_SDK },
    ]);
    expect(site.manifest.v).toBe(2);
    expect(site.manifest.files[WIDGET_PATHS.sdk]).toEqual({ type: 'text/javascript', size, sha256, parts: [], ext: asset });
    expect(site.stats.storedBytes).toBeLessThan(100);
    expect(decodeManifest(encodeManifest(site.manifest)).files[WIDGET_PATHS.sdk]?.ext).toEqual(asset);
    expect(() => buildSite([{ path: '/a.js', bytes: new Uint8Array(1), npm: WIDGET_SDK }])).toThrow(/bad npm file/);
    expect(() => buildSite([{ path: '/a.js', bytes: new Uint8Array(0), npm: { ...WIDGET_SDK, sha256: 'x' } }])).toThrow(/bad npm file/);
  });
});
