// Exercises the multi-page, media and import workflows in the offline builder.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { SEEDS } from '@dash-sites/core/chain';
import { chooseLook, closeEditor, pagesMenu, previewTemplate, useTemplate } from './page-editor-steps.mjs';

const journal = 'Slow Notes';
const latest = 'A new post';
const readModel = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('dash-sites.page')));
const fileText = (files, path) => Buffer.from(files.find((file) => file.path === path).bytes).toString();
const screenshot = (page, shots, name) => shots && page.screenshot({ path: join(shots, `${name}.png`) });

async function fits(page, selector, width) {
  return page.locator(selector).evaluate((element, width) => {
    const rect = element.getBoundingClientRect();
    return document.documentElement.scrollWidth <= width && rect.left >= 0 && rect.right <= width + 1 && element.scrollWidth <= element.clientWidth + 1;
  }, width);
}

export async function testGallery({ open, check, shots, renderSite }) {
  for (const phone of [false, true]) {
    for (const dark of [false, true]) {
      const page = await open({ phone, dark });
      const width = phone ? 390 : 1280;
      const mode = `${phone ? 'phone' : 'desktop'}-${dark ? 'dark' : 'light'}`;
      const count = await page.locator('#templates .tpl').count();
      check(count >= 12 && await page.locator('main.bench.blank').isVisible() && await page.locator('.preview').isHidden(), `the empty builder shows ${count} templates and hides the preview (${mode})`);
      check(await fits(page, 'main.bench', width), `the gallery fits ${width}px (${mode})`);
      if (shots) {
        await page.locator('#step-content').evaluate((element) => element.scrollIntoView({ block: 'start' }));
        // Chromium throttles offscreen frames. Let newly visible thumbnails paint after scrolling.
        await page.waitForTimeout(300);
        await screenshot(page, shots, `gallery-${mode}`);
      }
      if (phone) await page.selectOption('#category', 'Publishing');
      else await page.getByRole('button', { name: 'Publishing', exact: true }).click();
      await page.fill('#search', 'BLOG');
      check(await page.isVisible('[data-template=blog]') && await page.isHidden('[data-template=profile]'), `search combines with category and finds features (${mode})`);
      await page.fill('#search', 'not a template');
      await page.click('#reset-search');
      check(await page.locator('.tpl:visible').count() === count, `reset restores the full gallery (${mode})`);
      await page.click('#open-existing');
      await page.fill('#reopen-name', '!!');
      await page.click('#reopen-form button');
      check((await page.textContent('#reopen-status')).includes('Enter a name'), `open existing validates the name (${mode})`);
      await page.keyboard.press('Escape');
      const preview = await previewTemplate(page, 'Journal');
      check((await preview.locator('h1').innerText()) === journal && await fits(page, 'dialog.tpl-view', width), `the Journal dialog shows its live preview and fits ${width}px (${mode})`);
      if (!dark) await screenshot(page, shots, `template-dialog-${mode}`);
      await useTemplate(page);
      await page.locator('.dsp h1', { hasText: journal }).waitFor();
      check(await fits(page, '.ed', width) && await fits(page, '.ed-bar', width), `Use this template opens Journal in an editor that fits ${width}px (${mode})`);
      check(await page.locator('.dsp header.top').evaluate((header) => getComputedStyle(header).backgroundColor === 'rgba(0, 0, 0, 0)'), `builder header styling stays off the user's page (${mode})`);
      await screenshot(page, shots, `editor-journal-${mode}`);
      const menu = await pagesMenu(page);
      const dimensions = await menu.evaluate((element) => [element.clientWidth, element.scrollWidth]);
      check(dimensions[1] <= dimensions[0] + 1, `Pages and posts fits its panel (${dimensions[1]}px content, ${dimensions[0]}px available, ${mode})`);
      if (!phone && !dark) await testPages(page, { menu, check, renderSite, shots });
      else {
        await page.keyboard.press('Escape');
        if (phone) check(await page.getByRole('button', { name: 'Preview', exact: true }).isVisible(), `the phone Preview button has an accessible name (${mode})`);
        await closeEditor(page);
      }
      await page.click('#review');
      check(await page.isVisible('#wallet-button') && await page.isHidden('#signin') && await page.isHidden('#step-name') && await page.isHidden('#step-publish') && await fits(page, '#publishing', width), `review opens wallet sign-in without showing later steps (${mode})`);
      await page.keyboard.press('Escape');
      const draft = await page.textContent('#page-summary');
      await page.click('#compare');
      await page.click('.tpl-view-list [data-id=profile]');
      page.once('dialog', (dialog) => dialog.dismiss());
      await page.getByRole('button', { name: 'Use this template' }).click();
      check(await page.textContent('#page-summary') === draft && await page.isVisible('#edit-page'), `declining a template replacement keeps the draft (${mode})`);
      if (!phone) {
        await page.click('#phone');
        check(await page.locator('#frame').evaluate((frame) => frame.clientWidth === 390), 'phone view constrains the draft to 390px');
      }
      page.once('dialog', (dialog) => dialog.accept());
      await page.click('#clear-page');
      check(await page.isVisible('#templates') && await page.isHidden('#site-card') && await page.isHidden('.preview'), `Start over restores the gallery (${mode})`);
      await page.context().close();
    }
  }
}

