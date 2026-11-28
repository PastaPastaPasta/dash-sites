import { describe, expect, it } from 'vitest';
import { dataUrl, resolveSpecifier, Rewriter, type SiteFile } from '../src/render.js';

const file = (path: string, type: string, text = ''): SiteFile => ({ path, type, bytes: new TextEncoder().encode(text) });
const files = new Map([file('/a.png', 'image/png'), file('/b c.png', 'image/png'), file('/app.js', 'text/javascript', "import './lib/x y.js';"), file('/lib/x y.js', 'text/javascript')].map((f) => [f.path, f]));
const rewriter = (): Rewriter => new Rewriter({ origin: 'https://alice.dash', url: 'https://alice.dash/', html: '', files }, (_type, bytes) => `blob:${bytes.length}:${Math.random().toString(36).slice(2, 6)}`, true);

describe('rewriting a page', () => {
  it('rewrites srcset candidates, keeping URLs that hold commas', () => {
    const r = rewriter();
    const out = r.srcset('/a.png 1x, data:image/png;base64,AA,BB 2x,/b%20c.png 3x', 'https://alice.dash/');
    const parts = out.split(', ');
    expect(parts).toHaveLength(3);
    expect(parts[0]).toMatch(/^blob:\S+ 1x$/);
    expect(parts[1]).toBe('data:image/png;base64,AA,BB 2x');
    expect(parts[2]).toMatch(/^blob:\S+ 3x$/);
    expect(r.srcset('/a.png,', 'https://alice.dash/')).toMatch(/^blob:\S+$/);
  });

  it('splits srcset at ASCII whitespace only, as HTML does', () => {
    expect(rewriter().srcset('/hero\u00a0wide.png 1x', 'https://alice.dash/')).toBe('/hero\u00a0wide.png 1x');
  });

  it('writes data URLs with no whitespace in their type, so srcset keeps them whole', () => {
    expect(dataUrl('image/svg+xml; charset=utf-8', new Uint8Array([60]))).toBe('data:image/svg+xml;charset=utf-8;base64,PA==');
    expect(dataUrl('image/png', new Uint8Array([60]))).toBe('data:image/png;base64,PA==');
  });

  it('maps module URLs as module specifiers are written: percent-encoded', () => {
    const r = rewriter();
    const map = JSON.parse(r.importMap()) as { imports: Record<string, string> };
    expect(Object.keys(map.imports).sort()).toEqual(['https://alice.dash/app.js', 'https://alice.dash/lib/x%20y.js']);
    expect(r.module("import './lib/x y.js'; import('./lib/x y.js');", 'https://alice.dash/app.js')).toBe(
      'import \'https://alice.dash/lib/x%20y.js\'; import("https://alice.dash/lib/x%20y.js");',
    );
  });

  it('sends a computed import() through the sandbox, with the module\'s site URL and any options', () => {
    const source = "const u = '/vendor/sdk.js'; import(/* x */ u); import (a, { with: { type: 'json' } }); import('./lib/x y.js'); import.meta.url;";
    expect(rewriter().module(source, 'https://alice.dash/assets/app.js')).toBe(
      'const u = \'/vendor/sdk.js\'; __dashSitesImport("https://alice.dash/assets/app.js",/* x */ u); __dashSitesImport("https://alice.dash/assets/app.js",a, { with: { type: \'json\' } }); import("https://alice.dash/assets/lib/x%20y.js"); __dashSitesMeta("https://alice.dash/assets/app.js").url;',
    );
  });

  it('leaves source- and defer-phase imports as they are', () => {
    const source = 'const w = import.source(u); const d = import.defer(v); import(x);';
    expect(rewriter().module(source, 'https://alice.dash/app.js')).toBe(
      'const w = import.source(u); const d = import.defer(v); __dashSitesImport("https://alice.dash/app.js",x);',
    );
  });

  it('gives import.meta the module\'s site URL', () => {
    expect(rewriter().module("const icon = new URL('./icon.svg', import.meta.url); import.meta.resolve('./x.js');", 'https://alice.dash/assets/app.js')).toBe(
      'const icon = new URL(\'./icon.svg\', __dashSitesMeta("https://alice.dash/assets/app.js").url); __dashSitesMeta("https://alice.dash/assets/app.js").resolve(\'./x.js\');',
    );
  });

  it('resolves a computed specifier as the module would, leaving bare and absolute ones alone', () => {
    const base = 'https://alice.dash/assets/app.js';
    expect(resolveSpecifier('/vendor/sdk.js', base)).toBe('https://alice.dash/vendor/sdk.js');
    expect(resolveSpecifier('./x y.js', base)).toBe('https://alice.dash/assets/x%20y.js');
    expect(resolveSpecifier('../lib.js', base)).toBe('https://alice.dash/lib.js');
    expect(resolveSpecifier(new URL('https://cdn.example/m.js'), base)).toBe('https://cdn.example/m.js');
    expect(resolveSpecifier('react', base)).toBe('react');
  });
});
