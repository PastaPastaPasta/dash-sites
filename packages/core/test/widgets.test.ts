import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { base58 } from '@scure/base';
import { buildSite, decodeManifest, encodeManifest, integrityOf } from '../src/index.js';
import { closingTime, explainWriteError, writeOutcomeUnknown, fitThread, isCommentText, isIdentifier, KEY_BUDGET_CREDITS, KEY_LIFETIME_MS, pollSlug, siteOfHost, dashSiteOfHost, threadKey, walletLabel, WIDGET_PATHS, WIDGET_SDK } from '../src/widgets.js';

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

});

describe('the key a page asks a visitor\'s wallet for', () => {
  it('proposes 0.01 DASH for 30 days, under the name of the site that keeps it', () => {
    expect(KEY_BUDGET_CREDITS).toBe(1_000_000_000n);
    expect(Number(KEY_BUDGET_CREDITS) / 1e11).toBe(0.01);
    expect(KEY_LIFETIME_MS).toBe(30 * 86_400_000);
    expect(walletLabel('Alice.dash.site')).toBe('Comments and votes, kept by alice.dash');
    expect(walletLabel('alice.localhost')).toBe('Comments and votes, kept by alice.dash');
    expect(walletLabel('alice.example.com')).toBe('Comments and votes, kept by alice.example.com');
    expect(walletLabel(`${'b'.repeat(60)}.example.com`)).toBe('Comments and votes, kept by a website');
    expect(dashSiteOfHost('alice.sites.example.net')).toBeUndefined();
    expect(dashSiteOfHost('alice.id.dashhq.org')).toEqual({ label: 'alice', domain: 'id.dashhq.org' });
    expect(walletLabel(`${'a'.repeat(63)}.dash.site`)).toBe('Comments and votes, kept by a Dash Site');
    expect(new TextEncoder().encode(walletLabel(`${'a'.repeat(47)}.dash.site`)).length).toBeLessThanOrEqual(64);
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
    expect(closingTime('2026-02-30')).toBeUndefined();
    expect(closingTime('2026-13-01')).toBeUndefined();
    expect(closingTime('2028-02-29')).toBe(Date.UTC(2028, 2, 1));
  });
});

describe('what a page checks before it writes', () => {
  it('takes only 32-byte identifiers', () => {
    expect(isIdentifier(id(1))).toBe(true);
    expect(isIdentifier(base58.encode(new Uint8Array(31)))).toBe(false);
    expect(isIdentifier('0OIl')).toBe(false);
    expect(isIdentifier(7)).toBe(false);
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
    expect(explainWriteError(new Error('connection closed'), true)).toMatch(/^Dash Platform did not say whether this was written/);
    expect(explainWriteError(new Error('connection closed'))).toMatch(/^Dash Platform did not take this/);
    expect(explainWriteError(new Error('40500: something this page does not know'), true)).toMatch(/^Dash Platform did not take this/);
    expect([new Error('connection closed'), new Error('timed out'), new Error('40105: Document x has duplicate unique properties ["poll", "$ownerId"] with other documents')].map(writeOutcomeUnknown)).toEqual([true, true, false]);
    expect(explainWriteError(new Error('40127: the document\'s $ownerId does not agree (where on site)'))).toMatch(/^Only the owner of this site, or a moderator/);
    expect(explainWriteError(new Error('40120: referenced deletable document (own contract, document type member) x not found for path site'))).toMatch(/^Only the owner of this site, or a moderator/);
    expect(explainWriteError(new Error('10422: A document of type "comment" breaks its propertyConstraints rule "invitedOnly": it does not hold'))).toBe('This site takes comments only from people its owner invited. (Platform code 10422)');
    expect(explainWriteError(new Error('40120: referenced permanent document (contract C, document type site) x not found for path site'))).toMatch(/no record on Platform/);
    expect(explainWriteError(new Error('Insufficient identity balance 10 required 20'))).toMatch(/enough credit/);
    expect(explainWriteError(new Error('alice.dash is not this identity\'s name'))).toMatch(/does not belong to your identity/);
    expect(explainWriteError(new Error('something odd'))).toBe('Dash Platform did not take this: something odd');
    expect(explainWriteError(new Error('no answer from 1.2.3.4:1443 within 30000 ms'))).toMatch(/Nothing was written/);
    expect(explainWriteError(new Error('no answer from 1.2.3.4:1443 within 30000 ms'), true)).toMatch(/may or may not have been written/);
    expect(explainWriteError(new Error('Request expired before a node answered'), true)).toMatch(/may or may not have been written/);
    expect(explainWriteError(new Error('Identity public key 7 expired at 5 ms and can no longer sign (block time 9 ms)'))).toMatch(/sign-in has expired/);
    expect(explainWriteError(new Error('Identity public key 7 has spent its whole budget and can no longer sign'))).toMatch(/allowance/);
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
