#!/usr/bin/env node
// Rehearses the dash-sites-social contract (version 2 of the design) on testnet with three
// identities: the owner of the dash-sites contract, who owns a site record; a second identity the
// owner lists as moderator; and a third, a stranger to the site. Every rule of docs/SOCIAL.md is
// tried, accepted and refused, with the consensus code each refusal must carry, and the credits each
// write cost are printed.
//
//   npm run build
//   node scripts/social-rehearsal.mjs register [--readonly]  # registers the contract, prints its id and cost
//   node scripts/social-rehearsal.mjs run [--contract ID]    # the rehearsal
//   node scripts/social-rehearsal.mjs update --contract ID   # tries to update the contract: a read-only one refuses
//
// Identity files (as dash-bridge writes them) default to ~/.local/share/dash-sites/testnet-deployer.identity.json,
// testnet-second.identity.json and rawpath-identity-testnet.json; pass --owner, --other and --stranger to use
// others. Testnet only.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { BatchedTransition, BatchTransition, DataContract, DataContractUpdateTransition, Document, DocumentCreateTransition, DocumentDeleteTransition, DocumentReplaceTransition, PrivateKey } from '@dashevo/evo-sdk';
import { base58 } from '@scure/base';
import { DEPLOYMENTS, normalizeLabel } from '@dash-sites/core';
import { connectSdk, EvoReader, registerContract, signingKey } from '@dash-sites/core/evo';
import { commentsFor, fillSocialSchema, socialConfig, SocialWriter } from '@dash-sites/core/social';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    contract: { type: 'string' },
    readonly: { type: 'boolean', default: false },
    owner: { type: 'string', default: join(homedir(), '.local/share/dash-sites/testnet-deployer.identity.json') },
    other: { type: 'string', default: join(homedir(), '.local/share/dash-sites/testnet-second.identity.json') },
    stranger: { type: 'string', default: join(homedir(), '.local/share/dash-sites/rawpath-identity-testnet.json') },
    site: { type: 'string', default: 'dem02026' },
    'second-site': { type: 'string', default: 'p2p' },
    'close-wait': { type: 'string', default: '240' },
    part: { type: 'string', default: 'all' },
  },
});

const NETWORK = 'testnet';
const DASH = 100_000_000_000;
const SCHEMA = new URL('../contract/dash-sites-social.v2.json', import.meta.url);
const sitesContractId = DEPLOYMENTS[NETWORK].contractId;

function credentials(file, level) {
  let identity;
  try {
    identity = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // The parser's message quotes the file, which holds private keys.
    throw new Error(`${file} is not a readable identity file`);
  }
  const key = identity.identityKeys?.find((k) => k.purpose === 'AUTHENTICATION' && k.securityLevel === level);
  if (!identity.identityId || !key) throw new Error(`${file} has no identity id or no AUTHENTICATION/${level} key`);
  return { identityId: identity.identityId, privateKeyWif: key.privateKeyWif };
}

const dash = (credits) => (Number(credits) / DASH).toFixed(6);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const schemas = () => fillSocialSchema(JSON.parse(readFileSync(SCHEMA, 'utf8')), sitesContractId);

async function settledBalance(reader, identityId, before) {
  let after = before;
  for (let i = 0; i < 12 && after === before; i++) {
    await sleep(1500);
    after = await reader.identityBalance(identityId);
  }
  return after;
}

async function register() {
  const owner = credentials(values.owner, 'CRITICAL');
  const reader = await EvoReader.connect({ network: NETWORK, contractId: sitesContractId });
  const sites = await reader.sdk.contracts.fetch(sitesContractId);
  if (sites.ownerId.toBase58() !== owner.identityId) throw new Error('the owner file is not the owner of the dash-sites contract');
  const before = await reader.identityBalance(owner.identityId);
  const contractId = await registerContract(NETWORK, owner, schemas(), { readonly: values.readonly });
  const after = await settledBalance(reader, owner.identityId, before);
  const stored = await reader.sdk.contracts.fetch(contractId);
  console.log(JSON.stringify({ contractId, owner: owner.identityId, readonly: stored?.toJSON().config?.readonly, credits: String(before - after), dash: dash(before - after) }, null, 2));
}

/** An error reduced to Platform's consensus code and message, without anything a key could leak into. */
function reason(error) {
  const message = String(error?.message ?? error).replace(/\s+/g, ' ');
  const consensus = message.includes('broadcast error: ') ? message.slice(message.lastIndexOf('broadcast error: ') + 17) : message;
  const code = Number.isInteger(error?.code) && error.code > 0 ? error.code : undefined;
  const text = consensus.slice(0, 240);
  return code && !text.startsWith(String(code)) ? `${code}: ${text}` : text;
}

/**
 * Tries to update the contract with one more optional property, which an updatable contract would
 * take. The update is built, signed and sent to one node as is, so that Platform, not the SDK's own
 * checks, judges it.
 */
