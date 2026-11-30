import { searchRules, siteRules, type Settings } from '../src/shared.js';

/** The rules the Chrome worker installs for these settings (background.ts composes them the same way). */
export const redirectRules = (base: string, settings: Settings, sandbox: boolean): chrome.declarativeNetRequest.Rule[] => [
  ...siteRules(base, sandbox),
  ...(settings.catchSearches ? searchRules(base) : []),
];
