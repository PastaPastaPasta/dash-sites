// The script a published site carries when one of its blocks shows live Dash Platform data.
// It holds no key and writes nothing: it reads public numbers from Platform nodes and puts them
// into the markup the builder already published.
import { SEEDS } from '@dash-sites/core/chain';
import { ago, readStatus, type PlatformStatus } from './status.js';

const REFRESH_MS = 20_000;
const number = new Intl.NumberFormat('en-US');

function show(element: Element, status: PlatformStatus): void {
  const values: Record<string, string> = {
    block: number.format(status.block),
    core: status.core ? number.format(status.core) : '–',
    epoch: number.format(status.epoch),
    age: status.blockTime ? ago(status.blockTime, status.nodeTime || Date.now()) : '–',
  };
  for (const slot of element.querySelectorAll('[data-k]')) {
    const value = values[slot.getAttribute('data-k') ?? ''];
    if (value !== undefined && slot.textContent !== value) slot.textContent = value;
  }
}

function fail(element: Element): void {
  for (const slot of element.querySelectorAll('[data-k]')) if (slot.textContent === '…') slot.textContent = '–';
  element.setAttribute('title', 'Dash Platform could not be reached just now.');
}

function start(element: Element): void {
  if (element.getAttribute('v') !== '1') return;
  const nodes = SEEDS[element.getAttribute('net') === 'testnet' ? 'testnet' : 'mainnet'] ?? [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = async (): Promise<void> => {
    clearTimeout(timer);
    if (document.visibilityState === 'visible') {
      try {
        show(element, await readStatus(nodes));
        element.removeAttribute('title');
      } catch {
        fail(element);
      }
    }
    timer = setTimeout(() => void tick(), REFRESH_MS);
  };
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void tick());
  void tick();
}

for (const element of document.querySelectorAll('dash-chain')) start(element);
