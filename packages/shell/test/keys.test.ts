import { describe, expect, it, vi } from 'vitest';
import type { ChainSnapshot } from '@dash-sites/core/chain';
import { keySource, type KeySourceOptions } from '../src/keys.js';

const proof = { listHeight: 2 } as ChainSnapshot;
const fresh = { listHeight: 3 } as ChainSnapshot;
const fromService = { listHeight: 1 } as ChainSnapshot;

/** A worker with no proof yet, whose service answers when `answer` is called. */
function worker(overrides: Partial<KeySourceOptions> = {}) {
  let proven: ChainSnapshot | undefined;
  let refused = false;
  let connecting = true;
  let answer!: (value: ChainSnapshot) => void;
  const service = vi.fn(() => new Promise<ChainSnapshot>((resolve) => (answer = resolve)));
  const options: KeySourceOptions = {
    current: () => proven,
    get: async () => (proven ??= proof),
    refresh: async () => fresh,
    service,
    refused: () => refused,
    connecting: () => connecting,
    ...overrides,
  };
  return {
    keys: keySource(options),
    service,
    answer: (value = fromService) => answer(value),
    prove: () => void (proven = proof),
    refuse: () => void (refused = true),
    connected: () => void (connecting = false),
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the keys the SDK is handed', () => {
  it('waits for a proof on restart and never falls back to the service', async () => {
    const w = worker({ refused: () => true, get: async () => Promise.reject(new Error('offline')) });
    await expect(w.keys()).rejects.toThrow('offline');
    expect(w.service).not.toHaveBeenCalled();
  });

  it('hands over the service’s keys before there is a proof', async () => {
    const w = worker();
    const keys = w.keys();
    await tick();
    w.answer();
    expect(await keys).toBe(fromService);
  });

  it('hands over proven keys, not the service’s, when the proof lands while the service answers', async () => {
    const w = worker();
    const keys = w.keys();
    await tick();
    w.prove();
    w.answer();
    expect(await keys).toBe(proof);
  });

  it('waits for a proof when the service was refused while it answered, or does not answer', async () => {
    const refused = worker();
    const keys = refused.keys();
    await tick();
    refused.refuse();
    refused.answer();
    expect(await keys).toBe(proof);
    const down = worker({ service: async () => Promise.reject(new Error('service down')) });
    expect(await down.keys()).toBe(proof);
  });

  it('hands over proven keys once there is a proof, and a newer proof once the SDK is connected', async () => {
    const w = worker();
    w.prove();
    expect(await w.keys()).toBe(proof);
    w.connected();
    expect(await w.keys()).toBe(fresh);
    expect(w.service).not.toHaveBeenCalled();
  });
});
