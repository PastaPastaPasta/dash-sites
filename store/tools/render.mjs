// Renders the store listing images from the built extension and live mainnet sites:
//   npm run build:extension && npm run store:assets
// store/chrome: five 1280×800 screenshots, the 440×280 small tile, the 1400×560 marquee, the 128 px icon.
// store/firefox: five 1280×800 screenshots of the Firefox build (sites render without their scripts).
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const store = join(repo, 'store');
const icon = readFileSync(join(repo, 'packages', 'extension', 'static', 'icons', 'icon.svg'), 'utf8');
const iconUrl = `data:image/svg+xml;base64,${Buffer.from(icon).toString('base64')}`;
const work = mkdtempSync(join(tmpdir(), 'dash-sites-store-'));
const W = 1280;
const BAND = 112;
const H = 800 - BAND;

/** A copy of a build that holds the optional search permissions, and runs in Chromium. */
function prepare(target) {
  const dir = join(work, target);
  cpSync(join(repo, 'packages', 'extension', 'build', target), dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  manifest.permissions.push(...(manifest.optional_permissions ?? []));
  manifest.host_permissions.push(...(manifest.optional_host_permissions ?? []));
  delete manifest.optional_permissions;
  delete manifest.optional_host_permissions;
  if (target === 'firefox') {
    manifest.background = { service_worker: 'background.js', type: 'module' };
    delete manifest.browser_specific_settings;
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}

const page = (body, { width, height, scheme = 'light' }) => `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden}
body{font-family:Inter,"Segoe UI",Roboto,system-ui,sans-serif;color:#fff;background:linear-gradient(135deg,#1fa0f2,#0068c9)}
.band{height:${BAND}px;display:flex;align-items:center;gap:22px;padding:0 44px}
.band img{width:56px;height:56px}
.band h1{margin:0;font-size:34px;font-weight:700;letter-spacing:-.01em}
.band p{margin:4px 0 0;font-size:18px;opacity:.9}
.shot{display:block;width:${W}px;height:${H}px;object-fit:cover;object-position:top;${scheme === 'dark' ? 'background:#10151f' : 'background:#fff'}}
.stack{position:relative;width:${W}px;height:${H}px}
.stack .bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:top;filter:blur(2px) brightness(.55)}
.stack .fg{position:absolute;top:44px;right:64px;border-radius:12px;box-shadow:0 18px 60px rgba(0,0,0,.45)}
</style></head><body>${body}</body></html>`;

const band = (title, line) => `<div class="band"><img src="${iconUrl}" alt=""><div><h1>${title}</h1><p>${line}</p></div></div>`;
const dataUrl = (png) => `data:image/png;base64,${png.toString('base64')}`;

async function compose(browser, html, width, height, path) {
  const tab = await browser.newPage({ viewport: { width, height } });
  await tab.setContent(html);
  await tab.waitForLoadState('networkidle');
  await tab.screenshot({ path });
  await tab.close();
  console.log(path);
}

async function capture(target, out, firefox) {
  mkdirSync(out, { recursive: true });
  const extension = prepare(target);
  const context = await chromium.launchPersistentContext(join(work, `profile-${target}`), {
    channel: 'chromium',
    headless: true,
    viewport: { width: W, height: H },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const raw = {};
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const id = new URL(worker.url()).host;
    for (let i = 0; i < 100 && (await worker.evaluate(() => chrome.declarativeNetRequest.getDynamicRules())).length === 0; i++) await new Promise((r) => setTimeout(r, 100));
    const tab = await context.newPage();
    const open = async (name, scheme) => {
      await tab.emulateMedia({ colorScheme: scheme });
      await tab.goto(`http://${name}.dash/`, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await tab.waitForFunction(() => ['ok', 'partial', 'none', 'error'].includes(document.getElementById('badge')?.dataset.kind ?? ''), null, { timeout: 240000 });
      const kind = await tab.evaluate(() => document.getElementById('badge').dataset.kind);
      if (kind !== 'ok' && kind !== 'none') throw new Error(`${name}.dash did not verify: ${kind}`);
      const frame = tab.frames().find((f) => f !== tab.mainFrame());
      await frame?.waitForFunction(() => document.body && document.body.innerText.trim().length > 0, null, { timeout: 30000 }).catch(() => undefined);
      await tab.waitForTimeout(2500);
    };
    await open('built4', 'light');
    raw.site = await tab.screenshot();
    await tab.click('#badge');
    await tab.waitForTimeout(400);
    raw.details = await tab.screenshot();
    await open('d4shhq', 'light');
    raw.other = await tab.screenshot();
    await open('d4shhq', 'dark');
    raw.dark = await tab.screenshot();

    const popup = await context.newPage({ viewport: { width: 330, height: 260 }, deviceScaleFactor: 2 });
    await popup.emulateMedia({ colorScheme: 'light' });
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await popup.waitForFunction(() => document.getElementById('chain').textContent.includes('verified'));
    await popup.fill('#name', 'built4.dash');
    raw.popup = await popup.locator('body').screenshot();
    await popup.close();

    const options = await context.newPage({ viewport: { width: W, height: H } });
    await options.emulateMedia({ colorScheme: 'light' });
    await options.goto(`chrome-extension://${id}/options.html`);
    await options.waitForTimeout(500);
    raw.options = await options.screenshot();
    await options.close();
  } finally {
    await context.close();
  }

  const browser = await chromium.launch();
  try {
    const engine = firefox ? 'Firefox' : 'your browser';
    const shots = [
      ['1-open-a-site', 'Open .dash sites', 'Type built4.dash/ and the site opens, read straight from Dash Platform.', `<img class="shot" src="${dataUrl(raw.site)}">`],
      ['2-verified', 'Verified in your browser', `Each file is checked against proofs from the Dash chain, in ${engine}, with no gateway or DNS.`, `<img class="shot" src="${dataUrl(raw.details)}">`],
      ['3-popup', 'Any name, one click', 'The toolbar button opens a name and shows how far the chain is verified.', `<div class="stack"><img class="bg" src="${dataUrl(raw.other)}"><img class="fg" width="330" src="${dataUrl(raw.popup)}"></div>`],
      ['4-dark', 'Light or dark', 'The viewer follows your system theme.', `<img class="shot" src="${dataUrl(raw.dark)}">`],
      ['5-settings', 'Private by default', firefox ? 'No accounts, no analytics. Any web fallback is opt-in.' : 'No accounts, no analytics. Catching searches and any web fallback are opt-in.', `<img class="shot" src="${dataUrl(raw.options)}">`],
    ];
    for (const [file, title, line, body] of shots) await compose(browser, page(band(title, line) + body, { width: W, height: 800 }), W, 800, join(out, `screenshot-${file}.png`));
    if (!firefox) {
      const tile = (width, height, size, titlePx, linePx, line) =>
        page(
          `<div style="height:100%;display:flex;align-items:center;justify-content:center;gap:${size * 0.3}px;background:radial-gradient(circle at 20% 30%,rgba(255,255,255,.18),transparent 60%)"><img src="${iconUrl}" width="${size}" height="${size}" style="flex:none;border-radius:${size * 0.22}px;box-shadow:0 0 0 ${Math.max(2, size / 40)}px rgba(255,255,255,.55),0 12px 36px rgba(0,30,80,.45)"><div style="white-space:nowrap"><div style="font-size:${titlePx}px;font-weight:800;letter-spacing:-.02em;line-height:1.05">Dash Sites</div><div style="font-size:${linePx}px;margin-top:${linePx * 0.5}px;opacity:.95;line-height:1.3">${line}</div></div></div>`,
          { width, height },
        );
      await compose(browser, tile(440, 280, 104, 44, 16, 'Open .dash websites,<br>verified from Dash Platform'), 440, 280, join(out, 'promo-small-440x280.png'));
      await compose(browser, tile(1400, 560, 250, 108, 36, 'Open .dash websites, read and verified<br>from the Dash network itself'), 1400, 560, join(out, 'promo-marquee-1400x560.png'));
      cpSync(join(repo, 'packages', 'extension', 'static', 'icons', '128.png'), join(out, 'icon-128.png'));
    }
  } finally {
    await browser.close();
  }
}

try {
  await capture('chrome', join(store, 'chrome'), false);
  await capture('firefox', join(store, 'firefox'), true);
} finally {
  rmSync(work, { recursive: true, force: true });
}
