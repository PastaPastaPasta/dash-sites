#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `publish.mjs: put a folder live on a .dash name

  publish.mjs cli                                   print the dash-sites CLI path (builds it once if needed)
  publish.mjs start <dir> --name <label>            show the cost, then (DashPay) the sign-in QR code and link
  publish.mjs finish <dir> --name <label>           (DashPay) wait for wallet approval; publish, verify, print the URL
  publish.mjs fund <fund-identity args>             run fund-identity.mjs (Dash address or BIP21 QR funding; pass --network, it defaults to testnet)

Options
  --network mainnet|testnet   default mainnet
  --identity-file <file>      sign with an identity file (from fund-identity.mjs or Dash Bridge) instead of DashPay
  --fresh                     ask the wallet again even if a saved sign-in works

Environment
  DASH_SITES_CLI              path to dash-sites.mjs (skips the lookup and build)
  DASH_SITES_CONFIG_DIR       where the CLI keeps the wallet sign-in (default ~/.config/dash-sites)
`;

const REPO = 'https://github.com/PastaPastaPasta/dash-sites.git';
const REQUEST_AGE_MS = 10 * 60_000;
const LOGIN_GRACE_MS = 4 * 60_000;
const here = dirname(fileURLToPath(import.meta.url));

if (process.argv[2] === 'fund') {
  const script = join(resolve(dirname(cliPath()), '../../..'), 'skills/dash-sites/scripts/fund-identity.mjs');
  if (!existsSync(script)) fail('fund needs a dash-sites checkout; unset DASH_SITES_CLI or point it at packages/cli/bundle/dash-sites.mjs inside one');
  const run = spawnSync(process.execPath, [script, ...process.argv.slice(3)], { stdio: 'inherit' });
  process.exit(run.status ?? 1);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    network: { type: 'string', default: 'mainnet' },
    fresh: { type: 'boolean', default: false },
    'identity-file': { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

function say(line = '') {
  process.stdout.write(`${line}\n`);
}

const network = values.network;
const identityFile = values['identity-file'] ? resolve(values['identity-file']) : undefined;
const signArgs = identityFile ? ['--identity-file', identityFile] : [];
if (network !== 'mainnet' && network !== 'testnet') fail('--network must be mainnet or testnet');

function siteUrl(label) {
  return network === 'mainnet' ? `https://${label}.dash.site/` : `https://${label}.id.dashhq.org/`;
}

function label() {
  const raw = (values.name ?? fail('pass --name <label> (a .dash name the wallet owns)')).trim().toLowerCase().replace(/\.dash$/, '');
  if (!/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/.test(raw)) fail(`${values.name} is not a DPNS label`);
  return raw;
}

function siteDir() {
  const dir = resolve(positionals[1] ?? fail('pass the site folder'));
  if (!existsSync(join(dir, 'index.html'))) fail(`${dir} has no index.html`);
  return dir;
}

