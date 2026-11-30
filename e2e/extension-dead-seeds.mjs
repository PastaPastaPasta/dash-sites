// Shows that an installed extension still opens names after every bundled seed has gone away.
// 1. A fresh profile opens a name, which proves the chain and stores learned seeds.
// 2. The same unpacked build is patched so all bundled seeds point at addresses that never answer
//    (TEST-NET-1), and the stored chain proof is removed, as after a restart from the checkpoint.
// 3. The name opens again, from the learned seeds alone. With the learned seeds removed too, it fails.
//   node e2e/extension-dead-seeds.mjs <build-dir> [name] [second-name] [third-name]
// Each step opens a name not opened before, so no stored site stands in for a proof.
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { SEEDS } from '@dash-sites/core/chain';

const source = resolve(process.argv[2] ?? 'packages/extension/build/chrome');
const [name, second, third] = [process.argv[3] ?? 'easy4you', process.argv[4] ?? 'built4', process.argv[5] ?? 'd4shhq'];
const work = mkdtempSync(join(tmpdir(), 'dash-sites-dead-seeds-'));
const build = join(work, 'extension');
cpSync(source, build, { recursive: true });
const profile = join(work, 'profile');
let failed = false;
const check = (ok, message) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) failed = true;
};

async function withBrowser(work, { reload = false } = {}) {
  // Chrome keeps running the worker script it cached; without that cache it reads the patched files.
  // The extension's storage is kept elsewhere in the profile.
  if (reload) rmSync(join(profile, 'Default', 'Service Worker'), { recursive: true, force: true });
  const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${build}`, `--load-extension=${build}`] });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const patched = await worker.evaluate(async () => (await (await fetch(chrome.runtime.getURL('background.js'))).text()).includes('192.0.2.1:443'));
    if (reload && !patched) throw new Error('the reloaded worker does not run the patched build');
    return await work(context, worker);
  } finally {
    await context.close();
  }
}

/** Opens the name and returns the badge's kind once it settles, and the time that took. */
async function open(context, label) {
  const page = await context.newPage();
  const started = Date.now();
  await page.goto(`http://${label}.dash/`, { waitUntil: 'commit' }).catch(() => undefined);
  await page.waitForFunction(() => ['ok', 'partial', 'none', 'error'].includes(document.getElementById('badge')?.dataset.kind ?? ''), null, { timeout: 120000 }).catch(() => undefined);
  const kind = await page.evaluate(() => document.getElementById('badge')?.dataset.kind ?? 'unsettled');
  return { kind, ms: Date.now() - started };
}

try {
  const first = await withBrowser(async (context, worker) => {
    const result = await open(context, name);
    const stored = await worker.evaluate(() => chrome.storage.local.get('seeds:mainnet'));
    return { ...result, learned: stored['seeds:mainnet'] ?? [] };
  });
  check(first.kind === 'ok' || first.kind === 'partial', `cold open with the bundled seeds: ${first.kind} in ${first.ms} ms`);
  check(first.learned.length >= 8, `${first.learned.length} learned seeds stored`);

  let patched = 0;
  for (const file of readdirSync(build, { recursive: true }).filter((f) => String(f).endsWith('.js'))) {
    const path = join(build, String(file));
    let text = readFileSync(path, 'utf8');
    const before = text;
    SEEDS.mainnet.forEach((seed, i) => {
      text = text.split(JSON.stringify(seed)).join(JSON.stringify(`https://192.0.2.${i + 1}:443`));
    });
    if (text !== before) {
      writeFileSync(path, text);
      patched++;
    }
  }
  check(patched > 0, `bundled seeds replaced with TEST-NET addresses in ${patched} file(s)`);

  const again = await withBrowser(async (context, worker) => {
    await worker.evaluate(() => chrome.storage.local.remove('chain:mainnet'));
    return open(context, second);
  }, { reload: true });
  check(['ok', 'partial', 'none'].includes(again.kind), `${second}.dash with no bundled seed answering, no stored proof, learned seeds only: ${again.kind} in ${again.ms} ms`);

  const without = await withBrowser(async (context, worker) => {
    await worker.evaluate(() => chrome.storage.local.remove(['chain:mainnet', 'seeds:mainnet']));
    return open(context, third);
  }, { reload: true });
  check(without.kind === 'error', `${third}.dash with the learned seeds removed too cannot start: ${without.kind}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
