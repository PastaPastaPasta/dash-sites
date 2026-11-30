// Renders the toolbar icons from static/icons/*.svg: 16 px from icon16.svg, every larger size from icon.svg.
//   node packages/extension/scripts/icons.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const svg = (name) => readFileSync(join(root, 'static', 'icons', name), 'utf8');
const targets = [
  [16, 'icon16.svg', 'static/icons/16.png'],
  [32, 'icon.svg', 'static/icons/32.png'],
  [48, 'icon.svg', 'static/icons/48.png'],
  [128, 'icon.svg', 'static/icons/128.png'],
];

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const [size, source, out] of targets) {
  await page.setViewportSize({ width: size, height: size });
  const markup = svg(source).replace('<svg ', `<svg width="${size}" height="${size}" `);
  await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${markup}`);
  await page.screenshot({ path: join(root, out), omitBackground: true });
  console.log(out);
}
await browser.close();
