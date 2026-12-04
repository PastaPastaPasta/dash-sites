// A scripted stand-in for a mobile wallet answering an App Connect v2 sign-in request, for tests.
// Like DashPay for Android it adds an ECDSA_HASH160 authentication key bound to each requested
// contract, with a budget and an expiry, in one master-signed identity update, then publishes the
// sealed keys as a loginKeyResponse document. It broadcasts: use a testnet identity of your own.
//   node e2e/wallet-responder.mjs <identity.json> '<dashpay://connect?...>'
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ContractBounds, Document, IdentityPublicKeyInCreation, IdentitySigner, PrivateKey } from '@dashevo/evo-sdk';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import * as secp from '@noble/secp256k1';
import { base58 } from '@scure/base';
import { APP_CONNECT_CONTRACT_ID } from '../packages/core/dist/connect.js';
import { connectSdk } from '../packages/core/dist/evo.js';
import { appConnectRequestHash, checkAppConnectRequestAge, parseAppConnectUri, sealAppConnectPayload } from '../packages/core/dist/vendor/app-connect/index.js';

const NETWORKS = { testnet: 'testnet', mainnet: 'mainnet' };

function keyOf(record, level) {
  const found = record.identityKeys.find((key) => key.purpose === 'AUTHENTICATION' && key.securityLevel === level);
  if (!found) throw new Error(`the identity file has no ${level} authentication key`);
  return found;
}

/**
 * Approves `uri` as the identity in `identityFile`, which is on `network` when the file does not say.
 * Grants a key for each requested contract, or for the first `only` of them, as a wallet may leave
 * the further ones out. Returns what was granted; `keyIds` lists every key added.
 */
export async function approve({ identityFile, uri, budget, expiresAt, now = Date.now(), network: fallback, only }) {
  const record = JSON.parse(readFileSync(identityFile, 'utf8'));
  const { request, network } = parseAppConnectUri(uri);
  const recordNetwork = record.network ?? fallback;
  if (!NETWORKS[network] || recordNetwork !== network) throw new Error(`the request is for ${network}, the identity is on ${recordNetwork}`);
  const age = checkAppConnectRequestAge(request.createdAt, now);
  if (age !== null) throw new Error(`the request is ${age}`);
  const bindings = request.authBindings.slice(0, only ?? request.authBindings.length);
  const [binding] = bindings;
  if (!binding || request.encBindings.length > 0) throw new Error('this wallet grants authentication keys only');
  if (bindings.some((one) => one.kind !== 'singleContract')) throw new Error('every key must be bound to one contract');
  if (base58.encode(binding.id) !== base58.encode(request.appId)) throw new Error('the first key must be bound to the app contract');
  if (request.identityHint && base58.encode(request.identityHint) !== record.identityId) throw new Error('the request names another identity');

  const sdk = await connectSdk({ network, contractId: '' });
  const identity = await sdk.identities.fetch(record.identityId);
  const firstId = Math.max(...identity.publicKeys.map((key) => key.keyId)) + 1;
  const granted = { budget: budget ?? binding.totalBudget, expiresAt: expiresAt ?? binding.expiresAt };
  const secrets = bindings.map(() => secp.utils.randomSecretKey());
  const keyIds = bindings.map((_, index) => firstId + index);
  const added = bindings.map(
    (one, index) =>
      new IdentityPublicKeyInCreation({
        keyId: keyIds[index],
        purpose: 'authentication',
        securityLevel: 'high',
        keyType: 'ecdsa_hash160',
        data: ripemd160(sha256(secp.getPublicKey(secrets[index], true))),
        contractBounds: ContractBounds.SingleContract(base58.encode(one.id)),
        totalBudget: budget ?? one.totalBudget,
        expiresAt: BigInt(expiresAt ?? one.expiresAt),
      }),
  );
  const master = new IdentitySigner();
  master.addKey(PrivateKey.fromWIF(keyOf(record, 'MASTER').privateKeyWif));
  for (const secret of secrets) master.addKey(PrivateKey.fromBytes(secret, network));
  await sdk.identities.update({ identity, addPublicKeys: added, signer: master });

  try {
    await respond(sdk, record, request, secrets);
  } catch (error) {
    const disable = async () => sdk.identities.update({ identity: await sdk.identities.fetch(record.identityId), disablePublicKeys: keyIds, signer: master });
    const disabled = await disable().then(() => true, () => false);
    throw new Error(`${error?.message ?? error} (keys ${keyIds.join(', ')}, added for this answer, ${disabled ? 'were disabled' : 'are still live: disable them'})`, { cause: error });
  }
  return { identityId: record.identityId, keyId: firstId, keyIds, label: request.label, ...granted };
}

async function respond(sdk, record, request, secrets) {
  const sealed = await sealAppConnectPayload({ appEphemeralPubKey: request.appEphemeralPubKey, ownerId: base58.decode(record.identityId), slots: secrets });
  const high = keyOf(record, 'HIGH');
  const identityKey = (await sdk.identities.fetch(record.identityId)).publicKeys.find((key) => key.keyId === high.id);
  if (!identityKey) throw new Error(`the identity has no key ${high.id}`);
  const signer = new IdentitySigner();
  signer.addKey(PrivateKey.fromWIF(high.privateKeyWif));
  const base = new Document({ properties: {}, documentTypeName: 'loginKeyResponse', dataContractId: APP_CONNECT_CONTRACT_ID, ownerId: record.identityId });
  const document = Document.fromObject(
    { ...base.toObject(), appEphemeralPubKeyHash: appConnectRequestHash(request), walletEphemeralPubKey: sealed.walletEphemeralPubKey, encryptedPayload: sealed.encryptedPayload },
    sdk.wasm.version(),
  );
  await sdk.documents.create({ document, identityKey, signer });
}

/** Disables keys this wallet added, so a test leaves nothing live behind. */
export async function revoke({ identityFile, keyIds, network = 'testnet' }) {
  const record = JSON.parse(readFileSync(identityFile, 'utf8'));
  const sdk = await connectSdk({ network: NETWORKS[record.network] ?? network, contractId: '' });
  const identity = await sdk.identities.fetch(record.identityId);
  const live = identity.publicKeys.filter((key) => keyIds.includes(key.keyId) && key.disabledAt === undefined).map((key) => key.keyId);
  if (live.length === 0) return [];
  const master = new IdentitySigner();
  master.addKey(PrivateKey.fromWIF(keyOf(record, 'MASTER').privateKeyWif));
  await sdk.identities.update({ identity, disablePublicKeys: live, signer: master });
  return live;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [identityFile, uri] = process.argv.slice(2);
  if (!identityFile || !uri) throw new Error("usage: wallet-responder.mjs <identity.json> '<dashpay://connect?...>'");
  const granted = await approve({ identityFile, uri });
  console.log(`approved "${granted.label}" as ${granted.identityId}: key ${granted.keyId}, budget ${granted.budget} credits, until ${new Date(granted.expiresAt).toISOString()}`);
  process.exit(0);
}
