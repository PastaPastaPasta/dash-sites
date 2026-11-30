# Dash Sites extension

Opens `alice.dash` straight from Dash Platform. The extension verifies the Dash
chain from a checkpoint it ships with, proves the Platform quorum keys from
that chain, reads the name, its site record and its files from Platform nodes
with proofs, checks every file's hash, and renders the site in a sandbox.
Everything on Platform comes from Dash nodes by IP address, with no gateway,
static host, DNS name or quorum service. What a site keeps or links outside
Platform (npm files, IPFS, web addresses) loads from there, as it would in any
browser.

```sh
npm ci && npm run build
# packages/extension/build/chrome, packages/extension/build/firefox, and a zip of each
npm run e2e:extension           # Chromium: opens forg3.dash, a search, a name with no site
npm run e2e:extension-static    # the Firefox build's script-free renderer, driven in Chromium
npm run e2e:resolve -- forg3    # the same resolution in Node, logging every host contacted
npm run e2e:extension-browsers -- chrome packages/extension/build/chrome    # real Google Chrome
FIREFOX=/path/to/firefox npm run e2e:extension-browsers -- firefox packages/extension/build/firefox
```

Load `build/chrome` unpacked from `chrome://extensions`, or `build/firefox`
from `about:debugging`.

## How a name opens

```
alice.dash ──DNR──▶ site.html#alice.dash/            (extension page, privileged)
                     │ 1. headers since the checkpoint (DAPI Core, by IP)
                     │ 2. masternode list + quorums, checked against the block
                     │ 3. EvoSDK, quorum keys answered in-page from step 2
                     │ 4. DPNS name + site record + chunks, with proofs
                     │ 5. every file checked against the manifest's SHA-256
                     ▼
                 sandbox.html (Chrome: opaque origin, sandbox CSP, no chrome.*)
                 static frame (Firefox: opaque origin, no scripts)
```

### 1–2. Quorum keys from the chain, not from a server

`@dash-sites/core/chain` does this, and `src/chain.ts` keeps the result in
`chrome.storage.local` so the next visit only checks new blocks.

- **Checkpoint.** `CHECKPOINTS` in `packages/core/src/chain/checkpoints.ts`
  holds the last 24 headers up to a recent block for mainnet and testnet.
  `npm run chain:checkpoint` refreshes it for a release. It reaches the new
  checkpoint by verifying every header from the old one, so a release can only
  move the checkpoint along the chain the previous release trusted.
