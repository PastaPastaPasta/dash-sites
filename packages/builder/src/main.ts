import {
  buildSite,
  checkLinks,
  collectGarbage,
  describeLinkProblem,
  DEPLOYMENTS,
  formatDash,
  SOCIAL_DEPLOYMENTS,
  isValidLabel,
  networkConfig,
  normalizeLabel,
  parseName,
  publishSite,
  requireOwnedName,
  resolveName,
  unpublishSite,
  type DomainRecord,
  type Network,
  type SiteBundle,
  type SiteFile,
} from '@dash-sites/core';
import type { EvoWriter } from '@dash-sites/core/evo';
import type { Member, Settings, SocialReader, SocialWriter } from '@dash-sites/core/social';
import type { EvoSDK } from '@dashevo/evo-sdk';
import { AutoSignOut, type SignOutReason } from './sign-out.js';
import { allowanceText, clearSession, connectionId, countdown, loadSession, qrShape, quietly, saveSession, type KeyValue } from './wallet.js';
import { normalizeUpload, previewHtml, unzip, type RawFile } from './files.js';
import { browserFetchers } from './elsewhere.js';
import { keepOutside, loadOutside, onOutsideChange } from './outside.js';
import { mountOutsidePanel } from './outside-panel.js';
import { mountPublishNote, type PublishNote } from './publish-note.js';
import { currentFees, failFees, onFeesChange, pendingCostText, platformPrice, setFees, siteCost, sizeText } from './page/cost.js';
import { adoptModeration, listedNames, mountPageTab, pageEditing, pageFiles, pageModeration, pagePolls, pagePreview, socialCostText, suggestReopen } from './page-tab.js';
import { lookAtPublished, ModerationConflict, moderationChanges, noteUnlisted, onPublishedChange, pairedPublished, planModeration, unlistedOn, pollsCredits, publishedFor, rolesOf, setPublished, socialReady, type LiveModeration, type ModerationSpec, type PollSpec, type Published, type ResolvedMember, type Role } from './page/social.js';
import { describeSource, importSite, ImportError } from './import-url.js';

declare const __GATEWAY_DOMAIN__: string;
declare const __NETWORK__: string;
declare const __REMEMBER_WALLET__: boolean;

const GATEWAY = __GATEWAY_DOMAIN__;
const NETWORK = __NETWORK__ as Network;
const OPEN = DEPLOYMENTS[NETWORK] !== undefined;
const CLOSED = `Publishing on ${NETWORK} is not open yet.`;

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const message = (error: unknown): string => String((error as Error)?.message ?? error);
const loadEvo = () => import('@dash-sites/core/evo');
const loadConnect = () => import('@dash-sites/core/connect');
const loadSocial = () => import('@dash-sites/core/social');
const loadFees = async () => (await loadEvo()).loadFeeModel(networkConfig(NETWORK));
const SVG = 'http://www.w3.org/2000/svg';
const EXPIRY_MARGIN_MS = 5 * 60_000;
/** On dash.site the builder shares a site with every user's pages, so a sign-in never outlives its use. */
const AUTO_SIGN_OUT = !__REMEMBER_WALLET__;
const IDLE_SIGN_OUT_MS = 10 * 60_000;
const SIGNED_OUT: Record<SignOutReason, string> = {
  idle: 'You were signed out after 10 minutes without activity. Your draft is kept.',
  published: 'Published, and signed out. Sign in again to publish more changes.',
  left: '',
};
const storage = (kind: 'localStorage' | 'sessionStorage'): KeyValue | undefined => quietly(() => window[kind]);

function expiring(key: EvoWriter): boolean {
  const { expiresAt } = key.keyLimits;
  return expiresAt !== undefined && expiresAt <= Date.now() + EXPIRY_MARGIN_MS;
}

let writer: EvoWriter | undefined;
/** Opens the site's polls and sets who may comment, with a key that can write dash-sites-social documents, when the sign-in gave one. */
let social: SocialWriter | undefined;
let names: DomainRecord[] = [];
let chosen: DomainRecord | undefined;
let session = 0;
let walletRequest: AbortController | undefined;
/** The sign-in attempt that brings a kept wallet session back: closing the sheet does not end that one. */
let restoring: number | undefined;
let mode: 'write' | 'upload' = 'write';
let upload: SiteFile[] = [];
let bundle: SiteBundle | undefined;
let publishing = false;
let wantedName: string | undefined;
let working = 0;
let leftSignedIn = false;
const autoSignOut = new AutoSignOut({ idleMs: IDLE_SIGN_OUT_MS, signOut: (reason) => signOut(SIGNED_OUT[reason]), busy: () => publishing || working > 0 });

const label = (): string => chosen?.label.toLowerCase() ?? 'yourname';

let publishNote: PublishNote | undefined;

/** Takes the last publish off the page, for when it no longer says what the chosen name holds. */
function forgetResult(): void {
  $('result').hidden = true;
  if (!publishing) publishNote?.clear();
}

/** What the last publish put live, while the note says so. */
let live: string | undefined;

/** The content of the site being built, whatever name it goes to. An upload is the same under every name, and can be large. */
const siteContent = (): string | undefined => (mode === 'upload' ? bundle?.contentUri : quietly(() => buildSite(keepOutside(pageFiles('yourname.dash'))).contentUri));

let outsidePanel: ReturnType<typeof mountOutsidePanel> | undefined;

/** The site as made, before any of its files are marked as kept outside Platform. */
const madeFiles = (): SiteFile[] => (mode === 'upload' ? upload : pageFiles(`${label()}.dash`));

let previewTimer: ReturnType<typeof setTimeout> | undefined;

