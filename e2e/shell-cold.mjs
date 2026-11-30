// Times cold first visits through the shell: each run is a fresh profile that opens one name, until
// the site has replaced the loading page. Prints each run, the median, and the hosts contacted.
//   [E2E_HOST_MAP=127.0.0.1:8787] node e2e/shell-cold.mjs [name] [gateway-domain] [runs]
// E2E_HOST_MAP sends the gateway domain to a local `wrangler dev --local-protocol https`.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const name = process.argv[2] ?? 'easy4you';
const gateway = process.argv[3] ?? 'dash.site';
const runs = Number(process.argv[4] ?? 5);
const origin = `https://${name}.${gateway}`;
const args = process.env.E2E_HOST_MAP ? [`--host-resolver-rules=MAP ${gateway} ${process.env.E2E_HOST_MAP}, MAP *.${gateway} ${process.env.E2E_HOST_MAP}`, '--ignore-certificate-errors'] : [];

async function coldVisit() {
  const profile = mkdtempSync(join(tmpdir(), 'dash-sites-shell-cold-'));
  const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, args });
  const hosts = new Set();
  context.on('request', (request) => hosts.add(new URL(request.url()).host));
  try {
    const page = await context.newPage();
    const started = Date.now();
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.title !== 'Loading from Dash Platform' && document.readyState === 'complete', null, { timeout: 180000 });
    return { ms: Date.now() - started, title: await page.title(), hosts: [...hosts] };
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

const results = [];
for (let i = 0; i < runs; i++) {
  const result = await coldVisit();
  results.push(result);
  const named = result.hosts.filter((host) => !/^\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(host) && !host.endsWith(gateway));
  console.log(`run ${i + 1}: ${result.ms} ms  "${result.title.slice(0, 40)}"  other hosts by name: ${named.join(' ') || 'none'}`);
}
const sorted = results.map((r) => r.ms).sort((a, b) => a - b);
console.log(`median ${sorted[Math.floor(sorted.length / 2)]} ms over ${runs} cold visits of ${origin}`);