- **Headers.** `Core/subscribeToBlockHeadersWithChainLocks` from DAPI nodes.
  Each header must link to the previous one, carry exactly the DarkGravityWave
  difficulty (with testnet's minimum-difficulty rules), meet it with its X11
  hash, be later than the median of the last 11, and be less than two hours
  ahead.
  - Six nodes are asked for their tip. Once the extension knows at least 8
    nodes from a proven list, two of every six still come from the bundled
    seeds; with no stored proof, learned seeds fill the other four (see Node
    discovery).
  - Each node is asked only for headers up to the height it claims: its tip, or
    the block of a list it sent.
  - A node that times out or answers short goes to the back of the queue. It is
    dropped only for data that breaks these rules. So a node that claims a
    higher tip can neither get honest ones dropped nor stall the sync.
  - The chain is stored 12 blocks below the verified tip. If nodes' headers do
    not follow the stored chain (it was on a branch the network left), the sync
    starts again from the checkpoint, and drops the quorum keys and nodes the
    stranded chain proved. A network failure does not trigger this. A quorum
    key proven above the stored chain is kept by the next sync only if its
    block is still in the chain that sync verified.
- **Masternode list and quorums.** `Core/subscribeToMasternodeList` returns
  Core's `protx diff` from genesis to the tip, as CBOR. The list is accepted
  only if:
  - the coinbase is proven into that block's merkle root by its partial merkle
    tree;
  - the block is on the verified header chain;
  - the quorum commitments hash to the coinbase's `merkleRootQuorums`;
  - the masternode entries hash to `merkleRootMNList`.
  The quorum keys are covered by the quorum root, and the member count is taken
  from the hashed bitset. Evonode addresses are covered by the masternode list
  root: from the extended addresses of version 3 entries, and from `service`
  and `platformHTTPPort` of version 2 entries. Version 1 entries hash neither
  the type nor the port, so they are not used. A list whose masternode root
  does not match still gives its quorums, but no nodes.
- **Lists must agree.** Each round of tips waits for a bundled seed to answer
  (or for 2.5 s), so a stored list that answers fastest cannot keep the seeds
  out. Lists are then asked from one seed and from nodes picked at random, not
  by speed, plus a spare. The round ends once two lists check out and the
  seed's has arrived (or 5 s after that, if the seed is slow); slower requests
  are cancelled. A seed whose list request or proof fails is replaced by another
  seed, from this round (while the 5 s last) or the next; if no seed is left,
  the sync fails. Each list must be proven against a block of the verified
  chain, and a quorum key (or a node) is used only if **every** proven list
  holds it. A node that mines one
  block of its own, with a forged quorum in its coinbase, therefore cannot get
  that quorum used unless it also controls every other list, the seed's
  included when the round has one (a slow seed's list can be left out, as the
  trust model below lists). Quorums proven by earlier syncs are kept as
  "previous" quorums, so responses signed by a quorum that just rotated out
  still verify.
- **Each list is read once.** A list starts with its coinbase and the coinbase's
  merkle branch, about 1.4 KB of the 1.36 MB. The first node whose list heads a
  set of roots sends the rest; the others stop after the head. Each of their
  heads still has to prove its coinbase into a block of the verified chain, and
  it counts as a list once a list with the same roots is proven in full, since
  the same roots mean the same quorums and entries. If the list being read
  fails or does not check out, or is not done 2.5 s after a head waits on it,
  a waiting node sends its whole list.
- **Into the SDK.** evo-sdk 5.1.0 in trusted mode is pointed at
  `https://quorums.dash-sites.invalid`. A `fetch` hook (`withLocalQuorums`)
  answers `/quorums` and `/previous` from the proven list, so that request
  never leaves the background worker. When the SDK meets a quorum it has no key for, it asks
  again, and the hook syncs the chain if the list is more than 30 s old. If
  that sync fails, the stored keys are used.

### One proof for every tab

The background worker does all of this once, for every tab:

- **The proven chain state** is kept in `chrome.storage.local` and used as soon
  as it exists, whatever its age. It is refreshed in the background once it is
  10 minutes old, and when the SDK meets a quorum it has no key for (at most
  every 30 s). A sync already running is joined, not repeated. Each sync starts
  from the stored chain and checks only the new headers; DAPI serves the
  masternode list only as a diff from genesis, so a list of about 1.36 MB is
  read whenever the roots changed, and only the heads of the others (more when
  nodes sit at blocks whose roots differ). The quorums and nodes of the last
  few lists read in full are stored with their roots, so a sync whose heads
  prove roots seen before reads no list in full. Roots change when a quorum
  is mined or a masternode entry changes, so a refresh soon after reads only
  the heads: for example 32–48 KB, instead of 1.4 MB, in syncs 90 s apart.
- **One SDK**, with the verifier compiled once, connected to nodes of the proven
  list that answered a probe within 2.5 s (probed again if all of them fail).
- **Nothing runs for ordinary browsing.** The worker proves the chain only when
  a viewer asks it to open a name. A viewer that waits pings the worker every
  20 s, so Chrome does not stop it mid-read. "Forget the verified chain" in the
  settings also stops work already running from storing anything.
- **Sites** are read and checked once and kept in IndexedDB (up to 40, least
  recently used dropped; a check that finds a site unchanged rewrites only its
  small metadata record). A viewer shows a site Dash Platform proved current in
  the last 10 minutes at once, from that store, and asks the worker to check it
  again behind it ("checking for updates" in the badge). A newer revision is
  shown when it arrives; a site that is gone is removed. Opens of one name from
  several tabs share one read.

Measured in headless Chromium on mainnet, time until a site's content is on
screen:

| Open | Before | Now |
| --- | --- | --- |
| First open in a new profile | 4.2–6.0 s | 1.2–2.3 s |
| Second tab, same site | 0.64–0.66 s | 0.09–0.12 s |
| New tab, another site | 0.64–8.6 s | 0.12–0.35 s |
| New tab after 45 s | 3.1–4.2 s (proves again) | 0.08–0.11 s |
| After a browser restart | 0.65–1.7 s | 0.11–0.15 s |
| Restart with a 3-hour-old proof, a site never opened | 7.7 s | 1.0–2.3 s |


### 3–5. Reading the site

This is the resolution the gateway shell uses (`resolveName`, `loadManifest`,
`readFile` from `@dash-sites/core`), with `queryWithProof` on every read. All
files are read and hash-checked before the first render. Files a manifest
keeps outside Platform are fetched from where it keeps them and must match
the manifest's size and SHA-256 like any other file: `ext` from the npm CDNs,
`src` from its `https://` places, and `ipfs://` places through public HTTPS
gateways (Filebase, Pinata, then `dweb.link`). Each file gets 20 seconds per
place it can come from, plus time for its size at 128 KB/s. One that no place
serves in that time is left out and the badge counts it; checks after five
minutes ask for it again, and the site is redrawn only if it then loads.

### Node discovery without DNS

`SEEDS` (next to the checkpoint) lists up to 48 evonode HTTPS endpoints as IP
addresses, taken from a masternode list proven at the checkpoint. After the
first sync, the extension uses every valid evonode in the latest proven list
instead, keeping only nodes most lists hold. Both IPv4 and IPv6 are handled:
`https://[v6]:port` comes from the extended addresses of version 3 entries, and from `service` before that. On
mainnet today every evonode advertises IPv4 only. Nodes are untrusted: a node
that sends invalid headers or a list that does not hash is dropped. A node
that sends an old tip only delays the sync: others are asked for the higher
headers.

**Learned seeds.** Each sync that proves nodes keeps 48 of them as learned seeds
(those it kept before and the list still holds, then others at random), stored
as `seeds:<network>`, apart from the chain proof. When there is no stored proof
(first run after it was lost, or a restart from the checkpoint), they are asked
in its place, next to the bundled seeds. They are not seeds: only a bundled seed
corroborates a sync, and a learned node that sends a list on another branch is
dropped like any other node. So a zip whose bundled seeds have all gone away
still starts; each sync then waits out the 2.5 s grace for a bundled seed and
goes on without one, as it did before. "Forget the verified chain" removes them
too.

## Typing `alice.dash`, per browser

| What is typed | Chrome | Firefox |
| --- | --- | --- |
| `alice.dash` | `.dash` is not a TLD Chrome knows, so the omnibox runs a search. Once the user turns catching on (it asks for the optional host permissions then), a DNR rule matches the search URL of the engines in `SEARCH_ENGINES` (google.com and 14 Google country domains, Bing, DuckDuckGo, Brave, Yahoo, Ecosia, Startpage, Kagi, Qwant) when the query is exactly a `.dash` address, and redirects before the request is sent. Tested: no response from Google. | The search goes to the search engine. The Firefox build leaves search catching out: AMO's policies forbid intercepting searches bound for a search engine. |
| `alice.dash/`, `http://alice.dash/blog` | Parsed as a URL. A DNR `main_frame` rule redirects to the viewer before any DNS lookup. Tested. | Same. |
| `dash alice` (keyword, then space) | `omnibox` API. | Same API. |
| Another search engine (Yandex, Baidu, Naver, Seznam, Mojeek, Presearch, You.com, AOL, Ask, MetaGer, Swisscows, Yahoo Japan), or a listed engine the extension has no host access to (a Google domain not in its host permissions, or access the user withheld) | `webNavigation.onBeforeNavigate` sees the search URL and opens the viewer. By then the engine has the query. | Not caught (no search catching in Firefox). |

Every other request to a `.dash` address (an image, style, media file or fetch
the viewer has no file for, such as a missing file or one kept outside
Platform) is blocked by a DNR rule before DNS. This is tested in Chromium.
Firefox gets the same rule, but whether Firefox applies DNR to requests from
the extension's own pages is not verified (Playwright cannot load extensions
into Firefox).

