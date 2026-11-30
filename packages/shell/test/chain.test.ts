import { describe, expect, it, vi } from 'vitest';
import { SEEDS, SNAPSHOT_VERSION, type ChainSnapshot, type SyncOptions } from '@dash-sites/core/chain';
import { ChainKeeper, type ChainStorage } from '../src/chain.js';

const snapshot = (syncedAt: number, nodes = ['https://1.1.1.1:443']): ChainSnapshot =>
  ({ version: SNAPSHOT_VERSION, network: 'mainnet', chain: { network: 'mainnet', height: 1, headers: [] }, listHeight: 1, listBlockHash: '00', quorums: [], nodes, syncedAt }) as ChainSnapshot;

function memory(initial?: unknown): ChainStorage & { saved: ChainSnapshot[] } {
  const saved: ChainSnapshot[] = [];
  return {
    saved,
    load: async () => saved.at(-1) ?? initial,
    save: async (value) => void saved.push(value),
  };
}

describe('ChainKeeper', () => {
  it('proves the chain from the bundled checkpoint once, for every caller, and stores it', async () => {
    const storage = memory();
    const sync = vi.fn(async (options: SyncOptions) => {
      expect(options.previous).toBeUndefined();
      expect(options.seeds).toEqual(SEEDS.mainnet);
      return snapshot(Date.now());
    });
    const keeper = new ChainKeeper('mainnet', storage, { sync });
    expect(await keeper.nodes()).toEqual(SEEDS.mainnet);
    const [a, b] = await Promise.all([keeper.get(), keeper.get()]);
    expect(a).toBe(b);
    expect(sync).toHaveBeenCalledOnce();
    expect(storage.saved).toEqual([a]);
    expect(await keeper.nodes()).toEqual(['https://1.1.1.1:443']);
  });

  it('uses a stored proof at once, and refreshes it behind the caller once it is old', async () => {
    const old = snapshot(Date.now() - 11 * 60_000);
    const sync = vi.fn(async (options: SyncOptions) => {
      expect(options.previous).toEqual(old);
      return snapshot(Date.now());
    });
    const keeper = new ChainKeeper('mainnet', memory(old), { sync });
    expect(await keeper.get()).toEqual(old);
    await vi.waitFor(() => expect(sync).toHaveBeenCalledOnce());
  });

  it('syncs only once the X11 it hashes headers with is ready', async () => {
    const order: string[] = [];
    const keeper = new ChainKeeper('mainnet', memory(), {
      ready: async () => void order.push('ready'),
      sync: async () => {
        order.push('sync');
        return snapshot(Date.now());
      },
    });
    await keeper.get();
    expect(order).toEqual(['ready', 'sync']);
    await expect(new ChainKeeper('mainnet', memory(), { ready: async () => Promise.reject(new Error('no x11')), sync: vi.fn() }).get()).rejects.toThrow(/no x11/);
  });

  it('ignores a stored value that is not a proof for its network', async () => {
    for (const stored of [{ ...snapshot(Date.now()), network: 'testnet' }, { ...snapshot(Date.now()), version: 99 }, 'garbage', null]) {
      expect(await new ChainKeeper('mainnet', memory(stored), { sync: vi.fn() }).current()).toBeUndefined();
    }
  });

  it('proves again for the SDK at most every 30 s, and falls back to the stored proof if that fails', async () => {
    const fresh = snapshot(Date.now());
    const sync = vi.fn(async () => {
      throw new Error('offline');
    });
    const keeper = new ChainKeeper('mainnet', memory(fresh), { sync });
    expect(await keeper.refresh()).toEqual(fresh);
    expect(sync).not.toHaveBeenCalled();
    const stale = snapshot(Date.now() - 60_000);
    const later = new ChainKeeper('mainnet', memory(stale), { sync });
    expect(await later.refresh()).toEqual(stale);
    expect(sync).toHaveBeenCalledOnce();
    await expect(new ChainKeeper('mainnet', memory(), { sync }).refresh()).rejects.toThrow(/offline/);
  });
});