async function update() {
  if (!values.contract) throw new Error('pass --contract');
  const owner = credentials(values.owner, 'CRITICAL');
  const sdk = await connectSdk({ network: NETWORK, contractId: sitesContractId });
  const stored = await sdk.contracts.fetch(values.contract);
  if (!stored) throw new Error(`no contract ${values.contract}`);
  const json = stored.toJSON();
  const next = structuredClone(json);
  next.version = Number(json.version) + 1;
  next.documentSchemas.comment.properties.note = { type: 'string', maxLength: 10, position: Object.keys(json.documentSchemas.comment.properties).length };
  const { identityKey, signer } = await signingKey(sdk, { network: NETWORK, contractId: '' }, owner, ['CRITICAL']);
  signer.free();
  const privateKey = PrivateKey.fromWIF(owner.privateKeyWif);
  const protocol = (await sdk.protocol.versionUpgradeStateWithProof()).metadata.protocolVersion;
  const reader = await EvoReader.connect({ network: NETWORK, contractId: sitesContractId });
  const before = await reader.identityBalance(owner.identityId);
  console.log(`contract ${values.contract}, version ${json.version}, readonly ${json.config?.readonly}; sending an update to version ${next.version} with one optional property, at protocol ${protocol}`);
  let refused;
  try {
    const nonce = (((await sdk.identities.contractNonce(owner.identityId, values.contract)) ?? 0n) & 0xffffffffffn) + 1n;
    const transition = new DataContractUpdateTransition(DataContract.fromJSON(next, true, protocol), nonce, protocol).toStateTransition();
    transition.sign(privateKey, identityKey);
    await sdk.stateTransitions.broadcastStateTransition(transition, { retries: 0 });
    // The SDK's strict wait refuses a contract update's result as the wrong family, so the stored
    // version, read after the balance settles, says whether it was taken.
    await sdk.stateTransitions.waitForResponse(transition).catch((error) => (refused = reason(error)));
  } catch (error) {
    refused = reason(error);
  } finally {
    privateKey.free();
  }
  const after = await settledBalance(reader, owner.identityId, before);
  const now = Number((await sdk.contracts.fetch(values.contract)).toJSON().version);
  console.log(now > Number(json.version) ? `accepted: the contract is now at version ${now}` : `refused, ${refused}`);
  console.log(`version now ${now}; the attempt cost ${dash(before - after)} DASH`);
}

