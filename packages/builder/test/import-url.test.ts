import { describe, expect, it } from 'vitest';
import { gzipSync, zipSync } from 'fflate';
import { describeSource, ImportError, importSite, rebased, references, unpinned, untar, type ImportProgress } from '../src/import-url.js';

const utf8 = new TextEncoder();
const read = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

interface Answer {
  status?: number;
  type?: string;
  body?: string | Uint8Array;
  /** The address the browser ended at, after redirects. */
  url?: string;
  /** The browser refuses the request: the server does not let other pages read it. */
  refused?: boolean;
}

/** A stand-in for `fetch` that answers from a table and remembers what was asked. */
function web(table: Record<string, Answer>) {
  const asked: string[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    asked.push(url);
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const answer = table[url];
    if (answer?.refused) throw new TypeError('Failed to fetch');
    const body = answer?.body === undefined ? '' : typeof answer.body === 'string' ? utf8.encode(answer.body) : answer.body;
    const response = new Response(answer ? (body as BodyInit) : 'missing', { status: answer ? (answer.status ?? 200) : 404, headers: { 'content-type': answer?.type ?? 'application/octet-stream' } });
    Object.defineProperty(response, 'url', { value: answer?.url ?? url });
    return response;
  }) as typeof globalThis.fetch;
  return { fetch, asked };
}

const paths = (site: { files: Array<{ path: string }> }): string[] => site.files.map((file) => file.path);

/** One tar header and its data, padded to whole blocks. */
function tarEntry(name: string, data: string | Uint8Array, type = '0', prefix = ''): Uint8Array {
  const bytes = typeof data === 'string' ? utf8.encode(data) : data;
  const block = new Uint8Array(512 + Math.ceil(bytes.length / 512) * 512);
  block.set(utf8.encode(name), 0);
  block.set(utf8.encode(bytes.length.toString(8).padStart(11, '0')), 124);
  block[156] = type.charCodeAt(0);
  block.set(utf8.encode('ustar'), 257);
  block.set(utf8.encode(prefix), 345);
  block.set(bytes, 512);
  return block;
}

function tar(...entries: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(entries.reduce((sum, entry) => sum + entry.length, 0) + 1024);
  let offset = 0;
  for (const entry of entries) {
    out.set(entry, offset);
    offset += entry.length;
  }
  return out;
}

const pax = (path: string): Uint8Array => {
  const size = (record: string): number => utf8.encode(record).length;
  let record = `0 path=${path}\n`;
  while (size(record) !== Number(record.split(' ')[0])) record = `${size(record)} path=${path}\n`;
  return tarEntry('PaxHeader', record, 'x');
};

const expectFailure = async (run: Promise<unknown>, reason: ImportError['reason'], message?: RegExp): Promise<void> => {
  const error = await run.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error, `expected a failure: ${reason}`).toBeInstanceOf(ImportError);
  expect((error as ImportError).reason).toBe(reason);
  if (message) expect((error as ImportError).message).toMatch(message);
  expect((error as ImportError).message).not.toMatch(/[–—]/);
};

describe('what an address is', () => {
  it('tells a repository, an archive, IPFS and a website apart', () => {
    expect(describeSource('github.com/alice/site')).toEqual({ kind: 'github', label: 'GitHub repository alice/site' });
    expect(describeSource('https://github.com/alice/site.git')).toEqual({ kind: 'github', label: 'GitHub repository alice/site' });
    expect(describeSource('git@github.com:alice/site.git')).toEqual({ kind: 'github', label: 'GitHub repository alice/site' });
    expect(describeSource('https://github.com/alice/site/tree/gh-pages/docs')?.kind).toBe('github');
    expect(describeSource('https://example.com/site.zip')).toEqual({ kind: 'zip', label: 'the archive at example.com' });
    expect(describeSource('https://example.com/site.tar.gz?token=1')?.kind).toBe('tar');
    expect(describeSource('ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/site')).toEqual({ kind: 'ipfs', label: 'IPFS bafybeigdyrz…' });
    expect(describeSource('https://gateway.example/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG/')?.kind).toBe('ipfs');
    expect(describeSource('https://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi.ipfs.dweb.link/')?.kind).toBe('ipfs');
    expect(describeSource(' alice.github.io/blog ')).toEqual({ kind: 'website', label: 'the website at alice.github.io' });
    expect(describeSource('http://127.0.0.1:8080/')?.kind).toBe('website');
  });

  it('takes nothing that is not an https address it can read', () => {
    for (const input of ['', 'hello', 'two words.com', 'http://example.com/', 'ftp://example.com/a.zip', 'https://user:pw@example.com/', 'javascript:alert(1)', 'https://github.com/alice', 'https://github.com/alice/site/issues/1', 'ipfs://not-a-cid', 'file:///etc/passwd', 'https://github.com/a/b/tree/%ZZ']) {
      expect(describeSource(input), input).toBeUndefined();
    }
    return expectFailure(importSite('http://example.com/'), 'invalid', /https address/);
  });
});

