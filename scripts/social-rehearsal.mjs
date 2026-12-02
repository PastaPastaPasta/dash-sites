#!/usr/bin/env node
// Rehearses the dash-sites-social contract on testnet with two identities: the owner of the
// dash-sites contract, who owns a site record, and a second identity that owns a DPNS name. Every
// rule of docs/SOCIAL.md is tried, accepted and refused, and the credits each write cost are printed.
//
//   npm run build
//   node scripts/social-rehearsal.mjs register            # registers the contract, prints its id and cost
//   node scripts/social-rehearsal.mjs run [--contract ID] # the rehearsal
//
// Identity files (as dash-bridge writes them) default to ~/.local/share/dash-sites/testnet-deployer.identity.json
// and testnet-second.identity.json; pass --owner and --other to use others. Testnet only.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { BatchedTransition, BatchTransition, Document, DocumentCreateTransition, DocumentDeleteTransition, DocumentReplaceTransition, PrivateKey } from '@dashevo/evo-sdk';
import { base58 } from '@scure/base';
import { DEPLOYMENTS, normalizeLabel } from '@dash-sites/core';
import { connectSdk, EvoReader, registerContract, signingKey } from '@dash-sites/core/evo';
import { fillSocialSchema, socialConfig, SocialWriter } from '@dash-sites/core/social';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    contract: { type: 'string' },
    owner: { type: 'string', default: join(homedir(), '.local/share/dash-sites/testnet-deployer.identity.json') },
    other: { type: 'string', default: join(homedir(), '.local/share/dash-sites/testnet-second.identity.json') },
    site: { type: 'string', default: 'dem02026' },
    'second-site': { type: 'string', default: 'p2p' },
  },
});

const NETWORK = 'testnet';
const DASH = 100_000_000_000;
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

async function register() {
  const owner = credentials(values.owner, 'CRITICAL');
  const reader = await EvoReader.connect({ network: NETWORK, contractId: sitesContractId });
  const sites = await reader.sdk.contracts.fetch(sitesContractId);
  if (sites.ownerId.toBase58() !== owner.identityId) throw new Error('the owner file is not the owner of the dash-sites contract');
  const schemas = fillSocialSchema(JSON.parse(readFileSync(new URL('../contract/dash-sites-social.v1.json', import.meta.url), 'utf8')), sitesContractId);
  const before = await reader.identityBalance(owner.identityId);
  const contractId = await registerContract(NETWORK, owner, schemas);
  let after = before;
  for (let i = 0; i < 12 && after === before; i++) {
    await sleep(1500);
    after = await reader.identityBalance(owner.identityId);
  }
  console.log(JSON.stringify({ contractId, owner: owner.identityId, credits: String(before - after), dash: dash(before - after) }, null, 2));
}

/** An error reduced to Platform's consensus code and message, without anything a key could leak into. */
function reason(error) {
  const message = String(error?.message ?? error).replace(/\s+/g, ' ');
  const consensus = message.includes('broadcast error: ') ? message.slice(message.lastIndexOf('broadcast error: ') + 17) : message;
  const code = Number.isInteger(error?.code) && error.code > 0 ? error.code : undefined;
  const text = consensus.slice(0, 220);
  return code && !text.startsWith(String(code)) ? `${code}: ${text}` : text;
}