function refresh(): void {
  $('account-label').textContent = writer ? 'Account' : 'Sign in';
  $('publish-title').textContent = writer ? 'Publishing settings' : 'Sign in with Dash';
  $('addr-url').textContent = `${label()}.${GATEWAY}`;
  $('preview-url').textContent = `${label()}.${GATEWAY}`;
  $('step-name').inert = !writer;
  $('step-publish').inert = !writer || !chosen;
  $<HTMLButtonElement>('signout').disabled = publishing || working > 0;
  for (const id of ['clear-page', 'compare', 'tab-write', 'tab-upload']) $<HTMLButtonElement>(id).disabled = publishing;
  // Deleting unused files while a publish uploads could delete the new release's files before its
  // record points at them, and a publish during a delete could reuse a file being deleted.
  for (const id of ['gc', 'unpublish']) $<HTMLButtonElement>(id).disabled = publishing || working > 0;

  const made = madeFiles();
  document.querySelector('.bench')?.classList.toggle('blank', made.length === 0);
  $('outside').hidden = made.length === 0;
  $('review-actions').hidden = made.length === 0;
  $('clear-page').hidden = mode === 'upload';
  outsidePanel?.show(made);
  const current = keepOutside(made);
  bundle = undefined;
  $('content-error').textContent = '';
  if (current.length > 0) {
    try {
      bundle = buildSite(current);
    } catch (error) {
      $('content-error').textContent = message(error);
    }
  }
  $('link-warnings').replaceChildren(
    ...checkLinks(current).map((problem) => {
      const item = document.createElement('li');
      item.textContent = describeLinkProblem(problem);
      return item;
    }),
  );
  const estimate = bundle && costText(bundle);
  const uploadCost = mode === 'upload' && estimate ? estimate : '';
  if ($('upload-cost').textContent !== uploadCost) $('upload-cost').textContent = uploadCost;
  const cost = $('cost');
  if (!bundle) {
    cost.textContent = made.length ? 'Resolve the file errors in the builder before publishing.' : 'Return to the builder to create or import your site first.';
  } else {
    const kb = Math.max(1, Math.round(bundle.stats.storedBytes / 1024));
    const noIndex = bundle.manifest.files['/index.html'] ? '' : ' There is no index.html at the top, so the home page will be empty.';
    const { elsewhere } = bundle.stats;
    const outside = elsewhere.files === 0 ? '' : ` ${elsewhere.files === 1 ? 'One file' : `${elsewhere.files} files`} (${sizeText(elsewhere.bytes)}) ${elsewhere.files === 1 ? 'is' : 'are'} kept outside Platform.`;
    cost.textContent = `${bundle.stats.files} ${bundle.stats.files === 1 ? 'file' : 'files'}, ${kb} KB to store. ${estimate}${mode === 'write' ? socialCostText() : ''}${outside}${noIndex}`;
  }
  if (live !== undefined && publishNote?.showsPublished()) publishNote.matches(live === siteContent());
  $('wallet-polls').hidden = wantsPollKey() === undefined;
  const button = $<HTMLButtonElement>('publish');
  button.disabled = !bundle || !chosen || publishing || working > 0;
  button.textContent = chosen ? `Publish to ${label()}.dash` : 'Publish';

  clearTimeout(previewTimer);
  previewTimer = setTimeout(renderPreview, 150);
}

/** The estimate for publishing `site` from scratch, with what goes into it. */
function costText(site: SiteBundle): string {
  const cost = siteCost(site);
  if (!cost) return pendingCostText();
  return `About ${formatDash(cost.total)} to publish, paid once: ${formatDash(cost.chunks)} to store the files and ${formatDash(cost.siteRecord)} for the site record. Files this name already stores are not paid for again.`;
}

function renderPreview(): void {
  const frame = $<HTMLIFrameElement>('frame');
  const html = mode === 'write' ? pagePreview(`${label()}.dash`) : previewHtml(keepOutside(madeFiles()));
  const shown = html ?? '<body style="color-scheme:light dark;background:Canvas;color:GrayText;color:color-mix(in srgb,CanvasText 62%,Canvas);font:15px system-ui;display:grid;place-items:center;height:90vh;margin:0">Your site will show here.</body>';
  // Writing the same document again would send a visitor who was looking at another page of it back to the first.
  if (frame.srcdoc !== shown) frame.srcdoc = shown;
}

async function refreshBalance(): Promise<void> {
  const current = writer;
  if (!current) return;
  const [balance, remaining] = await Promise.all([current.balance(), current.remainingBudget().catch(() => undefined)]);
  if (current !== writer) return;
  $('balance').textContent = formatDash(balance);
  const { expiresAt } = current.keyLimits;
  const limited = remaining !== undefined && expiresAt !== undefined;
  $('allowance').hidden = !limited;
  if (limited) $('allowance-left').textContent = allowanceText(remaining, expiresAt);
}

function renderNames(): void {
  const box = $('names');
  box.replaceChildren(
    ...names.map((domain) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-checked', String(domain.id === chosen?.id));
      button.textContent = `${domain.label.toLowerCase()}.dash`;
      button.addEventListener('click', () => void choose(domain));
      return button;
    }),
  );
  $('names-empty').hidden = names.length > 0 || !writer || writer.keyLimits.bound;
}

async function choose(domain: DomainRecord): Promise<void> {
  if (!names.some((known) => known.id === domain.id)) names.push(domain);
  chosen = domain;
  suggestReopen(label());
  forgetResult();
  $('site-status').textContent = '';
  renderNames();
  refresh();
  if (!writer) return;
  const resolved = await resolveName(writer, domain.normalizedLabel);
  if (chosen?.id !== domain.id) return;
  if (socialReady(NETWORK)) lookAtPublished(domain.label);
  if (socialReady(NETWORK) && !publishedFor(domain.label)) {
    // What this name's site holds, for the estimate: unknown until read, and then an upper bound.
    void readPublished(domain, 'site' in resolved ? resolved.site : undefined).then(
      (known) => {
        if (chosen?.id === domain.id && !publishedFor(domain.label)) setPublished(known);
      },
      () => {},
    );
  }
  $('site-status').textContent = resolved.status === 'alias'
    ? `${label()}.dash is an alias of ${resolved.primary.label}.dash. Publishing here gives it a site of its own instead.`
    : 'site' in resolved
      ? `${label()}.dash has a site already (revision ${resolved.site.revision}, ${new Date(resolved.site.updatedAt).toLocaleDateString()}). Publishing replaces it.`
      : `${label()}.dash has no site yet.`;
}

function showRegistration(offered: boolean): void {
  $('register').hidden = !offered;
  $('register-hint').hidden = !offered;
  $('wallet-names').hidden = offered;
}

async function enter(connected: EvoWriter, attempt: number, polls?: SocialWriter): Promise<void> {
  const owned = await connected.listOwnedNames(connected.identityId).catch((error: unknown) => {
    connected.forget();
    polls?.forget();
    throw error;
  });
  if (attempt !== session) {
    connected.forget();
    polls?.forget();
    return;
  }
  writer = connected;
  if (social !== polls) social?.forget();
  social = polls;
  $('signed-out').textContent = '';
  $('publish-status').textContent = '';
  $('publish-error').textContent = '';
  if (!publishing) publishNote?.clear();
  if (AUTO_SIGN_OUT) autoSignOut.signedIn();
  $('who').textContent = connected.identityId;
  $('signin-ways').hidden = true;
  $('step-signin').querySelector<HTMLElement>('.done')!.hidden = false;
  showRegistration(!connected.keyLimits.bound);
  names = owned;
  chosen = undefined;
  renderNames();
  refresh();
  await refreshBalance().catch(() => {});
  const wanted = names.find((domain) => normalizeLabel(domain.label) === wantedName);
  if (wanted) $<HTMLInputElement>('new-label').value = '';
  const preferred = wanted ?? (names.length === 1 ? names[0] : undefined);
  if (attempt === session && !chosen && preferred) await choose(preferred).catch(() => {});
}