describe('archives', () => {
  it('unpacks a .zip, leaving out what could not be a site path', async () => {
    const zip = zipSync({ 'site/index.html': utf8.encode('<h1>Zip</h1>'), 'site/css/a.css': utf8.encode('h1{}'), 'site/empty/': new Uint8Array(), '../escape.txt': utf8.encode('x') });
    const { fetch, asked } = web({ 'https://example.com/download/site.zip': { body: zip, type: 'application/zip' } });
    const progress: ImportProgress[] = [];
    const site = await importSite('example.com/download/site.zip', { fetch, onProgress: (step) => progress.push(step) });
    expect(site.kind).toBe('zip');
    expect(site.source).toBe('the archive at example.com/download/site.zip');
    expect(paths(site).sort()).toEqual(['site/css/a.css', 'site/index.html']);
    expect(read(site.files.find((file) => file.path === 'site/index.html')!.bytes)).toBe('<h1>Zip</h1>');
    expect(asked).toEqual(['https://example.com/download/site.zip']);
    expect(progress).toContainEqual({ phase: 'unpacking', done: 0 });
  });

  it('unpacks a tar, plain or gzipped, with long names', async () => {
    const long = `${'deep/'.repeat(30)}file.txt`;
    const archive = tar(tarEntry('site/', '', '5'), tarEntry('site/index.html', '<h1>Tar</h1>'), tarEntry('a.css', 'p{}', '0', 'site/css'), tarEntry('././@LongLink', `${long}\0`, 'L'), tarEntry('truncated-name', 'long', '0'), pax('site/päx.txt'), tarEntry('short', 'pax'), tarEntry('link', '', '2'));
    expect(untar(archive, { maxFiles: 10, maxBytes: 1000 }).map((file) => [file.path, read(file.bytes)])).toEqual([
      ['site/index.html', '<h1>Tar</h1>'],
      ['site/css/a.css', 'p{}'],
      [long, 'long'],
      ['site/päx.txt', 'pax'],
    ]);
    const { fetch } = web({ 'https://example.com/a.tar': { body: archive }, 'https://example.com/a.tgz': { body: gzipSync(archive) } });
    expect(paths(await importSite('https://example.com/a.tar', { fetch }))).toHaveLength(4);
    const zipped = await importSite('https://example.com/a.tgz', { fetch });
    expect(zipped.kind).toBe('tar');
    expect(read(zipped.files[0]!.bytes)).toBe('<h1>Tar</h1>');
  });

  it('refuses an archive that is damaged, empty, missing or unpacks to too much', async () => {
    const big = zipSync({ 'a.txt': new Uint8Array(5000), 'b.txt': new Uint8Array(5000) });
    const { fetch } = web({
      'https://example.com/bad.zip': { body: 'not a zip' },
      'https://example.com/cut.tar': { body: tarEntry('a.txt', 'x'.repeat(2000)).subarray(0, 1024) },
      'https://example.com/empty.zip': { body: zipSync({}) },
      'https://example.com/big.zip': { body: big },
      'https://example.com/big.tar': { body: tar(tarEntry('a', 'x'.repeat(600)), tarEntry('b', 'x'.repeat(600))) },
      'https://example.com/error.zip': { status: 500 },
      'https://closed.example/site.zip': { refused: true },
    });
    await expectFailure(importSite('https://example.com/bad.zip', { fetch }), 'failed', /damaged/);
    await expectFailure(importSite('https://example.com/cut.tar', { fetch }), 'failed', /damaged/);
    await expectFailure(importSite('https://example.com/empty.zip', { fetch }), 'empty');
    await expectFailure(importSite('https://example.com/gone.zip', { fetch }), 'not-found');
    await expectFailure(importSite('https://example.com/error.zip', { fetch }), 'failed', /500/);
    await expectFailure(importSite('https://example.com/big.zip', { fetch, maxBytes: 8000 }), 'too-large');
    await expectFailure(importSite('https://example.com/big.zip', { fetch, maxFiles: 1 }), 'too-large');
    await expectFailure(importSite('https://example.com/big.tar', { fetch, maxBytes: 1000 }), 'too-large');
    await expectFailure(importSite('https://closed.example/site.zip', { fetch }), 'blocked', /closed\.example does not let other websites read its files/);
  });

  it('gives up on an archive that unpacks to far more than a site may hold, before unpacking all of it', async () => {
    const bomb = gzipSync(new Uint8Array(64 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(200_000);
    const { fetch } = web({ 'https://example.com/bomb.tar.gz': { body: bomb }, 'https://example.com/cut.tar.gz': { body: gzipSync(tar(tarEntry('index.html', 'hello'))).subarray(0, 40) } });
    await expectFailure(importSite('https://example.com/bomb.tar.gz', { fetch, maxBytes: 100_000 }), 'too-large');
    await expectFailure(importSite('https://example.com/cut.tar.gz', { fetch }), 'failed', /damaged/);
  });

  it('stops reading an answer once it is larger than a site may be', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(new Uint8Array(1000));
      },
    });
    const fetch = (async () => new Response(endless, { headers: { 'content-type': 'application/zip' } })) as typeof globalThis.fetch;
    await expectFailure(importSite('https://example.com/endless.zip', { fetch, maxBytes: 10_000 }), 'too-large');
    expect(sent).toBeLessThan(20);
  });
});