async function testPages(page, { menu, check, renderSite, shots }) {
  await screenshot(page, shots, 'editor-pages');
  await menu.getByRole('button', { name: 'Add a page' }).click();
  await page.getByRole('textbox', { name: 'Address, such as /about', exact: true }).fill('/about-the-journal');
  await (await pagesMenu(page)).getByRole('button', { name: 'Write a post' }).click();
  await page.locator('.dsp h1', { hasText: latest }).waitFor();
  await (await pagesMenu(page)).locator('.ed-row-main', { hasText: '/about-the-journal' }).click();
  await page.locator('.dsp h2', { hasText: 'New page' }).waitFor();
  await (await pagesMenu(page)).locator('.ed-row-main', { hasText: latest }).click();
  check((await page.locator('.dsp h1').innerText()) === latest, 'the Pages popover adds a page and post and switches back to each');
  await (await pagesMenu(page)).locator('.ed-row-main', { hasText: '/blog' }).click();
  await page.locator('.dsp .posts').click();
  await page.getByRole('combobox', { name: 'Posts at a time', exact: true }).selectOption('3');
  await (await pagesMenu(page)).locator('.ed-row-main', { hasText: 'Home' }).click();

  await page.locator('.ed-seg').getByRole('button', { name: 'Phone' }).click();
  check((await page.locator('.dsp').boundingBox()).width === 390, 'the Phone screen-size picker makes the canvas 390px wide');
  await page.locator('.ed-seg').getByRole('button', { name: 'Computer' }).click();
  const background = () => page.locator('.dsp').evaluate((el) => getComputedStyle(el).backgroundColor);
  const paper = await background();
  await chooseLook(page, 'Night');
  await page.getByRole('button', { name: 'Design and site settings' }).click();
  await screenshot(page, shots, 'editor-design');
  const name = page.locator('.ed-panel').getByRole('textbox', { name: 'Site name, shown in the menu and the browser tab' });
  await name.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Journal Test');
  const brand = await page.locator('.dsp-chrome .brand').innerText();
  check(brand === 'Journal Test' && await name.isVisible(), `typing a site name keeps Design open and saves every character (saved "${brand}")`);
  if (await name.isHidden()) await page.getByRole('button', { name: 'Design and site settings' }).click();
  const accent = '#ca3692';
  await page.getByLabel('Accent colour').fill(accent);
  await page.keyboard.press('Escape');
  check(await background() !== paper && await page.locator('.dsp').evaluate((el) => getComputedStyle(el).getPropertyValue('--accent').trim()) === accent, 'the new look and accent colour change the canvas');
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await page.frameLocator('.ed-preview iframe').getByRole('heading', { name: journal, exact: true }).waitFor();
  await screenshot(page, shots, 'editor-preview');
  await page.getByRole('button', { name: 'Back to editing' }).click();
  await closeEditor(page);
  const files = renderSite(await readModel(page), 'journal.dash', []);
  const css = files.filter((file) => /^\/style-[0-9a-f]+\.css$/.test(file.path));
  const paths = ['/index.html', '/about-the-journal/index.html', '/blog/a-new-post/index.html', '/blog/page/2/index.html'];
  check(css.length === 1 && paths.every((path) => files.some((file) => file.path === path) && fileText(files, path).includes(`href="${css[0].path}"`)), 'home, the added page, post and second archive page use one published stylesheet');
  check(css.length === 1 && fileText(files, css[0].path).includes('--bg:#0d1420') && fileText(files, css[0].path).includes(`--accent:${accent}`), 'the shared stylesheet contains the Night palette and chosen accent');
  const firstArchive = fileText(files, '/blog/index.html');
  const secondArchive = fileText(files, '/blog/page/2/index.html');
  check(firstArchive.includes('href="/blog/page/2/" rel="next"') && secondArchive.includes('href="/blog/" rel="prev"'), 'the published archive links Older and Newer to the adjacent pages');
  // The side preview is redrawn a moment after the editor closes; acting on the copy before it is lost.
  await page.waitForFunction((title) => document.querySelector('#frame')?.srcdoc.includes(`<title>${title}</title>`), 'Journal Test', { timeout: 30000 });
  const frame = page.frameLocator('#frame');
  const visible = frame.locator('section.pv:visible');
  await frame.locator('#p-blog-page-2').waitFor({ state: 'attached' });
  check(await frame.locator('script').count() === 0, 'the multi-page preview contains no script');
  await visible.getByRole('navigation', { name: 'Site' }).getByRole('link', { name: 'Blog', exact: true }).click();
  const blogOpened = await visible.getByRole('heading', { name: 'Every post' }).waitFor({ timeout: 5000 }).then(() => true, () => false);
  check(blogOpened && await visible.count() === 1, 'clicking Blog in the preview switches to its section (a fragment must resolve inside the sandboxed document)');
  if (!blogOpened) return; // The archive must be visible to exercise its Older/Newer links.
  const titles = visible.locator('.posts article h3');
  const newerTitles = await titles.allTextContents();
  await visible.getByRole('link', { name: /Older/ }).click();
  await visible.getByRole('link', { name: /Newer/ }).waitFor();
  const olderTitles = await titles.allTextContents();
  await visible.getByRole('link', { name: /Newer/ }).click();
  await visible.getByRole('link', { name: /Older/ }).waitFor();
  check(newerTitles.length === 3 && olderTitles.length === 1 && !newerTitles.includes(olderTitles[0]) && (await titles.allTextContents()).join() === newerTitles.join(), 'Older opens the second archive page and Newer returns to the original posts');
}

