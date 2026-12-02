// Builds the write site: a Dash Site of three small files, plus the SDK, which it names by hash in
// its manifest (WIDGET_SDK in @dash-sites/core/widgets) and does not store.
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = dirname(fileURLToPath(import.meta.url));
const network = process.env.NETWORK ?? 'testnet';
const out = join(root, 'dist');
const SDK_PATH = '/dash-evo-sdk.js';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const result = await build({
  entryPoints: [join(root, 'src', 'main.ts')],
  outfile: join(out, 'app.js'),
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  metafile: true,
  define: { __NETWORK__: JSON.stringify(network), __ONLY_NETWORK__: JSON.stringify(network) },
  plugins: [
    {
      name: 'sdk-from-site',
      setup(build) {
        build.onResolve({ filter: /^@dashevo\/evo-sdk$/ }, () => ({ path: SDK_PATH, external: true }));
      },
    },
  ],
  logLevel: 'warning',
});
for (const file of ['index.html', 'styles.css']) copyFileSync(join(root, 'src', file), join(out, file));
console.log(out, Object.fromEntries(Object.entries(result.metafile.outputs).map(([path, output]) => [path.split('/').pop(), output.bytes])));
