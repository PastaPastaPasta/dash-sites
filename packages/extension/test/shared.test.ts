import { describe, expect, it } from 'vitest';
import { asFrameMessage } from '../src/protocol.js';
import { DEFAULT_SETTINGS, gatewayUrl, parseTarget, targetForSearch, viewerHash } from '../src/shared.js';
import { redirectRules } from './redirect-rules.js';

const BASE = 'chrome-extension://abc/';

/** Applies the rules as the browser would: the first matching rule's substitution, with RE2 syntax JS also reads. */
function redirect(url: string, type: 'main_frame' | 'sub_frame' = 'main_frame', settings = DEFAULT_SETTINGS): string | undefined {
  const rules = redirectRules(BASE, settings, true).sort((a, b) => (b.priority ?? 1) - (a.priority ?? 1));
  for (const rule of rules) {
    if (rule.action.type !== 'redirect' || !rule.condition.resourceTypes?.includes(type as chrome.declarativeNetRequest.ResourceType)) continue;
    const pattern = new RegExp(rule.condition.regexFilter as string, rule.condition.isUrlFilterCaseSensitive === false ? 'i' : '');
    const match = pattern.exec(url);
    if (!match) continue;
    return (rule.action.redirect?.regexSubstitution as string).replace(/\\(\d)/g, (_, n: string) => match[Number(n)] ?? '');
  }
  return undefined;
}

describe('targets', () => {
  it('parses names, paths and queries', () => {
    expect(parseTarget('alice')).toEqual({ label: 'alice', path: '/', search: '' });
    expect(parseTarget('Alice.DASH/blog/a b')).toEqual({ label: 'alice', path: '/blog/a%20b', search: '' });
    expect(parseTarget('http://alice.dash:80/blog?x=1#top')).toEqual({ label: 'alice', path: '/blog', search: '?x=1' });
    expect(parseTarget('alice.dash%2Fblog')).toEqual({ label: 'alice', path: '/blog', search: '' });
    expect(parseTarget('alice.dash.')).toEqual({ label: 'alice', path: '/', search: '' });
    expect(parseTarget('alice.com')).toBeUndefined();
    expect(parseTarget('a.b.dash')).toBeUndefined();
    expect(parseTarget('')).toBeUndefined();
    expect(viewerHash({ label: 'alice', path: '/blog', search: '?x=1' })).toBe('#alice.dash/blog?x=1');
  });
});