export async function testMedia({ open, check, renderSite, image }) {
  const cid = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';
  const direct = 'https://media.example.com/test.png';
  const ipfs = `ipfs://${cid}/pic.png`;
  const gateway = `https://ipfs.filebase.io/ipfs/${cid}/pic.png`;
  const video = 'https://media.example.com/movie.webm';
  const embed = 'https://forms.example.com/contact';
  const youtube = 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ';
  const clip = readFileSync(new URL('./fixtures/blue-frame.webm', import.meta.url));
  const receive = (route, url) => {
    if (url.href === video) return route.fulfill({ contentType: 'video/webm', body: clip });
    if ([direct, gateway].includes(url.href)) return route.fulfill({ contentType: 'image/png', body: image });
    throw new Error(`Unexpected media request: ${url}`);
  };
  const page = await open({ stubs: { 'media.example.com': receive, 'ipfs.filebase.io': receive } });
  await page.click('#blank-page');
  for (const [src, expected] of [[direct, direct], [ipfs, gateway]]) {
    await page.selectOption('.ed-add', 'image');
    await page.getByRole('button', { name: 'Use an address' }).click();
    await page.getByLabel('Address of the image').fill(src);
    await page.waitForFunction((wanted) => [...document.querySelectorAll('.dsp figure img')].some((img) => img.src === wanted && img.naturalWidth > 0), expected);
    check(true, `the canvas loads an image from its ${src.split(':')[0]} address`);
  }
  await page.selectOption('.ed-add', 'video');
  await page.getByRole('textbox', { name: 'Video address', exact: true }).fill(video);
  await page.waitForFunction(() => document.querySelector('.dsp video')?.videoWidth === 16);
  check(await page.locator(`.dsp video[controls][src="${video}"]`).isVisible(), 'the canvas shows a video player for a file address');
  await page.selectOption('.ed-add', 'video');
  await page.getByRole('textbox', { name: 'Video address', exact: true }).fill('https://youtu.be/dQw4w9WgXcQ');
  await page.selectOption('.ed-add', 'embed');
  await page.getByRole('textbox', { name: 'Address or embed code', exact: true }).fill(embed);
  check(await page.locator('.dsp .ph', { hasText: 'YouTube video' }).isVisible() && await page.locator('.dsp .ph', { hasText: 'forms.example.com' }).isVisible() && await page.locator('.dsp iframe').count() === 0, 'YouTube and embed blocks show placeholders in the editor');
  const address = 'XuUGDZHrKLo841CyamDbG5W7n59epA71h2';
  await page.selectOption('.ed-add', 'pay');
  await page.getByRole('textbox', { name: 'Your Dash address', exact: true }).fill(address);
  await closeEditor(page);
  const assets = await page.evaluate(() => JSON.parse(localStorage.getItem('dash-sites.page-images')));
  const files = renderSite(await readModel(page), 'media.dash', []);
  const html = fileText(files, '/index.html');
  const tags = await page.evaluate((source) => {
    const doc = new DOMParser().parseFromString(source, 'text/html');
    const sources = (tag) => [...doc.querySelectorAll(tag)].map((e) => e.getAttribute('src'));
    return { images: sources('img'), frames: sources('iframe'), video: sources('video'), payment: doc.querySelector('.pay .btn')?.getAttribute('href'), qr: !!doc.querySelector('.pay .qr svg path[d]') };
  }, html);
  check(tags.images.includes(direct) && tags.images.includes(gateway) && Object.keys(assets).length === 0 && files.every((file) => !file.path.startsWith('/images/')), 'published images use HTTPS sources and store no image bytes in the draft or site');
  await page.frameLocator('#frame').locator('.pay .qr svg').waitFor({ state: 'attached' });
  check(tags.video.includes(video) && tags.frames.includes(youtube) && tags.frames.includes(embed) && await page.frameLocator('#frame').locator('iframe').count() === 0, 'the file publishes as video and only published HTML contains the YouTube and embed frames');
  check(tags.payment?.split('?')[0] === `dash:${address}` && tags.qr, 'Pay with Dash publishes the recipient’s dash: link and inline QR SVG');
  await page.context().close();
}

