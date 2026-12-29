import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHECKPOINTS, SEEDS, SNAPSHOT_VERSION, type ChainSnapshot, type syncChain } from '@dash-sites/core/chain';
import { ChainKeeper } from '../src/chain.js';

const snapshot = (syncedAt = Date.now()): ChainSnapshot => ({
  version: SNAPSHOT_VERSION,
  network: 'mainnet',
  chain: CHECKPOINTS.mainnet!,
  listHeight: 1,
  listBlockHash: '00',
  quorums: [],
  nodes: ['https://1.1.1.1:443'],
  learnedSeeds: ['https://1.1.1.1:443'],
  syncedAt,
});

describe('ChainKeeper', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shares one proof and resumes only from the proof this worker made', async () => {
    const sync = vi.fn<typeof syncChain>(async () => snapshot());
    const keeper = new ChainKeeper('mainnet', { sync });
    const [a, b] = await Promise.all([keeper.get(), keeper.get()]);
    expect(a).toBe(b);
    expect(sync).toHaveBeenCalledOnce();
    expect(keeper.nodes()).toEqual(a.nodes);
    await keeper.prove();
    expect(sync.mock.calls[1]?.[0].previous).toBe(a);
    expect(sync.mock.calls[1]?.[0].learnedSeeds).toEqual(a.learnedSeeds);
  });

  it('ignores a forged Cache Storage proof on restart, even when the first sync fails', async () => {
    const forged = {
      ...snapshot(Number.MAX_SAFE_INTEGER),
      nodes: ['https://192.0.2.1:443'],
      learnedSeeds: ['https://192.0.2.2:443'],
      quorums: [{ quorumHash: '11'.repeat(32), publicKey: '22'.repeat(48) }],
    };
    const open = vi.fn(async () => ({ match: async (key: string) => key === '/chain/mainnet' ? Response.json(forged) : undefined }));
    vi.stubGlobal('caches', { open });
    const proven = snapshot();
    const sync = vi.fn<typeof syncChain>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(proven);
    const keeper = new ChainKeeper('mainnet', { sync });
    expect(keeper.current()).toBeUndefined();
    expect(keeper.nodes()).toEqual(SEEDS.mainnet);
    await expect(keeper.refresh()).rejects.toThrow('offline');
    expect(keeper.current()).toBeUndefined();
    expect(await keeper.get()).toBe(proven);
    expect(keeper.nodes()).toEqual(proven.nodes);
    expect(sync).toHaveBeenCalledTimes(2);
    for (const [options] of sync.mock.calls) {
      expect(options).toStrictEqual({ network: 'mainnet', checkpoint: CHECKPOINTS.mainnet, seeds: SEEDS.mainnet });
    }
    expect(open).not.toHaveBeenCalled();
  });

  it('returns an old in-memory proof while refreshing in the background', async () => {
    const old = snapshot(Date.now() - 11 * 60_000);
    const fresh = snapshot();
    const sync = vi.fn().mockResolvedValueOnce(old).mockResolvedValue(fresh);
    const keeper = new ChainKeeper('mainnet', { sync });
    await keeper.get();
    expect(await keeper.get()).toBe(old);
    await vi.waitFor(() => expect(keeper.current()).toBe(fresh), { timeout: 15_000 });
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it('syncs only once the X11 it hashes headers with is ready', async () => {
    const order: string[] = [];
    const keeper = new ChainKeeper('mainnet', {
      ready: async () => void order.push('ready'),
      sync: async () => {
        order.push('sync');
        return snapshot();
      },
    });
    await keeper.get();
    expect(order).toEqual(['ready', 'sync']);
    await expect(new ChainKeeper('mainnet', { ready: async () => Promise.reject(new Error('no x11')), sync: vi.fn() }).get()).rejects.toThrow(/no x11/);
  });

  it('limits SDK refreshes to once per 30 s and keeps the last proven keys on failure', async () => {
    const fresh = snapshot();
    const old = snapshot(Date.now() - 60_000);
    const sync = vi.fn().mockResolvedValueOnce(fresh).mockResolvedValueOnce(old).mockRejectedValue(new Error('offline'));
    const keeper = new ChainKeeper('mainnet', { sync });
    await keeper.get();
    expect(await keeper.refresh()).toBe(fresh);
    expect(sync).toHaveBeenCalledOnce();
    await keeper.prove();
    expect(await keeper.refresh()).toBe(old);
    expect(sync).toHaveBeenCalledTimes(3);
  });
});
