// Opens an alias through a shell and through the built Chrome extension, on testnet, and checks that
// both end at the same address on the primary name.
//   node e2e/alias.mjs [alias] [primary] [gateway-domain]
// For the built shell: node packages/shell/serve.mjs 8080, then gateway-domain localhost:8080.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const alias = process.argv[2] ?? 'alias-demo-2512';
const primary = process.argv[3] ?? 'demo2026';
const gateway = process.argv[4] ?? 'id.dashhq.org';
const scheme = /^localhost(:|$)/.test(gateway) ? 'http' : 'https';
const extension = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'extension', 'build', 'chrome');
const check = (ok, message) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) process.exitCode = 1;
};

async function inBrowser(args, run) {
  const profile = mkdtempSync(join(tmpdir(), 'dash-sites-alias-'));
  const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, args });
  try {
    await run(context);
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

const shell = () =>
  inBrowser([], async (context) => {
    const page = await context.newPage();
    await page.goto(`${scheme}://${alias}.${gateway}/?from=alias`, { waitUntil: 'domcontentloaded' });
    const expected = `${scheme}://${primary}.${gateway}/?from=alias`;
    await page.waitForURL(expected, { timeout: 180000 }).catch(() => undefined);
    check(page.url() === expected, `the shell sent the alias to ${page.url()}`);
    await page.waitForFunction(() => document.title !== 'Loading from Dash Platform' && document.readyState === 'complete', null, { timeout: 180000 });
    const record = await page.evaluate(async () => (await fetch('/.well-known/dash/site.json')).json());
    check(record.status === 'ok' && record.name === `${primary}.dash`, `it shows ${record.name}, "${await page.title()}"`);
    const named = await page.evaluate(async (name) => (await fetch(`/.well-known/dash/resolve/${name}`)).json(), alias);
    check(named.status === 'alias' && named.primary?.name === `${primary}.dash`, `${named.name} is proved an alias of ${named.primary?.name}, revision ${named.site?.revision}`);
  });

const viewer = () =>
  inBrowser([`--disable-extensions-except=${extension}`, `--load-extension=${extension}`], async (context) => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await worker.evaluate(() => chrome.storage.local.set({ settings: { network: 'testnet' } }));
    const page = await context.newPage();
    await page.goto(`chrome-extension://${new URL(worker.url()).host}/site.html#${alias}.dash/?from=alias`);
    const kinds = ['ok', 'partial', 'none', 'error'];
    await page.waitForFunction((settled) => settled.includes(document.getElementById('badge')?.dataset.kind ?? ''), kinds, { timeout: 240000 });
    const shown = { hash: new URL(page.url()).hash, address: await page.inputValue('#address'), badge: await page.getAttribute('#badge', 'data-kind') };
    check(shown.hash === `#${primary}.dash/?from=alias` && ['ok', 'partial'].includes(shown.badge ?? ''), `the extension opened ${shown.address} (${await page.textContent('#badge-text')})`);
  });

const results = await Promise.allSettled([shell(), viewer()]);
for (const result of results) if (result.status === 'rejected') check(false, String(result.reason?.message ?? result.reason));
