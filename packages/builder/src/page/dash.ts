import { sha256 } from '@dash-sites/core';
import { base58 } from '@scure/base';

export type DashNetwork = 'mainnet' | 'testnet';

/** Version bytes of pay-to-key and pay-to-script addresses. */
const VERSIONS: Record<DashNetwork, number[]> = { mainnet: [76, 16], testnet: [140, 19] };

/** The network a Dash address belongs to, or nothing when it is not an address (wrong length, alphabet or checksum). */
export function addressNetwork(address: string): DashNetwork | undefined {
  if (!/^[1-9A-HJ-NP-Za-km-z]{26,35}$/.test(address)) return undefined;
  let bytes: Uint8Array;
  try {
    bytes = base58.decode(address);
  } catch {
    return undefined;
  }
  if (bytes.length !== 25) return undefined;
  const check = sha256(sha256(bytes.subarray(0, 21)));
  if (!check.subarray(0, 4).every((byte, index) => byte === bytes[21 + index])) return undefined;
  return (Object.keys(VERSIONS) as DashNetwork[]).find((network) => VERSIONS[network].includes(bytes[0] as number));
}

const AMOUNT = /^(?:\d{1,8}(?:\.\d{1,8})?|\.\d{1,8})$/;

export interface Payment {
  address: string;
  /** DASH, as typed: `1.5`. Empty when the payer chooses. */
  amount: string;
  /** What a wallet opens: `dash:<address>?amount=…&label=…`. */
  uri: string;
}

const HALF_CHARACTER = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** A payment request for a wallet, or nothing when `to` is not a Dash address. */
export function payment(to: string, amount: string, label: string): Payment | undefined {
  const address = to.trim().replace(/^dash:/i, '').split('?')[0] ?? '';
  if (!addressNetwork(address)) return undefined;
  const wanted = amount.trim().replace(',', '.');
  const sum = AMOUNT.test(wanted) && Number(wanted) > 0 ? wanted.replace(/^\./, '0.') : '';
  const said = label.replace(HALF_CHARACTER, '').trim();
  const query = [sum ? `amount=${sum}` : '', said ? `label=${encodeURIComponent(said)}` : ''].filter(Boolean).join('&');
  return { address, amount: sum, uri: `dash:${address}${query ? `?${query}` : ''}` };
}
