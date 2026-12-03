// Comments, polls and signing in on a Dash Site, end to end on testnet, through the built testnet
// builder, a local copy of the shell and the published write site (WIDGET_SITES in core).
//   npm run build && node e2e/social-widgets.mjs <owner.json> <visitor.json> <label> [screenshot-dir]
// The owner's identity builds a site with a Comments, a Poll and a Sign-in block, signs in with the
// scripted wallet (two keys in one approval) and publishes, which opens the poll. The visitor signs
// in on the published site, posts, replies, deletes and votes, and is refused a second vote. The
// owner hides the visitor's comment, and a fresh visitor no longer sees it. Prints what each step
// cost. It writes to testnet: use identities of your own; the owner must hold <label>.dash or the
// CRITICAL key to register it. Keys the scripted wallet adds are disabled at the end.
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { formatDash, normalizeLabel, readerConfig } from '../packages/core/dist/index.js';
import { EvoReader, EvoWriter } from '../packages/core/dist/evo.js';
import { WIDGET_SITES } from '../packages/core/dist/widgets.js';
import { closeEditor, previewTemplate, useTemplate } from './page-editor-steps.mjs';
import { approve, revoke } from './wallet-responder.mjs';

const NETWORK = 'testnet';
const [ownerFile, visitorFile, label, shots] = process.argv.slice(2);
if (!ownerFile || !visitorFile || !label) throw new Error('usage: social-widgets.mjs <owner.json> <visitor.json> <label> [screenshot-dir]');
const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(repo, 'packages', 'builder', 'dist');
const writeSite = WIDGET_SITES[NETWORK].name;
const check = (ok, message) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) process.exitCode = 1;
};
const step = (message) => console.log(`---- ${message}`);
if (shots) mkdirSync(shots, { recursive: true });
const identityOf = (file) => JSON.parse(readFileSync(file, 'utf8')).identityId;
const owner = identityOf(ownerFile);
const visitor = identityOf(visitorFile);

const reader = await EvoReader.connect(readerConfig(NETWORK));
const costs = [];
/** Runs `work` and records what it cost `identity`, read from Platform after the balance settles. */
async function cost(what, identity, work) {
  const before = await reader.identityBalance(identity);
  const result = await work();
  let after = before;
  for (let i = 0; i < 15 && after === before; i++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    after = await reader.identityBalance(identity);
  }
  costs.push({ what, dash: formatDash(before - after) });
  return result;
}

const owned = await reader.listOwnedNames(owner);
if (!owned.some((domain) => domain.normalizedLabel === normalizeLabel(label))) {
  const record = JSON.parse(readFileSync(ownerFile, 'utf8'));
  const critical = record.identityKeys.find((key) => key.purpose === 'AUTHENTICATION' && key.securityLevel === 'CRITICAL');
  const registrar = await EvoWriter.connectAs(readerConfig(NETWORK), { identityId: owner, privateKeyWif: critical.privateKeyWif });
  await cost(`register ${label}.dash`, owner, () => registrar.registerName(label));
  registrar.forget();
  check(true, `registered ${label}.dash for the owner`);
}

const free = () => new Promise((resolve) => {
  const probe = netServer().listen(0, '127.0.0.1', () => {
    const port = probe.address().port;
    probe.close(() => resolve(port));
  });
});
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const builder = createServer((req, res) => {
  const path = normalize(new URL(req.url, 'http://x').pathname);
  const file = join(dist, path.endsWith('/') ? `${path}index.html` : path);
  if (!file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});
await new Promise((resolve) => builder.listen(0, '127.0.0.1', resolve));
const shellPort = await free();
const shell = spawn(process.execPath, [join(repo, 'packages/shell/serve.mjs'), String(shellPort)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve) => shell.stdout.once('data', resolve));
const site = `http://${label}.localhost:${shellPort}/`;

const browser = await chromium.launch();
const granted = { [owner]: [], [visitor]: [] };
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };

