// Comments, polls and signing in on a Dash Site, end to end on testnet, through the built testnet
// builder and a local copy of the shell. Nothing stands between a visitor and Platform: the page
// asks the visitor's wallet for a key of its own and signs every write itself.
//   npm run build && node e2e/social-widgets.mjs <owner.json> <moderator.json> <visitor.json> <label> [screenshot-dir]
// The owner builds a site with a Comments, a Poll and a Sign-in block, sets "approve before showing"
// with the moderator listed, signs in with the scripted wallet (two keys in one approval) and
// publishes, which opens the poll and writes the settings. The visitor signs in on the site and
// comments; the comment waits, seen only by its author and the moderator, until the moderator
// approves it on the page. The visitor replies, deletes the reply and votes; a second vote from a
// stale tab is refused before paying. The moderator hides the comment, and "Show more" on a page
// read before the hide reads nothing older than what it showed. The owner hides a second comment on
// the page, and the moderator is not offered "Show again" on it. A fresh browser opens the site for
// editing and reads who may comment back from Platform; the owner switches to invited commenters
// only; the fresh browser takes the moderator off, and two unrelated publishes from the first
// browser do not bring them back. The visitor, not invited, is told before signing anything that
// they cannot comment. Prints what each step cost. It writes to testnet: use identities of your own; the owner
// must hold <label>.dash or the CRITICAL key to register it. Keys the scripted wallet adds are
// disabled at the end.
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { formatDash, normalizeLabel, readerConfig } from '../packages/core/dist/index.js';
import { EvoReader, EvoWriter } from '../packages/core/dist/evo.js';
import { socialConfig, SocialReader } from '../packages/core/dist/social.js';
import { closeEditor, previewTemplate, useTemplate } from './page-editor-steps.mjs';
import { approve, revoke } from './wallet-responder.mjs';

const NETWORK = 'testnet';
const [ownerFile, moderatorFile, visitorFile, label, shots] = process.argv.slice(2);
if (!ownerFile || !moderatorFile || !visitorFile || !label) throw new Error('usage: social-widgets.mjs <owner.json> <moderator.json> <visitor.json> <label> [screenshot-dir]');
const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(repo, 'packages', 'builder', 'dist');
const check = (ok, message) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) process.exitCode = 1;
};
const step = (message) => console.log(`---- ${message}`);
if (shots) mkdirSync(shots, { recursive: true });
const identityOf = (file) => JSON.parse(readFileSync(file, 'utf8')).identityId;
const owner = identityOf(ownerFile);
const moderator = identityOf(moderatorFile);
const visitor = identityOf(visitorFile);
const fileOf = { [owner]: ownerFile, [moderator]: moderatorFile, [visitor]: visitorFile };

const reader = await EvoReader.connect(readerConfig(NETWORK));
const social = await SocialReader.connect(socialConfig(NETWORK));
const moderatorName = (await reader.listOwnedNames(moderator))[0]?.label;
const visitorName = (await reader.listOwnedNames(visitor))[0]?.label;
if (!moderatorName || !visitorName) throw new Error('the moderator and the visitor each need a Dash name');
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

