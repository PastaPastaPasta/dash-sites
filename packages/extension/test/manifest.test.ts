import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SEARCH_ENGINES } from '../src/shared.js';

const manifest = JSON.parse(readFileSync(new URL('../static/manifest.json', import.meta.url), 'utf8')) as chrome.runtime.ManifestV3;
const covers = (pattern: string, url: string): boolean => {
  const [, scheme, host] = /^(\*|https?):\/\/([^/]+)\/\*$/.exec(pattern) ?? [];
  const target = new URL(url);
  if (!host || (scheme !== '*' && `${scheme}:` !== target.protocol)) return false;
  return host.startsWith('*.') ? target.hostname === host.slice(2) || target.hostname.endsWith(host.slice(1)) : target.hostname === host;
};

describe('manifest', () => {
  it('asks at install only for .dash addresses and what the rules and settings need', () => {
    expect(manifest.host_permissions).toEqual(['*://*.dash/*']);
    expect(manifest.permissions).toEqual(['declarativeNetRequestWithHostAccess', 'storage']);
    expect(manifest.optional_permissions).toEqual(['webNavigation']);
    expect(manifest.description!.length).toBeLessThanOrEqual(132);
  });

  it('lists an optional host for each search engine a rule redirects', () => {
    const samples: Record<string, string[]> = {
      Google: ['https://www.google.com/search?q=a', 'https://www.google.co.uk/search?q=a', 'https://www.google.com.br/search?q=a'],
      Bing: ['https://www.bing.com/search?q=a'],
      DuckDuckGo: ['https://duckduckgo.com/?q=a', 'https://html.duckduckgo.com/html/?q=a'],
      Brave: ['https://search.brave.com/search?q=a'],
      Yahoo: ['https://search.yahoo.com/search?p=a', 'https://uk.search.yahoo.com/search?p=a'],
      Ecosia: ['https://www.ecosia.org/search?q=a'],
      Startpage: ['https://www.startpage.com/sp/search?query=a'],
      Kagi: ['https://kagi.com/search?q=a'],
      Qwant: ['https://www.qwant.com/?q=a'],
    };
    expect(Object.keys(samples)).toEqual(SEARCH_ENGINES.map((engine) => engine.name));
    for (const engine of SEARCH_ENGINES) {
      for (const url of samples[engine.name]!) {
        expect(new RegExp(`^${engine.prefix}`, 'i').test(url), url).toBe(true);
        expect(manifest.optional_host_permissions!.some((pattern) => covers(pattern, url)), url).toBe(true);
      }
    }
  });
});
