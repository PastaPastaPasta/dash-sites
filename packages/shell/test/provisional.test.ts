import { describe, expect, it } from 'vitest';
import { answerQuorumRequest } from '@dash-sites/core/chain';
import { serviceSnapshot, unconfirmedKeys } from '../src/provisional.js';

const hash = (n: number) => n.toString(16).padStart(64, '0');
const key = (n: number) => n.toString(16).padStart(96, 'a');
const entry = (n: number, height = 100) => ({ quorum_hash: hash(n), key: key(n), height, valid_members_count: 90 });

describe('the quorum service as a provisional key source', () => {
  it('hands over and records exactly the entries that parse, current and previous', async () => {
    const current = [entry(1, 96), entry(2, 120), { ...entry(3), key: 'zz' }, { ...entry(4), quorum_hash: 7 }, null, { ...entry(5), valid_members_count: 'x' }];
    const previous = { height: 130, quorums: [entry(2), entry(6, 90)] };
    const { snapshot, served } = serviceSnapshot('mainnet', current, previous);
    expect([...served.keys()]).toEqual([hash(1), hash(2), hash(6)]);
    expect(snapshot.listHeight).toBe(120);
    const answered = async (path: string) => (await answerQuorumRequest(new URL(path, 'https://quorums.dash-sites.invalid'), async () => snapshot)).json();
    expect((await answered('/quorums')).data.map((q: { quorum_hash: string }) => q.quorum_hash)).toEqual([hash(1), hash(2)]);
    expect((await answered('/previous')).data.quorums.map((q: { quorum_hash: string; key: string }) => [q.quorum_hash, q.key])).toEqual([[hash(6), key(6)]]);
  });

  it('records nothing from answers of another shape', () => {
    for (const [current, previous] of [[undefined, undefined], [{ quorums: [entry(1)] }, [entry(2)]], ['x', 5]]) {
      expect(serviceSnapshot('mainnet', current, previous).served.size).toBe(0);
    }
  });

  it('tells forged keys from quorums the proof does not hold', () => {
    const served = new Map([
      [hash(1), key(1)],
      [hash(2), key(2)],
      [hash(3), key(3)],
    ]);
    const proof = { quorums: [{ quorumHash: hash(1), publicKey: key(1).toUpperCase() }, { quorumHash: hash(2), publicKey: key(9) }] } as never;
    expect(unconfirmedKeys(served, proof)).toEqual({ forged: [hash(2)], unknown: [hash(3)] });
    expect(unconfirmedKeys(new Map([[hash(1), key(1)]]), proof)).toEqual({ forged: [], unknown: [] });
  });
});
