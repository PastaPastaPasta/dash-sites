// Stands in for @dash-sites/core/evo in e2e/publish-dialog.mjs: an in-memory Platform whose steps the
// test holds and releases through window.__platform.
import { MemoryPlatform } from '@dash-sites/core/memory';

const platform = new MemoryPlatform();
const OWNER = '4EfA9Jrvv3nnCFdSf7fad59851iiTRZ6Wcu6YVJ4iSeF';
platform.registerName('sample42', OWNER);
const gates = new Map();
const control = {
  /** Makes the named step wait until `release`, once it has run `after` times. */
  hold: (step, after = 0) => {
    let open;
    gates.set(step, { after, waiting: 0, opened: new Promise((resolve) => (open = resolve)), open: (error) => open(error) });
  },
  waiting: (step) => gates.get(step)?.waiting ?? 0,
  release: (step, error) => {
    gates.get(step)?.open(error);
    gates.delete(step);
  },
  sites: () => platform.sites.size,
  signedIn: [],
  forgotten: [],
};
window.__platform = control;
const pass = async (step) => {
  const gate = gates.get(step);
  if (!gate || gate.after-- > 0) return;
  gate.waiting += 1;
  const error = await gate.opened;
  if (error) throw new Error(error);
};

export class KeyRefused extends Error {
  name = 'KeyRefused';
}
export class EvoReader {
  static connect = async () => platform.as(OWNER);
}
export class EvoWriter {
  static async connectAs(_config, credentials) {
    const by = credentials.privateKeyWif ? 'key' : 'restore';
    await pass(by);
    control.signedIn.push(by);
    const memory = platform.as(OWNER);
    return {
      ...memory,
      keyLimits: { bound: false },
      listOwnedNames: async () => [...platform.domains.values()],
      remainingBudget: async () => undefined,
      keyLive: async () => true,
      forget: () => void control.forgotten.push(by),
      listSites: async () => {
        await pass('check');
        return memory.listSites();
      },
      createChunk: async (...args) => {
        await pass('chunk');
        return memory.createChunk(...args);
      },
      putSite: async (domain, content) => {
        if (content) await pass('record');
        return memory.putSite(domain, content);
      },
    };
  }
}
export const connectSdk = async () => ({});
export const loadFeeModel = async () => ({ chunk: (bytes) => 30_000_000n + BigInt(bytes) * 27_000n, siteRecord: () => 40_000_000n });
export const nameRegistrationCredits = async () => 1_000_000_000n;
export const settled = (read) => read();
