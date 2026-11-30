// Checks how dash.site's worker gets quorum keys:
// 1. A first visit starts with the quorum service's keys, and the chain proof it runs alongside
//    confirms them and is stored.
// 2. The next visit to that name uses the stored proof only: no request to the quorum service.
// 3. A first visit whose quorum service answer carries a forged key is reset once the proof lands,
//    and the site is read again under proven keys.
//   [E2E_HOST_MAP=127.0.0.1:8787] node e2e/shell-proof.mjs [name] [gateway-domain]
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const name = process.argv[2] ?? 'easy4you';
const gateway = process.argv[3] ?? 'dash.site';
const origin = `https://${name}.${gateway}`;
const args = process.env.E2E_HOST_MAP ? [`--host-resolver-rules=MAP ${gateway} ${process.env.E2E_HOST_MAP}, MAP *.${gateway} ${process.env.E2E_HOST_MAP}`, '--ignore-certificate-errors'] : [];
const QUORUMS = /^https:\/\/quorums\.(mainnet|testnet)\.networks\.dash\.org\//;
let failed = false;
const check = (ok, message) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) failed = true;
};

const loaded = (page) => page.waitForFunction(() => document.title !== 'Loading from Dash Platform' && document.readyState === 'complete', null, { timeout: 120000 });
const storedProof = (page) => page.evaluate(async () => Boolean(await (await caches.open('dash-sites-shell')).match(`/chain/${location.hostname.endsWith('.localhost') ? 'testnet' : 'mainnet'}`)));

async function withProfile(run) {
  const profile = mkdtempSync(join(tmpdir(), 'dash-sites-shell-proof-'));
  const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, args });
  const events = [];
  context.on('console', (message) => {
    if (message.text().includes('served-keys-unconfirmed') || message.text().includes('chain-proof-failed')) events.push(message.text());
  });
  try {
    return await run(context, events);
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

await withProfile(async (context, events) => {
  const page = await context.newPage();
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await loaded(page);
  let proven = false;
  for (let i = 0; i < 60 && !proven; i++, await page.waitForTimeout(500)) proven = await storedProof(page);
  check(proven, 'a first visit stores the chain proof it ran alongside');
  check(events.length === 0, `the quorum service's keys were all proven ${events.join(' ')}`);

  const asked = [];
  context.on('request', (request) => {
    if (QUORUMS.test(request.url())) asked.push(request.url());
  });
  const next = await context.newPage();
  await next.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await loaded(next);
  await next.reload({ waitUntil: 'load' });
  await loaded(next);
  check(asked.length === 0, `later visits ask the quorum service nothing ${asked.join(' ')}`);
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