async function signIn(identity: string, key: string): Promise<void> {
  const error = $('signin-error');
  if (!OPEN) {
    error.textContent = CLOSED;
    return;
  }
  const button = $<HTMLButtonElement>('signin-button');
  cancelWallet();
  const attempt = ++session;
  error.textContent = '';
  button.disabled = true;
  button.textContent = 'Signing in…';
  try {
    const evo = await loadEvo();
    const config = networkConfig(NETWORK);
    let identityId = identity.trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{42,44}$/.test(identityId)) {
      const name = parseName(identityId);
      if (!name) throw new Error('Enter an identity ID, or a name such as alice.dash.');
      const domain = (await (await evo.EvoReader.connect(config)).getDomain(name.normalized)).value;
      if (!domain) throw new Error(`${name.label}.dash is not registered on ${NETWORK}.`);
      identityId = domain.ownerId;
    }
    const connected = await evo.EvoWriter.connectAs(config, { identityId, privateKeyWif: key.trim() });
    if (attempt !== session) {
      connected.forget();
      return;
    }
    const polls = await socialWriterFor({ identityId, privateKeyWif: key.trim() });
    if (attempt !== session) {
      connected.forget();
      polls?.forget();
      return;
    }
    $<HTMLInputElement>('key').value = '';
    await enter(connected, attempt, polls);
    if (attempt === session) clearSession(storage('sessionStorage'), NETWORK);
  } catch (caught) {
    if (attempt === session) error.textContent = message(caught);
  } finally {
    if (attempt === session) {
      button.disabled = false;
      button.textContent = 'Sign in';
    }
  }
}

function showWallet(step: 'start' | 'request' | 'confirm'): void {
  for (const name of ['start', 'request', 'confirm']) $(`wallet-${name}`).hidden = name !== step;
  $('key-signin').hidden = step !== 'start';
}

let copiedTimer: ReturnType<typeof setTimeout> | undefined;

function resetCopy(): void {
  clearTimeout(copiedTimer);
  $('wallet-copy').textContent = 'Copy request';
}

async function copyRequest(): Promise<void> {
  const link = $<HTMLAnchorElement>('wallet-link');
  const uri = link.href;
  const copied = await navigator.clipboard?.writeText(uri).then(() => true, () => false);
  if (link.href !== uri) return;
  resetCopy();
  $('wallet-error').textContent = copied ? '' : 'Your browser did not allow copying. Right-click or long-press Open in DashPay and copy the link instead.';
  if (!copied) return;
  $('wallet-copy').textContent = '✓ Copied';
  copiedTimer = setTimeout(resetCopy, 2000);
}

function cancelWallet(): void {
  walletRequest?.abort();
  walletRequest = undefined;
  $('wallet-qr').replaceChildren();
  $<HTMLAnchorElement>('wallet-link').removeAttribute('href');
  $('wallet-progress').textContent = '';
  $('wallet-error').textContent = '';
  resetCopy();
  $<HTMLButtonElement>('wallet-button').disabled = false;
  const keyButton = $<HTMLButtonElement>('signin-button');
  keyButton.disabled = !OPEN;
  keyButton.textContent = 'Sign in';
  showWallet('start');
}

function drawCode(uri: string): void {
  const shape = qrShape(uri);
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${shape.size} ${shape.size}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', shape.path);
  path.setAttribute('fill', '#000');
  svg.append(path);
  $('wallet-qr').replaceChildren(svg);
}

function confirmed(signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const listening = new AbortController();
    const settle = (finish: () => void) => (): void => {
      listening.abort();
      finish();
    };
    const options = { signal: listening.signal };
    $('wallet-continue').addEventListener('click', settle(() => resolve(true)), options);
    $('wallet-reject').addEventListener('click', settle(() => resolve(false)), options);
    signal.addEventListener('abort', settle(() => reject(new DOMException('cancelled', 'AbortError'))), options);
  });
}

async function signInWithWallet(): Promise<void> {
  if (!OPEN) {
    $('wallet-error').textContent = CLOSED;
    return;
  }
  cancelWallet();
  const attempt = ++session;
  const abort = new AbortController();
  walletRequest = abort;
  const error = $('wallet-error');
  const progress = $('wallet-progress');
  const status = $('wallet-status');
  $('signin-error').textContent = '';
  $<HTMLButtonElement>('wallet-button').disabled = true;
  progress.textContent = 'Connecting to Dash Platform…';
  let timer: ReturnType<typeof setInterval> | undefined;
  let wake: (() => void) | undefined;
  let saved = false;
  try {
    const [evo, connect] = await Promise.all([loadEvo(), loadConnect()]);
    const config = networkConfig(NETWORK);
    const sdk = await evo.connectSdk(config);
    const port = connect.connectPort(sdk);
    const clock = await port.chainClock();
    if (abort.signal.aborted) return;
    if (clock.protocolVersion < connect.APP_CONNECT_MIN_PROTOCOL) {
      throw new Error(`Wallet sign-in needs Platform protocol ${connect.APP_CONNECT_MIN_PROTOCOL}, and ${NETWORK} runs ${clock.protocolVersion}. Sign in with a private key instead.`);
    }
    const pollKey = wantsPollKey();
    const pending = connect.newWalletRequest(config, { connectionId: connectionId(storage('localStorage'), NETWORK), chainNow: clock.timeMs, ...(pollKey ? { moreContracts: [pollKey] } : {}) });
    drawCode(pending.uri);
    const link = $<HTMLAnchorElement>('wallet-link');
    link.href = pending.uri;
    progress.textContent = '';
    showWallet('request');

    const tick = (): void => {
      $('wallet-countdown').textContent = `This code works for ${countdown(pending.expiresAt - Date.now())}.`;
    };
    const say = (state: string): void => {
      if (status.textContent !== state) status.textContent = state;
    };
    say('Waiting for your wallet.');
    tick();
    timer = setInterval(tick, 1000);
    const trigger = new connect.PollTrigger();
    wake = (): void => {
      if (document.visibilityState === 'visible') trigger.fire();
    };
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    const grant = await connect.awaitWalletGrant(port, pending, {
      signal: abort.signal,
      trigger,
      onStatus: (poll) => say(poll === 'answered' ? 'Your wallet answered. Checking its key.' : poll === 'incomplete-read' ? 'Could not read every answer, trying again.' : 'Waiting for your wallet.'),
    });
    try {
      clearInterval(timer);
      $('wallet-qr').replaceChildren();
      link.removeAttribute('href');
      error.textContent = '';
      const owned = await new evo.EvoReader(sdk, config).listOwnedNames(grant.identityId).catch(() => []);
      if (abort.signal.aborted) return;
      $('wallet-name').textContent = owned.length > 0 ? owned.map((domain) => `${domain.label}.dash`).join(', ') : 'an identity with no name';
      $('wallet-identity').textContent = grant.identityId;
      $('wallet-terms').textContent = allowanceText(grant.remainingBudget, grant.expiresAt);
      showWallet('confirm');
      if (!(await confirmed(abort.signal))) {
        cancelWallet();
        error.textContent = 'Nothing was signed in. If your own wallet approved a request, start again and keep the code private.';
        return;
      }
      progress.textContent = 'Signing in…';
      const connected = await evo.EvoWriter.on(sdk, config, { identityId: grant.identityId, privateKey: grant.privateKey });
      if (attempt !== session || expiring(connected)) {
        connected.forget();
        if (attempt !== session) return;
        throw new Error('The key your wallet approved has run out. Start again.');
      }
      const pollGrant = grant.more.find((key) => key.contractId === pollKey);
      const polls = pollGrant ? await socialWriterFor({ identityId: grant.identityId, privateKey: pollGrant.privateKey }, sdk) : undefined;
      if (attempt !== session) {
        connected.forget();
        polls?.forget();
        return;
      }
      if (__REMEMBER_WALLET__) {
        saveSession(storage('sessionStorage'), NETWORK, { identityId: grant.identityId, privateKey: grant.privateKey });
        if (pollGrant) saveSession(storage('sessionStorage'), SOCIAL_SESSION, { identityId: grant.identityId, privateKey: pollGrant.privateKey });
        else clearSession(storage('sessionStorage'), SOCIAL_SESSION);
        saved = true;
      }
      grant.privateKey.fill(0);
      for (const key of grant.more) key.privateKey.fill(0);
      await enter(connected, attempt, polls);
      if (attempt === session) cancelWallet();
    } finally {
      grant.privateKey.fill(0);
      for (const key of grant.more) key.privateKey.fill(0);
    }
  } catch (caught) {
    if (attempt !== session || abort.signal.aborted) return;
    if (saved) clearSession(storage('sessionStorage'), NETWORK);
    if (saved) clearSession(storage('sessionStorage'), SOCIAL_SESSION);
    cancelWallet();
    error.textContent = message(caught);
  } finally {
    clearInterval(timer);
    if (wake) {
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    }
  }
}