const free = () =>
  new Promise((resolve) => {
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
const builderUrl = `http://127.0.0.1:${builder.address().port}/`;
const shellPort = await free();
const shell = spawn(process.execPath, [join(repo, 'packages/shell/serve.mjs'), String(shellPort)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve, reject) => {
  const late = setTimeout(() => reject(new Error('the local shell did not start within 30 s')), 30000);
  shell.stdout.once('data', () => (clearTimeout(late), resolve()));
  shell.once('error', reject);
  shell.once('exit', (code) => reject(new Error(`the local shell stopped before it started (exit ${code})`)));
}).catch((error) => {
  builder.close();
  shell.kill();
  throw error;
});
const site = `http://${label}.localhost:${shellPort}/`;

const browser = await chromium.launch();
const granted = { [owner]: [], [moderator]: [], [visitor]: [] };
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };

/** Screenshots of what `page` shows now, at 2x, in light and dark, on a computer and a phone. */
async function shoot(page, name, full = false) {
  if (!shots) return;
  const size = page.viewportSize();
  for (const [screen, viewport] of Object.entries(SIZES)) {
    for (const scheme of ['light', 'dark']) {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(200);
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
      // A thread that was read, with comments or without: a read that failed shows the same empty state.
      await loaded(page, 'dash-comments[data-height]:not([data-failed]) .dw-list, dash-comments[data-height]:not([data-failed]) .dw-empty');
      return Date.now() - revealed;
    } catch (error) {
      console.log(`     try ${tries + 1}: the page shows ${(await page.innerText('dash-comments').catch(() => page.title())).replace(/\s+/g, ' ').slice(0, 160)}`);
      if (tries === 3) throw error;
      await page.waitForTimeout(3000);
    }
  }
}

/** Waits for `test` on `page`; if the page has not read a write back by then, reloads once, as a visitor would. */
async function shownOn(page, what, test, arg) {
  if (await page.waitForFunction(test, arg, { timeout: 90000 }).then(() => true, () => false)) return;
  const reads = await page.evaluate(() => [...document.querySelectorAll('dash-comments, dash-poll')].map((element) => `${element.tagName.toLowerCase()} at block ${element.dataset.height ?? 'none'}${element.dataset.failed ? `, last failed read: ${element.dataset.failed}` : ''}`).join('; ')).catch(() => '');
  console.log(`     ${what} had not shown after 90 s (${reads}; the page says: ${(await page.innerText('dash-comments, dash-poll').catch(() => '')).replace(/\s+/g, ' ').slice(0, 160)}); reloading`);
  await openSite(page);
  await page.waitForFunction(test, arg, { timeout: 120000 });
  console.log(`     ${what} shows after a reload`);
}

const dialog = (page) => page.locator('dialog.dw-dlg[open]');

/**
 * Watches the name while a publish runs. When the record points at a newer revision, reads the
 * site's comment settings from a block no older than that record's: what a visitor reading the new
 * version from then on is under. Resolves with that mode.
 */
function watchGoingLive() {
  let stopped = false;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const done = (async () => {
    const before = (await reader.getName(normalizeLabel(label))).value?.site?.revision ?? 0;
    while (!stopped) {
      const now = await reader.getName(normalizeLabel(label)).catch(() => undefined);
      const record = now?.value?.site;
      if (record && record.revision > before) {
        for (let tries = 0; tries < 60; tries++) {
          const settings = await social.getSettings(record.id).catch(() => undefined);
          if (settings && settings.meta.height >= now.meta.height) return { mode: settings.value?.mode ?? 'open', revision: record.revision, height: now.meta.height };
          await sleep(1000);
        }
        return { mode: 'unread', revision: record.revision, height: now.meta.height };
      }
      await sleep(500);
    }
    return undefined;
  })();
  return { done, stop: () => (stopped = true) };
}

/** Signs in on the page with the scripted wallet as `identity`: QR code, the wallet's answer, then "keep me signed in". */
async function signIn(page, trigger, identity, shotsAs) {
  await page.click(trigger);
  await dialog(page).locator('.dw-qr svg').waitFor({ timeout: 240000 });
  if (shotsAs) await shoot(page, `${shotsAs}-signin-code`);
  const answer = await approve({ identityFile: fileOf[identity], uri: await dialog(page).locator('a.dw-qr').getAttribute('href'), network: NETWORK });
  granted[answer.identityId].push(...answer.keyIds);
  check(answer.keyIds.length === 1 && answer.label === `Comments and votes, kept by ${label.toLowerCase()}.dash`, `the page asked the wallet for one key, "${answer.label}", and got ${answer.keyIds.length}`);
  await dialog(page).locator('[data-act=keep]').waitFor({ timeout: 240000 });
  if (shotsAs) await shoot(page, `${shotsAs}-signin-answered`);
  await dialog(page).locator('[data-act=keep]').click();
  await page.waitForSelector('dialog.dw-dlg[open]', { state: 'detached', timeout: 30000 }).catch(() => page.waitForFunction(() => !document.querySelector('dialog.dw-dlg[open]')));
  return answer;
}

/** Clicks `trigger`, waits for the confirm dialog and confirms, or returns what it refuses. */
async function confirmWrite(page, trigger, { shotsAs, expectRefusal } = {}) {
  await page.click(trigger);
  await dialog(page).locator('[data-act=confirm], .dw-bad').first().waitFor({ timeout: 240000 });
  const review = (await dialog(page).innerText()).replace(/\s+/g, ' ');
  if (shotsAs) await shoot(page, `dialog-${shotsAs}`);
  if (expectRefusal) {
    const refused = await dialog(page).locator('.dw-bad').innerText();
    const confirmable = await dialog(page).locator('[data-act=confirm]').count();
    await dialog(page).locator('[data-act=close]').click();
    return { review, refused, confirmable };
  }
  await dialog(page).locator('[data-act=confirm]').click();
  // An answer that never came: "Try again" asks Platform for the very write before sending anything.
  const settledOrRetry = () => page.waitForFunction(() => !document.querySelector('dialog.dw-dlg[open]') || document.querySelector('dialog.dw-dlg[open] [data-act=retry-write]'), undefined, { timeout: 240000 });
  for (let retries = 0; retries < 2; retries++) {
    await settledOrRetry();
    if ((await dialog(page).locator('[data-act=retry-write]').count()) === 0) break;
    console.log(`     the write's answer did not come (${(await dialog(page).innerText()).replace(/\s+/g, ' ').slice(0, 200)}); Try again`);
    await dialog(page).locator('[data-act=retry-write]').click();
    await page.waitForFunction(() => !document.querySelector('dialog.dw-dlg[open]') || document.querySelector('dialog.dw-dlg[open] [data-act=confirm], dialog.dw-dlg[open] [data-act=retry-write]'), undefined, { timeout: 240000 });
    if ((await dialog(page).locator('[data-act=confirm]').count()) > 0) await dialog(page).locator('[data-act=confirm]').click();
  }
  await page.waitForFunction(() => !document.querySelector('dialog.dw-dlg[open]'), undefined, { timeout: 240000 }).catch(async (error) => {
    console.log(`     the dialog shows: ${(await dialog(page).innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)}`);
    throw error;
  });
  return { review };
}

/** Signs in to the builder as the owner with the scripted wallet (two keys in one approval) and chooses the site's name. */
async function signInBuilder(page) {
  await page.click('#wallet-button');
  await page.waitForSelector('#wallet-request:not([hidden]) #wallet-qr svg', { timeout: 120000 });
  const grant = await approve({ identityFile: ownerFile, uri: await page.getAttribute('#wallet-link', 'href'), network: NETWORK });
  granted[owner].push(...grant.keyIds);
  await page.waitForSelector('#wallet-confirm:not([hidden])', { timeout: 120000 });
  await page.click('#wallet-continue');
  await page.waitForSelector('#step-signin .done:not([hidden])', { timeout: 120000 });
  await page.locator('#names button', { hasText: new RegExp(`^${label}\\.dash$`, 'i') }).click();
  await page.waitForSelector('#step-publish:not([inert])');
  return grant;
}

/** Publishes from a builder page and waits for the result; returns the status, or throws with the error shown. */
async function publishFrom(page) {
  await page.click('#review');
  await page.locator('#publish:not([disabled])').waitFor({ timeout: 120000 });
  await page.click('#publish');
  await page.waitForFunction(() => !document.querySelector('#progress:not([hidden])') && ((document.querySelector('#publish-error')?.textContent ?? '') !== '' || !document.querySelector('#result[hidden]')), undefined, { timeout: 600000 });
  const failed = await page.textContent('#publish-error');
  if (failed) throw new Error(`publishing failed: ${failed}`);
  await page.click('#publishing .dismiss');
  return page.textContent('#publish-status');
}

/** Who may comment on the site as Platform holds it now: the mode, and the moderators by identity. */
async function heldOnPlatform() {
  const record = (await reader.getName(normalizeLabel(label))).value?.site;
  const [settings, members] = await Promise.all([social.getSettings(record.id), social.listMembers(record.id)]);
  return { siteId: record.id, mode: settings.value?.mode ?? 'open', moderators: members.value.filter((member) => member.role === 'moderator').map((member) => member.identityId) };
}

async function openDesign(page) {
  await page.getByRole('button', { name: 'Design and site settings' }).click();
  await page.locator('.ed-modes').waitFor();
}

try {
  step('the owner builds a site with comments, a poll and a sign-in button, approval before showing and a moderator');
  const ownerContext = await context(owner);
  const make = await ownerContext.newPage();
  await make.goto(builderUrl);
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  await previewTemplate(make, 'Community');
  await useTemplate(make);
  const offered = await make.locator('.ed-add option').evaluateAll((options) => options.map((option) => option.value));
  check(['comments', 'poll', 'signin'].every((type) => offered.includes(type)), 'the testnet builder offers Comments, Poll and Sign in with Dash');
  await make.locator('.ed .dsp dash-poll').click();
  const question = make.locator('.ed input[name$="question"]:visible').first();
  await question.fill(`Which talk should open the meetup? (${stamp})`, { timeout: 30000 });
  await make.selectOption('.ed-add', 'comments');
  await make.locator('.ed .dsp dash-comments').waitFor();
  await openDesign(make);
  await make.locator('.ed-mode', { hasText: 'Anyone, once approved' }).click();
  await make.getByLabel('Add to moderators').fill(`${moderatorName}.dash`);
  await make.locator('.ed-names').filter({ has: make.locator('.ed-sub', { hasText: /^Moderators$/ }) }).locator('.ed-addname').click();
  await make.locator('.ed-chips li', { hasText: `${moderatorName}.dash` }).waitFor();
  check(true, `the Design panel sets "Anyone, once approved" and lists ${moderatorName}.dash as a moderator`);
  await shoot(make, 'builder-comment-settings');
  await make.keyboard.press('Escape');
  await closeEditor(make);

  await make.click('#review');
  check(await make.isVisible('#wallet-polls'), `before signing in, the builder says why it will ask for two keys: "${await make.textContent('#wallet-polls')}"`);
  const ownerGrant = await signInBuilder(make);
  check(ownerGrant.keyIds.length === 2, `the builder asked for two keys in one approval and got ${ownerGrant.keyIds.length}`);
  await make.locator('#cost').filter({ hasText: /DASH to publish/ }).waitFor({ timeout: 120000 });
  const estimate = await make.textContent('#page-cost');
  check(/poll/.test(estimate) && /who may comment/.test(estimate), `the cost says what the poll and who may comment add: ${estimate}`);
  const beside = await make.textContent('#cost');
  check(/poll/.test(beside) && /who may comment/.test(beside), `beside the Publish button, the cost says what the poll and who may comment add: ${beside}`);
  await shoot(make, 'builder-publish-cost', true);
  const firstLive = watchGoingLive();
  await cost('publish the site, open its poll, write its settings and its moderator', owner, async () => {
    await make.click('#publish');
    await make.waitForSelector('#result:not([hidden]), #publish-error:not(:empty)', { timeout: 600000 });
  });
  const wentLive = await Promise.race([firstLive.done, new Promise((resolve) => setTimeout(resolve, 120000))]);
  firstLive.stop();
  check(wentLive?.mode === 'approve', `when the name first pointed at the new version (revision ${wentLive?.revision}, block ${wentLive?.height}), the site was already under approval: ${wentLive?.mode}`);
  const published = await make.textContent('#publish-status');
  const failed = await make.textContent('#publish-error');
  check(!failed && /Opened its poll/.test(published) && /Wrote who may comment|already as set/.test(published), `published: ${published}${failed ? ` (error: ${failed})` : ''}`);
  if (failed) throw new Error(`publishing failed: ${failed}`);
  await make.click('#publishing .dismiss');

  step('a visitor signs in on the page and comments: the comment waits for approval');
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
  check(/public on Dash Platform at once; this site shows it once its owner or a moderator approves it/.test(await page.textContent('dash-comments .dw-as')), `before signing in, the visitor is told how approval works: "${(await page.textContent('dash-comments .dw-as')).trim()}"`);
  await shoot(page, 'site-empty', true);
  await cost('sign in on the page (the scripted wallet adds a key and posts its answer; the site writes nothing)', visitor, () => signIn(page, 'dash-login [data-act=signin]', visitor, 'visitor'));
  await loaded(page, 'dash-login .dw-in-as');
  const events = await page.evaluate(() => window.__events);
  check(events.length === 1 && events[0][0] === 'signin' && events[0][1].identityId === visitor, `the page shows "${(await page.innerText('dash-login')).split('\n')[0]}" and told its own script with a dash:signin event`);
  const kept = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('dash-social.key.')));
  check(kept.length === 1, `the key is kept in this site's own storage (${kept.join(', ')})`);

  const text = `A comment from the end-to-end run of ${stamp}. ¿Qué tal? مرحبا`;
  await page.fill('dash-comments textarea', text);
  const posted = await cost('post a comment', visitor, () => confirmWrite(page, 'dash-comments button[type=submit]', { shotsAs: 'comment' }));
  check(posted.review.includes(text) && posted.review.includes(`${label}.dash`) && /DASH/.test(posted.review) && /approves it/.test(posted.review), 'the page showed the text, the site, the name, the cost and that it waits for approval before writing');
  check(/Anyone can read it on Dash Platform as soon as it is written/.test(posted.review) && !/only you and/i.test(posted.review), `the confirmation says the comment is public on Dash Platform at once: "${posted.review.match(/Public.{0,120}/)?.[0]}"`);
  await shownOn(page, 'the waiting comment', (wanted) => [...document.querySelectorAll('dash-comments li.dw-wait-cm .dw-t')].some((p) => p.textContent === wanted), text);
  const mine = page.locator('dash-comments li.dw-cm', { hasText: text }).first();
  const commentId = await mine.getAttribute('data-id');
  check((await mine.innerText()).includes('waiting for approval: this site does not show it to others yet'), `the visitor sees their own comment marked as waiting (${commentId})`);
  await shoot(page, 'site-visitor-waiting', true);
  const stranger = await (await context(undefined)).newPage();
  await openSite(stranger);
  check((await stranger.locator(`dash-comments li[data-id="${commentId}"]`).count()) === 0, 'a visitor who is not signed in does not see the waiting comment');

  step('the moderator approves it on the page');
  const moderatorContext = await context(moderator);
  const modPage = await moderatorContext.newPage();
  await openSite(modPage);
  await cost('the moderator signs in on the page', moderator, () => signIn(modPage, 'dash-login [data-act=signin]', moderator));
  await loaded(modPage, `dash-comments li[data-id="${commentId}"] [data-act=approve]`, 120000);
  check(/waits? for approval/.test(await modPage.textContent('dash-comments .dw-queue')), `the moderator is told: "${await modPage.textContent('dash-comments .dw-queue')}"`);
  await shoot(modPage, 'site-moderator-queue', true);
  await cost('approve a comment', moderator, () => confirmWrite(modPage, `dash-comments li[data-id="${commentId}"] [data-act=approve]`, { shotsAs: 'approve' }));
  await shownOn(modPage, 'the approval', (id) => document.querySelector(`dash-comments li[data-id="${id}"]:not(.dw-wait-cm)`) !== null, commentId);
  await openSite(stranger);
  check((await stranger.locator(`dash-comments li[data-id="${commentId}"]`).count()) === 1, 'a fresh visitor now sees the approved comment');
  await shoot(stranger, 'site-approved', true);

  step('the visitor replies, deletes the reply and votes; a second vote is refused');
  await openSite(page);
  await page.locator(`dash-comments li[data-id="${commentId}"] [data-act=reply]`).click();
  await page.fill('dash-comments textarea', 'And a reply to it.');
  await cost('post a reply', visitor, () => confirmWrite(page, 'dash-comments button[type=submit]', { shotsAs: 'reply' }));
  await shownOn(page, 'the reply', () => document.querySelector('dash-comments li.dw-re') !== null);
  const reply = page.locator('dash-comments li.dw-re', { hasText: 'And a reply to it.' }).first();
  check((await reply.count()) === 1, 'the reply shows under the comment it answers, to its author, as waiting');
  const replyId = await reply.getAttribute('data-id');
  await cost('delete the reply (refund)', visitor, () => confirmWrite(page, `dash-comments li[data-id="${replyId}"] [data-act=delete]`, { shotsAs: 'delete' }));
  await shownOn(page, 'the deletion', (id) => document.querySelector(`dash-comments li[data-id="${id}"]`) === null, replyId);
  check(true, 'the deleted reply is gone from the page');

  const stale = await visitorContext.newPage();
  await openSite(stale);
  await loaded(stale, 'dash-poll .dw-opt[data-act=vote]');
  await cost('vote', visitor, () => confirmWrite(page, 'dash-poll .dw-opt[data-id="1"]', { shotsAs: 'vote' }));
  await shownOn(page, 'the vote', () => document.querySelector('dash-poll .dw-mine') !== null && /^1 vote/.test(document.querySelector('dash-poll .dw-meta')?.textContent ?? ''));
  check((await page.textContent('dash-poll .dw-meta')).startsWith('1 vote'), `the tally shows the vote, marked as the visitor's: ${await page.textContent('dash-poll .dw-mine')}`);
  const again = await confirmWrite(stale, 'dash-poll .dw-opt[data-id="0"]', { shotsAs: 'vote-refused', expectRefusal: true });
  check(/already voted/.test(again.refused) && again.confirmable === 0, `a second vote, from a tab opened before the first, is refused before anything is paid: "${again.refused}"`);

  step('the moderator comments; a visitor reading one comment a page sees it, and "Show more" after a hide does not show the hidden comment');
  await openSite(modPage);
  const modNote = `A note from the moderator, ${stamp}.`;
  await modPage.fill('dash-comments textarea', modNote);
  await cost('the moderator comments (listed: shown at once)', moderator, () => confirmWrite(modPage, 'dash-comments button[type=submit]'));
  await shownOn(modPage, 'the moderator\'s comment', (wanted) => [...document.querySelectorAll('dash-comments li.dw-cm:not(.dw-wait-cm) .dw-t')].some((p) => p.textContent === wanted), modNote);
  const pager = await (await context(undefined)).newPage();
  // One comment a page, so that "Show more" reads a page after the hide.
  await pager.addInitScript(() => {
    new MutationObserver(() => document.querySelectorAll('dash-comments:not([size="1"])').forEach((element) => element.setAttribute('size', '1'))).observe(document, { childList: true, subtree: true });
  });
  await openSite(pager);
  await shownOn(pager, 'the first page', () => document.querySelectorAll('dash-comments .dw-t').length === 1 && document.querySelector('dash-comments [data-act=more]') !== null);
  check(true, `a visitor reading one comment a page sees ${JSON.stringify(await pager.locator('dash-comments .dw-t').allInnerTexts())}, and "Show more comments"`);

  step('the moderator hides the comment, and a visitor no longer sees it');
  await cost('hide a comment', moderator, () => confirmWrite(modPage, `dash-comments li[data-id="${commentId}"] [data-act=hide]`, { shotsAs: 'hide' }));
  await shownOn(modPage, 'the hide', (id) => document.querySelector(`dash-comments li.dw-hid[data-id="${id}"]`) !== null, commentId);
  check((await modPage.locator(`dash-comments li.dw-hid[data-id="${commentId}"] [data-act=show]`).count()) === 1, 'the moderator sees the comment marked as hidden, with "Show again"');
  await shoot(modPage, 'site-moderator-hidden', true);
  await openSite(stranger);
  check((await stranger.locator(`dash-comments li[data-id="${commentId}"]`).count()) === 0, 'a fresh visitor no longer sees the hidden comment');
  const hideRead = await social.decisionOf((await heldOnPlatform()).siteId, moderator, { commentId });
  const floorBefore = Number(await pager.getAttribute('dash-comments', 'data-height'));
  await pager.waitForTimeout(30000);
  // The read "Show more" starts must come back, and as a read, not as "could not be read": up to three clicks.
  for (let tries = 1; ; tries++) {
    await pager.locator('dash-comments [data-act=more]').click();
    await pager.waitForFunction(() => !document.querySelector('dash-comments [aria-busy=true]') && !document.querySelector('dash-comments [data-act=more][disabled]'), undefined, { timeout: 120000 });
    const failed = await pager.getAttribute('dash-comments', 'data-failed');
    if (!failed) break;
    if (tries === 3) throw new Error(`"Show more" could not be read three times: ${failed}`);
    console.log(`     "Show more" could not be read (try ${tries}): ${failed}`);
    await pager.waitForTimeout(3000);
  }
  const paged = await pager.locator('dash-comments .dw-t').allInnerTexts();
  const floorAfter = Number(await pager.getAttribute('dash-comments', 'data-height'));
  check(!paged.includes(text) && paged.includes(modNote), `"Show more", clicked after the hide on a page read before it, does not show the hidden comment: the page shows ${JSON.stringify(paged)}`);
  check(floorAfter >= floorBefore && floorAfter >= hideRead.meta.height - 2, `"Show more" read nothing older than what the page had shown: block ${floorBefore} before, ${floorAfter} after; the hide was proved at block ${hideRead.meta.height}${(await pager.getAttribute('dash-comments', 'data-failed')) ? `; a read was retried: ${await pager.getAttribute('dash-comments', 'data-failed')}` : ''}`);
  await shoot(pager, 'site-show-more-after-hide', true);

  step('the owner hides a waiting comment on the page; the moderator is not offered "Show again" on it');
  await openSite(page);
  const second = `A second comment from the run of ${stamp}.`;
  await page.fill('dash-comments textarea', second);
  await cost('post a second comment', visitor, () => confirmWrite(page, 'dash-comments button[type=submit]'));
  await shownOn(page, 'the second comment', (wanted) => [...document.querySelectorAll('dash-comments li.dw-wait-cm .dw-t')].some((p) => p.textContent === wanted), second);
  const secondId = await page.locator('dash-comments li.dw-cm', { hasText: second }).first().getAttribute('data-id');
  const ownerSite = await ownerContext.newPage();
  await openSite(ownerSite);
  await cost('the owner signs in on the page', owner, () => signIn(ownerSite, 'dash-login [data-act=signin]', owner));
  await loaded(ownerSite, `dash-comments li[data-id="${secondId}"] [data-act=hide]`, 120000);
  await cost('the owner hides the waiting comment', owner, () => confirmWrite(ownerSite, `dash-comments li[data-id="${secondId}"] [data-act=hide]`, { shotsAs: 'owner-hide' }));
  await shownOn(ownerSite, 'the owner\'s hide', (id) => document.querySelector(`dash-comments li.dw-hid[data-id="${id}"]`) !== null, secondId);
  await openSite(modPage);
  await loaded(modPage, `dash-comments li.dw-hid[data-id="${secondId}"]`, 120000);
  const tools = await modPage.locator(`dash-comments li[data-id="${secondId}"] [data-act]`).evaluateAll((buttons) => buttons.map((button) => button.getAttribute('data-act')));
  check(!tools.includes('show') && !tools.includes('approve') && !tools.includes('hide'), `the moderator sees the comment the owner hid as hidden, and is offered only ${JSON.stringify(tools)}, not "Show again"`);
  await shoot(modPage, 'site-moderator-owner-hid', true);

  step('another browser opens the site for editing and reads who may comment back; the owner invites only some');
  const fresh = await (await context(undefined)).newPage();
  await fresh.goto(builderUrl);
  await fresh.click('#open-existing');
  await fresh.fill('#reopen-name', `${label}.dash`);
  await fresh.locator('#reopen-form button').click();
  await fresh.waitForFunction(() => /^Opened the site published at|cannot|not/.test(document.querySelector('#reopen-status')?.textContent ?? ''), undefined, { timeout: 240000 });
  check(/who may comment as Dash Platform holds it/.test(await fresh.textContent('#reopen-status')), `reopened: ${await fresh.textContent('#reopen-status')}`);
  await fresh.click('#edit-page');
  await fresh.waitForSelector('.ed .dsp', { timeout: 60000 });
  await openDesign(fresh);
  const checked = await fresh.locator('.ed-mode:has(input:checked)').innerText();
  const listed = await fresh.locator('.ed-names').filter({ has: fresh.locator('.ed-sub', { hasText: /^Moderators$/ }) }).locator('.ed-chips').innerText();
  check(/once approved/.test(checked) && listed.includes(`${moderatorName}.dash`), `the reopened site has "${checked.split('\n')[0]}" and moderators ${listed.replace(/\s+/g, ' ')}`);
  await shoot(fresh, 'builder-reopened-settings');

  await make.click('#edit-page');
  await make.waitForSelector('.ed .dsp', { timeout: 60000 });
  await openDesign(make);
  await make.locator('.ed-mode', { hasText: 'Only people you invite' }).click();
  await make.keyboard.press('Escape');
  await closeEditor(make);
  await make.locator('#page-cost').filter({ hasText: /who may comment/ }).waitFor({ timeout: 60000 });
  const secondLive = watchGoingLive();
  const invited = await cost('publish again with "only people you invite"', owner, () => publishFrom(make).catch((error) => String(error?.message ?? error)));
  check(/Wrote who may comment/.test(invited), `published again: ${invited}`);
  const invitedLive = await Promise.race([secondLive.done, new Promise((resolve) => setTimeout(resolve, 120000))]);
  secondLive.stop();
  check(invitedLive?.mode === 'invited', `when the name pointed at the version for invited commenters only (revision ${invitedLive?.revision}, block ${invitedLive?.height}), Platform already took comments only from those invited: ${invitedLive?.mode}`);

  step('another browser takes the moderator off; two unrelated publishes from the first browser do not bring them back');
  await fresh.keyboard.press('Escape');
  await closeEditor(fresh);
  await fresh.click('#review');
  await signInBuilder(fresh);
  await fresh.click('#publishing .dismiss');
  await fresh.click('#edit-page');
  await fresh.waitForSelector('.ed .dsp', { timeout: 60000 });
  await openDesign(fresh);
  await fresh.getByRole('button', { name: `Remove ${moderatorName}.dash` }).click();
  await fresh.keyboard.press('Escape');
  await closeEditor(fresh);
  await cost('another browser takes the moderator off', owner, () => publishFrom(fresh));
  const removed = await heldOnPlatform();
  check(removed.mode === 'invited' && !removed.moderators.includes(moderator), `the other browser kept "only people you invite" and took ${moderatorName}.dash off: ${removed.mode}, ${removed.moderators.length} moderator(s)`);
  const themes = make.locator('#themes [role=radio]');
  for (const round of [1, 2]) {
    await themes.nth(round).click();
    const status = await cost(`publish an unrelated change from the first browser (${round})`, owner, () => publishFrom(make));
    const held = await heldOnPlatform();
    check(held.mode === 'invited' && !held.moderators.includes(moderator) && !/Wrote who may comment/.test(status), `unrelated publish ${round} from the first browser left who may comment as the other browser set it (${held.mode}, ${held.moderators.length} moderator(s)): ${status}`);
  }
  await make.click('#edit-page');
  await make.waitForSelector('.ed .dsp', { timeout: 60000 });
  await openDesign(make);
  const shownNow = await make.locator('.ed-names').filter({ has: make.locator('.ed-sub', { hasText: /^Moderators$/ }) }).innerText();
  check(!shownNow.includes(`${moderatorName}.dash`), 'the first browser\'s editor no longer lists the moderator the other browser took off');
  await shoot(make, 'builder-after-other-browser');
  await make.keyboard.press('Escape');
  await closeEditor(make);

  const outsider = await (await context(undefined)).newPage();
  await openSite(outsider);
  await shownOn(outsider, 'the invited mode', () => /Only people the owner of this site invited/.test(document.querySelector('dash-comments .dw-as')?.textContent ?? ''));
  check(await outsider.locator('dash-comments textarea[disabled]').count() === 1, 'before signing in, a visitor is told only invited people can comment here, and the box is closed');
  await shoot(outsider, 'site-invited-signed-out', true);
  await openSite(page);
  await shownOn(page, 'the refusal for the visitor', () => /cannot comment here/.test(document.querySelector('dash-comments .dw-as')?.textContent ?? ''));
  check((await page.locator('dash-comments button[type=submit]').count()) === 0, `the signed-in visitor, not invited, is told: "${(await page.textContent('dash-comments .dw-as')).trim()}"`);
  await shoot(page, 'site-invited-not-invited', true);

  step('the visitor signs out');
  await page.locator('dash-login [data-act=signout]').click();
  const note = await page.textContent('dash-login .dw-ok');
  const left = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('dash-social.key.')));
  check(left.length === 0 && /wallet still lists/.test(note), `sign out deletes the key from the browser and says: "${note}"`);
  await shoot(page, 'site-signed-out');
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} catch (error) {
  check(false, `stopped: ${String(error?.stack ?? error).split('\n').slice(0, 6).join(' | ')}`);
} finally {
  await browser.close().catch((error) => check(false, `the browser did not close: ${String(error?.message ?? error)}`));
  builder.close();
  shell.kill();
  for (const [identity, keyIds] of Object.entries(granted)) {
    if (keyIds.length === 0) continue;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        console.log(`     disabled the test keys ${(await revoke({ identityFile: fileOf[identity], keyIds })).join(', ')} of ${identity}`);
        break;
      } catch (error) {
        console.log(`     could not disable keys ${keyIds.join(', ')} of ${identity} (try ${attempt}): ${String(error?.message ?? error).slice(0, 200)}`);
        if (attempt === 3) check(false, `the test keys ${keyIds.join(', ')} of ${identity} may still be enabled: disable them by hand`);
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
  }
  console.log('costs:');
  for (const entry of costs) console.log(`     ${entry.what}: ${entry.dash}`);
  process.exit(process.exitCode ?? 0);
}
