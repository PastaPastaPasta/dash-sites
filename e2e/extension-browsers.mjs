// Drives a built extension in the real browser on mainnet: Google Chrome (branded builds ignore
// --load-extension, so the build is loaded over CDP) or Firefox (WebDriver BiDi, a temporary add-on).
//   node e2e/extension-browsers.mjs <chrome|firefox> <build-dir> [screenshot-dir]
// CHROME (default /usr/bin/google-chrome) and FIREFOX (default `firefox` on PATH) pick the binaries.
// Cold load from the bundled checkpoint, warm loads of other sites, a name with no site, the popup,
// the settings, "Forget the verified chain", and a warm load after the browser restarts.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const [browserName, buildArg, shots] = process.argv.slice(2);
if (!['chrome', 'firefox'].includes(browserName) || !buildArg) {
  console.error('usage: node e2e/extension-browsers.mjs <chrome|firefox> <build-dir> [screenshot-dir]');
  process.exit(2);
}
const build = resolve(buildArg);
const SITES = ['forg3', 'built4', 'd4shhq'];
const NO_SITE = 'p2p';
const SETTLE_MS = 240000;
const check = (ok, message) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) process.exitCode = 1;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (shots) mkdirSync(shots, { recursive: true });
const work = mkdtempSync(join(tmpdir(), `dash-sites-${browserName}-`));
const profile = join(work, 'profile');
mkdirSync(profile);

/** Playwright with Google Chrome; the extension comes from CDP's Extensions.loadUnpacked. */
async function launchChrome() {
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
    headless: true,
    viewport: { width: 1280, height: 800 },
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging'],
  });
  let id;
  try {
    const cdp = await context.browser().newBrowserCDPSession();
    ({ id } = await cdp.send('Extensions.loadUnpacked', { path: build }));
    const worker = context.serviceWorkers().find((w) => w.url().includes(id)) ?? (await context.waitForEvent('serviceworker', { predicate: (w) => w.url().includes(id) }));
    let rules = 0;
    for (let i = 0; i < 100 && (rules = (await worker.evaluate(() => chrome.declarativeNetRequest.getDynamicRules())).length) === 0; i++) await sleep(100);
    if (rules === 0) throw new Error('the extension installed no redirect rules within 10 s');
  } catch (error) {
    await context.close();
    throw error;
  }
  const base = `chrome-extension://${id}/`;
  return {
    base,
    async open(url) {
      const page = await context.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
      return page;
    },
    async go(page, url) {
      await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    },
    url: (page) => page.url(),
    evaluate: (page, expression) => page.evaluate(expression),
    async frameText(page) {
      const frame = page.frames().find((f) => f.url().startsWith(`${base}sandbox.html`));
      return frame ? await frame.evaluate(() => document.body?.innerText ?? '').catch(() => '') : '';
    },
    screenshot: (page, path) => page.screenshot({ path }),
    close: (page) => page.close(),
    quit: () => context.close(),
  };
}

