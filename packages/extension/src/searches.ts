// Catching searches for a .dash name: an opt-in that needs optional permissions. Kept apart from the
// pages so the state logic can be tested without a browser.
import { loadSettings, searchesAllowed, storedSettings, updateSettings } from './shared.js';

/** Catching is on when the user has not turned it off and the browser granted what it needs. */
export async function searchesOn(): Promise<boolean> {
  return (await loadSettings()).catchSearches && (await searchesAllowed());
}

/** The popup offers catching until it is on, or the user turned it off in the settings. */
export async function offerSearches(): Promise<boolean> {
  return (await storedSettings()).catchSearches !== false && !(await searchesAllowed());
}

/** A grant made anywhere (Firefox closes the popup while it asks) turns catching on. */
export async function enableOnGrant(): Promise<void> {
  if (!(await loadSettings()).catchSearches && (await searchesAllowed())) await updateSettings({ catchSearches: true });
}
