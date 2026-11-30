import type { Network } from '@dash-sites/core';
import { clearSites } from './cache.js';
import { chainKey, loadSettings, parseGateway, saveSettings, searchPermissions, searchesAllowed, seedsKey } from './shared.js';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function say(ok: boolean, text: string): void {
  $('status').dataset.ok = String(ok);
  $('status').textContent = text;
}

async function main(): Promise<void> {
  const settings = await loadSettings();
  const network = $<HTMLSelectElement>('network');
  const searches = $<HTMLInputElement>('searches');
  const fallback = $<HTMLInputElement>('fallback');
  const gateway = $<HTMLInputElement>('gateway');
  network.value = settings.network;
  searches.checked = settings.catchSearches && (await searchesAllowed());
  // The browser asks for the search engines' hosts only while handling the click, so the request comes first.
  searches.addEventListener('change', () => {
    const want = searches.checked;
    const change = want ? chrome.permissions.request(searchPermissions()) : chrome.permissions.remove(searchPermissions()).then(() => false);
    void change
      .catch(() => false)
      .then(async (granted) => {
        searches.checked = want && granted;
        await saveSettings({ ...(await loadSettings()), catchSearches: searches.checked });
        if (want && !granted) say(false, 'Searches stay with the search engine: the browser did not grant access to it.');
        else say(true, 'Saved.');
      });
  });
  searches.disabled = false;
  fallback.checked = settings.gatewayFallback;
  gateway.value = settings.gateway;
  $<HTMLFormElement>('form').addEventListener('submit', (event) => {
    event.preventDefault();
    const parsed = gateway.value.trim() ? parseGateway(gateway.value) : undefined;
    if (fallback.checked && !parsed) return say(false, 'Enter the domain as an https address with no path, such as dash.site.');
    // The search checkbox saves itself (and the worker sets it on a grant made elsewhere), so Save keeps the stored value.
    void (async () => saveSettings({ ...(await loadSettings()), network: network.value as Network, gatewayFallback: fallback.checked, gateway: parsed?.origin ?? '' }))().then(() => {
      gateway.value = parsed?.origin ?? '';
      say(true, 'Saved.');
    });
  });
  $('reset-chain').addEventListener('click', () => {
    void Promise.all([chrome.storage.local.remove([chainKey('mainnet'), chainKey('testnet'), seedsKey('mainnet'), seedsKey('testnet')]), clearSites()]).then(() =>
      say(true, 'The next site you open verifies the chain again from the bundled checkpoint.'),
    );
  });
}

void main();