/** Firefox over WebDriver BiDi, with the extension's moz-extension UUID fixed by a pref. */
async function launchFirefox() {
  const uuid = '0b5e7c3e-1f2a-4d8b-9c6d-3a2b1c0d9e8f';
  const prefs = {
    'extensions.webextensions.uuids': JSON.stringify({ 'dash-sites@thepasta.org': uuid }),
    // A temporary add-on is removed when Firefox quits; keep its storage so a restart is a warm load.
    'extensions.webextensions.keepStorageOnUninstall': true,
    'extensions.webextensions.keepUuidOnUninstall': true,
    'browser.shell.checkDefaultBrowser': false,
    'browser.startup.homepage_override.mstone': 'ignore',
    'datareporting.policy.dataSubmissionEnabled': false,
    'toolkit.telemetry.reportingpolicy.firstRun': false,
  };
  writeFileSync(join(profile, 'user.js'), Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});\n`).join(''));
  const port = 9400 + Math.floor(Math.random() * 500);
  const child = spawn(process.env.FIREFOX ?? 'firefox', ['--headless', `--remote-debugging-port=${port}`, '--profile', profile, '--no-remote', '--width=1280', '--height=800'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    // Extension pages are privileged contexts: BiDi reads them only with system access.
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
  });
  child.on('error', () => undefined);
  try {
    return await driveFirefox(child, port, uuid);
  } catch (error) {
    child.kill('SIGKILL');
    throw error;
  }
}

async function driveFirefox(child, port, uuid) {
  await new Promise((ok, fail) => {
    child.on('error', fail);
    const timer = setTimeout(() => fail(new Error('Firefox did not start WebDriver BiDi')), 60000);
    child.stderr.on('data', (data) => {
      if (/WebDriver BiDi listening/.test(String(data))) {
        clearTimeout(timer);
        ok();
      }
    });
    child.on('exit', () => fail(new Error('Firefox exited')));
  });
  const ws = new WebSocket(`ws://127.0.0.1:${port}/session`);
  await new Promise((r, f) => ((ws.onopen = r), (ws.onerror = f)));
  let next = 0;
  const pending = new Map();
  ws.onclose = () => {
    for (const settle of pending.values()) settle({ type: 'error', error: 'connection closed' });
    pending.clear();
  };
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((ok, fail) => {
      if (ws.readyState !== WebSocket.OPEN) return fail(new Error(`${method}: the WebDriver BiDi connection is closed`));
      const id = ++next;
      pending.set(id, (message) => (message.type === 'success' ? ok(message.result) : fail(new Error(`${method}: ${message.error} ${message.message ?? ''}`))));
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send('session.new', { capabilities: {} });
  await send('webExtension.install', { extensionData: { type: 'path', path: build } });
  await sleep(1500);
  const evaluateIn = async (context, expression) => {
    const result = await send('script.evaluate', { expression: `(async () => JSON.stringify(await (${expression})()))()`, target: { context }, awaitPromise: true });
    if (result.type === 'exception') throw new Error(result.exceptionDetails?.text ?? 'exception');
    return result.result.value === undefined ? undefined : JSON.parse(result.result.value);
  };
  const tree = async (context) => (await send('browsingContext.getTree', { root: context })).contexts[0];
  const first = (await send('browsingContext.getTree', {})).contexts[0].context;
  return {
    base: `moz-extension://${uuid}/`,
    async open(url) {
      const { context } = await send('browsingContext.create', { type: 'tab' });
      await send('browsingContext.navigate', { context, url, wait: 'interactive' }).catch(() => undefined);
      return context;
    },
    async go(context, url) {
      await send('browsingContext.navigate', { context, url, wait: 'interactive' }).catch(() => undefined);
    },
    async url(context) {
      return (await tree(context)).url;
    },
    evaluate: (context, fn) => evaluateIn(context, String(fn)),
    async frameText(context) {
      const child = (await tree(context)).children?.[0];
      return child ? ((await evaluateIn(child.context, '() => document.body?.innerText ?? ""').catch(() => '')) ?? '') : '';
    },
    async screenshot(context, path) {
      const { data } = await send('browsingContext.captureScreenshot', { context });
      writeFileSync(path, Buffer.from(data, 'base64'));
    },
    close: (context) => send('browsingContext.close', { context }),
    async quit() {
      await send('browsingContext.close', { context: first }).catch(() => undefined);
      await send('browser.close').catch(() => undefined);
      ws.close();
      await new Promise((r) => {
        if (child.exitCode !== null || child.signalCode !== null) return r();
        const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
        child.on('exit', () => {
          clearTimeout(timer);
          r();
        });
      });
    },
  };
}

const launch = browserName === 'chrome' ? launchChrome : launchFirefox;

async function waitFor(browser, tab, fn, timeout) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await browser.evaluate(tab, fn).catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) return undefined;
    await sleep(250);
  }
}

