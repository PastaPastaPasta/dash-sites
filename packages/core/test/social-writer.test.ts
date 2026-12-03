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
function node(answers: Array<'ok' | 'nonce' | 'timeout'>) {
  const key = new IdentityPublicKey({ keyId: 7, purpose: 'AUTHENTICATION', securityLevel: 'HIGH', keyType: 'ECDSA_HASH160', data: ripemd160(sha256(secp.getPublicKey(SECRET, true))) });
  const sent: string[] = [];
  const sdk = {
    identities: { fetch: async () => ({ publicKeys: [key] }), contractNonce: async () => 41n },
    documents: { query: async () => new Map([['d', { ownerId: { toBase58: () => IDENTITY }, toObject: () => ({ label: 'Alice' }) }]]) },
    stateTransitions: {
      broadcastStateTransition: async (transition: { toBytes(): Uint8Array }) => {
        const answer = answers.shift() ?? 'ok';
        if (answer === 'nonce') throw new Error('Invalid identity nonce: nonce already present at tip');
        sent.push(toHex(transition.toBytes()));
      },
      waitForResponse: async () => {
        throw new Error('timed out waiting for the result');
      },
    },
    wasm: { version: () => 15 },
  };
  return { sdk: sdk as never, sent };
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
    const { sdk, sent } = node(['nonce', 'ok', 'nonce']);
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
});
