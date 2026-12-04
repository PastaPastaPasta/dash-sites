// The script a published site carries when one of its blocks shows live Dash Platform data.
// It holds no key and writes nothing: it reads public numbers from Platform nodes and puts them
// into the markup the builder already published. Comments, polls and signing in are drawn by a
// second script of the site, loaded only on a page that has one of them.
import { SEEDS } from '@dash-sites/core/chain';
import { WIDGET_PATHS } from '@dash-sites/core/widgets';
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

const SOCIAL = 'dash-comments[v="1"],dash-poll[v="1"],dash-login[v="1"]';

/** The script that draws these blocks did not load: say so in place of a loading state that would never end. */
function unloaded(): void {
  for (const element of document.querySelectorAll(SOCIAL)) {
    const note = document.createElement('p');
    note.className = 'dw-bad';
    note.setAttribute('role', 'alert');
    note.style.margin = '.8em 0 0';
    note.textContent = 'This part of the page could not be loaded. Reload the page to try again.';
    const reading = element.querySelector('.dw-wait,.dw-meta');
    if (reading) reading.replaceWith(note);
    else element.append(note);
    for (const waiting of element.querySelectorAll('.dw-sk')) waiting.remove();
    for (const busy of element.querySelectorAll('[aria-busy]')) busy.removeAttribute('aria-busy');
  }
}

if (document.querySelector(SOCIAL)) {
  const social = WIDGET_PATHS.social;
  import(social).catch(unloaded);
}