async function resumeWallet(): Promise<void> {
  const saved = OPEN ? loadSession(storage('sessionStorage'), NETWORK) : undefined;
  if (!saved) return;
  const attempt = ++session;
  restoring = attempt;
  const button = $<HTMLButtonElement>('wallet-button');
  button.disabled = true;
  $('wallet-progress').textContent = 'Signing you back in…';
  try {
    const evo = await loadEvo();
    const connected = await evo.EvoWriter.connectAs(networkConfig(NETWORK), saved);
    if (expiring(connected)) {
      connected.forget();
      throw new evo.KeyRefused('expired');
    }
    const pollKey = loadSession(storage('sessionStorage'), SOCIAL_SESSION);
    const polls = pollKey?.identityId === saved.identityId ? await socialWriterFor(pollKey) : undefined;
    pollKey?.privateKey.fill(0);
    await enter(connected, attempt, polls);
    if (attempt === session) $('wallet-progress').textContent = '';
  } catch (caught) {
    if (attempt !== session) return;
    const ended = (caught as Error)?.name === 'KeyRefused';
    if (ended) clearSession(storage('sessionStorage'), NETWORK);
    if (ended) clearSession(storage('sessionStorage'), SOCIAL_SESSION);
    $('wallet-progress').textContent = '';
    $('wallet-error').textContent = ended
      ? 'Your wallet sign-in has ended: its key expired or was removed. Sign in again.'
      : `Could not sign you back in: ${message(caught)} Reload the page to try again.`;
  } finally {
    restoring = undefined;
    saved.privateKey.fill(0);
    button.disabled = false;
  }
}

function signOut(reason = ''): void {
  session += 1;
  cancelWallet();
  clearSession(storage('sessionStorage'), NETWORK);
  clearSession(storage('sessionStorage'), SOCIAL_SESSION);
  writer?.forget();
  writer = undefined;
  social?.forget();
  social = undefined;
  outsidePanel?.forget();
  names = [];
  chosen = undefined;
  autoSignOut.signedOut();
  $<HTMLInputElement>('key').value = '';
  $('signin-ways').hidden = false;
  $('step-signin').querySelector<HTMLElement>('.done')!.hidden = true;
  $('signed-out').textContent = reason;
  $('publishing').scrollTop = 0;
  $('allowance').hidden = true;
  $('balance').textContent = '';
  $('result').hidden = true;
  $('site-status').textContent = '';
  $('manage-status').textContent = '';
  showRegistration(true);
  renderNames();
  refresh();
}

async function withName(action: (writer: EvoWriter) => Promise<DomainRecord>, button: HTMLButtonElement, busyText: string): Promise<void> {
  const signer = writer;
  if (!signer) return;
  const error = $('name-error');
  const text = button.textContent;
  error.textContent = '';
  button.disabled = true;
  button.textContent = busyText;
  working += 1;
  refresh();
  try {
    const domain = await action(signer);
    if (signer !== writer) return;
    await choose(domain);
    await refreshBalance();
  } catch (caught) {
    if (signer === writer) error.textContent = message(caught);
  } finally {
    working -= 1;
    button.disabled = false;
    button.textContent = text;
    refresh();
  }
}

function setMode(next: 'write' | 'upload'): void {
  mode = next;
  $('panel-write').hidden = next !== 'write';
  $('panel-upload').hidden = next !== 'upload';
  forgetResult();
  refresh();
  $(next === 'upload' ? 'tab-write' : 'tab-upload').focus();
}

function setUpload(raw: RawFile[]): void {
  const { files: accepted, skipped } = normalizeUpload(raw);
  upload = accepted;
  const total = accepted.reduce((sum, file) => sum + file.bytes.length, 0);
  $('upload-status').textContent = accepted.length === 0 ? 'No usable files were found.' : `${accepted.length} files, ${Math.max(1, Math.round(total / 1024))} KB${skipped.length ? `; ${skipped.length} hidden or junk files left out` : ''}.`;
  $('upload-files').replaceChildren(
    ...accepted.slice(0, 200).map((file) => {
      const item = document.createElement('li');
      const path = document.createElement('span');
      path.textContent = file.path;
      const size = document.createElement('span');
      size.textContent = `${file.bytes.length.toLocaleString()} B`;
      item.append(path, size);
      return item;
    }),
  );
  refresh();
}

const readFile = async (file: File): Promise<Uint8Array> => new Uint8Array(await file.arrayBuffer());

async function fromFileList(list: FileList | File[]): Promise<void> {
  const picked = [...list];
  const only = picked[0];
  if (picked.length === 1 && only && /\.zip$/i.test(only.name)) return setUpload(unzip(await readFile(only)));
  setUpload(await Promise.all(picked.map(async (file) => ({ path: file.webkitRelativePath || file.name, bytes: await readFile(file) }))));
}

