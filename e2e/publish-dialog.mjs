// Closes the publishing dialog of the built builder at each point of a sign-in and a publish, with an
// in-memory Platform (e2e/stubs) in place of the network. Nothing is published and nothing is spent.
//   npm run build && node e2e/publish-dialog.mjs [screenshot-dir]
// Checks: a dismissed sign-in never completes, also while a kept wallet session is being restored; the
// page shows the progress, the result and the failure of a publish whose dialog was closed.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { closeEditor, previewTemplate, useTemplate } from './page-editor-steps.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const builder = join(here, '..', 'packages', 'builder');
const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const check = (ok, message) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) process.exitCode = 1;
};
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const work = mkdtempSync(join(tmpdir(), 'publish-dialog-'));
const stubs = {
  name: 'in-memory-platform',
  setup(bundle) {
    for (const part of ['evo', 'social']) bundle.onResolve({ filter: new RegExp(`^@dash-sites/core/${part}$`) }, () => ({ path: join(here, 'stubs', `${part}.js`) }));
  },
};

/** Serves the built page and its styles, with its script built again over the stubs. */
async function serve(network) {
  const site = network === 'mainnet';
  const dist = site ? join(builder, 'dist-site', 'new') : join(builder, 'dist');
  if (!existsSync(join(dist, 'index.html'))) throw new Error('build first: npm run build');
  const script = readdirSync(join(dist, 'assets')).find((file) => /^app-.*\.js$/.test(file));
  const out = join(work, network);
  await build({
    entryPoints: { app: join(builder, 'src', 'main.ts') },
    outdir: out,
    bundle: true,
    splitting: true,
    format: 'esm',
    target: 'es2022',
    chunkNames: 'c/[name]-[hash]',
    jsx: 'automatic',
    loader: { '.css': 'text' },
    logLevel: 'warning',
    define: {
      'process.env.NODE_ENV': '"production"',
      __GATEWAY_DOMAIN__: JSON.stringify(site ? 'dash.site' : 'id.dashhq.org'),
      __NETWORK__: JSON.stringify(network),
      __ONLY_NETWORK__: JSON.stringify(network),
      __REMEMBER_WALLET__: JSON.stringify(!site),
      __WIDGETS_JS__: '""',
      __SOCIAL_JS__: '""',
      __SOCIAL_READ_JS__: '""',
      __SOCIAL_WRITE_JS__: '""',
    },
    plugins: [stubs],
  });
  const server = createServer((req, res) => {
    const path = normalize(new URL(req.url, 'http://x').pathname).replace(/^\/new(?=\/|$)/, '') || '/';
    const asset = path.replace(/^\/assets\//, '');
    const [root, file] = asset === script ? [out, 'app.js'] : asset.startsWith('c/') ? [out, asset] : [dist, path === '/' ? 'index.html' : path];
    const full = join(root, file);
    if (!full.startsWith(root) || !existsSync(full)) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': TYPES[extname(full)] ?? 'application/octet-stream' });
    res.end(readFileSync(full));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}${site ? '/new' : '/'}`, close: () => server.close() };
}

const WIF = 'cNotARealKeyTheInMemoryPlatformTakesAnything';
const platform = (page, method, ...args) => page.evaluate(([name, given]) => window.__platform[name](...given), [method, args]);
const waiting = (page, step) => page.waitForFunction((name) => window.__platform.waiting(name) > 0, step);
const list = (page, name) => page.evaluate((key) => window.__platform[key], name);
const close = (page) => page.click('#publishing .dismiss');

async function submitKey(page) {
  if (!(await page.isVisible('#signin'))) await page.click('#key-signin summary');
  await page.fill('#identity', '4EfA9Jrvv3nnCFdSf7fad59851iiTRZ6Wcu6YVJ4iSeF');
  await page.fill('#key', WIF);
  await page.click('#signin-button');
}

async function open(browser, url, { width = 1280, height = 800, dark = false, saved = false, held = [] } = {}) {
  const phone = width < 640;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? 'dark' : 'light', isMobile: phone, hasTouch: phone, deviceScaleFactor: 2 });
  const problems = [];
  await context.addInitScript(
    ([keep, steps]) => {
      if (window !== window.top) return;
      if (keep) sessionStorage.setItem('dash-sites.wallet.testnet', JSON.stringify({ identityId: '4EfA9Jrvv3nnCFdSf7fad59851iiTRZ6Wcu6YVJ4iSeF', key: '09'.repeat(32) }));
      let control;
      Object.defineProperty(window, '__platform', { get: () => control, set: (value) => ((control = value), steps.forEach((step) => value.hold(step))) });
    },
    [saved, held],
  );
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(url);
  await page.waitForFunction(() => window.__platform !== undefined);
  return { page, problems };
}

/** A draft, signed in, with the publish running and its second part held. */
async function publishing(page) {
  await previewTemplate(page, 'Journal');
  await useTemplate(page);
  await closeEditor(page);
  await page.click('#review');
  await submitKey(page);
  await page.waitForSelector('#publish:enabled');
  await platform(page, 'hold', 'chunk', 1);
  await page.click('#publish');
  await waiting(page, 'chunk');
}

/** Publishes once more, with the dialog closed by `during` or on the result. */
async function submitAgain(page, during) {
  await page.click('#review');
  if (await page.isVisible('#signin-ways')) await submitKey(page);
  await page.waitForSelector('#publish:enabled');
  await page.click('#publish');
  await during?.();
  await page.waitForFunction(() => !document.querySelector('.note-link').hidden && document.getElementById('progress').hidden);
  if (!during) await close(page);
}

const blue = (page, selector) =>
  page.locator(selector).evaluate((element) => {
    const probe = document.body.appendChild(Object.assign(document.createElement('i'), { style: 'color:var(--blue)' }));
    const same = getComputedStyle(element).backgroundColor === getComputedStyle(probe).color;
    probe.remove();
    return same;
  });

/** Closes the dialog while a publish runs, after it fails and after it goes live. */
async function followPublish(browser, { network, url, host }, [width, height], dark) {
  const mode = `${network}-${width}-${dark ? 'dark' : 'light'}`;
  const shoot = async (name) => shots && page.screenshot({ path: join(shots, `${name}-${mode}.png`) });
  const { page, problems } = await open(browser, url, { width, height, dark });
  await publishing(page);
  check(await page.isHidden('#publish-note'), `the note stays off while the dialog is open (${mode})`);
  await shoot('dialog-publishing');
  await close(page);
  check((await page.textContent('.note-title')) === 'Publishing sample42.dash' && /^Storing part 1 of \d+…$/.test(await page.textContent('.note-text')) && (await page.isVisible('.note-progress')), `closing the dialog keeps the progress on the page (${mode})`);
  check(!(await blue(page, '#review')) && (await page.isHidden('.note-dismiss')), `nothing asks for the next step while it runs (${mode})`);
  await shoot('publishing');
  await page.click('.note-details');
  check((await page.isVisible('#progress')) && (await page.isHidden('#publish-note')), `Details opens the dialog at its progress (${mode})`);
  await close(page);

  await platform(page, 'release', 'chunk', 'the node went away.');
  await page.waitForSelector('.note-dismiss:visible');
  const why = await page.textContent('.note-text');
  check((await page.textContent('.note-title')) === 'Publishing stopped' && why.startsWith('The node went away.'), `a failure shows on the page: ${why} (${mode})`);
  check(await blue(page, '#review'), `and publishing is the next step again (${mode})`);
  await shoot('stopped');

  await page.click('#edit-page');
  await page.locator('.ed .dsp').waitFor();
  check(await page.locator('#publish-note').evaluate((note) => note.inert), `the open editor keeps the note behind it out of reach (${mode})`);
  await closeEditor(page);
  check(await page.isVisible('.note-dismiss'), `and the failure is still there after editing (${mode})`);
  await page.click('.note-details');
  check(await page.isVisible('#publish-error'), `Details shows the failure in the dialog (${mode})`);
  await page.click('#publish');
  await close(page);
  await page.waitForSelector('.note-link:visible');
  check((await page.getAttribute('.note-link', 'href')) === `https://${host}/` && (await blue(page, '.note-link')) && !(await blue(page, '#review')), `the result shows on the page, with opening ${host} as the next step (${mode})`);
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `and fits ${width}px (${mode})`);
  await shoot('published');
  await page.click('.note-details');
  const signedOut = network === 'mainnet';
  check(signedOut ? await page.isVisible('#signed-out') : await page.isVisible('#result'), `Details shows the result in the dialog${signedOut ? ', signed out' : ''} (${mode})`);
  await close(page);
  await page.click('.note-dismiss');
  check((await page.isHidden('#publish-note')) && (await blue(page, '#review')), `and it can be dismissed (${mode})`);
  await submitAgain(page);
  await page.click('#edit-page');
  await page.locator('.ed .dsp').waitFor();
  await closeEditor(page);
  check((await blue(page, '.note-link')) && !(await blue(page, '#review')), `looking in the editor changes nothing (${mode})`);
  await page.click('#themes button[value=ink]');
  check((await page.isVisible('.note-link')) && !(await blue(page, '.note-link')) && (await blue(page, '#review')), `changing the site after a publish makes publishing the next step again (${mode})`);
  await shoot('edited');
  await page.click('#themes button[value=paper]');
  check((await blue(page, '.note-link')) && !(await blue(page, '#review')), `and changing it back makes opening it the next step (${mode})`);
  await page.click('#themes button[value=ink]');
  await platform(page, 'hold', 'check');
  await platform(page, 'hold', 'record');
  await submitAgain(page, async () => {
    await waiting(page, 'check');
    await close(page);
    check((await page.isVisible('.note-progress')) && (await page.getAttribute('.note-progress', 'value')) === null, `the next publish starts with an empty bar (${mode})`);
    await platform(page, 'release', 'check');
    await waiting(page, 'record');
    await page.click('#themes button[value=night]');
    check(!(await blue(page, '#review')), `a change while it runs waits for the publish (${mode})`);
    await platform(page, 'release', 'record');
  });
  check((await page.isVisible('.note-link')) && !(await blue(page, '.note-link')) && (await blue(page, '#review')), `and is then the next thing to publish (${mode})`);
  check(problems.length === 0, `no page errors ${problems.join(' | ')} (${mode})`);
  await page.context().close();
}

const [testnet, mainnet] = await Promise.all([serve('testnet'), serve('mainnet')]);
const browser = await chromium.launch();
try {
  {
    const { page, problems } = await open(browser, testnet.url, { saved: true, held: ['restore', 'key'] });
    await waiting(page, 'restore');
    await page.click('#account');
    await submitKey(page);
    await waiting(page, 'key');
    await close(page);
    await platform(page, 'release', 'key');
    await platform(page, 'release', 'restore');
    await page.waitForFunction(() => window.__platform.forgotten.length === 2 || document.getElementById('account-label').textContent === 'Account');
    check((await page.textContent('#account-label')) === 'Sign in', 'a key sign-in dismissed while the wallet was being restored does not complete');
    check(problems.length === 0, `no page errors ${problems.join(' | ')}`);
    await page.context().close();
  }
  {
    const { page } = await open(browser, testnet.url, { saved: true, held: ['restore'] });
    await waiting(page, 'restore');
    await page.click('#account');
    await close(page);
    await platform(page, 'release', 'restore');
    await page.waitForFunction(() => document.getElementById('account-label').textContent === 'Account');
    check((await list(page, 'signedIn')).join() === 'restore', 'closing the dialog alone still lets the wallet be restored');
    await page.context().close();
  }
  for (const target of [
    { network: 'testnet', url: testnet.url, host: 'sample42.id.dashhq.org' },
    { network: 'mainnet', url: mainnet.url, host: 'sample42.dash.site' },
  ]) {
    await Promise.all([[1280, 800], [390, 844]].flatMap((size) => [false, true].map((dark) => followPublish(browser, target, size, dark))));
  }
} finally {
  await browser.close();
  testnet.close();
  mainnet.close();
  rmSync(work, { recursive: true, force: true });
}