const badge = () => {
  const kind = document.getElementById('badge')?.dataset.kind ?? '';
  return ['ok', 'partial', 'none', 'error'].includes(kind) ? { kind, text: document.getElementById('badge-text')?.textContent, title: document.getElementById('status-title')?.textContent, detail: document.getElementById('status-detail')?.textContent } : undefined;
};

/** Opens http://<name>.dash/ as typed, waits for the verdict and the site's text. */
async function openSite(browser, name, label) {
  const started = Date.now();
  const tab = await browser.open(`http://${name}.dash/`);
  const url = await browser.url(tab);
  check(url === `${browser.base}site.html#${name}.dash/`, `${label}: http://${name}.dash/ opens the viewer (${url})`);
  const verdict = await waitFor(browser, tab, badge, SETTLE_MS);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  check(verdict?.kind === 'ok' || verdict?.kind === 'partial', `${label}: ${name}.dash verified (${verdict?.kind ?? 'timeout'}) in ${seconds} s: ${verdict?.text ?? ''}${verdict?.kind === 'error' ? ` — ${verdict.title}: ${verdict.detail}` : ''}`);
  let text = '';
  for (let i = 0; i < 120 && !text.trim(); i++, await sleep(250)) text = await browser.frameText(tab);
  check(text.trim().length > 0, `${label}: ${name}.dash shows content: ${JSON.stringify(text.trim().slice(0, 50))}`);
  if (shots) await browser.screenshot(tab, join(shots, `${browserName}-${name}-${label.replace(/\W+/g, '-')}.png`));
  return { tab, seconds: Number(seconds) };
}

async function popupText(browser) {
  const tab = await browser.open(`${browser.base}popup.html`);
  const text = await waitFor(browser, tab, () => document.getElementById('chain')?.textContent || undefined, 10000);
  return { tab, text: text ?? '' };
}

