import { ensureInitialized, IdentityPublicKey } from '@dashevo/evo-sdk';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import * as secp from '@noble/secp256k1';
import { base58 } from '@scure/base';
import { beforeAll, describe, expect, it } from 'vitest';
import { toHex } from '../src/bytes.js';
import { SocialWriter, type SocialConfig } from '../src/social.js';

const IDENTITY = base58.encode(new Uint8Array(32).fill(4));
const SITE = base58.encode(new Uint8Array(32).fill(6));
const SECRET = new Uint8Array(32).fill(3);
const CONFIG: SocialConfig = { network: 'testnet', contractId: base58.encode(new Uint8Array(32).fill(9)), sitesContractId: base58.encode(new Uint8Array(32).fill(8)) };

beforeAll(() => ensureInitialized());

/** A node that takes or refuses each broadcast as told, and never answers whether a write landed. */
function node(answers: Array<'ok' | 'nonce' | 'past' | 'unsure'>) {
  const key = new IdentityPublicKey({ keyId: 7, purpose: 'AUTHENTICATION', securityLevel: 'HIGH', keyType: 'ECDSA_HASH160', data: ripemd160(sha256(secp.getPublicKey(SECRET, true))) });
  const sent: string[] = [];
  const retries: Array<number | undefined> = [];
  const writes: Array<{ kind: string; settings: unknown }> = [];
  const sdk = {
    identities: { fetch: async () => ({ publicKeys: [key] }), contractNonce: async () => 41n },
    documents: {
      query: async () => new Map([['d', { ownerId: { toBase58: () => IDENTITY }, toObject: () => ({ label: 'Alice' }) }]]),
      replace: async (args: { settings?: unknown }) => void writes.push({ kind: 'replace', settings: args.settings }),
      delete: async (args: { settings?: unknown }) => void writes.push({ kind: 'delete', settings: args.settings }),
    },
    stateTransitions: {
      broadcastStateTransition: async (transition: { toBytes(): Uint8Array }, settings?: { retries?: number }) => {
        retries.push(settings?.retries);
        const answer = answers.shift() ?? 'ok';
        if (answer === 'nonce') throw new Error('Invalid identity nonce: nonce already present at tip');
        if (answer === 'past') throw new Error('Invalid identity nonce: nonce already present in past');
        if (answer === 'unsure') throw new Error('broadcast unconfirmed after 3 attempts; last node said: nonce already present at tip');
        sent.push(toHex(transition.toBytes()));
      },
      waitForResponse: async () => {
        throw new Error('timed out waiting for the result');
      },
    },
    wasm: { version: () => 15 },
  };
  return { sdk: sdk as never, sent, retries, writes };
}

describe('a comment signed once', () => {
  it('has its id before it is sent, and sends the same bytes again after an answer that never came', async () => {
    const { sdk, sent } = node(['ok', 'ok']);
    const writer = await SocialWriter.on(sdk, CONFIG, { identityId: IDENTITY, privateKey: SECRET });
    const signed = await writer.signComment({ siteId: SITE, thread: '/', label: 'Alice', text: 'Hello' });
    const id = signed.id;
    expect(base58.decode(id)).toHaveLength(32);
    await expect(signed.send()).rejects.toThrow(/timed out/);
    await expect(signed.send()).rejects.toThrow(/timed out/);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe(sent[0]);
    expect(signed.id).toBe(id);
    writer.forget();
  });

  it('signs again at the next nonce only when its first sending is refused for a nonce already used', async () => {
    const { sdk, sent } = node(['nonce', 'past', 'ok', 'nonce']);
    const writer = await SocialWriter.on(sdk, CONFIG, { identityId: IDENTITY, privateKey: SECRET });
    const signed = await writer.signComment({ siteId: SITE, thread: '/', label: 'Alice', text: 'Hello' });
    const first = signed.id;
    await expect(signed.send()).rejects.toThrow(/timed out/);
    const second = signed.id;
    expect(second).not.toBe(first);
    await expect(signed.send()).rejects.toThrow(/nonce already present/);
    expect(signed.id).toBe(second);
    expect(sent).toHaveLength(1);
    writer.forget();
  });

  it('sends first to one node without retries, and keeps its bytes when the answer does not say they were never taken', async () => {
    const { sdk, sent, retries } = node(['unsure', 'ok']);
    const writer = await SocialWriter.on(sdk, CONFIG, { identityId: IDENTITY, privateKey: SECRET });
    const signed = await writer.signComment({ siteId: SITE, thread: '/', label: 'Alice', text: 'Hello' });
    const id = signed.id;
    await expect(signed.send()).rejects.toThrow(/unconfirmed/);
    expect(signed.id).toBe(id);
    await expect(signed.send()).rejects.toThrow(/timed out/);
    expect(signed.id).toBe(id);
    expect(retries).toEqual([0, undefined]);
    expect(sent).toHaveLength(1);
    writer.forget();
  });

  it('sends nothing once its guard says the sign-in changed', async () => {
    const { sdk, sent } = node(['ok']);
    let signedOut = false;
    const writer = await SocialWriter.on(sdk, CONFIG, { identityId: IDENTITY, privateKey: SECRET }, undefined, {
      guard: () => {
        if (signedOut) throw new Error('signed out');
      },
    });
    const signed = await writer.signComment({ siteId: SITE, thread: '/', label: 'Alice', text: 'Hello' });
    signedOut = true;
    await expect(signed.send()).rejects.toThrow(/signed out/);
    await expect(writer.removeMember(SITE)).rejects.toThrow(/signed out/);
    await expect(writer.signComment({ siteId: SITE, thread: '/', label: 'Alice', text: 'Signed after signing out' })).rejects.toThrow(/signed out/);
    expect(sent).toHaveLength(0);
    writer.forget();
  });
});

describe('a write of the social contract', () => {
  it('tells the SDK to take the nonce from Platform on every write, and writes settings over at the revision read', async () => {
    const { sdk, writes } = node([]);
    const writer = await SocialWriter.on(sdk, CONFIG, { identityId: IDENTITY, privateKey: SECRET });
    await writer.setMode(SITE, 'invited', { id: SITE, siteId: SITE, ownerId: IDENTITY, mode: 'approve', revision: 4, updatedAt: 0 });
    await writer.removeMember(SITE);
    expect(writes).toEqual([
      { kind: 'replace', settings: { identityNonceStaleTimeS: 0 } },
      { kind: 'delete', settings: { identityNonceStaleTimeS: 0 } },
    ]);
    expect(await writer.setMode(SITE, 'approve', { id: SITE, siteId: SITE, ownerId: IDENTITY, mode: 'approve', revision: 4, updatedAt: 0 })).toBe(SITE);
    expect(writes).toHaveLength(2);
    writer.forget();
  });
});
