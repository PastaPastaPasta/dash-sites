---
name: dash-sites
description: Build, publish, update, and manage websites on Dash Platform names (https://<name>.dash.site, *.dash). From a one-line description to a live site in minutes, with the user's choice of how to sign and pay - DashPay QR code and Open in DashPay button, a plain Dash address, a BIP21 QR code, or Dash Bridge. Also covers registering .dash names, multi-file sites, cost and size optimization, updates, and storage refunds. Use for any request to make, build, create, deploy, publish, update, or manage a dash.site or .dash website.
---

# Dash Sites (`dash.site`)

Websites stored on Dash Platform under a `.dash` name: `alice.dash` is served at `https://alice.dash.site/` (mainnet) or `https://alice.id.dashhq.org/` (testnet). Every file is stored on Platform and checked in the visitor's browser with Platform proofs and SHA-256 hashes; there is no server and no hosting bill. Publishing costs a small one-time storage fee in DASH.

**Default: the fast path below.** Someone says "make me a dash.site that…", and within a couple of minutes the site is live. Use the deeper sections only when the request needs them.

Requirements: Node.js 22 or later, `git`, `npm`, a POSIX `ps` (macOS or Linux), and network access to Dash Platform. The first run builds the `dash-sites` CLI once (about a minute).

Set `PUB=<this skill's directory>/scripts/publish.mjs`. `node "$PUB" fund …` runs `fund-identity.mjs` with its dependencies, and `node "$(node "$PUB" cli)"` runs the CLI itself (called `dash-sites` below).

## Fast path: one sentence to a live site

### 1. Make the site (about 30 seconds)

Create a fresh folder such as `./<name>-site/`, outside any folder that holds secrets. Write a single `index.html` that makes the description real and delightful: a page someone would screenshot, not a template.

- One file, with inline CSS and JS. No external fonts, images, CDNs or trackers. Draw visuals with CSS, inline SVG or emoji. Keep it under about 40 KB, so publishing costs under 0.01 DASH.
- Follow the visitor's theme: `<meta name="color-scheme" content="light dark">` in the head, `color-scheme: light dark` on `:root`, and colours for both themes under `prefers-color-scheme`.
- Mobile-first: `<meta name="viewport" content="width=device-width, initial-scale=1">`, no horizontal scroll at 360px, readable at desktop width.
- Add `<title>`, a meta description, and an inline SVG favicon (`<link rel="icon" href="data:image/svg+xml,...">`).
- No `<a download>`, forms that POST, or service workers: dash.site serves static files only.

If the description is gibberish or keyboard-mash, have fun with it: treat the text as the brief, for example a page that decodes it or celebrates it. Don't refuse over nonsense input. The usual content limits still apply, because the site is public and permanent: no impersonation, phishing, or private details about real people.

### 2. Choose how to sign and pay

Ask which fits, in one short question, unless the user already said. Offer all of these:

| User has | Option | What they do |
| --- | --- | --- |
| DashPay with a `.dash` name (phone, or desktop Dash Wallet) | **A. DashPay sign-in** (recommended) | Scan a QR code or tap Open in DashPay, approve once |
| Any Dash wallet or exchange, no `.dash` name yet | **B. Pay a Dash address** | Send DASH to a plain address or a BIP21 QR code, their choice |
| Wants to hold keys in their own browser | **C. Dash Bridge** | Uses https://bridge.thepasta.org/?network=mainnet (bare URL is testnet), then hands you `identity.json` |

The name must belong to whoever signs. Option A publishes only to names the DashPay identity already owns (a sign-in key can't register names; register new ones in DashPay). Options B and C can register a new name.

### 3A. DashPay: cost, then QR and button

```sh
node "$PUB" start ./<name>-site --name <name>
```

This prints what the name serves now, the size and the **estimated cost**, then starts the DashPay sign-in and prints a terminal QR code, the `Open in DashPay` link, and the expiry (10 minutes). The sign-in keeps waiting in the background after the command returns.

In your reply, keeping the text around them short, show:

1. The estimated cost, and what it replaces, in one line.
2. The QR code: copy the block between the triple backticks exactly, inside a code block.
3. The button: the markdown link `[Open in DashPay](dashpay://connect?...)` exactly as printed, and the raw `dashpay://` link on its own line for frontends that don't make custom-scheme links clickable.
4. "Scan with DashPay (More → Tools → Connections → Scan QR) or tap Open in DashPay, then approve. Expires at <time>."

**Always show the QR code and always show the button**, on every device and frontend. You may also show the SVG at the printed `QR code image:` path if the frontend shows images, but never instead of the text QR code. Show it to the user only, not in public places: it holds no secret, but if a second wallet answers, the sign-in stops.

If `start` says the user is already signed in, there is no QR code and no wallet approval: show the cost and what it replaces and get a clear yes before `finish`. Otherwise run `finish` (step 4) right after showing the QR code, in the same turn. `--fresh` asks the wallet again.

### 3B. Dash address or BIP21 QR: fund an identity

Use this when the user has DASH but no DashPay name. Ask whether they want a **plain Dash address**, a **scannable QR code**, or **both**. Use new file names for every identity (below `<name>` is the site name) and **never delete, move or overwrite an existing `funding-*.json`, `identity*.json` or Bridge `identity.json`**: they hold keys for names, sites or unspent DASH. If a path exists, pick another.

1. Estimate first with a dry run, `dash-sites publish ./<name>-site --name <name> --network mainnet --brotli --dry-run`, and read `estimated cost`. Ask for that plus about 0.015 DASH for the name and fees (at least 0.02 DASH).
2. Create keys and show the payment request. The state file is written (0600) before anything is shown:
   ```sh
   node "$PUB" fund init --network mainnet --amount 0.03 --format both --qr deposit-qr.svg \
     --state ~/.config/dash-sites/funding-mainnet-<name>.json
   ```
   Show the address and/or the QR block exactly as printed.
3. After the user says they sent it:
   ```sh
   node "$PUB" fund complete --state ~/.config/dash-sites/funding-mainnet-<name>.json \
     --out ~/.config/dash-sites/identity-mainnet-<name>.json
   ```
   It waits for the deposit, one block and a ChainLock (a few minutes, up to 15), creates the identity and writes the identity file (0600). Run it in the background and wait for it. It is crash-safe: if it stops, run it again with the same `--state`.
4. Register the name if the identity doesn't own one yet (instant for names with a digit 2-9, or 20+ characters; names of 3-19 characters made only of letters, `0`, `1` and `-` need a masternode vote and are refused):
   ```sh
   dash-sites register <name> --network mainnet --identity-file ~/.config/dash-sites/identity-mainnet-<name>.json
   ```
5. Then show the cost and get the user's yes:
   ```sh
   node "$PUB" start ./<name>-site --name <name> --identity-file ~/.config/dash-sites/identity-mainnet-<name>.json
   ```

To top up an existing identity instead, add `--identity <id>` to `init`. Option C (Dash Bridge): do the dry run in step 1 first so the user knows how much to send, then pass Bridge's `identity.json` as `--identity-file`. Details: [references/funding-and-identity.md](references/funding-and-identity.md).

### 4. Publish and verify

```sh
node "$PUB" finish ./<name>-site --name <name>                      # DashPay
node "$PUB" finish ./<name>-site --name <name> --identity-file <file> # address, QR or Bridge
```

With DashPay it first waits for the approval. It publishes with brotli packing, checks the new record on Platform with proofs, and prints `LIVE: https://<name>.dash.site/`. Run it in the background and wait for it (the code lives 10 minutes, longer than some tool timeouts); if it gets cut off, run it again. If the frontend can't show text while a command runs, end the turn after the QR code and run `finish` when the user says they approved.

Finish with the live link on its own line, then one line on what was built and what it cost.

### If something goes wrong

- **Code expired, or the wallet said it was used or invalid:** run `start` again and show the new QR code and button.
- **"the answering wallet … does not own <name>.dash":** the user approved with a wallet that doesn't own the name. Ask which name their DashPay identity owns.
- **"is owned by …, not by …":** the identity file doesn't own the name. Use a name it owns, or register one.
- **"does not resolve to it yet":** the publish went through but the answering node was behind. Don't publish again; check with `resolve` in a minute.
- **Insufficient balance or allowance:** top up with 3B (`--identity <id>`), or for DashPay the key's 0.2 DASH allowance has run out: sign in again with `--fresh`.

## Beyond the fast path

### Bigger sites and lower fees

Storage costs about 0.35 DASH per stored MB, in 14,700-byte chunks; up to 32 chunks (about 470 KB compressed) load in a single query. To keep it small:

- Minify HTML/CSS/JS; drop `.map` files and unused assets; pre-optimize images (WebP/AVIF, SVGO) and fonts (subset WOFF2). Already-compressed types are stored as is.
- `publish.mjs` always uses `--brotli`. With the CLI directly, pass `--brotli`, and `--external external.json` for unmodified npm files (fetched from jsDelivr/unpkg and checked by SHA-384) or `--elsewhere places.json` for large media on HTTPS/IPFS (checked by SHA-256).
- Dry-run and preview with the same flags: `dash-sites publish ./site --name <name> --network mainnet --brotli --dry-run` and `dash-sites preview ./site --name <name> --port 8080`.

Multi-file sites publish the same way (`start`/`finish` take any folder with an `index.html`); add `--spa` with the CLI for single-page apps. Full rules: [references/fee-optimization.md](references/fee-optimization.md) and [references/site-authoring-and-cli.md](references/site-authoring-and-cli.md).

### Names

```sh
dash-sites resolve <name> --network mainnet                     # who owns it, what it serves
dash-sites names --network mainnet --identity-file <file>       # names an identity owns
dash-sites register <name> --network mainnet --identity-file <file>
```

3-63 characters of `[a-zA-Z0-9-]`, no leading/trailing `-`, no subdomains. Names of 3-19 characters made only of letters, `0`, `1` and `-` are contested (masternode vote and deposit) and `register` refuses them; include a digit 2-9 or use 20+ characters. Wallet sign-in keys can't register names.

### Updates, refunds, taking down

- **Update:** edit the folder and run `start`, show the cost, get a yes, then `finish`. Unchanged chunks are reused for free, and `finish` does nothing if the name already serves that exact folder.
- **Refunds (about 75% of storage fees):** `dash-sites publish … --prune` deletes chunks of releases before the one replaced; `dash-sites gc --network mainnet [--dry-run]` deletes every chunk no site uses. Neither deletes anything until every site record is older than `--grace` (default 25 hours). Never run two publishers for one identity while pruning.
- **Alias:** `dash-sites alias --name <other> --to <name> --network mainnet`, signed in as the owner of `<other>`, sends `<other>.dash` to the site of `<name>.dash`. It stores no content and follows every update.
- **Take down:** `dash-sites unpublish --name <name> --network mainnet`, then `gc` after the grace period.
- Without a DashPay sign-in, add `--identity-file <file>` to `publish`, `gc`, `alias`, `unpublish` and `names`.
- **Sign out:** `dash-sites logout --network mainnet`; to revoke the key at once, remove "Dash Sites" in DashPay → Connections.

## Rules

- Mainnet by default. For rehearsals pass `--network testnet` to every command; sites go to `https://<name>.id.dashhq.org/` and the faucet funds them.
- Show the estimated cost before any publish, and get a yes when no wallet approval stands in for one.
- Never print, log, paste or commit private keys, seeds, `identity.json`, `funding-*.json` or `session.*.json`. Keep them 0600 outside the site folder and outside any git repository. The site folder is published publicly and permanently.
- `publish.mjs` keeps the sign-in request, its QR code, the login log and the grant summary (no keys) in `$XDG_STATE_HOME/dash-sites-skill/` (default `~/.local/state/dash-sites-skill/`). Older versions used `~/.local/state/quick-dash-site/` and `~/.cache/quick-dash-site/`, which can be deleted.

## Reference docs

- [references/funding-and-identity.md](references/funding-and-identity.md): DashPay sign-in, `fund-identity.mjs` (address, QR, top-up, resume), Dash Bridge, testnet faucet, name rules, `identity.json` format.
- [references/fee-optimization.md](references/fee-optimization.md): credit formula, chunking, `--brotli`, `--external`, `--elsewhere`, asset optimization, refunds.
- [references/site-authoring-and-cli.md](references/site-authoring-and-cli.md): every CLI command and flag, routing rules, link checks, limits, troubleshooting.