const timings = {};
try {
  let browser = await launch();
  try {
    // Cold: a fresh profile proves the chain from the bundled checkpoint.
    const before = await popupText(browser);
    check(before.text.includes('first site you open'), `before any site the popup says the chain is not verified yet: ${before.text}`);
    await browser.close(before.tab);
    const cold = await openSite(browser, SITES[0], 'cold');
    timings[`${SITES[0]} cold`] = cold.seconds;
    await browser.close(cold.tab);
    for (const name of [...SITES.slice(1), SITES[0]]) {
      const warm = await openSite(browser, name, 'warm');
      timings[`${name} warm`] = warm.seconds;
      await browser.close(warm.tab);
    }

    const none = await browser.open(`http://${NO_SITE}.dash/some/path?x=1`);
    await waitFor(browser, none, badge, SETTLE_MS);
    const noneTitle = await browser.evaluate(none, () => document.getElementById('status-title')?.textContent ?? '');
    check(noneTitle.includes('has no site'), `${NO_SITE}.dash: ${noneTitle}`);
    if (shots) await browser.screenshot(none, join(shots, `${browserName}-no-site.png`));
    await browser.close(none);

    const popup = await popupText(browser);
    check(popup.text.includes('verified to block'), `popup: ${popup.text}`);
    if (shots) await browser.screenshot(popup.tab, join(shots, `${browserName}-popup.png`));
    await browser.close(popup.tab);

    // Settings: a change is saved and survives a reload.
    const options = await browser.open(`${browser.base}options.html`);
    await waitFor(browser, options, () => document.getElementById('network')?.value === 'mainnet', 10000);
    await browser.evaluate(options, () => {
      document.getElementById('network').value = 'testnet';
      document.querySelector('#form button:not([type])').click();
      return true;
    });
    const saved = await waitFor(browser, options, () => document.getElementById('status')?.textContent || undefined, 10000);
    check(saved === 'Saved.', `settings: switching to testnet says ${JSON.stringify(saved)}`);
    await browser.go(options, `${browser.base}options.html`);
    // The select reads mainnet until the stored settings load, so wait for the saved value itself.
    await waitFor(browser, options, () => document.getElementById('network')?.value === 'testnet', 10000);
    const kept = await browser.evaluate(options, () => document.getElementById('network')?.value ?? 'no network select');
    check(kept === 'testnet', `settings: the network is still ${kept} after a reload`);
    const searches = await browser.evaluate(options, () => document.getElementById('searches')?.checked ?? false);
    check(searches === false, `settings: catching searches is off until the user grants it (${searches})`);
    // Chrome shows the row once its search handlers are attached, which also enables the checkbox.
    if (browserName === 'chrome') check(Boolean(await waitFor(browser, options, () => !document.getElementById('searches').disabled, 10000)), 'settings: the search handlers are attached in chrome');
    const row = await browser.evaluate(options, () => Boolean(document.getElementById('searches-row')) && !document.getElementById('searches-row').hidden);
    // Firefox builds leave search catching out (AMO forbids intercepting searches bound for an engine).
    check(row === (browserName === 'chrome'), `settings: the search option is ${row ? 'shown' : 'left out'} in ${browserName}`);
    const build = await browser.evaluate(options, async () => ({
      // Firefox reports omitted keys as empty lists.
      optional: Object.entries(chrome.runtime.getManifest())
        .filter(([key, value]) => key.startsWith('optional_') && Array.isArray(value) && value.length > 0)
        .map(([key]) => key),
      searchRules: (await chrome.declarativeNetRequest.getDynamicRules()).filter((rule) => rule.id >= 100).length,
    }));
    if (browserName === 'firefox') check(build.optional.length === 0 && build.searchRules === 0, `firefox build: no optional permissions (${build.optional.join(', ') || 'none'}) and no search rules (${build.searchRules})`);
    else check(build.optional.length === 2 && build.searchRules > 0, `chrome build: optional permissions (${build.optional.join(', ')}) and ${build.searchRules} search rules, inert until granted`);
    await browser.evaluate(options, () => {
      document.getElementById('network').value = 'mainnet';
      document.querySelector('#form button:not([type])').click();
      return true;
    });
    await waitFor(browser, options, () => document.getElementById('status')?.textContent === 'Saved.', 10000);
    await browser.go(options, `${browser.base}options.html`);
    check((await waitFor(browser, options, () => document.getElementById('network')?.value, 10000)) === 'mainnet', 'settings: back on mainnet');
    if (shots) await browser.screenshot(options, join(shots, `${browserName}-options.png`));

    // Forgetting the chain makes the next open cold again.
    await browser.evaluate(options, () => {
      document.getElementById('reset-chain').click();
      return true;
    });
    const forgot = await waitFor(browser, options, () => (document.getElementById('status')?.textContent ?? '').includes('verifies the chain again') || undefined, 10000);
    check(Boolean(forgot), 'settings: "Forget the verified chain" confirms');
    await browser.close(options);
    const forgotten = await popupText(browser);
    check(forgotten.text.includes('first site you open'), `after forgetting, the popup says the chain is not verified: ${forgotten.text}`);
    await browser.close(forgotten.tab);
    const again = await openSite(browser, SITES[1], 'cold-after-forget');
    timings[`${SITES[1]} cold after forget`] = again.seconds;
    await browser.close(again.tab);
  } finally {
    await browser.quit();
  }

  // The proven chain outlives the browser: a restart opens warm.
  browser = await launch();
  try {
    const restarted = await popupText(browser);
    check(restarted.text.includes('verified to block'), `after a restart the popup still has the chain: ${restarted.text}`);
    await browser.close(restarted.tab);
    const warm = await openSite(browser, SITES[2], 'warm-after-restart');
    timings[`${SITES[2]} warm after restart`] = warm.seconds;
    await browser.close(warm.tab);
  } finally {
    await browser.quit();
  }
} finally {
  console.log(`     timings (s): ${Object.entries(timings).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  rmSync(work, { recursive: true, force: true });
}
