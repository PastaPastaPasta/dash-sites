// Times cold opens: each run is a fresh profile that opens one name, and the median is printed.
// Also counts the bytes the background worker read from masternode list requests.
//   node e2e/extension-cold.mjs <build-dir> [name] [runs]
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { chromium } from 'playwright';

const build = resolve(process.argv[2] ?? 'packages/extension/build/chrome');
const name = process.argv[3] ?? 'easy4you';
const runs = Number(process.argv[4] ?? 5);

let port = 9400;
async function coldOpen() {
  port++;
  const work = mkdtempSync(join(tmpdir(), 'dash-sites-cold-'));
  const context = await chromium.launchPersistentContext(join(work, 'profile'), {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${build}`, `--load-extension=${build}`, `--remote-debugging-port=${port}`],
  });
  const lists = new Map();
  try {
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const target = targets.find((t) => t.type === 'service_worker' && t.url === sw.url());
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((ok, fail) => {
      socket.onopen = ok;
      socket.onerror = fail;
    });
    socket.onmessage = (event) => {
      const { method, params } = JSON.parse(event.data);
      if (method === 'Network.requestWillBeSent' && params.request.method === 'POST' && params.request.url.endsWith('/subscribeToMasternodeList')) lists.set(params.requestId, 0);
      if (method === 'Network.dataReceived' && lists.has(params.requestId)) lists.set(params.requestId, lists.get(params.requestId) + params.dataLength);
    };
    socket.send(JSON.stringify({ id: 1, method: 'Network.enable' }));
    for (let i = 0; i < 100 && (await sw.evaluate(() => chrome.declarativeNetRequest.getDynamicRules())).length === 0; i++) await new Promise((r) => setTimeout(r, 100));
    const page = await context.newPage();
    const started = Date.now();
    await page.goto(`http://${name}.dash/`, { waitUntil: 'commit' }).catch(() => undefined);
    let ms = -1;
    while (Date.now() - started < 240000) {
      const frames = page.frames().filter((frame) => frame !== page.mainFrame());
      const texts = await Promise.all(frames.map((frame) => frame.evaluate(() => document.body?.innerText.trim() ?? '').catch(() => '')));
      if (texts.some(Boolean)) {
        ms = Date.now() - started;
        break;
      }
      const kind = await page.evaluate(() => document.getElementById('badge')?.dataset.kind).catch(() => undefined);
      if (kind === 'error' || kind === 'none') break;
      await page.waitForTimeout(25);
    }
    await page.waitForTimeout(1500);
    const bytes = [...lists.values()].reduce((a, b) => a + b, 0);
    socket.close();
    return { ms, lists: lists.size, bytes };
  } finally {
    await context.close().catch(() => undefined);
    rmSync(work, { recursive: true, force: true });
  }
}

const results = [];
for (let i = 0; i < runs; i++) {
  const result = await coldOpen();
  results.push(result);
  console.log(`run ${i + 1}: ${result.ms} ms, ${result.lists} list requests, ${(result.bytes / 1e6).toFixed(2)} MB of list bodies`);
}
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
console.log(`median ${median(results.map((r) => r.ms))} ms, ${(median(results.map((r) => r.bytes)) / 1e6).toFixed(2)} MB of list bodies`);
console.log(JSON.stringify(results));
