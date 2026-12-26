// Publishes a page through the built web builder and reads it back from the gateway.
//   node e2e/builder.mjs <identity.json> <label> [gateway-domain] [screenshot-dir] [--wallet] [--url=<builder>]
// With --wallet it signs in the way a phone does: the scripted wallet in wallet-responder.mjs answers
// the page's sign-in code as the identity in the file, which must already own <label>.dash.
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { chooseLook, closeEditor, previewTemplate, typeInPlace, useTemplate } from './page-editor-steps.mjs';

const args = process.argv.slice(2);
const flags = args.filter((arg) => arg.startsWith('--'));
const [identityFile, label, gateway = 'id.dashhq.org', shots] = args.filter((arg) => !arg.startsWith('--'));
if (!identityFile || !label) throw new Error('usage: builder.mjs <identity.json> <label> [gateway-domain] [screenshot-dir] [--wallet] [--url=<builder>]');
const withWallet = flags.includes('--wallet');
const builderUrl = flags.find((flag) => flag.startsWith('--url='))?.slice(6);
const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'builder', 'dist');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const check = (ok, message) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) process.exitCode = 1;
};
if (shots) mkdirSync(shots, { recursive: true });

const server = createServer((req, res) => {
  const path = normalize(new URL(req.url, 'http://x').pathname);
  const file = join(dist, path.endsWith('/') ? `${path}index.html` : path);
  if (!file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
// E2E_HOST_MAP=127.0.0.1:8787 sends the gateway domain to a local `wrangler dev --local-protocol https`.
const hostMap = process.env.E2E_HOST_MAP ? [`--host-resolver-rules=MAP ${gateway} ${process.env.E2E_HOST_MAP}, MAP *.${gateway} ${process.env.E2E_HOST_MAP}`, '--ignore-certificate-errors'] : [];
const browser = await chromium.launch({ args: hostMap });
const scheme = process.env.E2E_COLOR_SCHEME === 'dark' ? { colorScheme: 'dark' } : {};
const grantedKeys = [];
const signedIn = async (page) => {
  await page.waitForSelector('#step-signin .done:not([hidden])', { timeout: 90000 });
  await page.waitForFunction(() => document.getElementById('balance')?.textContent !== '', undefined, { timeout: 60000 });
};
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, ...scheme });
  const problems = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(builderUrl ?? `http://127.0.0.1:${server.address().port}/`);
  check(await page.isVisible('#account') && !(await page.isVisible('#publishing')), 'a visitor can build without signing in');
  if (shots) await page.screenshot({ path: join(shots, 'builder-start.png') });

  const stamp = new Date().toISOString();
  const heading = 'Made with the Dash Sites builder';
  await previewTemplate(page, 'Journal');
  await useTemplate(page);
  await typeInPlace(page, '.dsp main h1', heading);
  await typeInPlace(page, '.dsp p.lead', `Published from the web builder on Dash Platform. Build stamp: ${stamp}`);
  await chooseLook(page, 'Night');
  await closeEditor(page);
  const preview = page.frameLocator('#frame').locator('section.pv:visible h1');
  await preview.filter({ hasText: heading }).waitFor();
  check((await preview.textContent()) === heading, 'the preview shows the edited Journal home page');

  await page.click('#review');
  check(await page.isVisible('#wallet-button') && !(await page.isVisible('#signin')), 'signing in with a mobile wallet is the first choice, with the private key form folded away');
  if (withWallet) {
    const { approve } = await import('./wallet-responder.mjs');
    await page.click('#wallet-button');
    await page.waitForSelector('#wallet-request:not([hidden]) #wallet-qr svg', { timeout: 90000 });
    const uri = await page.getAttribute('#wallet-link', 'href');
    check(/^dashpay:\/\/connect\?v=2&n=[mt]&r=[A-Za-z0-9_-]+$/.test(uri ?? ''), `the page shows a sign-in code for ${uri?.slice(0, 34)}…`);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.click('#wallet-copy');
    await page.waitForFunction(() => document.getElementById('wallet-copy')?.textContent === '✓ Copied');
    check((await page.evaluate(() => navigator.clipboard.readText())) === uri, 'Copy request puts the same request on the clipboard');
    if (shots) await page.screenshot({ path: join(shots, 'builder-wallet-code.png') });
    const granted = await approve({ identityFile, uri });
    grantedKeys.push(granted.keyId);
    check(granted.label === 'Dash Sites', `the wallet approved "${granted.label}": key ${granted.keyId} of ${granted.identityId}`);
    await page.waitForSelector('#wallet-confirm:not([hidden])', { timeout: 120000 });
    check((await page.textContent('#wallet-identity')) === granted.identityId, `the page asks before continuing as ${await page.textContent('#wallet-name')}, with ${await page.textContent('#wallet-terms')} to spend`);
    if (shots) await page.screenshot({ path: join(shots, 'builder-wallet-confirm.png') });
    await page.click('#wallet-continue');
    await signedIn(page);
    check(await page.isVisible('#allowance'), `signed in with the wallet's key: ${await page.textContent('#allowance-left')}`);
    check(!(await page.isVisible('#register')), 'a wallet sign-in does not offer to register names');
    await page.reload();
    await page.click('#account');
    await signedIn(page);
    check((await page.textContent('#who')) === granted.identityId, 'a reload keeps the wallet sign-in for this tab');
  } else {
    await page.click('#key-signin summary');
    await page.setInputFiles('#identity-file', identityFile);
    await signedIn(page);
  }
  check(true, `signed in as ${await page.textContent('#who')}, balance ${await page.textContent('#balance')}`);

  const chip = page.locator('#names button', { hasText: new RegExp(`^${label}\\.dash$`) });
  if ((await chip.count()) === 0) {
    if (withWallet) throw new Error(`the identity does not own ${label}.dash, and a wallet sign-in cannot register it`);
    await page.fill('#new-label', label);
    await page.click('#register button');
    await Promise.race([chip.waitFor({ timeout: 120000 }), page.waitForSelector('#name-error:not(:empty)', { timeout: 120000 })]);
    const failed = await page.textContent('#name-error');
    if (failed) throw new Error(`registering ${label}.dash failed: ${failed}`);
    check(true, `registered ${label}.dash`);
  }
  await chip.click();
  await page.waitForSelector('#step-publish:not([inert])');
  check((await page.textContent('#addr-url')) === `${label}.${gateway}`, `the address shows ${label}.${gateway}`);

  await page.locator('#cost').filter({ hasText: /About [\d.]+ DASH to publish, paid once/ }).waitFor();
  check(true, `cost: ${await page.textContent('#cost')}`);
  if (shots) await page.screenshot({ path: join(shots, 'builder-ready.png') });

  await page.click('#publish');
  await page.waitForSelector('#result:not([hidden]), #publish-error:not(:empty)', { timeout: 240000 });
  const error = await page.textContent('#publish-error');
  check(!error, `published: ${error || (await page.textContent('#publish-status'))}`);
  if (shots) await page.screenshot({ path: join(shots, 'builder-published.png'), fullPage: true });
  check(problems.length === 0, `no page errors${problems.length ? `: ${problems.join(' | ')}` : ''}`);

  const url = `https://${label}.${gateway}/`;
  const live = await browser.newPage({ viewport: { width: 1100, height: 700 }, ...scheme });
  let body = '';
  for (let i = 0; i < 20 && !body.includes(stamp); i++) {
    await live.goto(url, { waitUntil: 'domcontentloaded' });
    await live.waitForFunction(() => document.title !== 'Loading from Dash Platform' && document.readyState === 'complete', null, { timeout: 180000 });
    body = await live.content();
    if (!body.includes(stamp)) await live.waitForTimeout(5000);
  }
  check(body.includes(stamp), `${url} shows the page that was just published, read from Dash Platform by the browser`);
  if (shots) await live.screenshot({ path: join(shots, 'builder-live.png') });

  const style = live.locator('link[rel="stylesheet"]');
  const href = await style.getAttribute('href');
  check(/^\/style-[a-f0-9]+\.css$/.test(href) && await style.evaluate((link) => link.sheet?.cssRules.length > 0), `the gateway serves the shared stylesheet ${href}`);
  await live.getByRole('navigation', { name: 'Site' }).getByRole('link', { name: 'About' }).click();
  await live.locator('main h2', { hasText: 'About' }).waitFor();
  check(new URL(live.url()).pathname === '/about/' && (await live.locator('main').innerText()).includes('repair bicycles') && await style.getAttribute('href') === href, 'the About menu link opens the second page with the same stylesheet');
  await live.getByRole('navigation', { name: 'Site' }).getByRole('link', { name: 'Blog' }).click();
  await live.getByRole('link', { name: 'The case for boring tools', exact: true }).click();
  await live.locator('main h1', { hasText: 'The case for boring tools' }).waitFor();
  check(new URL(live.url()).pathname === '/blog/the-case-for-boring-tools/' && (await live.locator('main').innerText()).includes('Every workshop') && await style.getAttribute('href') === href, 'the gateway serves the post linked by the blog and its shared stylesheet');

  const fresh = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, ...scheme })).newPage();
  await fresh.goto(builderUrl ?? `http://127.0.0.1:${server.address().port}/`);
  await fresh.click('#open-existing');
  await fresh.fill('#reopen-name', `${label}.dash`);
  await fresh.click('#reopen-form button');
  await fresh.waitForFunction(() => /^(Opened|.*(not|no|cannot))/.test(document.getElementById('reopen-status')?.textContent ?? '') && !/^Reading/.test(document.getElementById('reopen-status').textContent), undefined, { timeout: 180000 });
  check(/^Opened the site published at/.test(await fresh.textContent('#reopen-status')), `another browser, not signed in, opens the published page for editing: ${await fresh.textContent('#reopen-status')}`);
  check((await fresh.textContent('#page-summary')) === (await page.textContent('#page-summary')) && (await fresh.textContent('#themes button[aria-checked=true]')) === 'Night', `with its blocks and its look: ${await fresh.textContent('#page-summary')}`);
  const shown = fresh.frameLocator('#frame').locator('section.pv:visible p.lead', { hasText: stamp });
  check(await shown.waitFor({ timeout: 5000 }).then(() => true, () => false), 'and shows it in the preview');
  if (shots) await fresh.screenshot({ path: join(shots, 'builder-reopened.png'), fullPage: true });
  await fresh.context().close();
  if (withWallet) {
    await page.click('#signout');
    check(await page.isVisible('#wallet-button'), 'signing out returns to the sign-in choice');
    check(await page.isHidden('#step-name') && await page.locator('#register:not([hidden])').count() === 1 && await page.locator('#names button').count() === 0, 'and the name step forgets the wallet session');
    await page.reload();
    await page.click('#account');
    check(await page.isVisible('#wallet-button'), 'and a reload stays signed out');
  }
} finally {
  await browser.close();
  server.close();
  if (grantedKeys.length > 0) {
    const { revoke } = await import('./wallet-responder.mjs');
    console.log(`     disabled the test key ${await revoke({ identityFile, keyIds: grantedKeys })}`);
  }
}
