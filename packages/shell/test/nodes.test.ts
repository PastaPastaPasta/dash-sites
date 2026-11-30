import type { PlatformReader } from '@dash-sites/core';
import { describe, expect, it, vi } from 'vitest';
import { unpinOnFailure } from '../src/nodes.js';

function fakeReader(fail?: Error): PlatformReader {
  const answer = async () => {
    if (fail) throw fail;
    return { value: undefined, meta: { height: 1 } } as never;
  };
  return { getDomain: answer, getName: answer, getChunks: async () => (fail ? Promise.reject(fail) : new Map()) };
}

describe('unpinOnFailure', () => {
  it('passes answers through and leaves the picked nodes in place', async () => {
    const unpin = vi.fn();
    await unpinOnFailure(fakeReader(), unpin).getDomain('alice');
    expect(unpin).not.toHaveBeenCalled();
  });

  it('unpins on a failure and passes the failure on', async () => {
    const unpin = vi.fn(async () => fakeReader());
    await expect(unpinOnFailure(fakeReader(new Error('proof did not verify')), unpin).getName('alice')).rejects.toThrow(/proof/);
    expect(unpin).toHaveBeenCalledOnce();
  });

  it('retries on more proven nodes when every picked node is banned', async () => {
    const full = fakeReader();
    const spy = vi.spyOn(full, 'getChunks');
    const unpin = vi.fn(async () => full);
    const banned = { message: 'no available addresses to retry, last error: timeout' } as unknown as Error;
    expect(await unpinOnFailure(fakeReader(banned), unpin).getChunks('o', ['h'])).toEqual(new Map());
    expect(spy).toHaveBeenCalledWith('o', ['h']);
  });
});
