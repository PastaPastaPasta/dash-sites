// The visitor's key for one site, kept in that site's own storage. The script that draws reads only
// who it belongs to; the script that writes reads the key itself.
import { fromHex, isHash, toHex, type Network } from '@dash-sites/core';
import { isIdentifier } from '@dash-sites/core/widgets';

export interface StoredKey {
  network: Network;
  /** The social contract the key is bound to: a key for another one is not used. */
  contractId: string;
  identityId: string;
  privateKey: Uint8Array;
  keyId: number;
  expiresAt: number;
  /** The name the visitor writes as, as spelled. */
  name?: string;
}

export interface Viewer {
  /** `Alice.dash`, or the identity id when the identity has no name. */
  name: string;
  /** The label alone, when there is a name. */
  label?: string;
  identityId: string;
  /** Which of the identity's keys this site keeps: a new sign-in replaces it. */
  keyId: number;
  expiresAt: number;
}

export const keyStorageName = (network: Network): string => `dash-social.key.${network}`;

export function encodeKey(key: StoredKey): string {
  return JSON.stringify({ network: key.network, contract: key.contractId, identityId: key.identityId, key: toHex(key.privateKey), keyId: key.keyId, expiresAt: key.expiresAt, ...(key.name ? { name: key.name } : {}) });
}

function parse(text: string | null, network: Network, contractId: string): Record<string, unknown> | undefined {
  let saved: unknown;
  try {
    saved = JSON.parse(text ?? 'null');
  } catch {
    return undefined;
  }
  if (typeof saved !== 'object' || saved === null) return undefined;
  const value = saved as Record<string, unknown>;
  if (value.network !== network || value.contract !== contractId || !isIdentifier(value.identityId) || !isHash(value.key) || !Number.isInteger(value.keyId) || !Number.isSafeInteger(value.expiresAt)) return undefined;
  return value;
}

const labelOf = (value: unknown): string | undefined => (typeof value === 'string' && /^[A-Za-z0-9-]{3,63}$/.test(value) ? value : undefined);

/** The key kept for `network` and `contractId`, or nothing when there is none or it does not read as one. */
export function decodeKey(text: string | null, network: Network, contractId: string): StoredKey | undefined {
  const value = parse(text, network, contractId);
  if (!value) return undefined;
  const name = labelOf(value.name);
  return { network, contractId, identityId: value.identityId as string, privateKey: fromHex(value.key as string), keyId: value.keyId as number, expiresAt: value.expiresAt as number, ...(name ? { name } : {}) };
}

/** Who the kept key belongs to, without reading the key: nothing once it has expired. */
export function viewerOf(text: string | null, network: Network, contractId: string, now = Date.now()): Viewer | undefined {
  const value = parse(text, network, contractId);
  if (!value || (value.expiresAt as number) <= now) return undefined;
  const label = labelOf(value.name);
  return { name: label ? `${label}.dash` : (value.identityId as string), ...(label ? { label } : {}), identityId: value.identityId as string, keyId: value.keyId as number, expiresAt: value.expiresAt as number };
}