describe('redirect rules', () => {
  it('send .dash addresses to the viewer before any DNS lookup', () => {
    expect(redirect('http://alice.dash/')).toBe(`${BASE}site.html#alice.dash/`);
    expect(redirect('https://Alice.dash/blog?x=1')).toBe(`${BASE}site.html#Alice.dash/blog?x=1`);
    expect(redirect('http://alice.dash')).toBe(`${BASE}site.html#alice.dash`);
    expect(redirect('http://alice.dash./')).toBe(`${BASE}site.html#alice.dash/`);
    expect(redirect('https://alice.dash.site/')).toBeUndefined();
    expect(redirect('https://alice.dashboard.com/')).toBeUndefined();
  });

  it('send a site frame that navigates itself back to the sandbox', () => {
    expect(redirect('https://alice.dash/next', 'sub_frame')).toBe(`${BASE}sandbox.html#https://alice.dash/next`);
  });

  it('catch a search for exactly a .dash name before it is sent', () => {
    expect(redirect('https://www.google.com/search?q=alice.dash&oq=alice.dash&sourceid=chrome&ie=UTF-8')).toBe(`${BASE}site.html#alice.dash`);
    expect(redirect('https://www.google.co.uk/search?client=firefox-b-d&q=alice.dash')).toBe(`${BASE}site.html#alice.dash`);
    expect(redirect('https://www.bing.com/search?q=alice.dash%2Fblog&form=QBLH')).toBe(`${BASE}site.html#alice.dash%2Fblog`);
    expect(redirect('https://duckduckgo.com/?t=ffab&q=alice.dash')).toBe(`${BASE}site.html#alice.dash`);
    expect(redirect('https://search.yahoo.com/search?p=alice.dash')).toBe(`${BASE}site.html#alice.dash`);
    expect(redirect('https://www.startpage.com/sp/search?query=alice.dash')).toBe(`${BASE}site.html#alice.dash`);
    expect(parseTarget(decodeURIComponent('alice.dash%2Fblog'))).toEqual({ label: 'alice', path: '/blog', search: '' });
  });

  it('leave other searches alone', () => {
    expect(redirect('https://www.google.com/search?q=what+is+alice.dash')).toBeUndefined();
    expect(redirect('https://www.google.com/search?q=alice.dashboard')).toBeUndefined();
    expect(redirect('https://www.google.com/search?q=alice.dash+price')).toBeUndefined();
    expect(redirect('https://www.google.com/search?oq=alice.dash&q=cats')).toBeUndefined();
    expect(redirect('https://evil.example/search?q=alice.dash')).toBeUndefined();
    expect(redirect('https://www.google.com/search?q=alice.dash', 'main_frame', { ...DEFAULT_SETTINGS, catchSearches: false })).toBeUndefined();
  });

  it('block every other request to a .dash address', () => {
    const block = redirectRules(BASE, DEFAULT_SETTINGS, true).find((rule) => rule.action.type === 'block');
    const pattern = new RegExp(block?.condition.regexFilter as string, 'i');
    expect(block?.condition.excludedResourceTypes).toEqual(['main_frame', 'sub_frame']);
    const firefox = redirectRules(BASE, DEFAULT_SETTINGS, false).find((rule) => rule.action.type === 'block' && rule.id === 3);
    expect(firefox?.condition.excludedResourceTypes).toEqual(['main_frame']);
    expect(redirectRules(BASE, DEFAULT_SETTINGS, false).some((rule) => rule.id === 2)).toBe(false);
    expect(pattern.test('https://alice.dash/logo.png')).toBe(true);
    expect(pattern.test('http://Alice.dash.:8080/?x')).toBe(true);
    expect(pattern.test('https://alice.dash.site/logo.png')).toBe(false);
    expect(pattern.test('https://assets.alice.dash/logo.png')).toBe(true);
    expect(pattern.test('https://a.b.alice.dash./x')).toBe(true);
  });

  it('block pages and frames of names with more labels, which no redirect opens', () => {
    for (const sandbox of [true, false]) {
      const nested = redirectRules(BASE, DEFAULT_SETTINGS, sandbox).find((rule) => rule.id === 4);
      const pattern = new RegExp(nested?.condition.regexFilter as string, 'i');
      expect(nested?.action.type).toBe('block');
      expect(nested?.condition.resourceTypes).toEqual(['main_frame', 'sub_frame']);
      expect(pattern.test('https://docs.alice.dash/')).toBe(true);
      expect(pattern.test('http://a.b.alice.dash.:80/x')).toBe(true);
      expect(pattern.test('https://alice.dash/')).toBe(false);
      expect(pattern.test('https://docs.alice.dash.site/')).toBe(false);
    }
    expect(redirect('https://docs.alice.dash/')).toBeUndefined();
  });

  it('fall back for listed engines only when the rules cannot act there', () => {
    expect(targetForSearch('https://www.bing.com/search?q=alice.dash', () => false)).toEqual({ label: 'alice', path: '/', search: '' });
    expect(targetForSearch('https://www.bing.com/search?q=alice.dash', () => true)).toBeUndefined();
  });

  it('fall back only for engines the rules do not list', () => {
    expect(targetForSearch('https://yandex.ru/search/?text=alice.dash')).toEqual({ label: 'alice', path: '/', search: '' });
    expect(targetForSearch('https://www.baidu.com/s?wd=alice.dash')).toEqual({ label: 'alice', path: '/', search: '' });
    // Google ccTLDs the host permissions do not cover reach the fallback; the ones they cover are redirected by the rules.
    expect(targetForSearch('https://www.google.com.mx/search?q=alice.dash', () => false)).toEqual({ label: 'alice', path: '/', search: '' });
    expect(targetForSearch('https://www.google.com/search?q=alice.dash')).toBeUndefined();
    expect(targetForSearch('https://yandex.ru/search/?text=alice+dash')).toBeUndefined();
    expect(targetForSearch('https://github.com/search?q=alice.dash')).toBeUndefined();
    expect(targetForSearch('https://shop.example/?q=alice.dash')).toBeUndefined();
  });
});

describe('gateway fallback', () => {
  it('is off unless turned on', () => {
    const target = { label: 'alice', path: '/a', search: '?b' };
    expect(gatewayUrl({ ...DEFAULT_SETTINGS, gateway: 'https://dash.site' }, target)).toBeUndefined();
    expect(gatewayUrl({ ...DEFAULT_SETTINGS, gatewayFallback: true, gateway: 'https://dash.site' }, target)).toBe('https://alice.dash.site/a?b');
    expect(gatewayUrl({ ...DEFAULT_SETTINGS, gatewayFallback: true, gateway: 'http://example.com' }, target)).toBeUndefined();
  });
});

describe('frame messages', () => {
  it('accept only known, well-formed requests', () => {
    expect(asFrameMessage({ type: 'navigate', url: 'https://a.dash/' })).toEqual({ type: 'navigate', url: 'https://a.dash/', replace: false });
    expect(asFrameMessage({ type: 'title', title: 'x'.repeat(500) })).toEqual({ type: 'title', title: 'x'.repeat(200) });
    expect(asFrameMessage({ type: 'navigate' })).toBeUndefined();
    expect(asFrameMessage({ type: 'eval', url: 'x' })).toBeUndefined();
    expect(asFrameMessage('navigate')).toBeUndefined();
  });
});
