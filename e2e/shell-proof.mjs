// A fresh installation checks provisional keys. A restarted worker must prove from the
// checkpoint even when a page left a fresh-looking proof in the old cache entry.
//   [E2E_HOST_MAP=127.0.0.1:8787] node e2e/shell-proof.mjs [name] [gateway-domain]
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS ??= '1';
const { chromium } = await import('playwright');

const name = process.argv[2] ?? 'easy4you';
const gateway = process.argv[3] ?? 'dash.site';
const scheme = /^localhost(:|$)/.test(gateway) ? 'http' : 'https';
const origin = `${scheme}://${name}.${gateway}`;
const args = process.env.E2E_HOST_MAP ? [`--host-resolver-rules=MAP ${gateway} ${process.env.E2E_HOST_MAP}, MAP *.${gateway} ${process.env.E2E_HOST_MAP}`, '--ignore-certificate-errors'] : [];
const QUORUMS = /^https:\/\/quorums\.(mainnet|testnet)\.networks\.dash\.org\//;
let failed = false;
const check = (ok, message) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) failed = true;
};

const loaded = (page) => page.waitForFunction(() => location.pathname !== '/.well-known/dash/reset' && document.title !== 'Loading from Dash Platform' && document.readyState === 'complete', null, { timeout: 120000 });
const launch = (profile) => chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, args });

async function withProfile(run) {
  const profile = mkdtempSync(join(tmpdir(), 'dash-sites-shell-proof-'));
  const context = await launch(profile);
  const events = [];
  context.on('console', (message) => {
    if (message.text().includes('served-keys-unconfirmed') || message.text().includes('chain-proof-failed')) events.push(message.text());
  });
  try {
    return await run(context, events, profile);
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

async function readSite(context) {
  const page = await context.newPage();
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await loaded(page);
  const details = await context.newPage();
  const response = await details.goto(`${origin}/.well-known/dash/site.json`);
  const record = await response.json();
  await details.close();
  if (record.status !== 'ok' || record.servedBy !== 'browser') throw new Error(`Could not prove ${name}: ${JSON.stringify(record)}`);
  return { page, record };
}

await withProfile(async (context, events, profile) => {
  const { page, record } = await readSite(context);
  const key = `/chain/${record.network}`;
  const node = 'https://192.0.2.1:443';
  const empty = await page.evaluate(async ({ key, node, network }) => {
    const cache = await caches.open('dash-sites-shell');
    const before = await cache.match(key);
    await cache.put(key, Response.json({
      version: 1, network, syncedAt: Number.MAX_SAFE_INTEGER,
      nodes: [node], learnedSeeds: [node],
      quorums: [{ quorumHash: '11'.repeat(32), publicKey: '22'.repeat(48) }],
    }));
    return !before;
  }, { key, node, network: record.network });
  check(empty, 'the worker did not save its proof in Cache Storage');
  check(events.length === 0, `first visit had no proof failures ${events.join(' ')}`);
  await context.close();

  const restarted = await launch(profile);
  try {
    const requests = [];
    restarted.on('request', (request) => {
      if (request.serviceWorker()) requests.push(new URL(request.url()));
    });
    const next = await readSite(restarted);
    check(await next.page.evaluate(async (key) => Boolean(await (await caches.open('dash-sites-shell')).match(key)), key), 'the forged entry survived the restart');
    check(requests.some((url) => url.pathname.endsWith('/subscribeToBlockHeadersWithChainLocks')), 'the restarted worker fetched headers');
    check(requests.some((url) => url.pathname.endsWith('/subscribeToMasternodeList')), 'the restarted worker proved the list');
    check(!requests.some((url) => url.origin === new URL(node).origin || QUORUMS.test(url.href)), 'the worker ignored the forged node and skipped the quorum service');
    check(next.record.ownerId === record.ownerId, 'the restarted worker proved the same owner');
  } finally {
    await restarted.close();
  }
});

await withProfile(async (context, events) => {
  let forged = 0;
  await context.route(QUORUMS, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const list = Array.isArray(body.data) ? body.data : body.data?.quorums ?? [];
    // One forged key: the site still loads under the others, and the proof must take it down.
    const quorum = list.find((q) => typeof q?.key === 'string');
    if (quorum) {
      quorum.key = `${quorum.key.slice(0, -4)}${quorum.key.endsWith('0000') ? 'ffff' : '0000'}`;
      forged++;
    }
    await route.fulfill({ response, json: body });
  });
  const page = await context.newPage();
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
  for (let i = 0; i < 120 && events.length === 0; i++) await page.waitForTimeout(500);
  check(forged > 0 && events.some((event) => event.includes('served-keys-unconfirmed')), `a forged key from the quorum service (in ${forged} answers) is caught when the proof lands`);
  await context.unroute(QUORUMS);
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
  const shown = await loaded(page).then(
    async () => page.title(),
    () => 'not loaded',
  );
  check(!/could not|Loading/.test(shown), `the site is then read under proven keys: "${shown.slice(0, 50)}"`);
});

process.exit(failed ? 1 : 0);
