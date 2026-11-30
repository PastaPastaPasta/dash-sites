# Store listing copy

Paste each block as it is. Character limits are noted; every block fits.

## Name (both stores)

```
Dash Sites
```

## Summary

Chrome "Summary" comes from the manifest `description` (132 characters at most) and cannot be edited in the dashboard:

```
Open websites on Dash Platform names such as alice.dash, read and verified from the Dash network itself, with no gateway or DNS.
```

AMO "Summary" (250 at most):

```
Open websites published on Dash Platform names, such as alice.dash. Your browser reads them from the Dash network and checks every file against proofs from the Dash chain, with no gateway, DNS or server in between.
```

## Description (both stores)

Chrome takes plain text (16,000 at most). AMO takes the same text, without the two lines marked *(Chrome only)*; its basic Markdown renders the list.

```
Dash Sites opens websites published on Dash Platform names. Type alice.dash/ in the address bar (or "dash", a space and the name), or use the toolbar button, and the site opens straight from the Dash network.

Nothing sits in between. The extension starts from a checkpoint of the Dash chain bundled with each release, verifies every block header since then, proves the Platform quorum keys from the chain, and then reads the name, its site record and every file from Dash Platform nodes with cryptographic proofs. Each file is checked against the site's manifest before it is shown. There is no gateway, no DNS lookup and no server run by the developer.

- Verified in your browser: proof of work, the masternode list and the quorum commitments are checked locally, and every file's SHA-256 hash is checked against the record its owner signed on Platform.
- Fast after the first visit: the verified chain is kept, so later visits only check new blocks, and recently opened sites are kept for quick reloads.
- Isolated: in Chrome, a site's scripts run in a sandboxed page with no access to the extension, your other tabs or its storage. In Firefox, sites are shown without their scripts.
- Private: no account, no analytics, no telemetry. The optional web fallback is off until you turn it on.
- (Chrome only) Catching searches for .dash names is off until you turn it on.
- Mainnet by default, with testnet in the settings for developers.

How to open a site:
- Type alice.dash/ (with the slash) or http://alice.dash in the address bar.
- Type "dash", a space, then the name.
- Click the toolbar button and enter the name.
- (Chrome only) Optional: turn on "Open the site when the address bar turns alice.dash into a search" in the settings, and a search for exactly a .dash name opens the site instead, before the search leaves your browser.

Anyone can publish a site on a Dash Platform name with the builder at https://dash.site/new. The extension is open source (MIT): https://github.com/PastaPastaPasta/dash-sites
```

## Categories

- Chrome: **Productivity → Tools**. Language: **English**.
- AMO (pick at most two): **Privacy & Security** and **Other**.

## Links

| Field | Value |
| --- | --- |
| Homepage / website | `https://github.com/PastaPastaPasta/dash-sites` |
| Support site | `https://github.com/PastaPastaPasta/dash-sites/issues` |
| Privacy policy URL | `https://dash-sites.thepasta.org/extension/privacy/` |
| License (AMO) | MIT License |

## Single purpose (Chrome, Privacy practices tab)

```
Open websites published on Dash Platform names (such as alice.dash) by reading them from the Dash network and verifying them in the browser.
```

## Images

| Store | Field | File |
| --- | --- | --- |
| Chrome | Store icon (128×128) | `store/chrome/icon-128.png` |
| Chrome | Screenshots (1280×800, in this order) | `store/chrome/screenshot-1-open-a-site.png` … `screenshot-5-settings.png` |
| Chrome | Small promo tile (440×280) | `store/chrome/promo-small-440x280.png` |
| Chrome | Marquee promo tile (1400×560) | `store/chrome/promo-marquee-1400x560.png` |
| AMO | Icon | taken from the add-on itself (`icons/128.png`); nothing to upload |
| AMO | Screenshots (1280×800, in this order) | `store/firefox/screenshot-1-open-a-site.png` … `screenshot-5-settings.png` |

Screenshot captions (AMO asks for one per image; Chrome has none):

1. Type forg3.dash and the site opens, read straight from Dash Platform.
2. Each file is checked against proofs from the Dash chain, with no gateway or DNS.
3. The toolbar button opens any name and shows how far the chain is verified.
4. The viewer follows your system's light or dark theme.
5. No accounts, no analytics. Catching searches (Chrome) and the web fallback are opt-in; on AMO use "No accounts, no analytics. Any web fallback is opt-in."

`npm run build:extension && npm run store:assets` renders the images again from live mainnet sites; `npm run store:icons` renders the toolbar icons from `packages/extension/static/icons/*.svg`.
