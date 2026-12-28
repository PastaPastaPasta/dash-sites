// Builds the reference page of docs/VISUAL-BUILDER.md §3 in the page editor of the built builder
// (dist-site, as dash.site/new serves it, with its Content-Security-Policy), with no network.
//   npm run build && node e2e/page-editor.mjs [screenshot-dir]
// Checks: no policy violations, no request to any other host, the editor loads only when opened,
// the published HTML matches what the editor shows and stays within the measured size budget.
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brotliCompressSync, constants, deflateSync, gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { zipSync } from 'fflate';
import { chromium } from 'playwright';
import { chooseLook, closeEditor, fillItems, openEditor, typeInPlace } from './page-editor-steps.mjs';
import { testChain, testGallery, testImports, testMedia } from './page-editor-sites.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const site = join(repo, 'packages', 'builder', 'dist-site');
const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const check = (ok, message) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message.trim().replace(/\s+/g, ' ')}`);
  if (!ok) process.exitCode = 1;
};
const brotli = (bytes) => brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
const gzip = (bytes) => gzipSync(bytes, { level: 9 }).length;

// The policy of dash.site/new (packages/builder/build.mjs) and of the builder's own meta tag.
const HEADER_CSP =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' data:; img-src 'self' data: https:; media-src https:; font-src 'self'; connect-src https:; frame-src 'self' about: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const META_CSP =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' data:; img-src 'self' data: https:; media-src https:; font-src 'self'; connect-src https:; frame-src 'self' about: data:; base-uri 'none'; form-action 'none'";
// Published reference page, excluding the separate image and model files.
const BASELINE = { raw: 3233, gzip: 1582, brotli: 1205 };

if (!existsSync(join(site, '_headers'))) throw new Error('build first: npm run build');
const headers = readFileSync(join(site, '_headers'), 'utf8');
const served = Object.fromEntries([...headers.split('\n/new/')[0].matchAll(/^ {2}([\w-]+): (.*)$/gm)].map((m) => [m[1], m[2]]));
check(served['Content-Security-Policy'] === HEADER_CSP, 'dash.site/new is served with the pinned Content-Security-Policy');
const index = readFileSync(join(site, 'new', 'index.html'), 'utf8');
check(index.includes(`<meta http-equiv="Content-Security-Policy" content="${META_CSP}">`), 'the builder page carries the same policy in its meta tag');

function png(width, height) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes) => {
    let c = 0xffffffff;
    for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let seed = 7;
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const noise = (seed >> 16) % 24;
      const at = y * (width * 3 + 1) + 1 + x * 3;
      const grain = 30 * Math.sin(x / 23 + 4 * Math.sin(y / 61));
      raw[at] = Math.min(255, 150 + grain + noise);
      raw[at + 1] = Math.min(255, 100 + grain * 0.7 + noise);
      raw[at + 2] = Math.min(255, 55 + grain * 0.4 + noise);
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const work = mkdtempSync(join(tmpdir(), 'page-editor-'));
const photo = join(work, 'alice.png');
writeFileSync(photo, png(1200, 900));
await build({ entryPoints: [join(repo, 'packages', 'builder', 'src', 'page', 'render.ts')], bundle: true, platform: 'node', format: 'esm', outfile: join(work, 'render.mjs'), logLevel: 'warning' });
const { renderSite } = await import(pathToFileURL(join(work, 'render.mjs')).href);

// These two need HTTPS, which this local server does not have.
const plain = Object.fromEntries(Object.entries(served).filter(([name]) => !['Cross-Origin-Opener-Policy', 'Strict-Transport-Security'].includes(name)));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  let path = normalize(new URL(req.url, 'http://x').pathname);
  if (path === '/new') path = '/new/index.html';
  const file = join(site, path);
  if (!file.startsWith(site) || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  res.writeHead(200, { ...plain, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const host = `builder.test:${server.address().port}`;
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP builder.test 127.0.0.1'] });

const violations = [];
const outside = [];
const requested = [];
async function open({ phone = false, dark = false, draft, stubs = {}, expectedError = () => false } = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, colorScheme: dark ? 'dark' : 'light', hasTouch: phone, isMobile: phone });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.host === host || url.protocol === 'data:' || url.protocol === 'blob:') return route.continue();
    if (url.protocol === 'https:' && Object.hasOwn(stubs, url.host)) return stubs[url.host](route, url);
    outside.push(route.request().url());
    return route.abort();
  });
  await context.addInitScript((saved) => {
    document.addEventListener('securitypolicyviolation', (event) => console.error(`CSP violation: ${event.violatedDirective} ${event.blockedURI}`));
    if (saved && window === window.top) for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
  }, draft);
  const page = await context.newPage();
  // The script this test adds to every document is refused in the preview frame, where no script may run: that is the frame working.
  const ownScript = (m) => /^Blocked script execution in 'about:srcdoc[^']*' because the document's frame is sandboxed/.test(m.text());
  page.on('console', (m) => m.type() === 'error' && !expectedError(m) && !ownScript(m) && violations.push(m.text()));
  page.on('pageerror', (e) => violations.push(`page error: ${e.message}`));
  page.on('request', (r) => requested.push(r.url()));
  await page.goto(`http://${host}/new`);
  await page.locator('#templates .tpl-open').first().waitFor({ state: 'attached' });
  return page;
}