async function run() {
  const config = socialConfig(NETWORK, values.contract);
  const files = { owner: values.owner, other: values.other, stranger: values.stranger };
  const creds = Object.fromEntries(Object.entries(files).map(([role, file]) => [role, credentials(file, 'HIGH')]));
  const sdk = await connectSdk({ network: NETWORK, contractId: sitesContractId });
  const reader = new EvoReader(sdk, { network: NETWORK, contractId: sitesContractId });
  const fresh = { identityNonceStaleTimeS: 0 };
  const owner = await SocialWriter.on(sdk, config, creds.owner, fresh);
  const other = await SocialWriter.on(sdk, config, creds.other, fresh);
  const stranger = await SocialWriter.on(sdk, config, creds.stranger, fresh);
  const rawKeys = {};
  for (const held of Object.values(creds)) {
    const { identityKey, signer } = await signingKey(sdk, { network: NETWORK, contractId: config.contractId }, held, ['HIGH']);
    signer.free();
    rawKeys[held.identityId] = { identityKey, privateKey: PrivateKey.fromWIF(held.privateKeyWif) };
  }

  const site = (await reader.getName(values.site)).value;
  if (!site?.site || site.domain.ownerId !== owner.identityId) throw new Error(`${values.site}.dash has no site record of the owner identity`);
  const siteId = site.site.id;
  const siteRef = { id: siteId, ownerId: owner.identityId };
  const second = (await reader.getName(values['second-site'])).value;
  if (!second?.site || second.domain.ownerId !== owner.identityId) throw new Error(`${values['second-site']}.dash has no site record of the owner identity`);
  const ownerLabel = site.domain.label;
  const labelOf = async (writer) => {
    const names = await reader.listOwnedNames(writer.identityId);
    if (names.length === 0) throw new Error(`${writer.identityId} owns no name`);
    return names[0].label;
  };
  const otherLabel = await labelOf(other);
  const strangerLabel = await labelOf(stranger);
  const run = Date.now().toString(36);
  const thread = `/rehearsal/${run}`;
  const made = base58.encode(crypto.getRandomValues(new Uint8Array(32)));

  console.log(`contract ${config.contractId} (dash-sites ${sitesContractId}), site ${values.site}.dash ${siteId}`);
  console.log(`owner ${owner.identityId} as ${ownerLabel}.dash; moderator ${other.identityId} as ${otherLabel}.dash; stranger ${stranger.identityId} as ${strangerLabel}.dash; thread ${thread}\n`);

  const rows = [];
  let highest = 0;
  /** A proved balance from a block no older than any read before it, and newer than `after` when given. */
  async function balance(identityId, after = 0) {
    for (let attempt = 0; ; attempt++) {
      const { data, metadata } = await sdk.identities.balanceWithProof(identityId);
      const height = Number(metadata.toJSON().height);
      const later = height >= highest && height > after;
      if (later || attempt >= 20) {
        highest = Math.max(highest, height);
        return { credits: BigInt(data ?? 0n), height, later };
      }
      await sleep(1000);
    }
  }

  /**
   * Runs one write, then reads the payer's balance from a later block, and records the outcome.
   * `expected` is 'accepted', or the consensus error code Platform must refuse the write with: any
   * other failure is an error, not the refusal the rule is about.
   */
  async function step(rule, expected, payer, write) {
    const before = await balance(payer.identityId);
    let outcome = 'accepted';
    let detail = '';
    let value;
    try {
      value = await write();
    } catch (error) {
      detail = reason(error);
      outcome = Number.isInteger(error?.code) && error.code > 0 ? error.code : 'error';
    }
    // Two blocks after the write, so a fee booked a block late is still this step's.
    const written = await balance(payer.identityId, before.height);
    const after = await balance(payer.identityId, written.height);
    // No block after the write was read: the balance may be the one from before it.
    const credits = written.later ? before.credits - after.credits : undefined;
    const row = { rule, expected: expected === 'accepted' ? expected : `refused, ${expected}`, outcome: typeof outcome === 'number' ? `refused, ${outcome}` : outcome, ok: outcome === expected, credits, detail };
    rows.push(row);
    console.log(`${row.ok ? 'ok  ' : 'FAIL'} ${rule}: ${row.outcome}${detail ? ` (${detail})` : ''}, ${credits === undefined ? 'cost not measured' : `${dash(credits)} DASH`}`);
    return value;
  }

  /**
   * A write built and signed here and broadcast as is, so that Platform, not the SDK's checks before
   * sending, judges it: the network refuses it in check_tx, unpaid, or in the block, paid.
   */
  const signed = (writer, transition, nonce) => {
    const stateTransition = BatchTransition.fromBatchedTransitions([new BatchedTransition(transition(nonce).toDocumentTransition())], writer.identityId, 0).toStateTransition();
    const { identityKey, privateKey } = rawKeys[writer.identityId];
    stateTransition.sign(privateKey, identityKey);
    return stateTransition;
  };
  const nextNonce = async (writer) => (((await sdk.identities.contractNonce(writer.identityId, config.contractId)) ?? 0n) & 0xffffffffffn) + 1n;

  async function broadcast(writer, transition) {
    let nonce = await nextNonce(writer);
    for (let attempt = 0; ; attempt++) {
      const stateTransition = signed(writer, transition, nonce);
      try {
        // Sent to one node, without retries: a retry on another node can land the same refused write in a
        // later block. Waiting for the result may ask several.
        await sdk.stateTransitions.broadcastStateTransition(stateTransition, { retries: 0 });
        await sdk.stateTransitions.waitForResponse(stateTransition);
        return;
      } catch (error) {
        // A node behind the last write answers with the nonce that write used.
        if (attempt >= 3 || !/nonce already present(?! in past)/.test(String(error?.message))) throw error;
        nonce++;
      }
    }
  }

  const documentOf = (writer, type, properties) => {
    const base = new Document({ properties: {}, documentTypeName: type, dataContractId: config.contractId, ownerId: writer.identityId });
    return Document.fromObject({ ...base.toObject(), ...properties }, sdk.wasm.version());
  };

  const raw = (writer, type, properties) => broadcast(writer, (identityContractNonce) => new DocumentCreateTransition({ document: documentOf(writer, type, properties), identityContractNonce }));

  /** A replace of `documentId` signed by `writer`, whoever owns it. */
  async function replace(writer, type, documentId, change) {
    const stored = await sdk.documents.get(config.contractId, type, documentId);
    if (!stored) throw new Error(`no ${type} ${documentId}`);
    // The transition raises the revision itself, from the one the document carries.
    const document = Document.fromObject({ ...stored.toObject(), ...change, $ownerId: writer.identityId, $revision: BigInt(stored.revision ?? 1) }, sdk.wasm.version());
    await broadcast(writer, (identityContractNonce) => new DocumentReplaceTransition({ document, identityContractNonce }));
  }

  /** A delete of `documentId` signed by `writer`, whoever owns it. */
  async function remove(writer, type, documentId) {
    const stored = await sdk.documents.get(config.contractId, type, documentId);
    if (!stored) throw new Error(`no ${type} ${documentId}`);
    const document = Document.fromObject({ ...stored.toObject(), $ownerId: writer.identityId }, sdk.wasm.version());
    await broadcast(writer, (identityContractNonce) => new DocumentDeleteTransition({ document, identityContractNonce }));
  }

  const name = (label) => ({ normalizedParentDomainName: 'dash', normalizedLabel: normalizeLabel(label), label });
  const siteBytes = base58.decode(siteId);
  const decision = (writer, target, state, member) => raw(writer, 'decision', { site: siteBytes, ...target, state, v: 1, ...(member ? { member: bytes(member) } : {}) });

  /**
   * A role change as two writes sent one after the other without waiting for the first: the delete of
   * `current` and the create of a record in `role`, at consecutive nonces, so that they can land in one
   * block. Resolves with what each answer was, and the block the new record was written in.
   */
  async function deleteAndCreate(current, identityId, role) {
    const stored = await sdk.documents.get(config.contractId, 'member', current);
    const nonce = await nextNonce(owner);
    const gone = signed(owner, (identityContractNonce) => new DocumentDeleteTransition({ document: stored, identityContractNonce }), nonce);
    const made = signed(owner, (identityContractNonce) => new DocumentCreateTransition({ document: documentOf(owner, 'member', { site: siteBytes, identity: bytes(identityId), role, v: 1 }), identityContractNonce }), nonce + 1n);
    const settle = (transition) => sdk.stateTransitions.broadcastStateTransition(transition, { retries: 0 }).then(() => sdk.stateTransitions.waitForResponse(transition)).then(() => 'accepted', (error) => `refused, ${reason(error)}`);
    const sent = (await balance(owner.identityId)).height;
    const [deleted, created] = await Promise.all([settle(gone), sleep(50).then(() => settle(made))]);
    await sleep(3000);
    const record = (await owner.listMembers(siteId)).value.find((m) => m.identityId === identityId);
    const document = record ? await sdk.documents.get(config.contractId, 'member', record.id) : undefined;
    const height = document?.toJSON?.().$createdAtBlockHeight ?? document?.createdAtBlockHeight;
    return { deleted, created, record, height: height === undefined ? undefined : Number(height), sent };
  }
  const bytes = (value) => base58.decode(value);
  const comment = (writer, label, extra = {}) => raw(writer, 'comment', { site: siteBytes, thread, ...name(label), text: 'x', v: 1, ...extra });

  /** Short names for the comments of the thread, so that what each viewer sees can be written down. */
  const tags = new Map();
  const tag = (name, id) => {
    if (id) tags.set(id, name);
    return id;
  };

  /**
   * What each identity sees of the thread now, from proved reads only, checked against `expected`:
   * for the stranger, the second identity and a visitor who is not signed in, the comments they are
   * shown in thread order, each as `tag:status`. A difference is a failed row.
   */
  async function seen(label, expected) {
    const moderation = (await owner.moderation(siteRef)).value;
    const comments = (await owner.listComments(siteId, thread, { order: 'asc' })).value;
    const decisions = (await owner.decisions(siteId, { comments: comments.items.map((c) => c.id), authors: comments.items.map((c) => c.authorId) })).value;
    const summary = (viewer) => commentsFor(moderation, comments.items, decisions, viewer).map((j) => `${tags.get(j.comment.id) ?? j.comment.id.slice(0, 6)}:${j.status}`);
    const got = { stranger: summary(stranger.identityId), second: summary(other.identityId), nobody: summary(undefined) };
    const ok = Object.keys(expected).every((viewer) => got[viewer].join(' ') === expected[viewer].join(' '));
    const show = (views) => Object.entries(views).map(([viewer, list]) => `${viewer}: ${list.join(' ') || 'nothing'}`).join(' | ');
    const row = { rule: `what each viewer sees: ${label}`, expected: show(expected), outcome: ok ? 'as expected' : show(got), ok, credits: 0n, detail: `mode ${moderation.mode}, ${moderation.moderators.size} moderator(s), ${moderation.commenters.size} commenter(s), ${comments.newer} comment(s) in a newer format, ${decisions.length} decision(s) read` };
    rows.push(row);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${row.rule}\n    ${ok ? row.expected : `expected ${row.expected}\n    got      ${row.outcome}`}`);
  }

  /** A check of a proved read that is not a write. */
  function check(rule, ok, detail) {
    rows.push({ rule, expected: 'as expected', outcome: ok ? 'as expected' : 'different', ok, credits: 0n, detail });
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${rule}: ${detail}`);
  }

  function finish() {
    for (const writer of [owner, other, stranger]) writer.forget();
    for (const { privateKey } of Object.values(rawKeys)) privateKey.free();
    console.log('\n| # | Write or read | Expected | Platform or reader | DASH | Detail |\n| --- | --- | --- | --- | --- | --- |');
    rows.forEach((row, index) => console.log(`| ${index + 1} | ${row.rule} | ${row.expected} | ${row.outcome}${row.ok ? '' : ' (UNEXPECTED)'} | ${row.credits === undefined ? 'not measured' : row.credits === 0n && row.outcome === 'as expected' ? '' : dash(row.credits)} | ${row.detail.replace(/\|/g, '\\|')} |`));
    const failed = rows.filter((row) => !row.ok);
    console.log(failed.length === 0 ? '\nEvery rule held, and every viewer saw what they should.' : `\n${failed.length} row(s) did not hold.`);
    process.exit(failed.length === 0 ? 0 : 1);
  }

  const memberOf = async (identityId) => (await owner.listMembers(siteId)).value.find((m) => m.identityId === identityId);

  /** The votes, a vote in a newer format, and what a reader of version 1 counts of them. */
  async function votes(poll, voters) {
    for (const [writer, label, choice] of voters) await step(`vote for option ${choice}`, 'accepted', writer, () => writer.vote(poll, choice, label));
    await step('vote in format version 2, which the contract takes and readers of version 1 do not count', 'accepted', other, () => raw(other, 'vote', { poll: bytes(poll.id), choice: 0, ...name(otherLabel), v: 2 }));
    const expected = poll.options.map((_, choice) => voters.filter(([, , chosen]) => chosen === choice).length);
    const tally = await owner.tally(poll);
    check('a reader of version 1 counts only version 1 votes', JSON.stringify(tally.value.counts) === JSON.stringify(expected), `tally ${JSON.stringify(tally.value.counts)} at block ${tally.meta.height}, expected ${JSON.stringify(expected)}`);
    const [vote, voted] = await Promise.all([owner.voteOf(poll.id, other.identityId), owner.hasVoted(poll.id, other.identityId)]);
    check('the voter in version 2 has voted, in a format this reader does not read', vote.value === undefined && voted.value === true, `voteOf ${vote.value ? 'a vote' : 'nothing'}, hasVoted ${voted.value}`);
    await step('second vote by the same identity, in another version', 40105, other, () => raw(other, 'vote', { poll: bytes(poll.id), choice: 1, ...name(otherLabel), v: 1 }));
  }

  if (values.part === 'rest') {
    // On the read-only contract: one write of every kind, and the rules a reader relies on most, so
    // that the locked contract is shown to behave as the updatable copy did, with costs.
    const c1 = tag('c1', await step('comment by a stranger', 'accepted', stranger, () => stranger.postComment({ siteId, thread, label: strangerLabel, text: 'A stranger comments.' })));
    await step('comment under a name the author does not own', 40127, stranger, () => comment(stranger, ownerLabel));
    const s1 = await step('settings by the site owner: approve before showing', 'accepted', owner, () => owner.setMode(siteId, 'approve'));
    await step('a stranger replaces the owner\'s settings', 40102, stranger, () => replace(stranger, 'settings', s1, { mode: 0 }));
    const c2 = tag('c2', await step('comment by a stranger under approve', 'accepted', stranger, () => stranger.postComment({ siteId, thread, label: strangerLabel, text: 'Waiting.' })));
    await seen('approve, no members', { stranger: ['c1:waiting', 'c2:waiting'], second: [], nobody: [] });
    const m1 = await step('the owner lists the second identity as moderator', 'accepted', owner, () => owner.putMember(siteId, other.identityId, 'moderator'));
    await step('a replace that changes whom a member names', 10404, owner, () => replace(owner, 'member', m1, { identity: bytes(stranger.identityId) }));
    await step('a replace that changes a member\'s role', 10404, owner, () => replace(owner, 'member', m1, { role: 2 }));
    await step('decision by a stranger', 40120, stranger, () => raw(stranger, 'decision', { site: siteBytes, comment: bytes(c1), state: 2, v: 1 }));
    await step('decision naming someone else\'s member record', 40127, owner, () => decision(owner, { comment: bytes(c1) }, 1, m1));
    await step('a moderator\'s decision that names no member record: Platform takes it', 'accepted', other, () => decision(other, { comment: bytes(c2) }, 2));
    await seen('a moderator\'s decision without their member record does not count', { stranger: ['c1:waiting', 'c2:waiting'], second: ['c1:waiting', 'c2:waiting'], nobody: [] });
    const d1 = await step('the moderator hides the stranger\'s comment', 'accepted', other, () => other.decide(siteId, { commentId: c1 }, 'hide'));
    await step('the moderator approves the other comment, writing over the decision without a member record', 'accepted', other, () => other.decide(siteId, { commentId: c2 }, 'show'));
    await seen('one hidden, one approved', { stranger: ['c1:hidden', 'c2:shown'], second: ['c1:hidden', 'c2:shown'], nobody: ['c2:shown'] });
    await step('the owner makes the moderator a commenter (a delete and a create)', 'accepted', owner, async () => owner.putMember(siteId, other.identityId, 'commenter', await memberOf(other.identityId)));
    await step('a commenter changes a decision made as moderator', 40127, other, () => replace(other, 'decision', d1, { state: 2 }));
    await step('the owner makes the commenter a moderator again', 'accepted', owner, async () => owner.putMember(siteId, other.identityId, 'moderator', await memberOf(other.identityId)));
    await seen('appointed again: decisions of the earlier term do not count', { stranger: ['c1:waiting', 'c2:waiting'], second: ['c1:waiting', 'c2:waiting'], nobody: [] });
    await step('a decision of the earlier term, changed without naming the new member record', 40120, other, () => replace(other, 'decision', d1, { state: 2 }));
    await step('the moderator hides it again, naming the new member record', 'accepted', other, () => other.decide(siteId, { commentId: c1 }, 'hide'));
    await seen('decided again in the new term', { stranger: ['c1:hidden', 'c2:waiting'], second: ['c1:hidden', 'c2:waiting'], nobody: [] });
    await step('the owner turns on invited commenters only', 'accepted', owner, () => owner.setMode(siteId, 'invited'));
    await step('comment by a stranger under invited', 10422, stranger, () => comment(stranger, strangerLabel, { text: 'Not invited.' }));
    await step('the owner mutes the stranger', 'accepted', owner, () => owner.decide(siteId, { authorId: stranger.identityId }, 'hide'));
    await seen('muted by the owner', { stranger: ['c1:hidden', 'c2:hidden'], second: ['c1:hidden', 'c2:hidden'], nobody: [] });
    await step('the owner removes the member', 'accepted', owner, async () => owner.removeMember((await memberOf(other.identityId)).id));
    await step('a removed moderator changes their decision', 40120, other, () => replace(other, 'decision', d1, { state: 2 }));
    await step('a removed moderator deletes their own decision', 'accepted', other, () => other.withdraw(d1));
    await step('the owner opens comments again', 'accepted', owner, () => owner.setMode(siteId, 'open'));
    const slug = `rehearsal-${run}`;
    await step('poll by the site owner', 'accepted', owner, () => owner.createPoll({ siteId, slug, question: 'Does the rehearsal pass?', options: ['yes', 'no'] }));
    await votes((await owner.getPoll(siteId, slug)).value, [[stranger, strangerLabel, 1]]);
    await step('delete someone else\'s comment', 40102, owner, () => remove(owner, 'comment', c1));
    await step('delete own comment', 'accepted', stranger, () => stranger.deleteComment(c1));
    return finish();
  }

  // A copy rehearsed before still holds what the last run left: the site starts with no settings and no members.
  const left = await owner.getSettings(siteId);
  if (left.value) await remove(owner, 'settings', left.value.id);
  for (const member of (await owner.listMembers(siteId)).value) await owner.removeMember(member.id);
  if (left.value) console.log('  cleared the settings a run before left\n');

  // Comments, with no settings: the site is open.
  const c1 = tag('c1', await step('comment by a stranger on a site record that exists, under their own name', 'accepted', stranger, () => stranger.postComment({ siteId, thread, label: strangerLabel, text: 'A stranger comments.' })));
  await step('comment on a made-up site id', 40120, stranger, () => comment(stranger, strangerLabel, { site: bytes(made) }));
  await step('comment under a name the author does not own', 40127, stranger, () => comment(stranger, ownerLabel));
  await step('comment whose label is not the spelling of the name', 10422, stranger, () => comment(stranger, strangerLabel, { label: `${strangerLabel}x` }));
  const c2 = tag('c2', await step('reply in the same thread, by the site owner', 'accepted', owner, () => owner.postComment({ siteId, thread, label: ownerLabel, text: 'The owner replies.', replyTo: c1 })));
  await step('reply naming a comment of another thread', 40127, stranger, () => comment(stranger, strangerLabel, { thread: `${thread}/other`, replyTo: bytes(c1) }));
  await step('reply to a comment that does not exist', 40120, stranger, () => comment(stranger, strangerLabel, { replyTo: bytes(made) }));
  await step('comment in format version 2, which the contract takes and readers of version 1 skip', 'accepted', stranger, () => comment(stranger, strangerLabel, { text: 'From a later version.', v: 2 }));
  await step('comment in format version 256', 10101, stranger, () => comment(stranger, strangerLabel, { v: 256 }));
  await step('comment over 5120 bytes of UTF-8', 10417, stranger, () => comment(stranger, strangerLabel, { text: '中'.repeat(1707) }));
  await step('edit a comment', 10404, stranger, () => replace(stranger, 'comment', c1, { text: 'edited' }));
  const elsewhere = await step('comment on another site of the same owner', 'accepted', stranger, () => stranger.postComment({ siteId: second.site.id, thread, label: strangerLabel, text: 'On the other site.' }));
  const all = (list) => ({ stranger: list, second: list, nobody: list });
  await seen('open, no settings', all(['c1:shown', 'c2:shown']));

  // Settings.
  await step('settings by someone other than the site owner', 40127, other, () => raw(other, 'settings', { site: siteBytes, mode: 1, v: 1 }));
  const s1 = await step('settings by the site owner: approve before showing', 'accepted', owner, () => owner.setMode(siteId, 'approve'));
  await step('a second settings record for the same site', 40105, owner, () => raw(owner, 'settings', { site: siteBytes, mode: 0, v: 1 }));
  await step('settings for a site record that does not exist', 40120, owner, () => raw(owner, 'settings', { site: bytes(made), mode: 0, v: 1 }));
  await step('a stranger replaces the owner\'s settings', 40102, stranger, () => replace(stranger, 'settings', s1, { mode: 0 }));
  await step('a stranger deletes the owner\'s settings', 40102, stranger, () => remove(stranger, 'settings', s1));
  await step('settings with a mode beyond one byte', 10101, owner, () => replace(owner, 'settings', s1, { mode: 256 }));
  const c3 = tag('c3', await step('comment by a stranger under approve: Platform takes it, readers hold it back', 'accepted', stranger, () => stranger.postComment({ siteId, thread, label: strangerLabel, text: 'Waiting for approval.' })));
  await seen('approve, no members', { stranger: ['c1:waiting', 'c2:shown', 'c3:waiting'], second: ['c2:shown'], nobody: ['c2:shown'] });

  // Members.
  await step('member listed by someone other than the site owner', 40127, stranger, () => raw(stranger, 'member', { site: siteBytes, identity: bytes(stranger.identityId), role: 1, v: 1 }));
  const m1 = await step('the owner lists the second identity as moderator', 'accepted', owner, () => owner.putMember(siteId, other.identityId, 'moderator'));
  await step('the same identity listed twice', 40105, owner, () => raw(owner, 'member', { site: siteBytes, identity: bytes(other.identityId), role: 2, v: 1 }));
  await step('a member that is not an identity', 40120, owner, () => raw(owner, 'member', { site: siteBytes, identity: bytes(made), role: 2, v: 1 }));
  await step('a replace that changes whom a member names', 10404, owner, () => replace(owner, 'member', m1, { identity: bytes(stranger.identityId) }));
  await step('a replace that changes a member\'s role, which only a delete and a create can', 10404, owner, () => replace(owner, 'member', m1, { role: 2 }));
  await step('a stranger deletes a member', 40102, stranger, () => remove(stranger, 'member', m1));

  // Decisions.
  await step('decision by a stranger', 40120, stranger, () => raw(stranger, 'decision', { site: siteBytes, comment: bytes(c3), state: 2, v: 1 }));
  const d1 = await step('the moderator approves the waiting comment', 'accepted', other, () => other.decide(siteId, { commentId: c3 }, 'show'));
  await seen('approved by the moderator', { stranger: ['c1:waiting', 'c2:shown', 'c3:shown'], second: ['c1:waiting', 'c2:shown', 'c3:shown'], nobody: ['c2:shown', 'c3:shown'] });
  await step('a second decision by the same writer on the same comment', 40105, other, () => raw(other, 'decision', { site: siteBytes, comment: bytes(c3), state: 1, v: 1 }));
  await step('the moderator changes the approval to a hide', 'accepted', other, () => other.decide(siteId, { commentId: c3 }, 'hide'));
  await seen('hidden by the moderator', { stranger: ['c1:waiting', 'c2:shown', 'c3:hidden'], second: ['c1:waiting', 'c2:shown', 'c3:hidden'], nobody: ['c2:shown'] });
  const d2 = await step('the owner shows it again, over the moderator\'s hide', 'accepted', owner, () => owner.decide(siteId, { commentId: c3 }, 'show'));
  await seen('shown by the owner', { stranger: ['c1:waiting', 'c2:shown', 'c3:shown'], second: ['c1:waiting', 'c2:shown', 'c3:shown'], nobody: ['c2:shown', 'c3:shown'] });
  await step('decision naming both a comment and an author', 10422, other, () => raw(other, 'decision', { site: siteBytes, comment: bytes(c1), author: bytes(stranger.identityId), state: 1, v: 1 }));
  await step('decision naming neither a comment nor an author', 10422, other, () => raw(other, 'decision', { site: siteBytes, state: 1, v: 1 }));
  await step('decision that names a thread, which the type does not have', 10101, other, () => raw(other, 'decision', { site: siteBytes, thread, comment: bytes(c1), state: 1, v: 1 }));
  await step('decision, on one site, about a comment of another site', 40127, owner, () => raw(owner, 'decision', { site: siteBytes, comment: bytes(elsewhere), state: 1, v: 1 }));
  await step('decision about a comment that does not exist', 40120, owner, () => raw(owner, 'decision', { site: siteBytes, comment: bytes(made), state: 1, v: 1 }));

  // A moderator's decision names their member record: their own, on this site, as moderator.
  await step('decision naming someone else\'s member record', 40127, owner, () => decision(owner, { comment: bytes(c1) }, 1, m1));
  const elsewhereMember = await step('the owner lists the second identity as moderator of the other site', 'accepted', owner, () => owner.putMember(second.site.id, other.identityId, 'moderator'));
  await step('decision naming the moderator\'s member record of another site', 40127, other, () => decision(other, { comment: bytes(c1) }, 1, elsewhereMember));
  await step('the owner takes the second identity off the other site', 'accepted', owner, () => owner.removeMember(elsewhereMember));
  const self = await step('the owner lists themselves as a commenter', 'accepted', owner, () => owner.putMember(siteId, owner.identityId, 'commenter'));
  await step('decision naming a commenter\'s member record', 40127, owner, () => decision(owner, { comment: bytes(c1) }, 1, self));
  await step('the owner takes themselves off the list', 'accepted', owner, () => owner.removeMember(self));
  await step('decision naming a member record that does not exist', 40120, other, () => decision(other, { comment: bytes(c1) }, 1, made));
  await step('a moderator\'s hide that names no member record: Platform takes it', 'accepted', other, () => decision(other, { comment: bytes(c1) }, 1));
  await seen('a moderator\'s hide without their member record does not count', { stranger: ['c1:waiting', 'c2:shown', 'c3:shown'], second: ['c1:waiting', 'c2:shown', 'c3:shown'], nobody: ['c2:shown', 'c3:shown'] });
  const mute = await step('the moderator mutes the stranger', 'accepted', other, () => other.decide(siteId, { authorId: stranger.identityId }, 'hide'));
  await seen('stranger muted by the moderator: the owner\'s show still wins on c3', { stranger: ['c1:hidden', 'c2:shown', 'c3:shown'], second: ['c1:hidden', 'c2:shown', 'c3:shown'], nobody: ['c2:shown', 'c3:shown'] });
  await step('a stranger deletes the moderator\'s decision', 40102, stranger, () => remove(stranger, 'decision', mute));
  await step('a stranger replaces the moderator\'s decision', 40102, stranger, () => replace(stranger, 'decision', mute, { state: 2 }));
  await step('the moderator unmutes (deletes the decision)', 'accepted', other, () => other.withdraw(mute));

  // Roles: a commenter may comment under every mode, and may not decide.
  await step('the owner makes the moderator a commenter (a delete and a create)', 'accepted', owner, async () => owner.putMember(siteId, other.identityId, 'commenter', await memberOf(other.identityId)));
  await step('decision by a commenter', 40127, other, () => raw(other, 'decision', { site: siteBytes, comment: bytes(c2), state: 1, v: 1 }));
  await step('a commenter changes a decision made as moderator', 40127, other, () => replace(other, 'decision', d1, { state: 2 }));

  // Invited.
  await step('the owner turns on invited commenters only', 'accepted', owner, () => owner.setMode(siteId, 'invited'));
  await step('comment by a stranger under invited', 10422, stranger, () => comment(stranger, strangerLabel, { text: 'Not invited.' }));
  await step('reply by a stranger under invited', 10422, stranger, () => comment(stranger, strangerLabel, { text: 'Not invited.', replyTo: bytes(c1) }));
  tag('c4', await step('comment by an invited commenter', 'accepted', other, () => other.postComment({ siteId, thread, label: otherLabel, text: 'An invited commenter.' })));
  tag('c5', await step('comment by the site owner under invited', 'accepted', owner, () => owner.postComment({ siteId, thread, label: ownerLabel, text: 'The owner, under invited.' })));
  await step('comment under invited on another site of the same owner, which is open', 'accepted', stranger, () => stranger.postComment({ siteId: second.site.id, thread, label: strangerLabel, text: 'Open over there.' }));
  await step('the owner makes the commenter a moderator again', 'accepted', owner, async () => owner.putMember(siteId, other.identityId, 'moderator', await memberOf(other.identityId)));
  await step('a moderator appointed again changes a decision of the earlier term without naming the new record', 40120, other, () => replace(other, 'decision', d1, { state: 2 }));
  tag('c6', await step('comment by a moderator under invited', 'accepted', other, () => other.postComment({ siteId, thread, label: otherLabel, text: 'A moderator, under invited.' })));
  await seen('invited', { stranger: ['c1:waiting', 'c2:shown', 'c3:shown', 'c4:shown', 'c5:shown', 'c6:shown'], second: ['c1:waiting', 'c2:shown', 'c3:shown', 'c4:shown', 'c5:shown', 'c6:shown'], nobody: ['c2:shown', 'c3:shown', 'c4:shown', 'c5:shown', 'c6:shown'] });
  await step('the owner goes back to approve', 'accepted', owner, () => owner.setMode(siteId, 'approve'));
  tag('c7', await step('comment by a stranger under approve again', 'accepted', stranger, () => stranger.postComment({ siteId, thread, label: strangerLabel, text: 'Approve again.' })));

  // A moderator taken off the list, and appointed again.
  const h1 = await step('the moderator hides the stranger\'s first comment, writing over their hide without a member record', 'accepted', other, () => other.decide(siteId, { commentId: c1 }, 'hide'));
  await seen('before removing the moderator', { stranger: ['c1:hidden', 'c2:shown', 'c3:shown', 'c4:shown', 'c5:shown', 'c6:shown', 'c7:waiting'], second: ['c1:hidden', 'c2:shown', 'c3:shown', 'c4:shown', 'c5:shown', 'c6:shown', 'c7:waiting'], nobody: ['c2:shown', 'c3:shown', 'c4:shown', 'c5:shown', 'c6:shown'] });
  await step('the owner removes the moderator', 'accepted', owner, async () => owner.removeMember((await memberOf(other.identityId)).id));
  await seen('after removing the moderator: their decisions stop counting, their comments wait', { stranger: ['c1:waiting', 'c2:shown', 'c3:shown', 'c5:shown', 'c7:waiting'], second: ['c2:shown', 'c3:shown', 'c4:waiting', 'c5:shown', 'c6:waiting'], nobody: ['c2:shown', 'c3:shown', 'c5:shown'] });
  await step('decision by a removed moderator', 40120, other, () => raw(other, 'decision', { site: siteBytes, comment: bytes(c2), state: 1, v: 1 }));
  await step('a removed moderator changes their decision', 40120, other, () => replace(other, 'decision', h1, { state: 2 }));
  await step('the owner appoints the same identity moderator again', 'accepted', owner, () => owner.putMember(siteId, other.identityId, 'moderator'));
  await seen('appointed again: the hide of the earlier term does not come back', { stranger: ['c1:waiting', 'c2:shown', 'c3:shown', 'c4:shown', 'c5:shown', 'c6:shown', 'c7:waiting'], second: ['c1:waiting', 'c2:shown', 'c3:shown', 'c4:shown', 'c5:shown', 'c6:shown', 'c7:waiting'], nobody: ['c2:shown', 'c3:shown', 'c4:shown', 'c5:shown', 'c6:shown'] });
  await step('the moderator hides it again, in the new term', 'accepted', other, () => other.decide(siteId, { commentId: c1 }, 'hide'));
  await seen('decided again in the new term', { stranger: ['c1:hidden', 'c2:shown', 'c3:shown', 'c4:shown', 'c5:shown', 'c6:shown', 'c7:waiting'], second: ['c1:hidden', 'c2:shown', 'c3:shown', 'c4:shown', 'c5:shown', 'c6:shown', 'c7:waiting'], nobody: ['c2:shown', 'c3:shown', 'c4:shown', 'c5:shown', 'c6:shown'] });
  await step('the owner removes the moderator again', 'accepted', owner, async () => owner.removeMember((await memberOf(other.identityId)).id));
  await step('a removed moderator deletes their own decision', 'accepted', other, () => other.withdraw(h1));
  await step('the owner opens comments again', 'accepted', owner, () => owner.setMode(siteId, 'open'));
  await step('the owner withdraws the decision on the formerly waiting comment', 'accepted', owner, () => owner.withdraw(d2));
  await seen('open again, with no decisions', all(['c1:shown', 'c2:shown', 'c3:shown', 'c4:shown', 'c5:shown', 'c6:shown', 'c7:shown']));

  // A role change sent as a delete and a create without waiting between them.
  const listed = await step('the owner lists the second identity as commenter', 'accepted', owner, () => owner.putMember(siteId, other.identityId, 'commenter'));
  const swap = await deleteAndCreate(listed, other.identityId, 1);
  const swapped = swap.deleted === 'accepted' && swap.created === 'accepted' ? swap.record?.role === 'moderator' : swap.deleted === 'accepted' && /40105/.test(swap.created) && !swap.record;
  check('a delete and a create of one identity\'s member record, sent one after the other without waiting', swapped, `delete ${swap.deleted}; create ${swap.created}; the identity is now ${swap.record ? `${swap.record.role ?? 'listed'} (record written at block ${swap.height}; both were sent after block ${swap.sent})` : 'not listed'}`);
  if (swap.record) await step('the owner takes the second identity off the list', 'accepted', owner, () => owner.removeMember(swap.record.id));

  // Polls.
  const slug = `rehearsal-${run}`;
  const p1 = await step('poll by the site owner', 'accepted', owner, () => owner.createPoll({ siteId, slug, question: 'Does the rehearsal pass?', options: ['yes', 'no'] }));
  await step('poll with a slug the site already has', 40105, owner, () => raw(owner, 'poll', { site: siteBytes, slug, question: 'again', options: ['a', 'b'], v: 1 }));
  await step('poll by someone other than the site owner', 40127, other, () => raw(other, 'poll', { site: siteBytes, slug: `${slug}-other`, question: 'q', options: ['a', 'b'], v: 1 }));
  const closesAt = Date.now() + Number(values['close-wait']) * 1000;
  const p2 = await step('poll that closes, by the site owner', 'accepted', owner, () => owner.createPoll({ siteId, slug: `${slug}-closes`, question: 'Closes soon?', options: ['a', 'b'], closesAt }));
  const poll2 = (await owner.getPoll(siteId, `${slug}-closes`)).value;
  await step('vote before closesAt', 'accepted', owner, () => owner.vote(poll2, 1, ownerLabel));
  await step('edit a poll', 10404, owner, () => replace(owner, 'poll', p1, { question: 'changed' }));
  await step('delete a poll', 10404, owner, () => remove(owner, 'poll', p1));

  // Votes.
  const poll1 = (await owner.getPoll(siteId, slug)).value;
  await votes(poll1, [
    [stranger, strangerLabel, 1],
    [owner, ownerLabel, 0],
  ]);
  const v1 = (await owner.voteOf(p1, stranger.identityId)).value?.id;
  await step('vote on a made-up poll', 40120, stranger, () => raw(stranger, 'vote', { poll: bytes(made), choice: 0, ...name(strangerLabel), v: 1 }));
  await step('vote for an option the poll does not have', 10422, stranger, () => raw(stranger, 'vote', { poll: bytes(p2), choice: 2, ...name(strangerLabel), v: 1 }));
  await step('vote under a name the voter does not own', 40127, stranger, () => raw(stranger, 'vote', { poll: bytes(p2), choice: 0, ...name(ownerLabel), v: 1 }));
  await step('edit a vote', 10404, stranger, () => replace(stranger, 'vote', v1, { choice: 0 }));
  await step('delete a vote', 10404, stranger, () => remove(stranger, 'vote', v1));

  // Reads.
  const count = await owner.countComments(siteId, thread);
  const asc = await owner.listComments(siteId, thread, { order: 'asc' });
  const desc = await owner.listComments(siteId, thread, { order: 'desc', limit: 1 });
  const recent = await owner.recentComments(siteId, { limit: 5 });
  const mine = await owner.commentsBy(stranger.identityId, { limit: 5 });
  check('the thread\'s count holds every comment, the one in a newer format included', count.value === asc.value.items.length + asc.value.newer && asc.value.newer === 1, `count ${count.value}; asc ${asc.value.items.length} (+${asc.value.newer} newer); desc first ${desc.value.items[0]?.id.slice(0, 6)} next ${desc.value.next?.slice(0, 12)}; recent on site ${recent.value.items.length}; by stranger ${mine.value.items.length}`);

  const wait = closesAt - Date.now() + 10_000;
  if (wait > 0) {
    console.log(`  waiting ${Math.round(wait / 1000)} s for the poll to close`);
    await sleep(wait);
  }
  await step('vote at or after closesAt', 10422, stranger, () => raw(stranger, 'vote', { poll: bytes(p2), choice: 0, ...name(strangerLabel), v: 1 }));
  const closed = await owner.tally(poll2);
  check('a closed poll\'s tally is final', closed.value.closed && JSON.stringify(closed.value.counts) === '[0,1]', `tally ${JSON.stringify(closed.value.counts)}, closed ${closed.value.closed}`);

  // Deletes.
  await step('delete someone else\'s comment', 40102, stranger, () => remove(stranger, 'comment', c2));
  await step('delete own comment', 'accepted', stranger, () => stranger.deleteComment(c1));
  const after = (await owner.countComments(siteId, thread)).value;
  check('a deleted comment leaves the count', after === count.value - 1, `count after the delete: ${after}`);

  finish();
}

const command = positionals[0];
if (command === 'register') await register();
else if (command === 'run') await run();
else if (command === 'update') await update();
else {
  console.error('usage: social-rehearsal.mjs register [--readonly] | run [--contract ID] | update --contract ID');
  process.exit(2);
}
process.exit(0);
