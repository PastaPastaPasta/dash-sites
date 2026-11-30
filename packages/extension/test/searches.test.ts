import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableOnGrant, offerSearches, searchesOn } from '../src/searches.js';
import { updateSettings } from '../src/shared.js';

/** Just enough of `chrome` for the settings and the optional permissions. */
function fakeChrome(granted: boolean, stored?: Record<string, unknown>) {
  const area: Record<string, unknown> = stored ? { settings: stored } : {};
  const optional = { permissions: ['webNavigation'], origins: ['https://*.google.com/*', 'https://*.bing.com/*'] };
  const held = { permissions: granted ? [...optional.permissions] : [], origins: granted ? [...optional.origins] : [] };
  return {
    area,
    held,
    runtime: { getManifest: () => ({ optional_host_permissions: optional.origins }) },
    storage: {
      local: {
        get: async (key: string) => (key in area ? { [key]: structuredClone(area[key]) } : {}),
        set: async (items: Record<string, unknown>) => void Object.assign(area, structuredClone(items)),
      },
    },
    permissions: {
      contains: async (wanted: chrome.permissions.Permissions) =>
        (wanted.permissions ?? []).every((p) => held.permissions.includes(p)) && (wanted.origins ?? []).every((o) => held.origins.includes(o)),
    },
  };
}

let fake: ReturnType<typeof fakeChrome>;
const install = (granted: boolean, stored?: Record<string, unknown>): void => {
  fake = fakeChrome(granted, stored);
  vi.stubGlobal('chrome', fake);
};
beforeEach(() => install(false));
afterEach(() => vi.unstubAllGlobals());

describe('catching searches', () => {
  it('is off on a fresh install, and the popup offers it', async () => {
    expect(await searchesOn()).toBe(false);
    expect(await offerSearches()).toBe(true);
  });

  it('turns on when the permissions are granted, wherever they were granted', async () => {
    install(true, { network: 'mainnet', catchSearches: false, gatewayFallback: false, gateway: '' });
    await enableOnGrant();
    expect((fake.area.settings as { catchSearches: boolean }).catchSearches).toBe(true);
    expect(await searchesOn()).toBe(true);
    expect(await offerSearches()).toBe(false);
  });

  it('does not turn on without every permission it needs', async () => {
    install(true, { catchSearches: false });
    fake.held.origins.pop();
    await enableOnGrant();
    expect((fake.area.settings as { catchSearches: boolean }).catchSearches).toBe(false);
    expect(await searchesOn()).toBe(false);
  });

  it('is not offered again once the user turned it off, or denied the grant', async () => {
    install(false, { catchSearches: false });
    expect(await offerSearches()).toBe(false);
  });

  it('is still offered after the other settings were saved', async () => {
    install(false, { network: 'testnet' });
    expect(await offerSearches()).toBe(true);
  });

  it('keeps the other settings when one changes', async () => {
    install(true, { network: 'testnet', catchSearches: false, gatewayFallback: true, gateway: 'https://dash.site' });
    await enableOnGrant();
    expect(fake.area.settings).toEqual({ network: 'testnet', catchSearches: true, gatewayFallback: true, gateway: 'https://dash.site' });
    await updateSettings({ network: 'mainnet' });
    expect(fake.area.settings).toEqual({ network: 'mainnet', catchSearches: true, gatewayFallback: true, gateway: 'https://dash.site' });
  });
});

describe('a build without the optional permissions', () => {
  it('reads as not granted when the browser throws for an unknown permission', async () => {
    install(false);
    fake.permissions.contains = () => {
      throw new Error('Invalid permission: webNavigation');
    };
    expect(await searchesOn()).toBe(false);
  });
});