describe('a GitHub repository', () => {
  const api = 'https://api.github.com/repos/alice/site';
  const json = (value: unknown): Answer => ({ body: JSON.stringify(value), type: 'application/json' });
  const tree = (...entries: Array<[string, string?]>) => json({ tree: entries.map(([path, type]) => ({ path, type: type ?? 'blob' })) });
  const raw = (ref: string, path: string): string => `https://raw.githubusercontent.com/alice/site/${ref}/${path}`;

  it('fetches the default branch, file by file', async () => {
    const { fetch, asked } = web({
      [api]: json({ default_branch: 'main' }),
      [`${api}/git/trees/main?recursive=1`]: tree(['index.html'], ['css', 'tree'], ['css/a b.css'], ['README.md']),
      [raw('main', 'index.html')]: { body: '<h1>Hi</h1>' },
      [raw('main', 'css/a%20b.css')]: { body: 'p{}' },
      [raw('main', 'README.md')]: { body: '# Site' },
    });
    const progress: ImportProgress[] = [];
    const site = await importSite('https://github.com/alice/site', { fetch, onProgress: (step) => progress.push(step) });
    expect(site).toMatchObject({ kind: 'github', source: 'GitHub repository alice/site, branch main', notes: [] });
    expect(paths(site)).toEqual(['README.md', 'css/a b.css', 'index.html']);
    expect(asked.slice(0, 2)).toEqual([api, `${api}/git/trees/main?recursive=1`]);
    expect(progress[0]).toEqual({ phase: 'listing', done: 0 });
    expect(progress.at(-1)).toEqual({ phase: 'fetching', done: 3, total: 3 });
  });

  it('reads a branch whose name has a slash, and a folder under it', async () => {
    const { fetch } = web({
      [`${api}/branches?per_page=100`]: json([{ name: 'main' }, { name: 'release' }, { name: 'release/2.0' }]),
      [`${api}/git/trees/release%2F2.0?recursive=1`]: tree(['web/index.html'], ['web/app.js'], ['src/main.rs']),
      [raw('release/2.0', 'web/index.html')]: { body: 'home' },
      [raw('release/2.0', 'web/app.js')]: { body: 'js' },
    });
    const site = await importSite('https://github.com/alice/site/tree/release/2.0/web', { fetch });
    expect(site.source).toBe('GitHub repository alice/site, branch release/2.0, folder web');
    expect(paths(site)).toEqual(['app.js', 'index.html']);
  });

  it('uses the one output folder that holds the index.html, and says so', async () => {
    const { fetch } = web({
      [api]: json({ default_branch: 'main' }),
      [`${api}/git/trees/main?recursive=1`]: tree(['package.json'], ['dist/index.html'], ['dist/a.js'], ['vendor', 'commit'], ['dist/big.bin'], ['dist/gone.png']),
      [raw('main', 'dist/index.html')]: { body: 'built' },
      [raw('main', 'dist/a.js')]: { status: 500 },
      'https://cdn.jsdelivr.net/gh/alice/site@main/dist/a.js': { body: 'from the mirror' },
      [raw('main', 'dist/big.bin')]: { body: 'version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 12345\n' },
    });
    const site = await importSite('github.com/alice/site', { fetch });
    expect(paths(site)).toEqual(['a.js', 'index.html']);
    expect(read(site.files[0]!.bytes)).toBe('from the mirror');
    expect(site.source).toBe('GitHub repository alice/site, branch main, folder dist');
    expect([...site.notes].sort()).toEqual(['The dist folder was used, because that is where the index.html is.', 'dist/big.bin is kept in Git LFS, which this cannot read, and was left out.', 'dist/gone.png could not be fetched and was left out.']);
  });

  it('leaves the folder alone when two of them could be the site', async () => {
    const { fetch } = web({
      [api]: json({ default_branch: 'main' }),
      [`${api}/git/trees/main?recursive=1`]: tree(['docs/index.html'], ['dist/index.html'], ['lib', 'commit']),
      [raw('main', 'docs/index.html')]: { body: 'a' },
      [raw('main', 'dist/index.html')]: { body: 'b' },
    });
    const site = await importSite('github.com/alice/site', { fetch });
    expect(paths(site)).toEqual(['dist/index.html', 'docs/index.html']);
    expect(site.notes).toEqual(['lib is another repository (a submodule) and was left out.']);
  });

  it('says what is wrong when the repository, the branch or the folder is not there', async () => {
    const { fetch } = web({
      [api]: json({ default_branch: 'main' }),
      [`${api}/git/trees/main?recursive=1`]: tree(['index.html']),
      [`${api}/branches?per_page=100`]: json([{ name: 'main' }]),
      'https://api.github.com/repos/alice/limited': { status: 403 },
      'https://api.github.com/repos/alice/huge': json({ default_branch: 'main' }),
      'https://api.github.com/repos/alice/huge/git/trees/main?recursive=1': json({ tree: [], truncated: true }),
      'https://api.github.com/repos/alice/empty': json({ default_branch: 'main' }),
      'https://api.github.com/repos/alice/empty/git/trees/main?recursive=1': tree(),
    });
    await expectFailure(importSite('github.com/alice/nothing', { fetch }), 'not-found', /no public GitHub repository alice\/nothing/);
    await expectFailure(importSite('github.com/alice/site/tree/nope', { fetch }), 'not-found', /no branch or tag named nope/);
    await expectFailure(importSite('github.com/alice/site/tree/main/missing', { fetch }), 'not-found', /no folder missing on main/);
    await expectFailure(importSite('github.com/alice/limited', { fetch }), 'failed', /Try again in an hour/);
    await expectFailure(importSite('github.com/alice/huge', { fetch }), 'too-large', /too many files/);
    await expectFailure(importSite('github.com/alice/empty', { fetch }), 'empty');
    await expectFailure(importSite('github.com/alice/site', { fetch }), 'empty', /None of the files/);
  });
});