async function run() {
  const config = socialConfig(NETWORK, values.contract);
  const ownerCredentials = credentials(values.owner, 'HIGH');
  const otherCredentials = credentials(values.other, 'HIGH');
  const sdk = await connectSdk({ network: NETWORK, contractId: sitesContractId });
  const reader = new EvoReader(sdk, { network: NETWORK, contractId: sitesContractId });
  const fresh = { identityNonceStaleTimeS: 0 };
  const owner = await SocialWriter.on(sdk, config, ownerCredentials, fresh);
  const other = await SocialWriter.on(sdk, config, otherCredentials, fresh);
  const rawKeys = {};
  for (const held of [ownerCredentials, otherCredentials]) {
    const { identityKey, signer } = await signingKey(sdk, { network: NETWORK, contractId: config.contractId }, held, ['HIGH']);
    signer.free();
    rawKeys[held.identityId] = { identityKey, privateKey: PrivateKey.fromWIF(held.privateKeyWif) };
  }

  const site = (await reader.getName(values.site)).value;
  if (!site?.site || site.domain.ownerId !== owner.identityId) throw new Error(`${values.site}.dash has no site record of the owner identity`);
  const siteId = site.site.id;
  const second = (await reader.getName(values['second-site'])).value;
  if (!second?.site || second.domain.ownerId !== owner.identityId) throw new Error(`${values['second-site']}.dash has no site record of the owner identity`);
  const ownerLabel = site.domain.label;
  const otherNames = await reader.listOwnedNames(other.identityId);
  if (otherNames.length === 0) throw new Error('the second identity owns no name');
  const otherLabel = otherNames[0].label;
  const run = Date.now().toString(36);
  const thread = `/rehearsal/${run}`;
  const made = base58.encode(crypto.getRandomValues(new Uint8Array(32)));

  console.log(`contract ${config.contractId} (dash-sites ${sitesContractId}), site ${values.site}.dash ${siteId}`);
  console.log(`owner ${owner.identityId} as ${ownerLabel}.dash; other ${other.identityId} as ${otherLabel}.dash; thread ${thread}\n`);

  const rows = [];
  let highest = 0;
  /** A proved balance from a block no older than any read before it, and newer than `after` when given. */
  async function balance(identityId, after = 0) {
    for (let attempt = 0; ; attempt++) {
      const { data, metadata } = await sdk.identities.balanceWithProof(identityId);
      const height = Number(metadata.toJSON().height);
      if ((height >= highest && height > after) || attempt >= 20) {
        highest = Math.max(highest, height);
        return { credits: BigInt(data ?? 0n), height };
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
    const credits = before.credits - after.credits;
    const row = { rule, expected: expected === 'accepted' ? expected : `refused, ${expected}`, outcome: typeof outcome === 'number' ? `refused, ${outcome}` : outcome, ok: outcome === expected, credits, detail };
    rows.push(row);
    console.log(`${row.ok ? 'ok  ' : 'FAIL'} ${rule}: ${row.outcome}${detail ? ` (${detail})` : ''}, ${dash(credits)} DASH`);
    return value;
  }

  /**
   * A write built and signed here and broadcast as is, so that Platform, not the SDK's checks before
   * sending, judges it: the network refuses it in check_tx, unpaid, or in the block, paid.
   */
  async function broadcast(writer, transition) {
    let nonce = (((await sdk.identities.contractNonce(writer.identityId, config.contractId)) ?? 0n) & 0xffffffffffn) + 1n;
    for (let attempt = 0; ; attempt++) {
      const batch = BatchTransition.fromBatchedTransitions([new BatchedTransition(transition(nonce).toDocumentTransition())], writer.identityId, 0);
      const stateTransition = batch.toStateTransition();
      const { identityKey, privateKey } = rawKeys[writer.identityId];
      stateTransition.sign(privateKey, identityKey);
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

  async function replace(writer, type, documentId, change) {
    const stored = await sdk.documents.get(config.contractId, type, documentId);
    if (!stored) throw new Error(`no ${type} ${documentId}`);
    const document = Document.fromObject({ ...stored.toObject(), ...change, $revision: BigInt(stored.revision ?? 1) + 1n }, sdk.wasm.version());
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

  // Comments.
  const c1 = await step('comment on a site record that exists, under the author\'s own name', 'accepted', other, () =>
    other.postComment({ siteId, thread, label: otherLabel, text: 'First comment of the rehearsal.' }),
  );
  await step('comment on a made-up site id', 40120, other, () => raw(other, 'comment', { site: base58.decode(made), thread, ...name(otherLabel), text: 'x', v: 1 }));
  await step('comment under a name the author does not own', 40127, other, () => raw(other, 'comment', { site: siteBytes, thread, ...name(ownerLabel), text: 'x', v: 1 }));
  await step('comment whose label is not the spelling of the name', 10422, other, () => raw(other, 'comment', { site: siteBytes, thread, ...name(otherLabel), label: `${otherLabel}x`, text: 'x', v: 1 }));
  const c2 = await step('reply in the same thread', 'accepted', owner, () => owner.postComment({ siteId, thread, label: ownerLabel, text: 'A reply from the site owner.', replyTo: c1 }));
  await step('reply naming a comment of another thread', 40127, other, () => raw(other, 'comment', { site: siteBytes, thread: `${thread}/other`, ...name(otherLabel), text: 'x', replyTo: base58.decode(c1), v: 1 }));
  await step('reply to a comment that does not exist', 40120, other, () => raw(other, 'comment', { site: siteBytes, thread, ...name(otherLabel), text: 'x', replyTo: base58.decode(made), v: 1 }));
  await step('comment in a format version newer than the contract allows', 10101, other, () => raw(other, 'comment', { site: siteBytes, thread, ...name(otherLabel), text: 'x', v: 2 }));
  await step('comment over 5120 bytes of UTF-8', 10417, other, () => raw(other, 'comment', { site: siteBytes, thread, ...name(otherLabel), text: '\u4e2d'.repeat(1707), v: 1 }));
  await step('edit a comment', 10404, other, () => replace(other, 'comment', c1, { text: 'edited' }));
  const elsewhere = await step('comment on another site of the same owner', 'accepted', other, () => other.postComment({ siteId: second.site.id, thread, label: otherLabel, text: 'On the other site.' }));

  // Hides.
  await step('hide by someone other than the site owner', 40127, other, () => raw(other, 'hide', { site: siteBytes, comment: base58.decode(c1), v: 1 }));
  const h1 = await step('hide a comment, by the site owner', 'accepted', owner, () => owner.hide(siteId, { commentId: c1 }));
  await step('hide the same comment twice', 40105, owner, () => raw(owner, 'hide', { site: siteBytes, comment: base58.decode(c1), v: 1 }));
  await step('hide naming both a comment and an author', 10422, owner, () => raw(owner, 'hide', { site: siteBytes, comment: base58.decode(c2), author: base58.decode(other.identityId), v: 1 }));
  await step('hide naming neither a comment nor an author', 10422, owner, () => raw(owner, 'hide', { site: siteBytes, v: 1 }));
  await step('hide a comment of a site record that does not exist', 40120, owner, () => raw(owner, 'hide', { site: base58.decode(made), comment: base58.decode(c1), v: 1 }));
  await step('hide, on one site, a comment of another site', 40127, owner, () => raw(owner, 'hide', { site: siteBytes, comment: base58.decode(elsewhere), v: 1 }));
  const h2 = await step('mute an author, by the site owner', 'accepted', owner, () => owner.hide(siteId, { authorId: other.identityId }));
  await step('mute the same author twice', 40105, owner, () => raw(owner, 'hide', { site: siteBytes, author: base58.decode(other.identityId), v: 1 }));
  const hides = (await owner.listHides(siteId)).value;
  console.log(`  hides of the site: ${hides.length} (${hides.filter((h) => h.commentId === c1).length} for the comment, ${hides.filter((h) => h.authorId === other.identityId).length} for the author)`);
  await step('unhide (delete a hide), by the site owner', 'accepted', owner, () => owner.unhide(h2));
  await step('delete a hide, by someone else', 40102, other, () => remove(other, 'hide', h1));

  // Polls.
  const slug = `rehearsal-${run}`;
  const p1 = await step('poll by the site owner', 'accepted', owner, () => owner.createPoll({ siteId, slug, question: 'Does the rehearsal pass?', options: ['yes', 'no'] }));
  await step('poll with a slug the site already has', 40105, owner, () => raw(owner, 'poll', { site: siteBytes, slug, question: 'again', options: ['a', 'b'], v: 1 }));
  await step('poll by someone other than the site owner', 40127, other, () => raw(other, 'poll', { site: siteBytes, slug: `${slug}-other`, question: 'q', options: ['a', 'b'], v: 1 }));
  const closesAt = Date.now() + 240_000;
  const p2 = await step('poll that closes, by the site owner', 'accepted', owner, () => owner.createPoll({ siteId, slug: `${slug}-closes`, question: 'Closes soon?', options: ['a', 'b'], closesAt }));
  const poll2 = (await owner.getPoll(siteId, `${slug}-closes`)).value;
  await step('vote before closesAt', 'accepted', owner, () => owner.vote(poll2, 1, ownerLabel));
  await step('edit a poll', 10404, owner, () => replace(owner, 'poll', p1, { question: 'changed' }));
  await step('delete a poll', 10404, owner, () => remove(owner, 'poll', p1));

  // Votes.
  const poll1 = (await owner.getPoll(siteId, slug)).value;
  const v1 = await step('vote', 'accepted', other, () => other.vote(poll1, 1, otherLabel));
  await step('second vote by the same identity', 40105, other, () => raw(other, 'vote', { poll: base58.decode(p1), choice: 0, ...name(otherLabel), v: 1 }));
  await step('vote by the site owner', 'accepted', owner, () => owner.vote(poll1, 0, ownerLabel));
  await step('vote on a made-up poll', 40120, other, () => raw(other, 'vote', { poll: base58.decode(made), choice: 0, ...name(otherLabel), v: 1 }));
  await step('vote for an option the poll does not have', 10422, other, () => raw(other, 'vote', { poll: base58.decode(p2), choice: 2, ...name(otherLabel), v: 1 }));
  await step('vote under a name the voter does not own', 40127, other, () => raw(other, 'vote', { poll: base58.decode(p2), choice: 0, ...name(ownerLabel), v: 1 }));
  await step('edit a vote', 10404, other, () => replace(other, 'vote', v1, { choice: 0 }));
  await step('delete a vote', 10404, other, () => remove(other, 'vote', v1));

  const tally = await owner.tally(poll1);
  console.log(`  tally of ${slug}: ${JSON.stringify(tally.value.counts)} at block ${tally.meta.height}; other voted: ${(await owner.hasVoted(p1, other.identityId)).value}`);

  // Reads.
  const count = await owner.countComments(siteId, thread);
  const asc = await owner.listComments(siteId, thread, { order: 'asc' });
  const desc = await owner.listComments(siteId, thread, { order: 'desc', limit: 1 });
  const recent = await owner.recentComments(siteId, { limit: 5 });
  const mine = await owner.commentsBy(other.identityId, { limit: 5 });
  console.log(`  count ${count.value}; asc ${asc.value.items.map((c) => c.id.slice(0, 6))}; desc first ${desc.value.items[0]?.id.slice(0, 6)} next ${desc.value.next?.slice(0, 6)}; recent on site ${recent.value.items.length}; by other ${mine.value.items.length}`);

  const wait = closesAt - Date.now() + 10_000;
  if (wait > 0) {
    console.log(`  waiting ${Math.round(wait / 1000)} s for the poll to close`);
    await sleep(wait);
  }
  await step('vote at or after closesAt', 10422, other, () => raw(other, 'vote', { poll: base58.decode(p2), choice: 0, ...name(otherLabel), v: 1 }));
  const closed = await owner.tally(poll2);
  console.log(`  tally of ${slug}-closes: ${JSON.stringify(closed.value.counts)}, closed ${closed.value.closed}`);

  // Deletes.
  await step('delete someone else\'s comment', 40102, other, () => remove(other, 'comment', c2));
  await step('delete own comment', 'accepted', other, () => other.deleteComment(c1));
  const after = await owner.countComments(siteId, thread);
  console.log(`  count after the delete: ${after.value}`);

  owner.forget();
  other.forget();
  for (const { privateKey } of Object.values(rawKeys)) privateKey.free();
  console.log('\n| Rule | Expected | Platform | Credits | DASH | Detail |\n| --- | --- | --- | --- | --- | --- |');
  for (const row of rows) console.log(`| ${row.rule} | ${row.expected} | ${row.outcome}${row.ok ? '' : ' (UNEXPECTED)'} | ${row.credits} | ${dash(row.credits)} | ${row.detail.replace(/\|/g, '\\|')} |`);
  const failed = rows.filter((row) => !row.ok);
  console.log(failed.length === 0 ? '\nEvery rule held.' : `\n${failed.length} rule(s) did not hold.`);
  process.exit(failed.length === 0 ? 0 : 1);
}

const command = positionals[0];
if (command === 'register') await register();
else if (command === 'run') await run();
else {
  console.error('usage: social-rehearsal.mjs register | run [--contract ID]');
  process.exit(2);
}
process.exit(0);