export async function testChain({ open, check }) {
  const status = '/org.dash.platform.dapi.v0.Platform/getStatus';
  let calls = 0;
  const stubs = Object.fromEntries(SEEDS.mainnet.map((node) => [new URL(node).host, (route, url) => {
    if (url.pathname !== status || route.request().method() !== 'POST') throw new Error(`Unexpected Dash request: ${url}`);
    calls++;
    return route.fulfill({ contentType: 'application/grpc-web+proto', body: Buffer.from([0, 0, 0, 0, 6, 10, 4, 26, 2, 32, 42]) });
  }]));
  const page = await open({ stubs });
  await page.click('#blank-page');
  await page.locator('.dsp h1').waitFor();
  check(calls === 0, 'a page without live blocks contacts no Dash nodes');
  await page.selectOption('.ed-add', 'chain');
  await page.locator('.dsp dash-chain').getByText('42', { exact: true }).waitFor();
  check(calls > 0, 'a live Dash block shows the height returned by stubbed Platform nodes');
  const whole = await page.locator('.dsp dash-chain').evaluate((chain) => [...chain.querySelectorAll('dd')].every((number) => {
    number.textContent = '12,582,296';
    const range = document.createRange();
    range.selectNodeContents(number);
    return range.getClientRects().length === 1 && number.scrollWidth <= number.clientWidth;
  }));
  check(whole, 'and a height of eight digits stays on one line inside its column');
  await page.context().close();
}

export async function testImports({ open, check, shots }) {
  const contents = { 'docs/index.html': '<h1>Journal from GitHub</h1>', 'docs/readme.txt': 'Notes' };
  const tree = Object.keys(contents).map((path) => ({ type: 'blob', path }));
  const archive = zipSync({ 'release/index.html': Buffer.from('<h1>Journal from zip</h1>'), 'release/style.css': Buffer.from('h1{color:navy}') });
  const stubs = {
    'api.github.com': (route, url) => {
      if (url.pathname === '/repos/example/journal') return route.fulfill({ json: { default_branch: 'main' } });
      if (url.pathname === '/repos/example/journal/git/trees/main' && url.search === '?recursive=1') return route.fulfill({ json: { tree } });
      throw new Error(`Unexpected GitHub request: ${url}`);
    },
    'raw.githubusercontent.com': (route, url) => {
      const path = url.pathname.slice('/example/journal/main/'.length);
      if (!Object.hasOwn(contents, path)) throw new Error(`Unexpected raw file: ${url}`);
      return route.fulfill({ body: contents[path] });
    },
    'downloads.example.com': (route) => route.fulfill({ contentType: 'application/zip', body: Buffer.from(archive) }),
    'refused.example.com': (route) => route.abort('connectionrefused'),
  };
  const page = await open({ stubs, expectedError: (m) => m.location().url.startsWith('https://refused.example.com/') && m.text().includes('ERR_CONNECTION_REFUSED') });
  await page.click('#tab-upload');
  for (const [source, kind, asset] of [['https://github.com/example/journal', 'GitHub', 'readme.txt'], ['https://downloads.example.com/site.zip', 'zip', 'style.css']]) {
    await page.fill('#import-url', source);
    await page.click('#import-button');
    await page.frameLocator('#frame').getByRole('heading', { name: `Journal from ${kind}` }).waitFor();
    check((await page.textContent('#import-status')).startsWith('Fetched ') && await page.locator('#upload-files li').count() === 2 && (await page.textContent('#upload-files')).includes(asset), `Fetch fills the upload and preview from a ${kind} address`);
    if (kind === 'GitHub') {
      check((await page.textContent('#import-notes')).includes('docs folder was used'), 'the GitHub import explains which folder supplied the site');
      if (shots) {
        await page.locator('#step-content').evaluate((element) => element.scrollIntoView({ block: 'start' }));
        await screenshot(page, shots, 'upload-import');
      }
    }
  }
  await page.fill('#import-url', 'https://refused.example.com/');
  await page.click('#import-button');
  await page.locator('#import-status', { hasText: 'does not let other websites read its files' }).waitFor();
  check((await page.textContent('#import-status')).includes('Use a link to a .zip'), 'Fetch explains why a refused host cannot be copied and suggests an alternative');
  await page.context().close();
}