describe('an IPFS address', () => {
  const cid = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';
  const folder = tar(tarEntry(`${cid}/`, '', '5'), tarEntry(`${cid}/index.html`, 'ipfs home'), tarEntry(`${cid}/img/a.png`, 'png'));

  it('asks gateways in turn for the folder as one archive', async () => {
    const { fetch, asked } = web({
      [`https://ipfs.filebase.io/ipfs/${cid}?format=tar`]: { status: 429, body: 'slow down' },
      [`https://gateway.pinata.cloud/ipfs/${cid}?format=tar`]: { body: folder, type: 'application/x-tar' },
    });
    const site = await importSite(`ipfs://${cid}`, { fetch });
    expect(site).toMatchObject({ kind: 'ipfs', source: `IPFS ${cid}` });
    expect(paths(site)).toEqual(['index.html', 'img/a.png']);
    expect(asked).toEqual([`https://ipfs.filebase.io/ipfs/${cid}?format=tar`, `https://gateway.pinata.cloud/ipfs/${cid}?format=tar`]);
  });

  it('asks the gateway of a gateway address first, and reads a folder inside the address', async () => {
    const inner = tar(tarEntry('site/index.html', 'inner'), tarEntry('site/a.css', 'p{}'));
    const { fetch, asked } = web({ [`https://my.gateway.example/ipfs/${cid}/site?format=tar`]: { body: inner, type: 'application/x-tar' } });
    const site = await importSite(`https://my.gateway.example/ipfs/${cid}/site/`, { fetch });
    expect(paths(site)).toEqual(['index.html', 'a.css']);
    expect(asked).toEqual([`https://my.gateway.example/ipfs/${cid}/site?format=tar`]);
    const sub = web({ [`https://dweb.example/ipfs/${cid}?format=tar`]: { body: tar(tarEntry(cid, 'one file')), type: 'application/x-tar' } });
    expect(paths(await importSite(`https://${cid}.ipfs.dweb.example/`, { fetch: sub.fetch }))).toEqual(['index.html']);
  });

  it('says so when no gateway has it, or none answers', async () => {
    await expectFailure(importSite(`ipfs://${cid}`, { fetch: web({}).fetch }), 'not-found', /No IPFS gateway could find/);
    const down = Object.fromEntries(['ipfs.filebase.io', 'gateway.pinata.cloud', '4everland.io', 'ipfs.io', 'dweb.link'].map((host) => [`https://${host}/ipfs/${cid}?format=tar`, { refused: true }]));
    await expectFailure(importSite(`ipfs://${cid}`, { fetch: web(down).fetch }), 'failed', /Try again in a moment/);
    const page = Object.fromEntries(Object.keys(down).map((url) => [url, { body: '<html>a gateway page</html>', type: 'text/html' }]));
    await expectFailure(importSite(`ipfs://${cid}`, { fetch: web(page).fetch }), 'failed');
  });
});