Remaining leaks: the browser itself may resolve `alice.dash` in DNS while you
type, through Chrome's omnibox preconnect or Firefox's "did you mean" check.
The extension cannot stop that. Turning off page preloading in the browser
does. Search catching (Chrome only) is off until the user turns it on, in the settings or from the popup's offer.

## Origin, CSP and storage

- **The viewer** (`site.html`) is an extension page. Its CSP is
  `script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'`,
  and it refuses to run in a frame. It has the extension APIs, reads checked
  sites from the extension's IndexedDB, and never runs site code. The SDK and
  the chain proof run in the background worker; only `site.html` pages may ask
  it to open a name.
- **Chrome: `sandbox.html`.** A manifest sandbox page: an opaque origin with
  no `chrome.*` APIs. It sits in an `<iframe sandbox="allow-scripts
  allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals
  allow-downloads">`, with no `allow-same-origin` and no top navigation. Its
  CSP comes from `content_security_policy.sandbox`: scripts, styles, fonts,
  frames, images, media and `connect-src` may use `https:` (and `wss:`) as on
  the web, besides inline, `blob:` and `eval`; `form-action 'none'`.
  - The viewer sends the page and the verified files by `postMessage` to that
    frame only. The sandbox accepts one message, from its parent, from the
    extension's origin.
  - The sandbox rewrites the page so every site URL loads a `blob:` of the
    verified bytes: `src`, `srcset`, stylesheets, CSS `url()` and `@import`,
    and module imports (made absolute, then resolved by an import map). An
    `import()` of a computed specifier is resolved when it runs, against the
    module's site URL.
  - The page is set with `<base href="https://alice.dash/…">`, so links and
    `new URL()` see site addresses.
  - `fetch` and `XMLHttpRequest` to the site's own URLs are answered from the
    verified files.
  - Same-site links, `GET` forms, `window.open` and the history API are passed
    to the viewer, which keeps its own URL (`site.html#alice.dash/path`) in
    step.
  - Messages from the sandbox are shape-checked (`asFrameMessage`). They can
    only ask the viewer to show another `.dash` address, set the title, or
    leave for an `http(s)` URL.
