import { PLATFORM_LLMQ, type ChainNetwork, type ChainSnapshot, type StoredQuorum } from '@dash-sites/core/chain';

const HASH = /^[0-9a-f]{64}$/;
const KEY = /^[0-9a-f]{96}$/;

interface Entry {
  quorumHash: string;
  publicKey: string;
  validMembers: number;
  height: number;
}

function entries(list: unknown): Entry[] {
  return (Array.isArray(list) ? list : []).flatMap((item: { quorum_hash?: unknown; key?: unknown; valid_members_count?: unknown; height?: unknown } | null) => {
    const quorumHash = typeof item?.quorum_hash === 'string' ? item.quorum_hash.toLowerCase() : '';
    const publicKey = typeof item?.key === 'string' ? item.key.toLowerCase() : '';
    const validMembers = Number(item?.valid_members_count);
    return HASH.test(quorumHash) && KEY.test(publicKey) && Number.isInteger(validMembers) ? [{ quorumHash, publicKey, validMembers, height: Number(item?.height) || 0 }] : [];
  });
}

/**
 * The `data` of the quorum service's `/quorums` and `/previous` as a snapshot the local quorum hook
 * answers from, and every key in it by quorum hash: exactly what the SDK will be handed, to check
 * against the chain proof later. Entries that do not parse are left out, so they are never handed over.
 */
export function serviceSnapshot(network: ChainNetwork, current: unknown, previous: unknown): { snapshot: ChainSnapshot; served: Map<string, string> } {
  const now = entries(current);
  const before = entries((previous as { quorums?: unknown } | null | undefined)?.quorums).filter((q) => !now.some((n) => n.quorumHash === q.quorumHash));
  const listHeight = Math.max(1, ...now.map((q) => q.height));
  const served = new Map<string, string>();
  const quorum = (q: Entry, provenAt: number): StoredQuorum => {
    served.set(q.quorumHash, q.publicKey);
    return { llmqType: PLATFORM_LLMQ[network], quorumHash: q.quorumHash, publicKey: q.publicKey, validMembers: q.validMembers, provenAt, provenBlockHash: '' };
  };
  const quorums = [...now.map((q) => quorum(q, listHeight)), ...before.map((q) => quorum(q, listHeight - 1))];
  return { snapshot: { listHeight, quorums } as ChainSnapshot, served };
}

/** Served keys the proof does not confirm: `forged` where it holds another key, `unknown` where it holds none. */
export function unconfirmedKeys(served: ReadonlyMap<string, string>, proof: Pick<ChainSnapshot, 'quorums'>): { forged: string[]; unknown: string[] } {
  const proven = new Map(proof.quorums.map((q) => [q.quorumHash.toLowerCase(), q.publicKey.toLowerCase()]));
  const forged: string[] = [];
  const unknown: string[] = [];
  for (const [hash, key] of served) {
    const provenKey = proven.get(hash);
    if (provenKey === undefined) unknown.push(hash);
    else if (provenKey !== key) forged.push(hash);
  }
  return { forged, unknown };
}