describe('a live website', () => {
  const html = (body: string): Answer => ({ body, type: 'text/html; charset=utf-8' });
  const css = (body: string): Answer => ({ body, type: 'text/css' });

  it('follows what its pages and stylesheets refer to, and stores each where it will be served from', async () => {
    const { fetch, asked } = web({
      'https://alice.example/blog/': html(
        `<link rel="stylesheet" href="css/site.css?v=3"><a href="/blog/about">About</a><a href="posts/">Posts</a><a href="https://other.example/x">Away</a>
         <a href="/outside">Up</a><a href="mailto:a@b.c">Mail</a><a href="#top">Top</a><img src=logo.png srcset="img/a.png 1x, img/b.png 2x"><video poster="img/poster.jpg"></video>
         <a href="missing.html">Gone</a><div style="background:url('img/bg.jpg')"></div><a href="feed.xml#latest">Feed</a>`,
      ),
      'https://alice.example/blog/sitemap.xml': { body: '<urlset><url><loc>https://alice.example/blog/hidden.html</loc></url><url><loc>https://alice.example/elsewhere.html</loc></url></urlset>', type: 'application/xml' },
      'https://alice.example/blog/css/site.css?v=3': css('@import "more.css";body{background:url(../img/tile.png)}@font-face{src:url("/fonts/a.woff2")}'),
      'https://alice.example/blog/css/more.css': css('p{}'),
      'https://alice.example/blog/about': html('<a href="/blog/">Home</a><a href="/blog/css/site.css?v=4">again</a>'),
      'https://alice.example/blog/posts/': html('<a href="one.html">One</a>'),
      'https://alice.example/blog/posts/one.html': html('one'),
      'https://alice.example/blog/hidden.html': html('hidden'),
      'https://alice.example/blog/logo.png': { body: 'png', type: 'image/png' },
      'https://alice.example/blog/img/a.png': { body: 'a', type: 'image/png' },
      'https://alice.example/blog/img/b.png': { body: 'b', type: 'image/png' },
      'https://alice.example/blog/img/bg.jpg': { body: 'bg', type: 'image/jpeg' },
      'https://alice.example/blog/img/poster.jpg': { body: 'poster', type: 'image/jpeg' },
      'https://alice.example/blog/img/tile.png': { body: 'tile', type: 'image/png' },
      'https://alice.example/blog/feed.xml': { body: '<rss/>', type: 'application/rss+xml' },
      'https://alice.example/blog/css/site.css?v=4': css('newer'),
    });
    const site = await importSite('https://alice.example/blog/', { fetch });
    expect(site).toMatchObject({ kind: 'website', source: 'the website at alice.example/blog/' });
    expect(paths(site)).toEqual(['about.html', 'css/more.css', 'css/site.css', 'feed.xml', 'hidden.html', 'img/a.png', 'img/b.png', 'img/bg.jpg', 'img/poster.jpg', 'img/tile.png', 'index.html', 'logo.png', 'posts/index.html', 'posts/one.html', 'sitemap.xml']);
    expect(read(site.files.find((file) => file.path === 'css/site.css')!.bytes)).toBe('@import "more.css";body{background:url(../img/tile.png)}@font-face{src:url("/fonts/a.woff2")}');
    expect(read(site.files.find((file) => file.path === 'about.html')!.bytes)).toBe('<a href="/">Home</a><a href="/css/site.css?v=4">again</a>');
    expect(read(site.files.find((file) => file.path === 'index.html')!.bytes)).toContain('<a href="/about">About</a><a href="posts/">Posts</a><a href="https://other.example/x">Away</a>');
    expect(site.notes).toEqual(['/blog/missing.html is linked to but does not exist.', 'css/site.css is linked to with different endings after "?"; the first copy was kept.']);
    expect(asked.some((url) => /other\.example|\/outside|\/fonts\/|elsewhere|mailto/.test(url))).toBe(false);
    expect(new Set(asked).size).toBe(asked.length);
  });

  it('writes what names the folder a site was taken from for the root it is published at', () => {
    const page = `<base href="/blog/"><link href='/blog/site.css?v=1&amp;x=2'><a href=/blog>Home</a><a href="/blogroll">Roll</a><a href="//alice.example/blog/about#team">About</a>
<img src="https://ALICE.example/blog/a.png" srcset="/blog/a.png 1x, https://alice.example/blog/b.png 2x, /other/c.png 3x"><a href="https://alice.example.evil.example/blog/x">Not us</a>
<meta http-equiv="refresh" content="0; url=/blog/new/"><div style="background:url('/blog/bg.jpg')"></div><a href="/blog?page=2">Next</a><a href="notes/">Notes</a>`;
    expect(rebased(page, 'html', 'https://alice.example', '/blog/')).toBe(`<base href="/"><link href='/site.css?v=1&amp;x=2'><a href=/>Home</a><a href="/blogroll">Roll</a><a href="/about#team">About</a>
<img src="/a.png" srcset="/a.png 1x, /b.png 2x, /other/c.png 3x"><a href="https://alice.example.evil.example/blog/x">Not us</a>
<meta http-equiv="refresh" content="0; url=/new/"><div style="background:url('/bg.jpg')"></div><a href="/?page=2">Next</a><a href="notes/">Notes</a>`);
    expect(rebased('@import "/blog/a.css";p{background:url(/blog/i/t.png)}q{background:url("/fonts/a.woff2")}', 'css', 'https://alice.example', '/blog/')).toBe('@import "/a.css";p{background:url(/i/t.png)}q{background:url("/fonts/a.woff2")}');
  });

  it('writes a base address for the root once, also when it names the folder twice', () => {
    expect(rebased('<base href="/blog/blog/"><link href="x.css">', 'html', 'https://alice.example', '/blog/')).toBe('<base href="/blog/"><link href="x.css">');
  });

  it('drops the digest of a stylesheet or script the site itself holds, and keeps one at another host', async () => {
    const ours = (reference: string): boolean => reference.startsWith('/blog/') || !/^(https?:)?\/\//.test(reference);
    expect(unpinned('<link rel="stylesheet" href="s.css" integrity="sha384-abc" crossorigin><script src=\'https://cdn.example/a.js\' integrity=\'sha384-def\'></script><script integrity=sha384-ghi src=/blog/a.js></script><a href="s.css">integrity="x"</a>', ours)).toBe(
      '<link rel="stylesheet" href="s.css" crossorigin><script src=\'https://cdn.example/a.js\' integrity=\'sha384-def\'></script><script src=/blog/a.js></script><a href="s.css">integrity="x"</a>',
    );
    const { fetch } = web({
      'https://alice.example/blog/': html('<link rel="stylesheet" href="/blog/s.css" integrity="sha384-abc"><script src="https://cdn.example/a.js" integrity="sha384-def"></script>'),
      'https://alice.example/blog/s.css': css('p{background:url(/blog/bg.png)}'),
      'https://alice.example/blog/bg.png': { body: 'png', type: 'image/png' },
    });
    const site = await importSite('https://alice.example/blog/', { fetch });
    expect(read(site.files.find((file) => file.path === 'index.html')!.bytes)).toBe('<link rel="stylesheet" href="/s.css"><script src="https://cdn.example/a.js" integrity="sha384-def"></script>');
    expect(read(site.files.find((file) => file.path === 's.css')!.bytes)).toBe('p{background:url(/bg.png)}');
  });

  it('stores pages, stylesheets and scripts as UTF-8, which is how a Dash Site serves them', async () => {
    const latin = (text: string): Uint8Array => Uint8Array.from(text, (character) => character.charCodeAt(0));
    const wide = (text: string): Uint8Array => new Uint8Array([0xff, 0xfe, ...[...text].flatMap((character) => [character.charCodeAt(0) & 0xff, character.charCodeAt(0) >> 8])]);
    const { fetch } = web({
      'https://alice.example/blog/': { body: latin('<a href="/blog/x.html">caf\u00e9</a><a href="/blog/wide.html">w</a><link rel="stylesheet" href="s.css"><script src="a.js"></script><img src="i.png">'), type: 'text/html; charset=ISO-8859-1' },
      'https://alice.example/blog/x.html': { body: latin('<meta charset="windows-1252"><p>\u00e0 la carte \u0080</p>'), type: 'text/html' },
      'https://alice.example/blog/wide.html': { body: wide('<a href="/blog/found.html">na\u00efve</a>'), type: 'text/html' },
      'https://alice.example/blog/found.html': { body: new Uint8Array([0xef, 0xbb, 0xbf, ...utf8.encode('caf\u00e9 found')]), type: 'text/html; charset=iso-8859-1' },
      'https://alice.example/blog/s.css': { body: latin('@charset "iso-8859-1";p::after{content:"\u00e9"}'), type: 'text/css' },
      'https://alice.example/blog/a.js': { body: latin('x="\u00e9"'), type: 'text/javascript; charset=latin1' },
      'https://alice.example/blog/i.png': { body: new Uint8Array([0xff, 0xfe, 0xe9, 0x00]), type: 'image/png' },
    });
    const site = await importSite('https://alice.example/blog/', { fetch });
    const stored = (path: string): Uint8Array => site.files.find((file) => file.path === path)!.bytes;
    expect(read(stored('index.html'))).toContain('<a href="/x.html">caf\u00e9</a><a href="/wide.html">w</a>');
    expect(read(stored('x.html'))).toBe('<meta charset="windows-1252"><p>\u00e0 la carte \u20ac</p>');
    expect(read(stored('wide.html'))).toBe('<a href="/found.html">na\u00efve</a>');
    expect(read(stored('found.html'))).toBe('caf\u00e9 found');
    expect(read(stored('s.css'))).toBe('@charset "iso-8859-1";p::after{content:"\u00e9"}');
    expect(read(stored('a.js'))).toBe('x="\u00e9"');
    expect([...stored('i.png')]).toEqual([0xff, 0xfe, 0xe9, 0x00]);
  });

  it('rewrites a page that says it is UTF-8 and is not, leaving every other byte as it was', async () => {
    const page = (link: string): Uint8Array => new Uint8Array([...utf8.encode(`<a href="${link}">caf`), 0xe9, 0xa0, 0x85, ...utf8.encode('</a><p>caf\u00e9 \u00e0 la carte</p>')]);
    const { fetch } = web({ 'https://alice.example/blog/': { body: page('/blog/x.html'), type: 'text/html; charset=utf-8' }, 'https://alice.example/blog/x.html': html('x') });
    const site = await importSite('https://alice.example/blog/', { fetch });
    expect([...site.files.find((file) => file.path === 'index.html')!.bytes]).toEqual([...page('/x.html')]);
  });

  it('leaves a site taken from the root of its host as it was written', async () => {
    const home = '<a href="/about">About</a><a href="https://alice.example/about">Again</a>';
    const { fetch } = web({ 'https://alice.example/': html(home), 'https://alice.example/about': html('about') });
    const site = await importSite('https://alice.example/', { fetch });
    expect(read(site.files.find((file) => file.path === 'index.html')!.bytes)).toBe(home);
  });

  it('starts from a page that is not the folder itself, and honours a base address', async () => {
    const { fetch } = web({
      'https://alice.example/site/start.html': html('<base href="/site/pages/"><a href="two.html">Two</a><script type="module" src="/site/app.js"></script>'),
      'https://alice.example/site/pages/two.html': html('<div id="root"></div>'),
      'https://alice.example/site/app.js': { body: 'js', type: 'text/javascript' },
    });
    const site = await importSite('https://alice.example/site/start.html', { fetch });
    expect(paths(site)).toEqual(['app.js', 'pages/two.html', 'start.html']);
    expect(site.notes).toEqual(['This site loads files with scripts as it runs. Files that only its scripts ask for may be missing: check the preview.']);
    const bare = web({ 'https://alice.example/docs': html('<a href="/docs/a">A</a>'), 'https://alice.example/docs/a': html('a') });
    expect(paths(await importSite('alice.example/docs', { fetch: bare.fetch }))).toEqual(['a.html', 'index.html']);
  });

  it('stops at the limits, and when it is told to stop', async () => {
    const many = Object.fromEntries([['https://alice.example/', html(Array.from({ length: 30 }, (_, n) => `<a href="p${n}.html">${n}</a>`).join(''))], ...Array.from({ length: 30 }, (_, n) => [`https://alice.example/p${n}.html`, html('x'.repeat(100))])]) as Record<string, Answer>;
    await expectFailure(importSite('https://alice.example/', { fetch: web(many).fetch, maxFiles: 10 }), 'too-large', /10 files at most/);
    await expectFailure(importSite('https://alice.example/', { fetch: web(many).fetch, maxBytes: 2500 }), 'too-large');
    const pair = { 'https://alice.example/': html('<img src="a.bin"><img src="b.bin">'), 'https://alice.example/a.bin': { body: 'a'.repeat(600) }, 'https://alice.example/b.bin': { body: 'b'.repeat(600) } };
    await expectFailure(importSite('https://alice.example/', { fetch: web(pair).fetch, maxBytes: 1000, concurrency: 2 }), 'too-large');
    const abort = new AbortController();
    const slow = web(many);
    const stopping = importSite('https://alice.example/', { fetch: slow.fetch, signal: abort.signal, concurrency: 1, onProgress: (step) => step.done === 3 && abort.abort() });
    await expectFailure(stopping, 'failed', /Stopped/);
    expect(slow.asked.length).toBeLessThan(10);
    abort.abort();
    await expectFailure(importSite('https://alice.example/', { fetch: slow.fetch, signal: abort.signal }), 'failed', /Stopped/);
  });

  it('fetches nothing more, and reports nothing more, once it has failed', async () => {
    const pages = Object.fromEntries([['https://alice.example/', html(Array.from({ length: 40 }, (_, n) => `<a href="p${n}.html">${n}</a>`).join(''))], ...Array.from({ length: 40 }, (_, n) => [`https://alice.example/p${n}.html`, html('x'.repeat(400))])]) as Record<string, Answer>;
    const site = web(pages);
    let failed = false;
    let late = 0;
    const run = importSite('https://alice.example/', { fetch: site.fetch, maxBytes: 3000, concurrency: 4, onProgress: () => failed && late++ });
    await expectFailure(run.finally(() => (failed = true)), 'too-large');
    const asked = site.asked.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(site.asked.length).toBe(asked);
    expect(asked).toBeLessThan(20);
    expect(late).toBe(0);
  });

  it('scans a page of unclosed tags in time that grows with its length', () => {
    const cost = (tag: string, tags: number): number => {
      const text = tag.repeat(tags);
      const started = process.cpuUsage();
      expect(references(text, 'html')).toEqual([]);
      return process.cpuUsage(started).user;
    };
    const least = (tag: string, tags: number): number => Math.min(...[1, 2, 3].map(() => cost(tag, tags)));
    // Four times the text takes about four times as long; a scan that starts over at every tag, sixteen.
    for (const tag of ['<base ', '<meta ']) expect(least(tag, 16_000) / least(tag, 4_000), tag).toBeLessThan(10);
    expect(references(`<meta ${'data-x="y" '.repeat(50)}http-equiv="refresh" content="0; url=/next/">`, 'html')).toEqual(['/next/']);
  });

  it('explains a site that does not let itself be read, or is not there, or lives elsewhere', async () => {
    await expectFailure(importSite('https://closed.example/', { fetch: web({ 'https://closed.example/': { refused: true } }).fetch }), 'blocked', /Use a link to a \.zip of the site, a GitHub repository, a GitHub Pages address or an IPFS address instead/);
    await expectFailure(importSite('https://alice.example/nope/', { fetch: web({}).fetch }), 'not-found', /no page at alice\.example\/nope\//);
    await expectFailure(importSite('https://alice.example/', { fetch: web({ 'https://alice.example/': { status: 503 } }).fetch }), 'failed', /503/);
    await expectFailure(importSite('https://old.example/', { fetch: web({ 'https://old.example/': { ...html('moved'), url: 'https://new.example/' } }).fetch }), 'failed', /sends visitors on to new\.example/);
    const partly = web({ 'https://alice.example/': html('<img src="a.png"><img src="b.png"><a href="/moved">Moved</a><a href="/broken">Broken</a>'), 'https://alice.example/a.png': { refused: true }, 'https://alice.example/b.png': { refused: true }, 'https://alice.example/moved': { ...html('x'), url: 'https://cdn.example/moved' }, 'https://alice.example/broken': { status: 500 } });
    const site = await importSite('https://alice.example/', { fetch: partly.fetch });
    expect(paths(site)).toEqual(['index.html']);
    expect(site.notes).toEqual(['/moved leads to another website and was left out.', '/broken could not be fetched (error 500) and was left out.', '2 linked files could not be read from this page and were left out.']);
  });

  it('unpacks an archive served from an address that does not look like one', async () => {
    const { fetch } = web({ 'https://example.com/download?id=7': { body: zipSync({ 'index.html': utf8.encode('zipped') }), type: 'application/octet-stream' } });
    const site = await importSite('https://example.com/download?id=7', { fetch });
    expect(site).toMatchObject({ kind: 'zip', source: 'the archive at example.com/download' });
    expect(paths(site)).toEqual(['index.html']);
  });

  it('stores a file whose address is not properly written under that address as it is', async () => {
    const { fetch } = web({ 'https://alice.example/': html('<img src="50%25.png"><img src="bad%ZZ.png">'), 'https://alice.example/50%25.png': { body: 'a', type: 'image/png' }, 'https://alice.example/bad%ZZ.png': { body: 'b', type: 'image/png' } });
    expect(paths(await importSite('https://alice.example/', { fetch }))).toEqual(['50%.png', 'bad%ZZ.png', 'index.html']);
  });

  it('keeps the first twenty notes and counts the rest', async () => {
    const { fetch } = web({ 'https://alice.example/': html(Array.from({ length: 25 }, (_, n) => `<a href="gone${n}.html">${n}</a>`).join('')) });
    const site = await importSite('https://alice.example/', { fetch });
    expect(site.notes).toHaveLength(21);
    expect(site.notes.at(-1)).toBe('And 5 more.');
  });

  it('finds addresses in markup and styles', () => {
    expect(references(`<a href='a.html'>x</a><img src=b.png><source srcset="c.png 1x, d.png 2x"><meta http-equiv="refresh" content="0; url=e.html"><link href="f.css?x=1&amp;y=2"><object data="g.svg"></object>`, 'html')).toEqual(['a.html', 'b.png', 'f.css?x=1&y=2', 'g.svg', 'c.png', 'd.png', 'e.html']);
    expect(references('a{background:url( "x.png" )}@import \'y.css\';b{src:url(z.woff2)}', 'css')).toEqual(['x.png', 'z.woff2', 'y.css']);
    expect(references('{"icons":[{"src":"icon.png"}]}', 'manifest')).toEqual(['icon.png']);
  });
});
