import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
const [url, outDir, kind, seconds] = [process.argv[2], process.argv[3], process.argv[4], Number(process.argv[5] ?? 6)];
mkdirSync(outDir, { recursive: true });
const desktop = kind === 'desktop';
const browser = await chromium.launch({ channel: 'chrome', args: ['--hide-scrollbars'] });
const ctx = await browser.newContext({
  viewport: desktop ? { width: 1280, height: 800 } : { width: 390, height: 844 },
  deviceScaleFactor: desktop ? 1.6875 : 3, isMobile: !desktop, hasTouch: !desktop, colorScheme: process.argv[6] ?? 'dark',
});
const page = await ctx.newPage();
await page.goto(url, { waitUntil: 'load' });
const t0 = Date.now();
const title = () => page.title().catch(() => '');
for (;;) { const t = await title(); if (/easy4you/i.test(t) && !/loading/i.test(t)) break; if (Date.now() - t0 > 60000) throw new Error('no render'); await page.waitForTimeout(100); }
await page.waitForLoadState('load');
await page.waitForTimeout(400);
await page.evaluate(() => scrollTo(0, 0));
await page.waitForTimeout(4500);
await page.addStyleTag({ content: '*,*::before,*::after{animation-play-state:paused!important;transition:none!important;caret-color:transparent!important}html{scroll-behavior:auto!important}' }).catch(() => {});
await page.waitForTimeout(200);
const max = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
const frames = Math.round(seconds * 30);
const hold = 45, tail = 20;
const ease = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
const travel = Math.min(max, desktop ? 1500 : 2600);
for (let i = 0; i < frames; i++) {
  const u = Math.min(1, Math.max(0, (i - hold) / (frames - hold - tail)));
  await page.evaluate((y) => scrollTo(0, y), Math.round(ease(u) * travel));
  await page.waitForTimeout(16);
  await page.screenshot({ path: `${outDir}/${String(i).padStart(4, '0')}.png` });
}
console.log(kind, 'frames', frames, 'scrollable', max, 'title', await title());
await browser.close();