async function fromDrop(items: DataTransferItemList): Promise<void> {
  const entries = [...items].map((item) => item.webkitGetAsEntry?.()).filter((entry): entry is FileSystemEntry => Boolean(entry));
  const out: RawFile[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      out.push({ path: entry.fullPath.replace(/^\//, ''), bytes: await readFile(file) });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (batch.length === 0) break;
      for (const child of batch) await walk(child);
    }
  };
  for (const entry of entries) await walk(entry);
  const only = out[0];
  if (out.length === 1 && only && /\.zip$/i.test(only.path)) return setUpload(unzip(only.bytes));
  setUpload(out);
}

const IMPORT_KEY = 'dash-sites.import-url';
let importing: AbortController | undefined;

/** Fetches a whole site from an address into the upload, the same as dropping its folder. */
async function importFromUrl(address: string): Promise<void> {
  const status = $('import-status');
  const notes = $('import-notes');
  const button = $<HTMLButtonElement>('import-button');
  if (importing) {
    importing.abort();
    return;
  }
  notes.replaceChildren();
  $('content-error').textContent = '';
  const source = describeSource(address);
  if (!source) {
    status.textContent = 'Enter the address of a site: a GitHub repository, a link to a .zip, an IPFS address or a web address.';
    return;
  }
  const abort = new AbortController();
  importing = abort;
  button.textContent = 'Stop';
  status.textContent = `Fetching ${source.label}…`;
  try {
    const site = await importSite(address, {
      signal: abort.signal,
      onProgress: (progress) => {
        const of = progress.total ? ` of ${progress.total}` : '';
        status.textContent = progress.phase === 'unpacking' ? 'Unpacking…' : progress.phase === 'listing' ? 'Finding its files…' : `Fetching file ${progress.done}${of}…`;
      },
    });
    if (abort.signal.aborted) return;
    quietly(() => storage('localStorage')?.setItem(IMPORT_KEY, address.trim()));
    setUpload(site.files);
    status.textContent = `Fetched ${site.source}. Fetch it again at any time to bring in a newer copy, then publish to replace the old one.`;
    notes.replaceChildren(
      ...site.notes.map((note) => {
        const item = document.createElement('li');
        item.textContent = note;
        return item;
      }),
    );
  } catch (caught) {
    if (abort.signal.aborted) status.textContent = 'Stopped. Nothing was changed.';
    else status.textContent = caught instanceof ImportError ? caught.message : `That address could not be fetched: ${message(caught)}`;
  } finally {
    if (importing === abort) importing = undefined;
    button.textContent = 'Fetch';
  }
}

/** Where the poll key from a wallet sign-in is kept for this tab, beside the publishing key. */
const SOCIAL_SESSION = `${NETWORK}.social`;

/** The social contract to ask the wallet for a second key on, when the site being built has a poll or sets who may comment. */
function wantsPollKey(): string | undefined {
  if (mode !== 'write' || !socialReady(NETWORK)) return undefined;
  const moderation = pageModeration();
  // Before a name is chosen, any site this builder knows may be the one: a draft that would change one of them needs the key too.
  const candidates = chosen ? [publishedFor(chosen.label)] : [undefined, ...pairedPublished()];
  const changes = moderation ? Math.max(...candidates.map((known) => moderationChanges(moderation, known).writes)) : 0;
  if (pagePolls().length === 0 && changes === 0 && (moderation?.mode ?? 'open') === 'open' && (moderation?.members.length ?? 0) === 0) return undefined;
  return SOCIAL_DEPLOYMENTS[NETWORK]?.contractId;
}

/** A writer of polls and hides with these credentials, or nothing when the key cannot write them. */
async function socialWriterFor(credentials: { identityId: string; privateKey?: Uint8Array; privateKeyWif?: string }, sdk?: EvoSDK): Promise<SocialWriter | undefined> {
  if (!socialReady(NETWORK)) return undefined;
  try {
    const [module, evo] = await Promise.all([loadSocial(), loadEvo()]);
    return await module.SocialWriter.on(sdk ?? (await evo.connectSdk(networkConfig(NETWORK))), module.socialConfig(NETWORK), credentials);
  } catch {
    return undefined;
  }
}

async function socialReader(): Promise<SocialReader> {
  const module = await loadSocial();
  return social ?? (await module.SocialReader.connect(module.socialConfig(NETWORK)));
}

/** Which of these polls, by slug, a site record has open on Platform. */
async function pollsOpen(siteId: string, slugs: string[]): Promise<string[]> {
  const reader = await socialReader();
  const open: string[] = [];
  for (const slug of slugs) if ((await reader.getPoll(siteId, slug)).value) open.push(slug);
  return open;
}

/**
 * Opens the polls the site asks for that it does not have yet. Platform takes a poll only from the
 * identity that wrote the site record. Says what it did, and returns the slugs open after.
 */
async function openPolls(siteId: string, polls: PollSpec[], key: SocialWriter | undefined, say: (text: string) => void): Promise<{ text: string; open: string[] }> {
  if (polls.length === 0) return { text: '', open: [] };
  const open = await pollsOpen(
    siteId,
    polls.map((poll) => poll.slug),
  );
  const missing = polls.filter((poll) => !open.includes(poll.slug));
  if (missing.length === 0) return { text: '', open };
  const count = missing.length === 1 ? 'Its poll is' : `${missing.length} of its polls are`;
  if (!key) {
    return { text: ` ${count} not open yet: this sign-in can publish sites but cannot open polls. Sign out, sign in with DashPay again and approve both keys it asks for, or sign in with a key that is not limited to one app. Then publish again: only the polls are added, for about ${formatDash(pollsCredits(missing))}.`, open };
  }
  for (const [index, poll] of missing.entries()) {
    say(`Opening poll ${index + 1} of ${missing.length}…`);
    try {
      await key.createPoll({ siteId, slug: poll.slug, question: poll.question, options: poll.options, ...(poll.closesAt !== undefined ? { closesAt: poll.closesAt } : {}) });
    } catch (caught) {
      const left = missing.length - index;
      return { text: ` ${left === 1 ? 'One of its polls was' : `${left} of its polls were`} not opened: ${message(caught)} Publish again to try once more.`, open };
    }
    open.push(poll.slug);
  }
  return { text: ` Opened ${missing.length === 1 ? 'its poll' : `its ${missing.length} polls`}.`, open };
}

/** The identity each name of the site's comment settings belongs to now, proved, or why one does not resolve. */
async function resolveMembers(reader: EvoWriter, spec: ModerationSpec): Promise<ResolvedMember[]> {
  const out: ResolvedMember[] = [];
  for (const member of spec.members) {
    const record = (await reader.getName(normalizeLabel(member.name))).value;
    if (!record) throw new Error(`${member.name}.dash is not a registered name, so it cannot be listed as ${member.role === 'moderator' ? 'a moderator' : 'an invited commenter'}. Fix it in the editor's Design panel, then publish.`);
    out.push({ ...member, identityId: record.domain.ownerId });
  }
  return out;
}

type Live = LiveModeration<Member, Settings>;

/** Who may comment on a site record as Platform holds it now: the mode, the settings record and every member record, by identity. */
async function liveModeration(siteId: string): Promise<Live> {
  const reader = await socialReader();
  const [settings, members] = await Promise.all([reader.getSettings(siteId), reader.listMembers(siteId)]);
  return { mode: settings.value?.mode ?? 'open', ...(settings.value ? { settings: settings.value } : {}), records: new Map(members.value.map((member) => [member.identityId, member])) };
}

/**
 * Makes Platform hold who may comment as the page asks, before the name points at the new content,
 * and reads it back. Platform takes these only from the identity that wrote the site record. Throws,
 * so that nothing goes live, when they cannot be written or are not there after. Says what it did.
 */
async function applyModeration(
  site: { label: string; id: string },
  spec: ModerationSpec,
  resolved: ResolvedMember[],
  base: Published,
  key: SocialWriter | undefined,
  say: (text: string) => void,
): Promise<{ text: string; after: Published; foreign: boolean }> {
  let live: Live;
  try {
    live = await liveModeration(site.id);
  } catch (error) {
    if ((error as Error)?.name === 'NewerSocialFormatError') throw new ModerationConflict(`Who may comment on ${site.label}.dash was set by a newer builder. Reload the builder to get the latest version, then publish.`);
    throw error;
  }
  const plan = planModeration(site.label, site.id, spec, resolved, base, live, unlistedOn(site.id));
  const writes = (plan.mode ? 1 : 0) + plan.put.length + plan.remove.length;
  if (writes > 0 && !key) {
    throw new Error('who may comment could not be set: this sign-in cannot write it, so the site was not pointed at the new version. Sign out, sign in with DashPay again and approve both keys it asks for, then publish again.');
  }
  if (key && plan.mode) {
    say('Setting who may comment…');
    await key.setMode(site.id, plan.mode, live.settings ?? null);
  }
  for (const member of plan.put) {
    say(`Listing ${member.name}.dash as ${member.role === 'moderator' ? 'a moderator' : 'an invited commenter'}…`);
    // A new role is a delete and a new record. Between the two the identity is off the list, and
    // a publish that stops there must be able to finish it without taking that for a change made elsewhere.
    if (member.current) {
      await key!.removeMember(member.current.id);
      noteUnlisted(site.id, member.identityId, true);
    }
    await key!.putMember(site.id, member.identityId, member.role);
    noteUnlisted(site.id, member.identityId, false);
  }
  for (const { record } of plan.remove) {
    say('Taking a name off the comment list…');
    await key!.removeMember(record.id);
  }
  if (writes > 0) {
    say('Checking who may comment on Dash Platform…');
    const holds = (now: Live): boolean => {
      const roles = rolesOf(now.records);
      return now.mode === plan.after.mode && roles.size === plan.after.members.size && [...plan.after.members].every(([identity, role]) => roles.get(identity) === role);
    };
    const read = await (await loadEvo()).settled(() => liveModeration(site.id), holds);
    if (!holds(read)) throw new Error('who may comment was written but Dash Platform does not show it yet, so the site was not pointed at the new version. Publish again in a minute.');
  }
  const asked = spec.mode !== 'open' || spec.members.length > 0;
  const text = writes > 0 ? ` Wrote who may comment (${writes === 1 ? 'one record' : `${writes} records`}).` : asked ? ' Who may comment was already as set on Dash Platform.' : '';
  return { text, after: plan.after, foreign: plan.foreign };
}

/** Who may comment on a site record as Platform holds it: every member, by identity, under a name it owns if any, preferring `preferred`. */
async function moderationOpen(siteId: string, preferred: string[]): Promise<{ mode: ModerationSpec['mode']; members: Array<{ identityId: string; role: Role; name?: string }> }> {
  const evo = await loadEvo();
  const reader = await socialReader();
  const names = writer ?? (await evo.EvoReader.connect(networkConfig(NETWORK)));
  const [settings, members] = await Promise.all([reader.getSettings(siteId), reader.listMembers(siteId)]);
  const wanted = new Set(preferred.map(normalizeLabel));
  const out: Array<{ identityId: string; role: Role; name?: string }> = [];
  for (const member of members.value) {
    if (!member.role) continue;
    const owned = await names.listOwnedNames(member.identityId);
    const name = owned.find((domain) => wanted.has(domain.normalizedLabel)) ?? owned[0];
    out.push({ identityId: member.identityId, role: member.role, ...(name ? { name: name.label } : {}) });
  }
  return { mode: settings.value?.mode ?? 'open', members: out };
}

/**
 * What the site at `domain` holds on Platform, for the estimate and for publishing: its polls and who
 * may comment, with no member shown in the editor (a draft that did not come from it lists none of them).
 */
async function readPublished(domain: DomainRecord, site: { id: string } | undefined): Promise<Published> {
  const label = normalizeLabel(domain.label);
  if (!site) return { label, polls: new Set(), mode: 'open', members: new Map(), names: new Map(), unpaired: true };
  const slugs = pagePolls().map((poll) => poll.slug);
  const [open, live] = await Promise.all([slugs.length > 0 ? pollsOpen(site.id, slugs) : [], liveModeration(site.id)]);
  return { label, siteId: site.id, polls: new Set(open), mode: live.mode, members: rolesOf(live.records), names: new Map(), unpaired: true };
}

/**
 * After a publish, what Platform holds becomes the editor's and its baseline together. When it held
 * changes made elsewhere that this publish kept, they are read back with names, as opening the site
 * does, so that the next publish does not undo them. A read that does not show what the publish
 * just proved is from a node behind, and is not used. Says what the owner should know, and which content
 * of the editor counts as published: `content`, or what taking on the changes alone made of it.
 */
async function adoptPublished(after: Published, foreign: boolean, asked: ModerationSpec, content: string | undefined): Promise<{ text: string; content: string | undefined }> {
  if (!foreign || !after.siteId) {
    setPublished(after);
    return { text: '', content };
  }
  const spelled = new Map(listedNames().map((name) => [normalizeLabel(name), name]));
  const known = new Map([...after.names].map(([name, identityId]) => [identityId, spelled.get(name) ?? name]));
  const proved = { mode: after.mode, members: [...after.members].map(([identityId, role]) => ({ identityId, role, ...(known.has(identityId) ? { name: known.get(identityId) } : {}) })) };
  const same = (read: typeof proved): boolean => read.mode === after.mode && read.members.length === after.members.size && read.members.every((member) => after.members.get(member.identityId) === member.role);
  const read = await moderationOpen(after.siteId, listedNames()).catch(() => proved);
  const edited = JSON.stringify(pageModeration()) !== JSON.stringify(asked);
  const untouched = siteContent() === content;
  adoptModeration(after.label, after.siteId, after.polls, same(read) ? read : proved);
  const text = ` Who may comment had been changed from another tab or browser, and the editor now shows what Dash Platform holds.${edited ? ' What you changed about it while this was publishing was not kept: make those changes again.' : ''}`;
  return { text, content: untouched ? siteContent() : content };
}

async function publish(): Promise<void> {
  // Everything a publish writes is taken now: the name, the files, the polls and who may comment.
  const signer = writer;
  const destination = chosen;
  const files = bundle;
  const key = social;
  if (!signer || !destination || !files || publishing || working > 0 || pageEditing()) return;
  if (expiring(signer)) {
    $('publish-error').textContent = 'Your wallet sign-in has run out. Sign out, sign in with DashPay again, then publish.';
    return;
  }
  const spec = mode === 'write' ? pageModeration() : undefined;
  const polls = mode === 'write' ? pagePolls() : [];
  const known = publishedFor(destination.label);
  const published = destination.label.toLowerCase();
  const host = `${published}.${GATEWAY}`;
  const url = `https://${host}/`;
  const status = $('publish-status');
  const error = $('publish-error');
  const progress = $<HTMLProgressElement>('progress');
  publishing = true;
  error.textContent = '';
  $('result').hidden = true;
  progress.hidden = false;
  progress.removeAttribute('value');
  live = undefined;
  const content = siteContent();
  const say = (text: string, step?: { done: number; total: number }): void => {
    if (step) {
      progress.max = step.total;
      progress.value = step.done;
    }
    status.textContent = text;
    publishNote?.working(published, text, step);
  };
  const stopped = (title: string, reason: string): void => {
    error.textContent = `${title}: ${reason}`;
    publishNote?.stopped(title, reason);
  };
  say('Checking what is already stored…');
  refresh();
  try {
    const resolved = spec ? await resolveMembers(signer, spec) : [];
    if (spec && !key && moderationChanges(spec, known).writes > 0) {
      throw new Error('who may comment cannot be set with this sign-in, so nothing was published. Sign out, sign in with DashPay again and approve both keys it asks for, then publish.');
    }
    let polled = { text: '', open: [] as string[] };
    let moderation: { text: string; after?: Published; foreign?: boolean } = { text: '' };
    const result = await publishSite(
      signer,
      destination.label,
      files,
      (step) => {
        if (step.step === 'upload') {
          say(`Storing part ${step.done} of ${step.total}…`, step);
        } else if (step.step === 'record') {
          say(`Pointing ${published}.dash at the new site…`);
        }
      },
      {
        fees: currentFees() ?? (await loadFees().then((model) => (setFees(model), model), () => undefined)),
        beforeLive: async (record) => {
          if (!spec) return;
          // Without a baseline, one from who may comment alone: a poll that cannot be read must not stop the publish.
          const base = known?.siteId === record.id ? known : await liveModeration(record.id).then((live): Published => ({ label: normalizeLabel(destination.label), siteId: record.id, polls: new Set(), mode: live.mode, members: rolesOf(live.records), names: new Map(), unpaired: true }));
          polled = await openPolls(record.id, polls, key, say).catch((caught: unknown) => ({ text: ` Its polls were not opened: ${message(caught)} Publish again to try once more.`, open: [...base.polls] }));
          moderation = await applyModeration({ label: published, id: record.id }, spec, resolved, base, key, say);
        },
      },
    );
    const adopted = moderation.after && spec ? await adoptPublished({ ...moderation.after, polls: new Set(polled.open) }, moderation.foreign === true, spec, content) : { text: '', content };
    status.textContent = `Stored ${result.uploaded} new ${result.uploaded === 1 ? 'part' : 'parts'}, reused ${result.reused}. Cost ${formatDash(result.creditsSpent)}.${polled.text}${moderation.text}${adopted.text}`;
    const link = $<HTMLAnchorElement>('result-link');
    link.href = url;
    link.textContent = host;
    $('result').hidden = false;
    publishNote?.published(published, url, `${polled.text}${adopted.text}`);
    live = adopted.content;
    if (label() === published) $('site-status').textContent = `${published}.dash has a site (revision ${result.site.revision}). Publishing again replaces it.`;
    if (signer === writer) {
      autoSignOut.published();
      if (!writer) {
        const open = document.createElement('a');
        open.href = url;
        open.target = '_blank';
        open.rel = 'noopener';
        open.textContent = host;
        $('signed-out').replaceChildren('Published. Open ', open, '. You were signed out; sign in again to publish more changes.');
      }
    }
  } catch (caught) {
    status.textContent = '';
    const keyWorks = signer.keyLimits.bound ? await signer.keyLive().catch(() => true) : true;
    if (signer !== writer) publishNote?.stopped('Publishing stopped', 'you were signed out. What was stored is kept: sign in and publish again to continue from here.');
    else if (!keyWorks) stopped('Publishing stopped', 'your wallet sign-in has ended. Its key was removed in the wallet or replaced by a newer sign-in from this browser. Sign out, then sign in with DashPay again; what was stored is kept.');
    else if ((caught as Error)?.name === 'ModerationConflict') stopped('Not published', `${message(caught)} What was stored is kept.`);
    else stopped('Publishing stopped', `${message(caught)} What was stored is kept, so publishing again continues from here.`);
  } finally {
    publishing = false;
    progress.hidden = true;
    refresh();
    await refreshBalance().catch(() => {});
  }
}

async function manage(button: HTMLButtonElement, action: (writer: EvoWriter, domain: DomainRecord) => Promise<string>): Promise<void> {
  const signer = writer;
  if (!signer || !chosen || publishing || working > 0) return;
  const status = $('manage-status');
  button.disabled = true;
  working += 1;
  refresh();
  status.textContent = 'Working…';
  try {
    const done = await action(signer, chosen);
    if (signer === writer) status.textContent = done;
    await refreshBalance();
  } catch (caught) {
    if (signer === writer) status.textContent = message(caught);
  } finally {
    working -= 1;
    refresh();
  }
}

/** Another page can send a visitor here as `#signin=wallet|key&name=alice`. */
function takeHandoff(): void {
  const wanted = new URLSearchParams(location.hash.slice(1));
  const how = wanted.get('signin');
  if (!how && !wanted.has('name')) return;
  history.replaceState(null, '', location.pathname + location.search);
  wantedName = parseName(wanted.get('name') ?? '')?.normalized;
  const typed = parseName(wanted.get('name') ?? '')?.label;
  if (typed) $<HTMLInputElement>('new-label').value = typed;
  if (typed || how === 'key' || how === 'wallet') $<HTMLDialogElement>('publishing').showModal();
  if (how === 'key') {
    $<HTMLDetailsElement>('key-signin').open = true;
    $('identity').focus();
  } else if (how === 'wallet') {
    void signInWithWallet();
  }
}

function start(): void {
  $('net').textContent = NETWORK;
  $('publish-network').textContent = NETWORK;
  $('net-note').textContent = OPEN ? '' : CLOSED;
  const publishingSheet = $<HTMLDialogElement>('publishing');
  let visits = 0;
  for (const id of ['account', 'review']) $(id).addEventListener('click', () => publishingSheet.showModal());
  for (const sheet of document.querySelectorAll<HTMLDialogElement>('dialog.sheet')) {
    sheet.querySelector('.dismiss')!.addEventListener('click', () => sheet.close());
  }
  publishingSheet.addEventListener('close', () => {
    if (!writer && walletRequest) signOut();
    else if (!writer && session !== restoring) session += 1;
    visits += 1;
    $<HTMLInputElement>('key').value = '';
    $('signin-error').textContent = '';
    const keyButton = $<HTMLButtonElement>('signin-button');
    keyButton.disabled = !OPEN;
    keyButton.textContent = 'Sign in';
    $<HTMLDetailsElement>('key-signin').open = false;
  });
  publishNote = mountPublishNote($('publish-note'), $('review'), $('account'), () => {
    publishingSheet.showModal();
    ['progress', 'publish-error', 'result', 'publish-status'].map($).find((part) => part.getClientRects().length > 0)?.scrollIntoView({ block: 'center' });
  });
  $('phone').addEventListener('click', () => {
    const phone = $('phone');
    phone.setAttribute('aria-pressed', String(phone.getAttribute('aria-pressed') !== 'true'));
  });
  for (const id of ['signin-button', 'wallet-button']) $<HTMLButtonElement>(id).disabled = !OPEN;
  const places = browserFetchers();
  loadOutside(storage('localStorage'));
  mountPageTab({ network: NETWORK, storage: storage('localStorage'), siteName: () => `${label()}.dash`, identity: () => writer?.identityId, places, pollsOpen, moderationOpen, publishing: () => publishing, onChange: refresh });
  onPublishedChange(refresh);
  const price = (file: SiteFile): string | undefined => {
    if (!currentFees()) return 'cost not known yet';
    const costs = platformPrice(file);
    return costs && `about ${costs} on Platform`;
  };
  outsidePanel = mountOutsidePanel($('outside-panel'), { origin: location.origin, price, size: sizeText, fetchers: places });
  onOutsideChange(refresh);

  $<HTMLFormElement>('signin').addEventListener('submit', (event) => {
    event.preventDefault();
    void signIn($<HTMLInputElement>('identity').value, $<HTMLInputElement>('key').value);
  });
  $<HTMLInputElement>('identity-file').addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const attempt = session;
    const visit = visits;
    void file.text().then((text) => {
      if (visit !== visits || attempt !== session) return;
      try {
        const parsed = JSON.parse(text) as { identityId?: string; identityKeys?: Array<{ purpose?: string; securityLevel?: string; privateKeyWif?: string }> };
        const key = ['HIGH', 'CRITICAL'].map((level) => parsed.identityKeys?.find((k) => k.purpose === 'AUTHENTICATION' && k.securityLevel === level)).find(Boolean);
        if (!parsed.identityId || !key?.privateKeyWif) throw new Error('missing');
        $<HTMLInputElement>('identity').value = parsed.identityId;
        return signIn(parsed.identityId, key.privateKeyWif);
      } catch {
        $('signin-error').textContent = 'That file is not an identity file: it needs an identityId and a high or critical authentication key.';
        return undefined;
      }
    });
  });
  $('signout').addEventListener('click', () => signOut('Signed out.'));
  $('auto-signout').hidden = !AUTO_SIGN_OUT;
  if (AUTO_SIGN_OUT) {
    for (const type of ['pointerdown', 'keydown', 'input', 'wheel', 'touchstart']) document.addEventListener(type, () => autoSignOut.activity(), { passive: true, capture: true });
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && autoSignOut.check());
    window.addEventListener('pagehide', (event) => {
      leftSignedIn = writer !== undefined;
      $<HTMLInputElement>('key').value = '';
      // A pending DashPay request survives a hand-off to the wallet app; only a page kept in the
      // back/forward cache, or a signed-in one, is cleared.
      if (leftSignedIn || event.persisted) autoSignOut.left();
    });
    window.addEventListener('pageshow', (event) => {
      if (event.persisted && leftSignedIn) $('signed-out').textContent = 'You were signed out when you left this page. Your draft is kept.';
    });
  }
  $('wallet-button').addEventListener('click', () => void signInWithWallet());
  $('wallet-copy').addEventListener('click', () => void copyRequest());
  $('wallet-cancel').addEventListener('click', () => {
    session += 1;
    cancelWallet();
  });
  $('wallet-origin').textContent = location.host;
  if (__NETWORK__ === 'testnet') $('wallet-testnet').hidden = false;

  $<HTMLFormElement>('register').addEventListener('submit', (event) => {
    event.preventDefault();
    const value = $<HTMLInputElement>('new-label').value.trim().replace(/\.dash$/i, '');
    if (!isValidLabel(value)) {
      $('name-error').textContent = 'A name is 3 to 63 letters, digits or hyphens, and does not start or end with a hyphen.';
      return;
    }
    const button = (event.target as HTMLFormElement).querySelector('button') as HTMLButtonElement;
    void withName((w) => w.registerName(value), button, 'Registering…').then(() => {
      if (chosen?.label.toLowerCase() === value.toLowerCase()) $<HTMLInputElement>('new-label').value = '';
    });
  });
  $<HTMLFormElement>('other').addEventListener('submit', (event) => {
    event.preventDefault();
    const button = (event.target as HTMLFormElement).querySelector('button') as HTMLButtonElement;
    void withName((w) => requireOwnedName(w, $<HTMLInputElement>('other-name').value), button, 'Checking…');
  });

  $('tab-write').addEventListener('click', () => setMode('write'));
  $('tab-upload').addEventListener('click', () => setMode('upload'));

  const drop = $('drop');
  drop.addEventListener('dragover', (event) => {
    event.preventDefault();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('over');
    if (event.dataTransfer) void fromDrop(event.dataTransfer.items).catch((error) => ($('content-error').textContent = message(error)));
  });
  for (const id of ['pick-folder', 'pick-zip']) {
    $<HTMLInputElement>(id).addEventListener('change', (event) => {
      const list = (event.target as HTMLInputElement).files;
      if (list?.length) void fromFileList(list).catch((error) => ($('content-error').textContent = message(error)));
    });
  }

  $<HTMLInputElement>('import-url').value = quietly(() => storage('localStorage')?.getItem(IMPORT_KEY)) ?? '';
  $<HTMLFormElement>('import-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void importFromUrl($<HTMLInputElement>('import-url').value);
  });

  $('publish').addEventListener('click', () => void publish());
  $<HTMLButtonElement>('unpublish').addEventListener('click', (event) => {
    if (!confirm(`Take down the site at ${label()}.dash? The name stays yours.`)) return;
    void manage(event.currentTarget as HTMLButtonElement, async (w, domain) => {
      const removed = await unpublishSite(w, domain.label);
      $('site-status').textContent = `${label()}.dash has no site.`;
      forgetResult();
      return removed ? 'The site is down. Its files stay stored; "Delete files no site uses" removes them for good, at once.' : 'There was no site to take down.';
    });
  });
  $<HTMLButtonElement>('gc').addEventListener('click', (event) => {
    void manage(event.currentTarget as HTMLButtonElement, async (w) => {
      const { deleted, deferredUntil, skipped, failed } = await collectGarbage(w);
      if (deferredUntil !== undefined) return `Nothing deleted yet: a site changed recently, and visitors may still load its previous files. Try again after ${new Date(deferredUntil).toLocaleString()}.`;
      if (skipped) return `Nothing deleted: ${skipped}.`;
      if (failed.length > 0) return `Deleted ${deleted} unused ${deleted === 1 ? 'part' : 'parts'}; ${failed.length} could not be deleted. Try again later.`;
      return deleted === 0 ? 'Nothing to delete: every stored file is in use or was stored too recently.' : `Deleted ${deleted} unused ${deleted === 1 ? 'part' : 'parts'}.`;
    });
  });

  refresh();
  if (__REMEMBER_WALLET__) void resumeWallet();
  takeHandoff();
  const idle = (window as { requestIdleCallback?: (fn: () => void) => void }).requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 1500));
  onFeesChange(refresh);
  idle(() => {
    void loadFees().then(setFees, failFees);
    void loadEvo().then((module) => module.nameRegistrationCredits(networkConfig(NETWORK))).then(
      (credits) => ($('register-cost').textContent = ` Registering a name that needs no vote costs about ${formatDash(credits)}.`),
      () => {},
    );
    void loadConnect().catch(() => {});
  });
}

if (location.protocol === 'http:' && location.hostname === GATEWAY) location.replace(`https:${location.href.slice(5)}`);
else start();