const ABOUT =
  'I started with a borrowed chisel and a kitchen table, and ten years later the table is the only thing in the flat I did not make. This page collects the pieces I have for sale, the notes I keep on sharpening and joinery, and the places where you can find me. Everything here is paid for once and stored on Dash Platform under my name, so it stays up without a hosting bill.';

try {
  const page = await open();
  check(await page.isVisible('#choose-template') && await page.getAttribute('#choose-template', 'href') === '#templates', 'the blank page shows the template primary action');
  check(!requested.some((url) => /\/c\/editor-/.test(url)), 'the builder loads without the editor');
  await page.goto(`http://${host}/new#signin=key&name=sample42.dash`);
  await page.reload();
  check(await page.isVisible('#signin') && await page.inputValue('#new-label') === 'sample42' && !new URL(page.url()).hash, 'a sign-in handoff opens the requested form, suggests the name and clears the fragment');
  await page.keyboard.press('Escape');
  await page.click('#account');
  check(await page.isVisible('#wallet-button') && await page.isHidden('#signin'), 'returning to sign-in defaults to the wallet');
  await page.keyboard.press('Escape');
  await page.click('#blank-page');
  await page.locator('.ed .dsp h1').waitFor();
  check((await page.textContent('#themes button[aria-checked=true]')) === 'Auto', 'a new page starts on the look that follows the visitor’s light or dark setting');
  check(requested.some((url) => /\/c\/editor-/.test(url)), 'opening the page editor loads it');
  await typeInPlace(page, '.dsp h1', 'Alice Nakamoto');
  await typeInPlace(page, '.dsp p.lead', 'Woodworker in Lisbon. I build small furniture and write about the tools.');
  await page.locator('.dsp header').click();
  await page.setInputFiles('.ed-image:visible input[type=file]', photo);
  await page.waitForSelector('.ed-size:visible select', { timeout: 30000 });
  const sizes = await page.locator('.ed-size:visible option').allTextContents();
  check(sizes.length >= 2 && sizes.every((text) => /\d+ × \d+, [\d.]+ KB, 0\.\d{5} DASH/.test(text)), `the picture is offered in ${sizes.length} sizes with their prices: ${sizes.join(' | ')}`);
  await page.selectOption('.ed-size:visible select', { index: 0 });
  await page.waitForSelector('.dsp img.pic[src^="data:image/"]');
  await typeInPlace(page, '.dsp .tx', ABOUT);
  await fillItems(page, '.links', [
    { label: 'Shop: stools and side tables', url: 'https://example.com/shop' },
    { label: 'Notes on sharpening', url: '/notes/sharpening' },
    { label: 'Mastodon', url: 'https://example.social/@alice' },
    { label: 'Write to me', url: 'mailto:alice@example.com' },
  ]);
  await page.locator('.dsp .links').click();
  const offered = await page.locator('.ed-add option').evaluateAll((options) => options.map((option) => option.value));
  check(offered.includes('chain') && !['comments', 'poll', 'signin'].some((type) => offered.includes(type)), 'a mainnet builder offers no comments, polls or signing in, which need a contract mainnet does not have yet');
  await page.selectOption('.ed-add', 'cards');
  await page.waitForSelector('.dsp .cards');
  await fillItems(page, '.cards', [
    { title: 'Made to order', text: 'Each piece is cut and finished by hand in four to six weeks.' },
    { title: 'Local oak and ash', text: 'Timber comes from two sawmills within an hour of the workshop.' },
    { title: 'Pay in Dash', text: 'Send to alice.dash from any DashPay wallet, with no card fees.' },
  ]);
  await typeInPlace(page, '.dsp footer.fine', 'alice.dash is published on Dash Platform.');
  await chooseLook(page, 'Night');
  await chooseLook(page, 'Paper');
  check(/^0\.\d{5} DASH/.test(await page.textContent('.ed-cost b')), `the editor shows the cost while editing: ${(await page.textContent('.ed-cost')).replace(/\s+/g, ' ')}`);
  const canvas = (await page.locator('.dsp main').innerText()).replace(/\s+/g, ' ').trim();
  await page.locator('.dsp header img').click();
  await page.locator('.dsp header').evaluate((element) => element.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(400);
  if (shots) await page.screenshot({ path: join(shots, 'editor-desktop-light.png') });
  await closeEditor(page);

  check(await page.isHidden('#choose-template'), 'a draft hides the blank-only template primary action');
  check(await page.textContent('#page-draft') === 'Your draft is kept in this browser.' && (await page.textContent('#page-summary')) === 'one page, 5 blocks', `the builder lists the page: ${await page.textContent('#page-summary')}`);
  await page.waitForFunction(() => /^About /.test(document.getElementById('page-cost')?.textContent ?? ''), undefined, { timeout: 60000 });
  check(/^About 0\.\d{5} DASH to publish, paid once\. Of that, one picture \([\d.]+ KB\) is about 0\.\d{5} DASH\.$/.test(await page.textContent('#page-cost')), `and splits its cost: ${await page.textContent('#page-cost')}`);
  check((await page.locator('#page-images li').count()) === 1 && /KB, 0\.\d{5} DASH/.test(await page.textContent('#page-images li')), `and lists the image with its price: ${await page.textContent('#page-images li')}`);
  await page.waitForTimeout(400);
  if (shots) await page.screenshot({ path: join(shots, 'builder-page-tab.png'), fullPage: true });

  const stored = await page.evaluate(() => ({ model: localStorage.getItem('dash-sites.page'), images: localStorage.getItem('dash-sites.page-images') }));
  const model = JSON.parse(stored.model);
  const images = Object.entries(JSON.parse(stored.images)).map(([path, data]) => ({ path, type: 'image/webp', bytes: new Uint8Array(Buffer.from(data, 'base64')) }));
  check(model.v === 2 && model.pages[0].blocks.length === 5 && images.length === 1 && images[0].path === model.pages[0].blocks[0].props.image, `the draft keeps the page model (${stored.model.length} bytes) and its image (${images[0]?.bytes.length} bytes, ${images[0]?.path})`);
  const files = renderSite(model, 'yourname.dash', images);
  const html = Buffer.from(files.find((f) => f.path === '/index.html').bytes);
  const again = Buffer.from(renderSite(JSON.parse(stored.model), 'yourname.dash', images).find((f) => f.path === '/index.html').bytes);
  check(html.equals(again), 'the same model gives the same bytes');
  const preview = page.frameLocator('#frame').locator('section.pv:visible main');
  const publishedMain = await page.evaluate((html) => new DOMParser().parseFromString(html, 'text/html').querySelector('main').innerHTML, html.toString());
  const previewMain = (await preview.innerHTML()).replace(/src="data:image\/webp;base64,([^"]+)"/g, (whole, data) => `src="${images.find((image) => Buffer.from(image.bytes).toString('base64') === data)?.path ?? whole}"`);
  check(previewMain === publishedMain, 'the preview contains the published main content and its picture');
  check((await preview.innerText()).replace(/\s+/g, ' ').trim() === canvas, 'the editor shows the same text as the published page');
  check(!/<script|<link|@import|url\(/i.test(html.toString()) && html.toString().split('<style>').length === 2, 'the published page has one inline stylesheet, no script and no outside fonts');
  const size = { raw: html.length, gzip: gzip(html), brotli: brotli(html) };
  const within = (key) => size[key] <= BASELINE[key] * 1.15;
  check(within('raw') && within('gzip') && within('brotli'), `the reference page is ${size.raw} bytes, ${size.gzip} gzip, ${size.brotli} brotli (15% margin over measured baseline: ${BASELINE.raw}, ${BASELINE.gzip}, ${BASELINE.brotli})`);
  const modelFile = Buffer.from(files.find((f) => f.path === '/dash-site.json').bytes);
  check(modelFile.length > 0, `page model /dash-site.json: ${modelFile.length} bytes, ${gzip(modelFile)} gzip; picture ${images[0].bytes.length} bytes`);

  const published = (theme) =>
    Buffer.from(renderSite({ ...model, theme }, 'alice.dash', images).find((f) => f.path === '/index.html').bytes)
      .toString()
      .replace(/src="(\/images\/[^"]+)"/g, (_, path) => `src="data:image/webp;base64,${Buffer.from(images.find((i) => i.path === path).bytes).toString('base64')}"`);
  const grounds = [];
  const looks = shots ? ['paper', 'night', 'signal'] : [];
  for (const look of [...looks, 'auto-light', 'auto-dark']) {
    const [theme, colorScheme = 'light'] = look.split('-');
    const view = await browser.newPage({ viewport: { width: 900, height: 1000 }, colorScheme, offline: true });
    view.on('request', (request) => {
      if (/^https?:/.test(request.url())) outside.push(request.url());
    });
    await view.setContent(published(theme));
    if (theme === 'auto') grounds.push(await view.evaluate(() => `${getComputedStyle(document.body).backgroundColor} ${getComputedStyle(document.body).color}`));
    if (shots) await view.screenshot({ path: join(shots, `page-${look}.png`), fullPage: true });
    await view.close();
  }
  check(grounds[0] === 'rgb(246, 247, 249) rgb(20, 26, 34)' && grounds[1] === 'rgb(13, 20, 32) rgb(233, 238, 246)', `a page with the Auto look is light for a visitor on light and dark for one on dark: ${grounds.join(' | ')}`);

  await page.reload();
  await page.waitForSelector('#edit-page');
  check((await page.textContent('#page-summary')).includes('5 blocks') && (await page.locator('#page-images li').count()) === 1, 'a reload keeps the draft and its image');
  await page.click('#tab-upload');
  const zip = join(work, 'site.zip');
  writeFileSync(zip, zipSync({ 'my-site/index.html': new TextEncoder().encode('<h1>Uploaded</h1>'), 'my-site/a.css': new TextEncoder().encode('h1{}') }));
  await page.setInputFiles('#pick-zip', zip);
  await page.waitForFunction(() => /^2 files/.test(document.getElementById('upload-status')?.textContent ?? ''));
  await page.frameLocator('#frame').getByRole('heading', { name: 'Uploaded' }).waitFor();
  check((await page.frameLocator('#frame').locator('h1').textContent()) === 'Uploaded', 'the upload tab still works');
  await page.click('#tab-write');
  await page.frameLocator('#frame').getByRole('heading', { name: 'Alice Nakamoto' }).waitFor();
  check((await page.frameLocator('#frame').locator('h1').textContent()) === 'Alice Nakamoto', 'and switching back shows the built page');
  await page.context().close();

  const legacy = await open({ draft: { 'dash-sites.draft': JSON.stringify({ title: 'Old page', tagline: 'From the form', body: 'Some *text*.', links: [{ label: 'Code', url: 'github.com/x' }], theme: 'night' }) } });
  await legacy.frameLocator('#frame').getByRole('heading', { name: 'Old page' }).waitFor();
  check((await legacy.textContent('#page-summary')) === 'one page, 3 blocks' && await legacy.frameLocator('#frame').locator('.tx em').innerText() === 'text' && await legacy.frameLocator('#frame').getByRole('link', { name: 'Code' }).isVisible(), 'a draft of the old form opens as a header, a text block and a link list');
  check((await legacy.textContent('#themes button[aria-checked=true]')) === 'Night', 'with its look');
  await legacy.context().close();

  for (const dark of [false, true]) {
    const phone = await open({ phone: true, dark, draft: { 'dash-sites.page': stored.model, 'dash-sites.page-images': stored.images } });
    await openEditor(phone);
    await phone.locator('.dsp h1').tap();
    await phone.waitForTimeout(300);
    await phone.selectOption('.ed-add', 'button');
    await phone.waitForSelector('.dsp .btn');
    const inView = await phone.locator('.ed-done, .ed-cost b').evaluateAll((elements) => elements.length === 2 && elements.every((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return width > 0 && height > 0 && x >= 0 && x + width <= innerWidth && y >= 0 && y + height <= innerHeight;
    }));
    check(inView, `on a phone${dark ? ' in dark mode' : ''} the editor adds blocks and keeps Review and the cost in view`);
    if (shots) await phone.screenshot({ path: join(shots, `editor-phone-${dark ? 'dark' : 'light'}.png`) });
    await phone.context().close();
  }
  const darkDesktop = await open({ dark: true, draft: { 'dash-sites.page': stored.model, 'dash-sites.page-images': stored.images } });
  await openEditor(darkDesktop);
  await darkDesktop.locator('.dsp header img').click();
  await darkDesktop.click('.ed-image:visible button:has-text("Show smaller sizes")');
  await darkDesktop.waitForSelector('.ed-size:visible select', { timeout: 30000 });
  const kept = await darkDesktop.locator('.ed-size:visible option').allTextContents();
  check(kept.length >= 1 && (await darkDesktop.inputValue('.ed-size:visible select')) === model.pages[0].blocks[0].props.image, `an image reloaded from the draft can be made smaller: ${kept.join(' | ')}`);
  await darkDesktop.locator('.dsp .cards').click();
  await chooseLook(darkDesktop, 'Night');
  if (shots) await darkDesktop.screenshot({ path: join(shots, 'editor-desktop-dark.png') });
  await darkDesktop.context().close();

  const v1 = await open({ draft: { 'dash-sites.page': readFileSync(join(repo, 'packages/core/test/fixtures/formats/page-model-v1.json'), 'utf8') } });
  await openEditor(v1);
  check((await v1.locator('.dsp h1').innerText()) === 'Alice Nakamoto' && (await v1.locator('.dsp .tx').innerText()).includes('borrowed chisel'), 'the frozen version 1 draft opens in the editor');
  await v1.context().close();
  await testGallery({ open, check, shots, renderSite });
  await testMedia({ open, check, renderSite, image: png(12, 8) });
  await testChain({ open, check });
  await testImports({ open, check, shots });

  // Large files kept outside Platform: every host is a stand-in, so nothing leaves this machine.
  let picture;
  const cors = { 'access-control-allow-origin': '*' };
  const bucket = new Map();
  const sent = { put: undefined, pin: undefined };
  const stubs = {
    'media.example.com': (route, url) => route.fulfill({ status: 200, headers: cors, body: url.pathname === '/alice.webp' ? picture : Buffer.from('another file') }),
    'bucket.example.com': (route, url) => {
      sent.put = { method: route.request().method(), path: url.pathname, auth: route.request().headers().authorization ?? '' };
      bucket.set(url.pathname.replace(/^\/media/, ''), route.request().postDataBuffer());
      return route.fulfill({ status: 200, headers: cors, body: '' });
    },
    'cdn.example.com': (route, url) => (bucket.has(url.pathname) ? route.fulfill({ status: 200, headers: cors, body: bucket.get(url.pathname) }) : route.fulfill({ status: 404, headers: cors, body: '' })),
    'uploads.pinata.cloud': (route) => {
      sent.pin = { method: route.request().method(), auth: route.request().headers().authorization ?? '' };
      return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ data: { cid: 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi' } }) });
    },
    'cdn.jsdelivr.net': (route) => route.abort(),
    'unpkg.com': (route) => route.abort(),
  };
  const draft = { 'dash-sites.page': stored.model, 'dash-sites.page-images': stored.images };
  // The two npm mirrors are offline and Playwright's fake clock cannot run in sandboxed frames.
  const panel = await open({ draft, stubs, expectedError: (message) =>
    (/^https:\/\/(cdn\.jsdelivr\.net|unpkg\.com)\//.test(message.location().url) && message.text().includes('ERR_FAILED')) ||
    message.text().startsWith("Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed")
  });
  await openEditor(panel);
  await panel.locator('.dsp .tx').click();
  await panel.selectOption('.ed-add', 'image');
  await panel.setInputFiles('.ed-image:visible input[type=file]', photo);
  await panel.waitForSelector('.dsp figure img[src^="data:image/"]', { timeout: 30000 });
  await closeEditor(panel);
  const photoPath = await panel.evaluate(() => JSON.parse(localStorage.getItem('dash-sites.page')).pages[0].blocks.find((block) => block.type === 'image').props.src);
  picture = Buffer.from(await panel.evaluate((path) => JSON.parse(localStorage.getItem('dash-sites.page-images'))[path], photoPath), 'base64');
  draft['dash-sites.page'] = await panel.evaluate(() => localStorage.getItem('dash-sites.page'));
  draft['dash-sites.page-images'] = await panel.evaluate(() => localStorage.getItem('dash-sites.page-images'));
  const listed = panel.locator(`#page-images li:has-text("${photoPath}")`);
  await panel.click('#outside summary');
  const row = panel.locator('.outside-files li');
  check((await row.count()) === 1 && /KB, about 0\.\d{5} DASH on Platform/.test(await row.textContent()), `the builder offers to move the one large file: ${(await row.textContent()).replace(/\s+/g, ' ')}`);
  await panel.waitForFunction(() => /^About /.test(document.getElementById('page-cost')?.textContent ?? ''), undefined, { timeout: 60000 });
  const before = await panel.textContent('#page-cost');
  await row.locator('input').fill('https://media.example.com/other.webp');
  await row.locator('button:has-text("Check and keep outside")').click();
  await row.locator('.error').waitFor();
  check(/not the file that was published/.test(await row.locator('.error').textContent()), `an address that serves something else is refused: ${await row.locator('.error').textContent()}`);
  await row.locator('input').fill('https://media.example.com/alice.webp');
  await row.locator('button:has-text("Check and keep outside")').click();
  await row.locator('.outside-places').waitFor();
  check((await row.locator('.outside-places').textContent()) === 'Kept at media.example.com', 'an address that serves the file is kept as its place');
  const after = await panel.textContent('#page-cost');
  const total = (text) => Number(/^About ([\d.]+) DASH/.exec(text)?.[1]);
  check(/one picture \([\d.]+ KB\) is about 0\.\d{5} DASH\. One picture is kept outside Platform/.test(after) && total(after) < total(before) / 2, `and the page costs less: ${after}`);
  check(/outside Platform$/.test(await listed.textContent()), 'the image is listed as kept outside');
  if (shots) await panel.locator('#step-content').screenshot({ path: join(shots, 'outside-address-light.png') });

  await row.locator('button:has-text("Store on Platform instead")').click();
  await panel.waitForFunction((text) => document.getElementById('page-cost').textContent === text, before);
  check((await row.locator('.outside-places').count()) === 0, 'it can be put back on Platform');

  await panel.click('#outside-panel .chips button:has-text("Upload to a bucket")');
  const fields = panel.locator('.outside-fields:visible input');
  for (const [i, value] of ['https://bucket.example.com', 'media', 'auto', 'AKIAEXAMPLE', 'secret', 'https://cdn.example.com', 'site/'].entries()) await fields.nth(i).fill(value);
  await row.locator('button:has-text("Upload and keep outside")').click();
  await row.locator('.outside-places').waitFor();
  const key = [...bucket.keys()][0] ?? '';
  check(sent.put?.method === 'PUT' && /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\//.test(sent.put.auth) && /^\/site\/[0-9a-f]{64}\.(webp|jpg)$/.test(key) && picture.equals(bucket.get(key)), `a bucket upload is one signed PUT, named by the file’s hash: ${sent.put?.path}`);
  check((await row.locator('.outside-places').textContent()) === 'Kept at cdn.example.com', 'and the file is kept outside once the bucket serves it back');
  if (shots) await panel.locator('#step-content').screenshot({ path: join(shots, 'outside-bucket-light.png') });

  await panel.clock.install();
  await panel.click('#outside-panel .chips button:has-text("Pin on IPFS with Pinata")');
  await panel.locator('.outside-fields:visible input').fill('pinata-jwt');
  await row.locator('button:has-text("Also pin here")').click();
  await row.locator('.status:has-text("Waiting for IPFS")').waitFor();
  for (let i = 0; i < 15 && (await row.locator('.error').count()) === 0; i++) {
    await panel.clock.fastForward(10_000);
    await panel.waitForTimeout(200);
  }
  check(sent.pin?.method === 'POST' && sent.pin.auth === 'Bearer pinata-jwt', 'pinning is one upload to Pinata with the owner’s key');
  check(/It was uploaded, but IPFS bafybeigdy… did not serve it back/.test(await row.locator('.error').textContent()), 'a pin that IPFS cannot serve yet is not counted as a place');
  await row.locator('button:has-text("Keep it outside anyway")').click();
  await panel.waitForFunction(() => /IPFS/.test(document.querySelector('.outside-places')?.textContent ?? ''));
  check((await row.locator('.outside-places').textContent()) === 'Kept at cdn.example.com and IPFS bafybeigdy…', 'unless the owner says to keep it');

  const remembered = await panel.evaluate(() => localStorage.getItem('dash-sites.outside'));
  check(Object.values(JSON.parse(remembered))[0]?.length === 2, 'the places are remembered in this browser, by the file’s hash');
  await panel.context().close();
  for (const [phone, dark] of [[false, false], [false, true], [true, false], [true, true]]) {
    const again = await open({ phone, dark, draft: { ...draft, 'dash-sites.outside': remembered }, stubs });
    await again.click('#outside summary');
    const where = `${phone ? 'phone-' : ''}${dark ? 'dark' : 'light'}`;
    check((await again.locator('#page-images li:has-text("outside Platform")').count()) === 1 && (await again.locator('.outside-places').count()) === 1, `a reload${phone ? ' on a phone' : ''}${dark ? ' in dark mode' : ''} keeps the file outside`);
    check(await again.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `and the page fits the ${phone ? 'phone' : 'window'} without scrolling sideways`);
    if (shots) await again.locator('#step-content').screenshot({ path: join(shots, `outside-panel-${where}.png`) });
    if (shots && !phone) await again.screenshot({ path: join(shots, `builder-${where}.png`), fullPage: true });
    await again.context().close();
  }

  check(violations.length === 0, `no policy violations or page errors${violations.length ? `: ${[...new Set(violations)].join(' | ')}` : ''}`);
  check(outside.length === 0, `no request to any other host${outside.length ? `: ${[...new Set(outside)].join(' ')}` : ''}`);

  const assets = join(site, 'new', 'assets');
  const imports = (file) => [...readFileSync(join(assets, file), 'utf8').matchAll(/(?:from|import)\s*\(?\s*"\.\/((?:c\/)?[\w.-]+\.js)"/g)].map((m) => (file.startsWith('c/') && !m[1].startsWith('c/') ? `c/${m[1]}` : m[1]));
  const reach = (start, dynamic) => {
    const seen = new Set();
    const visit = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      const text = readFileSync(join(assets, file), 'utf8');
      const found = dynamic ? imports(file) : [...text.matchAll(/from\s*"\.\/((?:c\/)?[\w.-]+\.js)"|import\s*"\.\/((?:c\/)?[\w.-]+\.js)"/g)].map((m) => m[1] ?? m[2]).map((f) => (file.startsWith('c/') && !f.startsWith('c/') ? `c/${f}` : f));
      for (const next of found) visit(next);
    };
    visit(start);
    return seen;
  };
  const sign = reach(readdirSync(assets).find((name) => /^app-\w+\.js$/.test(name)), false);
  const entry = `c/${readdirSync(join(assets, 'c')).find((name) => name.startsWith('editor-'))}`;
  const editorFiles = [...reach(entry, true)].filter((file) => !sign.has(file) && !/\/(evo|connect)-/.test(file));
  const sum = (files, fn) => files.reduce((total, file) => total + fn(readFileSync(join(assets, file))), 0);
  check(sign.size > 0, `builder page script: ${sum([...sign], (b) => b.length)} bytes, ${sum([...sign], brotli)} brotli (${sign.size} files)`);
  check(editorFiles.length > 0, `editor, loaded when opened: ${sum(editorFiles, (b) => b.length)} bytes, ${sum(editorFiles, brotli)} brotli (${editorFiles.length} files)`);
} finally {
  await browser.close();
  server.close();
  rmSync(work, { recursive: true, force: true });
}