- **Firefox** has no sandboxed extension pages, and MV3 forbids inline and
  `blob:` scripts on extension pages. So Firefox renders without site
  scripts:
  - The page goes into an `<iframe sandbox="allow-popups
    allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation">`
    as `srcdoc`: an opaque origin with scripting off.
  - Files are inlined as `data:` URLs.
  - Links are rewritten to the viewer's own URL with `target=_top`, so they
    work with no script.
  - The details panel says scripts are off.
- **Storage.** A site gets in-memory `localStorage` and `sessionStorage` (an
  opaque origin has none), so nothing persists across page loads. Cookies,
  IndexedDB and service workers are not available. The extension stores its
  settings, the proven chain snapshot and the learned seeds in `chrome.storage.local`, and the
  sites it checked (record, manifest and files) in its own IndexedDB, keeping
  the 40 most recently used. "Forget the verified chain" in the settings
  removes the snapshot, the learned seeds and the stored sites. Nothing is sent anywhere else.
- **Address bar.** It shows `chrome-extension://…/site.html#alice.dash/path`.
  The viewer's own bar shows `alice.dash/path`.

## Known limits

- **Trust model is SPV plus the coinbase commitment, from several nodes.** The
  extension checks proof of work, difficulty and every Merkle root. It does not
  check ChainLock signatures or the quorum commitments' BLS signatures. To
  commit a fake quorum key, an attacker must control every node whose list the
  extension uses, including a bundled seed (unless no seed sends its tip
  within 2.5 s, the seed sends no list within 5 s of two others checking out,
  or its list is for a block older than the headers the sync kept), and mine a block at full mainnet difficulty with the forged
  quorum in its coinbase. Fixing this fully takes
  ChainLock checks against quorums proven earlier, or Core's DIP 175 quorum
  proofs (`getquorumproofchain`) served by DAPI. The bundled verifier already
  checks those proofs (`WasmVerifiedContext`); DAPI does not serve them yet.
- **Testnet** lets anyone mine a minimum-difficulty block when ten minutes
  pass without one, so its proof of work protects almost nothing. Use testnet
  for testing only.
- **Fingerprinting.** `site.html` and `sandbox.html` are web-accessible (the
  redirect rules need that), so a web page can detect that the extension is
  installed.
- **First run.** Headers stream at about 250 per second from one node. Mainnet
  makes about 550 blocks a day, so a checkpoint a month old costs about a
  minute on first run. Releases should refresh the checkpoint, and later
  visits only check new blocks.
- **Single-page apps.** In Chrome, a sandboxed page's `location` is the
  sandbox's address, so routers that read `location.pathname` see
  `/sandbox.html`. Hash routers and multi-page sites work. Firefox runs no
  site scripts.
- **Size.** The verifier WebAssembly is 31.6 MB, and each zip is about
  11.3 MB. The background worker compiles it once each time the browser starts
  the worker.

## Permissions

| Permission | Why |
| --- | --- |
| `declarativeNetRequestWithHostAccess`, host access to `*.dash` | Redirect `.dash` addresses to the viewer, and block any other `.dash` request, before it leaves the browser |
| `storage` | Settings, and the proven chain state, so the next visit only checks new blocks |
| Optional, Chrome only: host access to the listed search engines, `webNavigation` | Asked for when "Open the site when the address bar turns alice.dash into a search" is turned on (settings or popup): redirect a search for exactly a `.dash` name, and catch it on engines the rules do not list |

[store/PERMISSIONS.md](../../store/PERMISSIONS.md) has the full justification for each.

No host permission is needed for Dash nodes: DAPI answers cross-origin
requests. Nor for files a site keeps outside Platform: the npm CDNs and IPFS
gateways answer cross-origin too, and an `https://` place must. No telemetry.
The extension's own requests go to Dash nodes by IP, plus those files when a
site lists them; a site's own pages reach whatever they link to. The
fallback to a web domain (for example `dash.site`) is off unless turned on in
the settings. Even then, it is only offered as a button when Platform cannot
be read.

## Publishing to the stores

[store/SUBMIT.md](../../store/SUBMIT.md) is the step-by-step procedure for the
Chrome Web Store and Firefox Add-ons, with the listing copy, images, privacy
policy ([store/PRIVACY.md](../../store/PRIVACY.md), linked from the stores as
https://github.com/PastaPastaPasta/dash-sites/blob/main/store/PRIVACY.md) and the AMO
source-build notes next to it. The release workflow (`ext-v*` tags) publishes
the two store zips, the source zip AMO needs and a zip of the listing assets,
after checking that a clean build from the source zip reproduces both store
zips byte for byte. `web-ext lint` on the Firefox build is clean.
