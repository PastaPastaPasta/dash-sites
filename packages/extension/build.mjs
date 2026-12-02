import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { zipSync } from 'fflate';
import { evoWasmPlugin, x11StrictPlugin } from '../../scripts/evo-wasm.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const out = join(root, 'build');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
rmSync(out, { recursive: true, force: true });
// Zip times are local wall-clock fields: a date built from local fields gives the same bytes in every time zone.
const MTIME = new Date(2026, 0, 1);

function tree(dir, prefix = '') {
  const files = {};
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(files, tree(path, `${prefix}${entry.name}/`));
    else files[`${prefix}${entry.name}`] = [new Uint8Array(readFileSync(path)), { mtime: MTIME }];
  }
  return files;
}

for (const target of ['chrome', 'firefox']) {
  const dir = join(out, target);
  mkdirSync(dir, { recursive: true });
  const sandbox = target === 'chrome';
  // Catching searches is Chrome only: AMO's policies forbid intercepting searches bound for a search engine.
  const search = target === 'chrome';
  let wasm;
  const common = { bundle: true, minify: true, legalComments: 'none', logLevel: 'warning', target: sandbox ? 'chrome124' : 'firefox140', define: { __SANDBOX__: String(sandbox), __SEARCH__: String(search) } };
  // The background worker holds the SDK and the chain proof for every tab. A service worker cannot
  // use import(), so it is one file.
  await build({
    ...common,
    entryPoints: [join(root, 'src', 'background.ts')],
    outdir: dir,
    format: 'esm',
    plugins: [evoWasmPlugin((bytes) => (wasm = bytes), { noEval: true }), x11StrictPlugin()],
  });
  await build({
    ...common,
    entryPoints: ['site', 'popup', 'options'].map((name) => join(root, 'src', `${name}.ts`)),
    outdir: dir,
    splitting: true,
    format: 'esm',
    chunkNames: 'chunks/[name]-[hash]',
    plugins: [x11StrictPlugin()],
  });
  if (!wasm) throw new Error('the extension build did not load the SDK');
  writeFileSync(join(dir, 'verifier.wasm'), wasm);
  cpSync(join(root, '..', 'core', 'x11', 'x11.wasm'), join(dir, 'x11.wasm'));
  if (sandbox) await build({ ...common, entryPoints: [join(root, 'src', 'sandbox.ts')], outdir: dir, format: 'iife' });
  cpSync(join(root, 'static'), dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(root, 'static', 'manifest.json'), 'utf8'));
  manifest.version = version;
  if (!search) {
    delete manifest.optional_permissions;
    delete manifest.optional_host_permissions;
    // The pages' search markup goes too, so the add-on holds no search UI at all.
    for (const [page, line] of [
      ['options.html', /\r?\n[ \t]*<label class="check" id="searches-row"[^\r\n]*<\/label>(?=\r?\n)/],
      ['popup.html', /\r?\n[ \t]*<p id="searches" hidden>[^\r\n]*<\/p>(?=\r?\n)/],
    ]) {
      const path = join(dir, page);
      const html = readFileSync(path, 'utf8');
      if (!line.test(html)) throw new Error(`${page}: the search markup changed; update the Firefox strip in build.mjs`);
      writeFileSync(path, html.replace(line, ''));
    }
  }
  if (!sandbox) {
    delete manifest.sandbox;
    delete manifest.content_security_policy.sandbox;
    delete manifest.minimum_chrome_version;
    manifest.web_accessible_resources[0].resources = ['site.html'];
    manifest.background = { scripts: ['background.js'], type: 'module' };
    // Firefox leaves an MV3 button in the extensions menu unless it names the toolbar.
    manifest.action.default_area = 'navbar';
    // data_collection_permissions needs Firefox 140 (the current ESR) and Firefox for Android 142. The name a
    // user opens goes to Dash Platform nodes, which AMO counts as browsing activity.
    manifest.browser_specific_settings = {
      gecko: { id: 'dash-sites@thepasta.org', strict_min_version: '140.0', data_collection_permissions: { required: ['browsingActivity'] } },
      gecko_android: { strict_min_version: '142.0' },
    };
    rmSync(join(dir, 'sandbox.html'));
  }
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const zip = join(out, `dash-sites-extension-${target}-${version}.zip`);
  writeFileSync(zip, zipSync(tree(dir), { level: 9 }));
  console.log(zip);
}