/** Screenshots of what `page` shows now, at 2x, in light and dark, on a computer and a phone. */
async function shoot(page, name, full = false) {
  if (!shots) return;
  const size = page.viewportSize();
  for (const [screen, viewport] of Object.entries(SIZES)) {
    for (const scheme of ['light', 'dark']) {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(150);
      await page.screenshot({ path: join(shots, `${name}-${screen}-${scheme}.png`), fullPage: full });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  if (size) await page.setViewportSize(size);
}

const context = (identity) =>
  browser.newContext({ viewport: SIZES.desktop, deviceScaleFactor: shots ? 2 : 1 }).then((made) => {
    made.setDefaultTimeout(240000);
    return Object.assign(made, { identity });
  });
const loaded = (page, selector, timeout = 240000) => page.waitForSelector(selector, { timeout });

/** Scrolls each widget into view, which is when it reads from Platform. */
async function reveal(page) {
  for (const tag of ['dash-poll', 'dash-comments']) {
    await page.locator(tag).first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
  }
}

/**
 * Waits for a write to show on `page`: the page reads it back itself for a minute. If it has not by
 * then, the page is reloaded once, which is what a visitor would do, and the test says so.
 */
async function shownOn(page, what, test, arg) {
  if (await page.waitForFunction(test, arg, { timeout: 90000 }).then(() => true, () => false)) return;
  console.log(`     ${what} had not shown after 90 s (the page says: ${(await page.innerText('dash-comments, dash-poll').catch(() => '')).replace(/\s+/g, ' ').slice(0, 160)}); reloading`);
  await openSite(page);
  await page.waitForFunction(test, arg, { timeout: 120000 });
  console.log(`     ${what} shows after a reload`);
}

const visited = new WeakMap();
/**
 * Waits until `page` has stayed on one document for a while, on its first visit to an address in
 * its browser profile. The shell shows a site with keys it has not proved yet, and loads every open
 * page again if its own proof does not bear one of them out: what was done on the first copy of
 * the page (a scroll, a wallet request) is gone by then.
 */
async function settled(page, quietMs = 6000) {
  const seen = visited.get(page.context()) ?? visited.set(page.context(), new Set()).get(page.context());
  const origin = new URL(page.url()).origin;
  if (seen.has(origin)) return;
  let last = Date.now();
  const moved = (frame) => {
    if (frame === page.mainFrame()) last = Date.now();
  };
  page.on('framenavigated', moved);
  while (Date.now() - last < quietMs) await page.waitForTimeout(250);
  page.off('framenavigated', moved);
  seen.add(origin);
}

/** Opens the published site, waiting through the shell's first-visit steps. */
async function openSite(page) {
  for (let tries = 0; ; tries++) {
    try {
      await page.goto(site, { waitUntil: 'domcontentloaded' });
      await settled(page);
      const revealed = Date.now();
      await reveal(page);
      await loaded(page, 'dash-comments .dw-list, dash-comments .dw-empty');
      return Date.now() - revealed;
    } catch (error) {
      console.log(`     try ${tries + 1}: the page shows ${(await page.innerText('dash-comments').catch(() => page.title())).replace(/\s+/g, ' ').slice(0, 160)}`);
      if (tries === 3) throw error;
      await page.waitForTimeout(3000);
    }
  }
}

/** Clicks `selector` on `page`, which opens the write site, and goes through it as `identityFile`. */
async function inWriteSite(page, selector, identityFile, { shotsAs, expectRefusal, hurried } = {}) {
  const [tab] = await Promise.all([page.waitForEvent('popup', { timeout: 30000 }), page.click(selector)]);
  await tab.setViewportSize(SIZES.desktop);
  await tab.waitForLoadState('domcontentloaded');
  await settled(tab);
  const at = async (wanted) =>
    tab.waitForSelector(wanted, { timeout: 240000 }).catch(async (error) => {
      console.log(`     the write site shows: ${(await tab.innerText('main').catch(() => '(closed)')).replace(/\s+/g, ' ').slice(0, 300)}`);
      throw error;
    });
  await at('#s-signin:not([hidden]) #qr svg, #s-review:not([hidden]), #s-failed:not([hidden])');
  if (await tab.isVisible('#s-signin')) {
    if (shotsAs) await shoot(tab, 'write-signin');
    const answer = await approve({ identityFile, uri: await tab.getAttribute('#wallet-link', 'href'), network: NETWORK });
    granted[answer.identityId].push(...answer.keyIds);
    check(answer.label === 'Dash Sites comments', `the write site asked the wallet for "${answer.label}": one key, ${answer.keyIds.length === 1 ? 'as asked' : `but ${answer.keyIds.length}`}`);
    await at('#s-answered:not([hidden])');
    if (shotsAs) await shoot(tab, 'write-answered');
    await tab.click('#answered-yes');
    await at('#s-review:not([hidden]), #s-failed:not([hidden])');
  }
  if (hurried) {
    // As a visitor would who was clicking fast on the page when the tab opened over it.
    const box = await tab.locator('#review-yes').boundingBox();
    for (let n = 0; n < 15; n++) {
      await tab.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await tab.waitForTimeout(200);
    }
    check(!tab.isClosed() && (await tab.isVisible('#s-review')) && (await tab.isDisabled('#review-yes')), 'clicking on and on where the confirm button is, for 3 s from the moment it shows, confirms nothing');
  }
  const review = (await tab.innerText('main')).replace(/\s+/g, ' ');
  if (shotsAs) await shoot(tab, `write-review-${shotsAs}`);
  if (expectRefusal) {
    const refused = await tab.textContent('#review-refusal');
    await tab.click('#review-no');
    await tab.waitForEvent('close', { timeout: 30000 }).catch(() => undefined);
    return { review, refused };
  }
  await tab.waitForSelector('#review-yes:not([disabled])');
  await tab.click('#review-yes');
  const closed = await tab.waitForEvent('close', { timeout: 240000 }).then(() => true, () => false);
  check(closed, 'the write site wrote, answered the page and closed its tab');
  return { review };
}

try {
  step('the owner builds a site with comments, a poll and a sign-in button');
  const ownerContext = await context(owner);
  const make = await ownerContext.newPage();
  await make.goto(`http://127.0.0.1:${builder.address().port}/`);
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  await previewTemplate(make, 'Community');
  await useTemplate(make);
  const offered = await make.locator('.ed-add option').evaluateAll((options) => options.map((option) => option.value));
  check(['comments', 'poll', 'signin'].every((type) => offered.includes(type)), 'the testnet builder offers Comments, Poll and Sign in with Dash');
  check(await make.locator('.ed .dsp dash-poll').count() === 1 && await make.locator('.ed .dsp dash-login').count() === 1, 'the Community template brings a poll and a sign-in button');
  await make.locator('.ed .dsp dash-poll').click();
  const question = make.locator('.ed input[name$="question"]:visible').first();
  await question.fill(`Which talk should open the meetup? (${stamp})`, { timeout: 30000 });
  await make.locator('.ed .dsp dash-poll').waitFor();
  check((await make.locator('.ed .dsp dash-poll .dw-q').innerText()).includes(stamp), 'the poll on the canvas shows the question as typed, with sample bars');
  await make.selectOption('.ed-add', 'comments');
  await make.locator('.ed .dsp dash-comments').waitFor();
  check((await make.locator('.ed .dsp dash-comments').innerText()).includes('Mirela.dash'), 'a Comments block dropped on the page shows sample comments in the editor');
  await shoot(make, 'editor-blocks', false);
  await closeEditor(make);

  check(await make.isVisible('#wallet-polls'), `before signing in, the builder says why it will ask for two keys: "${await make.textContent('#wallet-polls')}"`);
  if (shots) await shoot(make, 'builder-two-keys');
  await make.click('#wallet-button');
  await make.waitForSelector('#wallet-request:not([hidden]) #wallet-qr svg', { timeout: 120000 });
  const ownerGrant = await approve({ identityFile: ownerFile, uri: await make.getAttribute('#wallet-link', 'href'), network: NETWORK });
  granted[owner].push(...ownerGrant.keyIds);
  check(ownerGrant.keyIds.length === 2, `with a poll on the site, the builder asked for two keys in one approval and got ${ownerGrant.keyIds.length}`);
  await make.waitForSelector('#wallet-confirm:not([hidden])', { timeout: 120000 });
  await make.click('#wallet-continue');
  await make.waitForSelector('#step-signin .done:not([hidden])', { timeout: 120000 });
  await make.locator('#names button', { hasText: new RegExp(`^${label}\\.dash$`, 'i') }).click();
  await make.waitForSelector('#step-publish:not([inert])');
  await make.locator('#cost').filter({ hasText: /DASH to publish/ }).waitFor({ timeout: 120000 });
  check(/poll/.test(await make.textContent('#page-cost')), `the cost includes the new poll: ${await make.textContent('#page-cost')}`);
  await cost('publish the site and open its poll', owner, async () => {
    await make.click('#publish');
    await make.waitForSelector('#result:not([hidden]), #publish-error:not(:empty)', { timeout: 600000 });
  });
  const published = await make.textContent('#publish-status');
  check(!(await make.textContent('#publish-error')) && /Opened its poll/.test(published), `published: ${published}`);

  step('a visitor opens the site, signs in, comments, replies, deletes and votes');
  const visitorContext = await context(visitor);
  const page = await visitorContext.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && console.log(`     page console: ${message.text().slice(0, 300)}`));
  await page.addInitScript(() => {
    window.__events = [];
    document.addEventListener('dash:signin', (event) => window.__events.push(['signin', event.detail]));
    document.addEventListener('dash:signout', () => window.__events.push(['signout']));
  });
  const read = await openSite(page);
  check(true, `the comments were read with proofs ${(read / 1000).toFixed(1)} s after they came into view on a first visit, the SDK included`);
  await loaded(page, 'dash-poll .dw-opt[data-act=vote]');
  check((await page.textContent('dash-poll .dw-q')).includes(stamp) && (await page.textContent('dash-poll .dw-meta')).includes('0 votes'), 'the poll is open on Platform, with no votes yet');
  await shoot(page, 'site-empty', true);

  await cost('sign in on the page (the scripted wallet adds a key and posts its answer; the site writes nothing)', visitor, () => inWriteSite(page, 'dash-login [data-act=signin]', visitorFile, { shotsAs: 'signin' }));
  await loaded(page, 'dash-login .dw-in-as');
  const events = await page.evaluate(() => window.__events);
  check(events.length === 1 && events[0][0] === 'signin' && events[0][1].identityId === visitor, `the page shows "${(await page.innerText('dash-login')).split('\n')[0]}" and told its own script with a dash:signin event`);

  const text = `A comment from the end-to-end run of ${stamp}. ¿Qué tal? مرحبا`;
  await page.fill('dash-comments textarea', text);
  const posted = await cost('post a comment', visitor, () => inWriteSite(page, 'dash-comments button[type=submit]', visitorFile, { shotsAs: 'comment', hurried: true }));
  check(posted.review.includes(text) && posted.review.includes(`${label}.dash`), 'the write site showed the text, the site and the name before writing');
  await shownOn(page, 'the comment', (wanted) => [...document.querySelectorAll('dash-comments .dw-t')].some((p) => p.textContent === wanted), text);
  const mine = page.locator('dash-comments li.dw-cm', { hasText: text }).first();
  const commentId = await mine.getAttribute('data-id');
  check(true, `the comment shows on the page (${commentId})`);

  await mine.locator('[data-act=reply]').click();
  await page.fill('dash-comments textarea', 'And a reply to it.');
  await cost('post a reply', visitor, () => inWriteSite(page, 'dash-comments button[type=submit]', visitorFile, { shotsAs: 'reply' }));
  await shownOn(page, 'the reply', () => document.querySelector('dash-comments li.dw-re') !== null);
  const reply = page.locator('dash-comments li.dw-re', { hasText: 'And a reply to it.' }).first();
  check(await reply.count() === 1, 'the reply shows under the comment it answers');
  await shoot(page, 'site-loaded', true);
  const replyId = await reply.getAttribute('data-id');
  await cost('delete the reply (refund)', visitor, () => inWriteSite(page, `dash-comments li[data-id="${replyId}"] [data-act=delete]`, visitorFile, { shotsAs: 'delete' }));
  await shownOn(page, 'the deletion', (id) => document.querySelector(`dash-comments li[data-id="${id}"]`) === null, replyId);
  check(true, 'the deleted reply is gone from the page');

  await cost('vote', visitor, () => inWriteSite(page, 'dash-poll .dw-opt[data-id="1"]', visitorFile, { shotsAs: 'vote' }));
  await shownOn(page, 'the vote', () => document.querySelector('dash-poll .dw-mine') !== null);
  check((await page.textContent('dash-poll .dw-meta')).startsWith('1 vote') && (await page.locator('dash-poll .dw-opt[data-act=vote]').count()) === 0, `the tally shows the vote, marked as the visitor's: ${await page.textContent('dash-poll .dw-mine')}`);
  const slug = await page.getAttribute('dash-poll', 'slug');
  const [secondTab, again] = await Promise.all([
    page.waitForEvent('popup', { timeout: 30000 }),
    page.evaluate(([origin, poll, at]) => {
      const tab = window.open(`${origin}/`, '_blank');
      const request = { type: 'dash-widgets:request', v: 1, nonce: 'second-vote-attempt-0001', action: { kind: 'vote', site: at, slug: poll, choice: 0 } };
      window.addEventListener('message', (event) => {
        if (event.source === tab && event.data?.type === 'dash-widgets:ready') tab.postMessage(request, origin);
        if (event.source === tab && event.data?.type === 'dash-widgets:result') window.secondAnswer = event.data;
      });
      return tab !== null;
    }, [`http://${writeSite}.localhost:${shellPort}`, slug, label]),
  ]);
  await secondTab.setViewportSize(SIZES.desktop);
  await secondTab.waitForLoadState('domcontentloaded');
  await settled(secondTab);
  await secondTab.waitForSelector('#s-review:not([hidden]), #s-failed:not([hidden])', { timeout: 240000 });
  const refused = await secondTab.textContent('#review-refusal');
  check(again && /already voted/.test(refused) && !(await secondTab.isVisible('#review-yes')), `a second vote from the same name is refused before anything is paid: "${refused}"`);
  await shoot(secondTab, 'write-review-refused');
  await secondTab.click('#review-no');
  const told = await page.waitForFunction(() => window.secondAnswer, undefined, { timeout: 30000 }).then((handle) => handle.jsonValue());
  check(told.ok === false && told.error === 'Nothing was written.' && told.signedIn === undefined, `the page that asked is told only "${told.error}", not why`);

  step('the owner hides the comment, and a visitor no longer sees it');
  const ownerPage = await ownerContext.newPage();
  await openSite(ownerPage);
  await cost('owner signs in on the page (the same, for the owner)', owner, () => inWriteSite(ownerPage, 'dash-login [data-act=signin]', ownerFile));
  await loaded(ownerPage, `dash-comments li[data-id="${commentId}"] [data-act=hide]`, 120000);
  await cost('hide a comment', owner, () => inWriteSite(ownerPage, `dash-comments li[data-id="${commentId}"] [data-act=hide]`, ownerFile, { shotsAs: 'hide' }));
  await shownOn(ownerPage, 'the hide', (id) => document.querySelector(`dash-comments li.dw-hid[data-id="${id}"]`) !== null, commentId);
  check((await ownerPage.locator(`dash-comments li.dw-hid[data-id="${commentId}"] [data-act=unhide]`).count()) === 1, 'the owner sees the comment marked as hidden, with "Show again"');
  await shoot(ownerPage, 'site-owner', true);
  const fresh = await (await context(undefined)).newPage();
  await openSite(fresh);
  check((await fresh.locator(`dash-comments li[data-id="${commentId}"]`).count()) === 0, 'a visitor no longer sees the hidden comment');
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);

  if (shots) {
    const home = await (await context(undefined)).newPage();
    await home.goto(`http://${writeSite}.localhost:${shellPort}/`);
    await loaded(home, '#s-home:not([hidden])');
    await shoot(home, 'write-home');
  }
} catch (error) {
  check(false, `stopped: ${String(error?.stack ?? error).split('\n').slice(0, 6).join(' | ')}`);
} finally {
  await browser.close();
  builder.close();
  shell.kill();
  for (const [identity, keyIds] of Object.entries(granted)) {
    if (keyIds.length === 0) continue;
    const file = identity === owner ? ownerFile : visitorFile;
    console.log(`     disabled the test keys ${(await revoke({ identityFile: file, keyIds })).join(', ')} of ${identity}`);
  }
  console.log('costs:');
  for (const entry of costs) console.log(`     ${entry.what}: ${entry.dash}`);
  process.exit(process.exitCode ?? 0);
}