function stateDir(name) {
  const base = process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  const dir = join(base, 'dash-sites-skill', `${network}-${name}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function cliPath() {
  if (process.env.DASH_SITES_CLI) {
    if (!existsSync(process.env.DASH_SITES_CLI)) fail(`DASH_SITES_CLI points at ${process.env.DASH_SITES_CLI}, which does not exist`);
    return process.env.DASH_SITES_CLI;
  }
  const repo = resolve(here, '../../..');
  const inRepo = existsSync(join(repo, 'packages/cli/package.json'));
  const root = inRepo ? repo : join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'dash-sites-skill', 'dash-sites');
  const bundle = join(root, 'packages/cli/bundle/dash-sites.mjs');
  if (existsSync(bundle)) return bundle;
  console.error('building the dash-sites CLI once (about a minute)…');
  const steps = [
    ['git', ['clone', '--depth', '1', REPO, root]],
    ['npm', ['ci', '--no-audit', '--no-fund'], root],
    ['npx', ['tsc', '-b', 'packages/core', 'packages/gateway', 'packages/cli'], root],
    ['npm', ['run', 'bundle', '-w', '@dash-sites/cli'], root],
  ];
  if (inRepo || existsSync(join(root, '.git'))) steps.shift();
  if (inRepo && existsSync(join(root, 'node_modules'))) steps.splice(steps.findIndex(([, args]) => args[0] === 'ci'), 1);
  for (const [cmd, args, cwd] of steps) {
    const run = spawnSync(cmd, args, { cwd, stdio: ['ignore', 'ignore', 'inherit'] });
    if (run.status !== 0) fail(`${cmd} ${args.join(' ')} failed`);
  }
  return bundle;
}

function cli(args, options = {}) {
  return spawnSync(process.execPath, [cliPath(), ...args, '--network', network], { encoding: 'utf8', maxBuffer: 64 << 20, ...options });
}

function json(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function ourLogin(request) {
  if (!request?.pid || !alive(request.pid) || Date.now() > request.expiresAt + LOGIN_GRACE_MS) return false;
  const ps = spawnSync('ps', ['-ww', '-o', 'command=', '-p', String(request.pid)], { encoding: 'utf8' });
  if (ps.error) fail(`this skill needs ps: ${ps.error.message}`);
  return Boolean(request.svg) && (ps.stdout ?? '').includes(` login --name ${request.name} --qr ${request.svg} `);
}

function readJson(path) {
  return existsSync(path) ? json(readFileSync(path, 'utf8')) : undefined;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function shellQuote(value) {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

function nextFinish(dir, name) {
  const extra = `${network === 'mainnet' ? '' : ` --network ${network}`}${identityFile ? ` --identity-file ${shellQuote(identityFile)}` : ''}`;
  return `Next: node ${shellQuote(fileURLToPath(import.meta.url))} finish ${shellQuote(dir)} --name ${name}${extra}`;
}

function fileIdentity() {
  if (!existsSync(identityFile)) fail(`${identityFile} does not exist`);
  const doc = readJson(identityFile);
  const id = doc?.identityId;
  if (typeof id !== 'string' || !id) fail(`${identityFile} has no identityId`);
  if (doc.network && doc.network !== network) fail(`${identityFile} is a ${doc.network} identity; pass --network ${doc.network} or use a ${network} identity`);
  return id;
}

function clock(ms) {
  const date = new Date(ms);
  const local = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  return `${local} (${date.toISOString().slice(11, 16)} UTC)`;
}

function estimate(dir, name) {
  const run = cli(['publish', dir, '--name', name, '--brotli', '--dry-run']);
  if (run.status !== 0) fail(`dry run failed:\n${run.stderr.trim()}`);
  const lines = run.stderr.split('\n').map((line) => line.trim()).filter(Boolean);
  return {
    content: json(run.stdout)?.content,
    size: lines.find((line) => /\bfiles?, \d+ bytes/.test(line)),
    cost: lines.find((line) => line.startsWith('estimated cost'))?.replace(/^estimated cost if nothing is stored yet: /, ''),
    warnings: lines.filter((line) => line.startsWith('warning:')),
  };
}

function current(name) {
  const run = cli(['resolve', name]);
  return run.status === 0 ? json(run.stdout) : undefined;
}

function signedInFor(owner) {
  const run = cli(['whoami']);
  const who = run.status === 0 ? json(run.stdout) : undefined;
  return who && owner && who.identityId === owner ? who : undefined;
}

async function waitForRequest(logFile, pid) {
  const deadline = Date.now() + 90_000;
  const giveUp = (message) => {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
    fail(message);
  };
  while (Date.now() < deadline) {
    const log = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
    const uri = log.match(/dashpay:\/\/\S+/)?.[0];
    if (uri) {
      const qr = log.split('\n').filter((line) => line.length > 10 && /^[█▀▄ ]+$/.test(line));
      return { uri, qr: qr.join('\n') };
    }
    if (!alive(pid)) fail(`sign-in did not start:\n${log.trim()}`);
    await sleep(250);
  }
  giveUp('sign-in did not start within 90 seconds');
}

async function start() {
  const dir = siteDir();
  const name = label();
  const state = stateDir(name);

  const fileId = identityFile ? fileIdentity() : undefined;
  const plan = estimate(dir, name);
  const now = current(name);
  if (!now) fail(`could not look up ${name}.dash on ${network}; try again`);
  if (now.status === 'unregistered') {
    fail(
      identityFile
        ? `${name}.dash is not registered on ${network}; register it first: node ${shellQuote(cliPath())} register ${name} --network ${network} --identity-file ${shellQuote(identityFile)}`
        : `${name}.dash is not registered on ${network}; register it in DashPay first`,
    );
  }
  if (!now.ownerId) fail(`${name} is not a usable .dash name (${now.status})`);
  say(`Site: ${dir}`);
  say(`Name: ${name}.dash on ${network} -> ${siteUrl(name)}`);
  say(`Now: ${now.status === 'alias' ? `an alias of ${now.primary.label}.dash; publishing replaces it` : now.site?.content ? `serves a site (revision ${now.site.revision}, ${now.site.content}); publishing replaces it` : 'no site yet'}`);
  if (plan.size) say(`Size: ${plan.size}`);
  say(`Estimated cost: ${plan.cost ?? 'unknown (fee model did not load)'} (Platform storage fees, paid from the identity's credits)`);
  for (const warning of plan.warnings) say(warning);

  if (identityFile) {
    const id = fileId;
    if (now.ownerId !== id) fail(`${name}.dash is owned by ${now.ownerId}, not by ${id} from ${identityFile}`);
    say('');
    say(`Signing with ${identityFile} (${id}), which owns ${name}.dash. No QR code: confirm with the user before publishing.`);
    say(nextFinish(dir, name));
    return;
  }

  const previous = readJson(join(state, 'request.json'));
  if (ourLogin(previous)) {
    process.kill(previous.pid, 'SIGTERM');
    const deadline = Date.now() + 5_000;
    while (alive(previous.pid) && Date.now() < deadline) await sleep(100);
  }
  rmSync(join(state, 'request.json'), { force: true });

  if (!values.fresh) {
    const who = signedInFor(now.ownerId);
    if (who) {
      say('');
      say(`Already signed in as ${who.identityId}, which owns ${name}.dash. No QR code needed: confirm with the user before publishing.`);
      say(nextFinish(dir, name));
      return;
    }
  }

  const logFile = join(state, 'login.log');
  const outFile = join(state, 'login.json');
  const svgFile = join(state, 'login-qr.svg');
  rmSync(outFile, { force: true });
  rmSync(logFile, { force: true });
  const errFd = openSync(logFile, 'w', 0o600);
  const outFd = openSync(outFile, 'w', 0o600);
  const child = spawn(process.execPath, [cliPath(), 'login', '--name', name, '--qr', svgFile, '--network', network], {
    detached: true,
    stdio: ['ignore', outFd, errFd],
    env: { ...process.env, NO_COLOR: '1' },
  });
  child.unref();
  closeSync(errFd);
  closeSync(outFd);
  const expiresAt = Date.now() + REQUEST_AGE_MS;
  writeFileSync(join(state, 'request.json'), `${JSON.stringify({ pid: child.pid, expiresAt, name, network, dir, svg: svgFile })}\n`, { mode: 0o600 });

  const { uri, qr } = await waitForRequest(logFile, child.pid);

  say('');
  say('Scan with DashPay (More -> Tools -> Connections -> Scan QR):');
  say('```');
  say(qr);
  say('```');
  say(`[Open in DashPay](${uri})`);
  say('');
  say(uri);
  say('');
  say(`QR code image: ${svgFile}`);
  say(`Expires at ${clock(expiresAt)}. The wallet gives this tool a key that can only write dash-sites records.`);
  say(nextFinish(dir, name));
}

async function finish() {
  const dir = siteDir();
  const name = label();
  const state = stateDir(name);
  const request = identityFile ? undefined : readJson(join(state, 'request.json'));
  if (request?.dir && request.dir !== dir) fail(`the pending sign-in was started for ${request.dir}, not ${dir}`);

  if (identityFile) {
    const id = fileIdentity();
    const owner = current(name);
    if (!owner) fail(`could not look up ${name}.dash on ${network}; try again`);
    if (owner.ownerId !== id) fail(`${name}.dash is not owned by ${id} from ${identityFile}`);
  } else if (request?.pid) {
    if (ourLogin(request)) console.error(`waiting for wallet approval (code expires at ${clock(request.expiresAt)})…`);
    while (ourLogin(request)) await sleep(500);
    const grant = readJson(join(state, 'login.json'));
    if (!grant?.identityId) {
      const log = existsSync(join(state, 'login.log')) ? readFileSync(join(state, 'login.log'), 'utf8') : '';
      const lines = log.split('\n').filter((line) => line && !/^[█▀▄ ]+$/.test(line) && !line.startsWith('dashpay://'));
      fail(`sign-in did not finish: ${lines.slice(-3).join(' / ') || 'no answer'}\nRun start again for a new code.`);
    }
    rmSync(join(state, 'request.json'), { force: true });
    say(`Signed in: ${grant.identityId} (${grant.names.join(', ') || 'no names'}), allowance ${grant.remainingBudget}`);
  } else if (!signedInFor(current(name)?.ownerId)) {
    fail('not signed in; run start first');
  }

  const { content } = estimate(dir, name);
  if (content && current(name)?.site?.content === content) {
    say(`${name}.dash already serves this exact folder (${content}); nothing to publish.`);
    say('');
    say(`LIVE: ${siteUrl(name)}`);
    return;
  }

  console.error(`publishing to ${name}.dash on ${network}…`);
  const published = cli(['publish', dir, '--name', name, '--brotli', ...signArgs], { stdio: ['ignore', 'pipe', 'inherit'] });
  const result = json(published.stdout) ?? {};
  if (published.status !== 0 || !result.content) {
    let landed = false;
    for (let attempt = 0; content && attempt < 6 && !landed; attempt++) {
      if (attempt > 0) await sleep(attempt * 3_000);
      landed = current(name)?.site?.content === content;
    }
    if (!landed) fail('publish failed (see above)');
    console.error('the publish command reported an error, but the name now serves the new content');
    result.content = content;
  } else {
    say(`Published ${result.name} revision ${result.revision}: ${result.uploaded} chunks uploaded, ${result.reused} reused, spent ${result.spent}`);
  }

  let check;
  for (let attempt = 0; attempt < 6 && check?.site?.content !== result.content; attempt++) {
    if (attempt > 0) await sleep(attempt * 3_000);
    check = current(name);
  }
  if (check?.site?.content !== result.content) {
    fail(`published (${result.content}), but ${name}.dash does not resolve to it yet. Do not publish again; check with: node ${shellQuote(cliPath())} resolve ${name} --network ${network}`);
  }
  say('Verified on Platform with proofs.');
  say('');
  say(`LIVE: ${siteUrl(name)}`);
}

const commands = {
  cli: async () => say(cliPath()),
  start,
  finish,
};

if (values.help || !commands[positionals[0]]) {
  process.stdout.write(USAGE);
  process.exit(values.help ? 0 : 1);
}
await commands[positionals[0]]();
