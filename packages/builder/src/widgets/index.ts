// The script a published site carries when one of its blocks shows live Dash Platform data.
// It holds no key and writes nothing: it reads public numbers from Platform nodes and puts them
// into the markup the builder already published.
import { SEEDS } from '@dash-sites/core/chain';
import { fill, readStatus } from './status.js';

const REFRESH_MS = 20_000;

function fail(element: Element): void {
  for (const slot of element.querySelectorAll('[data-k]')) if (slot.textContent === '…') slot.textContent = '–';
  element.setAttribute('title', 'Dash Platform could not be reached just now.');
}

function start(element: Element): void {
  if (element.getAttribute('v') !== '1') return;
  const nodes = SEEDS[element.getAttribute('net') === 'testnet' ? 'testnet' : 'mainnet'] ?? [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  const tick = async (): Promise<void> => {
    if (reading) return;
    clearTimeout(timer);
    reading = true;
    if (document.visibilityState === 'visible') {
      try {
        fill(element, await readStatus(nodes));
        element.removeAttribute('title');
      } catch {
        fail(element);
      }
    }
    reading = false;
    timer = setTimeout(() => void tick(), REFRESH_MS);
  };
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void tick());
  void tick();
}

for (const element of document.querySelectorAll('dash-chain')) start(element);
