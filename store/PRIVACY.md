# Dash Sites extension: privacy policy

Applies to the Dash Sites browser extension for Chrome and Firefox, version 0.3.0 and later. Last updated 30 November 2026.

Dash Sites opens websites published on Dash Platform names, such as `alice.dash`. It reads them from the Dash network and checks them in your browser. The developer runs no server for the extension and receives no data from it: no account, no analytics, no telemetry, no crash reports, no advertising.

## What leaves your browser, and to whom

- **Dash network nodes.** To open a name, the extension asks Dash Core and Dash Platform nodes, by IP address, for block headers, the masternode list, the name, its site record and the site's files. Those nodes are run by independent masternode operators, not by the developer. Like any server you connect to, a node sees your IP address and what it is asked for, which includes the `.dash` name you open. Nodes are picked from a list bundled with the extension and from masternode lists the extension has verified.
- **Files a site keeps elsewhere.** A site's publisher can keep some files outside Platform, on npm CDNs, IPFS gateways or web addresses. When a site lists such a file, your browser fetches it from there, so that host sees your IP address and the file it serves.
- **The site's own links and scripts.** In Chrome, a site's scripts run in a sandboxed page with no access to the extension or your other tabs, and can reach the addresses they link to, as any website can. In Firefox, sites are shown without their scripts.
- **The web fallback, only if you turn it on.** Off by default. If you turn it on in the settings and Dash Platform cannot be read, the extension offers a button to open the site on the web domain you chose. That domain then sees your visit.

Nothing else is sent. The extension never sends your browsing history, the pages you view on other sites, your searches, or any identifier.

## Searches

Catching searches is in the Chrome version only. It is off until you turn it on, and the browser asks you to allow it. When on, a search for exactly a `.dash` address on a listed search engine (for example a Google search for `alice.dash`) is turned into a visit to that site before the search leaves your browser. The extension checks each new page address in your browser only to spot such searches; it does not record, keep or send them. Any other search is left alone.

## What is stored on your device

- Your settings, in the browser's extension storage.
- The verified state of the Dash chain (block headers, Platform quorum keys and node addresses), so the next visit only checks new blocks.
- The last 40 sites you opened (their records, manifests and files), in the extension's own storage, so they open faster and can be checked again.

This stays in your browser. "Forget the verified chain" in the settings deletes the chain state, the learned nodes and the stored sites; removing the extension deletes everything. Sites you open cannot read it: they run in an isolated origin whose storage lasts only while the page is open.

## Sharing and sale

The developer collects no user data, so there is none to sell, share, transfer or use for advertising, credit decisions or anything else. The extension's use of data is limited to opening the sites you ask for.

## Changes and contact

Changes to this policy are published at this address, https://github.com/PastaPastaPasta/dash-sites/blob/main/store/PRIVACY.md, with the date above updated; its history is the file's commit history. Questions and reports: [github.com/PastaPastaPasta/dash-sites/issues](https://github.com/PastaPastaPasta/dash-sites/issues). The source code is public at [github.com/PastaPastaPasta/dash-sites](https://github.com/PastaPastaPasta/dash-sites).
