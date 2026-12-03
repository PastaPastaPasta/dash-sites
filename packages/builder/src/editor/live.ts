import { useEffect, useRef, type RefObject } from 'react';
import { SEEDS } from '@dash-sites/core/chain';
import type { DashNetwork } from '../page/dash.js';
import { fill, readStatus, type PlatformStatus } from '../widgets/status.js';

const REFRESH_MS = 30_000;
let latest: { network: DashNetwork; status: PlatformStatus } | undefined;

/**
 * Fills the live Dash blocks on the editor's canvas with the numbers they will show when
 * published, read the same way the published page reads them. Returns the ref of the canvas.
 */
export function useLiveNumbers(network: DashNetwork): RefObject<HTMLDivElement | null> {
  const canvas = useRef<HTMLDivElement>(null);
  const show = (): void => {
    if (latest?.network !== network) return;
    for (const element of canvas.current?.querySelectorAll('dash-chain') ?? []) fill(element, latest.status);
  };
  useEffect(show);
  useEffect(() => {
    let stopped = false;
    const read = async (): Promise<void> => {
      if (!canvas.current?.querySelector('dash-chain') || document.visibilityState !== 'visible') return;
      try {
        const status = await readStatus(SEEDS[network] ?? []);
        if (stopped) return;
        latest = { network, status };
        show();
      } catch {
        // The canvas keeps the placeholders; the published page asks again on its own.
      }
    };
    void read();
    const timer = setInterval(() => void read(), REFRESH_MS);
    const watch = new MutationObserver(() => {
      if (!latest && canvas.current?.querySelector('dash-chain')) void read();
    });
    if (canvas.current) watch.observe(canvas.current, { childList: true, subtree: true });
    return () => {
      stopped = true;
      clearInterval(timer);
      watch.disconnect();
    };
  }, [network]);
  return canvas;
}
