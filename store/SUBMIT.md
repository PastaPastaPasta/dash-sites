# Publishing Dash Sites to the Chrome Web Store and Firefox Add-ons

A numbered procedure from nothing to both listings submitted, then how to ship updates.
All the text to paste is in [LISTING.md](LISTING.md), the permission answers in
[PERMISSIONS.md](PERMISSIONS.md), the AMO build notes in [AMO-SOURCE.md](AMO-SOURCE.md).
Images are in `store/chrome/` and `store/firefox/`, and in the release's store zip.

Allow about 90 minutes: 30 for the accounts, 30 for each store.

---

## Part A. Cut the release (once per version)

**0.3.0 is already cut:** release https://github.com/PastaPastaPasta/dash-sites/releases/tag/ext-v0.3.0, built from `91a0c80` with the checkpoints moved to mainnet 2581031 and testnet 1601455, by run https://github.com/PastaPastaPasta/dash-sites/actions/runs/46487279662 on 30 November 2026. Start at step 6. Running the workflow again for `ext-v0.3.0` fails on purpose, because the release exists.

1. Check that `main` is green: https://github.com/PastaPastaPasta/dash-sites/actions (CI on the latest commit).
2. Check the version: `packages/extension/package.json` says `"version": "0.3.0"`. The tag must be `ext-v` plus that version.
3. Open https://github.com/PastaPastaPasta/dash-sites/actions/workflows/extension-release.yml.
4. Click **Run workflow**. Branch: **main**. Tag: `ext-v0.3.0`. Leave "Tag the release notes start from" empty. Leave **Publish as a prerelease** unticked. Click **Run workflow**.
   (Pushing the tag `ext-v0.3.0` does the same.)
5. Wait for the run to go green: usually about 2 minutes (the 0.3.0 run took 1m47s). Moving the checkpoints can add up to 20 minutes if nodes are slow. It moves the chain checkpoints to a recent block, tests, builds, lints the Firefox build as AMO does, builds the source zip, rebuilds both zips from that source zip and checks they are identical, then publishes the release.
6. Open the release it made: https://github.com/PastaPastaPasta/dash-sites/releases/tag/ext-v0.3.0. Download these into one folder:
   - `dash-sites-extension-chrome-0.3.0.zip` (Chrome Web Store upload)
   - `dash-sites-extension-firefox-0.3.0.zip` (AMO upload)
   - `dash-sites-extension-source-0.3.0.zip` (AMO source code)
   - `dash-sites-extension-store-0.3.0.zip` (listing images and texts; unzip it)
   - `SHA256SUMS`

   The release also has `checkpoints.ts`, the chain checkpoints this build used. It is for the record only, and no store needs it.
7. In that folder, run `sha256sum -c SHA256SUMS --ignore-missing` (macOS: `shasum -a 256 -c SHA256SUMS`). Every line should say OK.
8. Optional smoke test, 2 minutes: in Chrome open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the folder you unzipped the Chrome zip into, then type `forg3.dash/` in the address bar. The site opens and the badge says "Verified from Dash Platform". Remove that copy before installing from the store.

## Part B. Chrome Web Store

### B1. Developer account (first time only)

1. Use the Google account that should own the listing (a dedicated one is easier to hand over later). Turn on 2-Step Verification for it first: https://myaccount.google.com/signinoptions/two-step-verification. The dashboard requires it to publish.
2. Open https://chrome.google.com/webstore/devconsole and sign in.
3. Accept the **Developer Agreement** and click **Accept and continue** (or **Pay registration fee**).
4. Pay the one-time **US$5** registration fee by card. It is charged once per account.
5. In **Account** (left menu):
   1. **Publisher name**: `Dash Sites` (shown on the listing as "Offered by"). Leave empty to show the account's name instead.
   2. **Contact email**: enter the address, click **Verify**, and click the link in the email Google sends. You cannot publish until it is verified.
   3. **Trader / non-trader declaration** (EU Digital Services Act): choose **Non-trader** (the extension is free and not part of a business). If you publish it as a business, choose Trader and fill in the address and phone, which are then shown on the listing.
   4. Click **Save changes**.
6. Google may ask to verify your identity (a document scan or a payments profile check) before the first submission. Follow the banner if one appears; it can take 1 to 3 days.

### B2. Create the item

1. In https://chrome.google.com/webstore/devconsole click **+ New item**.
2. Choose `dash-sites-extension-chrome-0.3.0.zip` and wait for the upload. The dashboard reads the name, summary, version and icons from it.

### B3. Store listing tab

1. **Description**: paste "Description" from LISTING.md.
2. **Category**: **Productivity**, then **Tools**.
3. **Language**: **English**.
4. **Store icon**: upload `store/chrome/icon-128.png`.
5. **Global promo video**: leave empty.
6. **Screenshots**: upload, in this order, `store/chrome/screenshot-1-open-a-site.png`, `screenshot-2-verified.png`, `screenshot-3-popup.png`, `screenshot-4-dark.png`, `screenshot-5-settings.png` (all 1280×800).
7. **Small promo tile**: `store/chrome/promo-small-440x280.png`.
8. **Marquee promo tile**: `store/chrome/promo-marquee-1400x560.png`.
9. **Official URL**: leave **None** (it needs a Search Console-verified domain).
10. **Homepage URL**: `https://github.com/PastaPastaPasta/dash-sites`
11. **Support URL**: `https://github.com/PastaPastaPasta/dash-sites/issues`
12. **Mature content**: leave off.
13. Click **Save draft**.

### B4. Privacy practices tab

1. **Single purpose description**: paste "Single purpose" from LISTING.md.
2. **Permission justification**, one box per permission the dashboard lists:
   - **declarativeNetRequestWithHostAccess**:
     `Redirects http(s)://<name>.dash addresses to the extension's own viewer page, and blocks any other request to a .dash host so it never reaches DNS. With the user's opt-in, it also turns a search for exactly a .dash address on a listed search engine into a visit to that site, before the search is sent. The rules act only on hosts the extension has access to.`
   - **storage**:
     `Stores the user's settings, the verified state of the Dash chain (block headers, Platform quorum keys, node addresses) so later visits only verify new blocks, and the nodes learned from verified masternode lists. Local only; storage.sync is not used.`
   - **webNavigation** (optional permission):
     `Optional, requested only when the user turns on "Open the site when the address bar turns alice.dash into a search". For search engines without a redirect rule, it detects a tab loading a search whose query is exactly a .dash address and moves that tab to the site. URLs are checked in the background worker and never stored or sent.`
   - **Host permission justification**:
     `Required: *://*.dash/* only, so the redirect and block rules can act on .dash addresses (a top-level domain no DNS root serves). No content scripts are injected and no page content is read. Optional, requested only when the user turns on search catching: the listed search engines' hosts (google.com and 14 Google country domains, Bing, DuckDuckGo, Brave Search, Yahoo Search, Ecosia, Startpage, Kagi, Qwant), so a search for exactly a .dash address is redirected to the site before it is sent. Other searches are not touched.`
3. **Are you using remote code?** Choose **Yes, I am using remote code**, and paste into the justification:
   `None of the extension's own logic is remote: every script and the WebAssembly verifier are in the package, and extension pages allow only 'self' and 'wasm-unsafe-eval'. The extension displays third-party websites the user navigates to (sites published on Dash Platform names). Those sites' own HTML and JavaScript, read from Dash Platform and checked against hashes their owner signed, run only inside sandbox.html, a manifest-declared sandboxed page with an opaque origin and no access to extension APIs, the viewer, other tabs or the extension's storage — the same position as a web page in a normal tab. Chrome's documentation lists sandboxed iframes as the supported place for such code.`
   (This is the honest answer: site scripts run in an extension-owned sandbox page. If review rejects the item for remote code, see Part E.)
4. **Data usage**, "What user data do you plan to collect from users now or in the future?": tick only **Web history**. Leave every other box unticked.
   (The developer receives nothing. The `.dash` name a user opens is sent to Dash Platform nodes, which independent operators run, to read the site; Google counts data that leaves the device to fulfil the user's request, so it is declared.)
5. Tick all three certifications:
   - I do not sell or transfer user data to third parties, outside of the approved use cases
   - I do not use or transfer user data for purposes that are unrelated to my item's single purpose
   - I do not use or transfer user data to determine creditworthiness or for lending purposes
6. **Privacy policy URL**: `https://dash-sites.thepasta.org/extension/privacy/`
   (Before pasting, open it in a browser and check it loads; it is deployed from `store/privacy/index.html` by the Builder workflow on every push to main.)
7. Click **Save draft**.

### B5. Distribution tab

1. **Payments**: **Free of charge**.
2. **Visibility**: **Public** (listed in search). Pick **Unlisted** instead if the first release should be reachable only by link; it can be switched to Public later without a new review.
3. **Distribution / Regions**: **All regions**.
4. Click **Save draft**.

### B6. Test instructions (Chrome's "Test instructions" tab, if shown)

Paste "Reviewer notes" from Part D. No login is needed.

### B7. Submit

1. Click **Submit for review** (top right). Fix anything the dialog lists as missing.
2. In the dialog, leave **Publish automatically after the review** ticked if it should go live as soon as it passes; untick it to publish by hand from the dashboard within 30 days of approval.
3. Click **Submit**.

**What to expect:** status "Pending review". Most new items finish in 1 to 3 business days, but new developer accounts, host permissions and the remote-code answer can send it to an in-depth review of 1 to 3 weeks. Google emails the contact address with the result. A rejection names a policy and a "violation reference" (e.g. Blue Argon = remote code, Purple Potassium = permissions); see Part E.

## Part C. Firefox Add-ons (AMO)

### C1. Developer account (first time only)

1. Open https://addons.mozilla.org/developers/ and click **Log in** (top right). Sign in with a Mozilla account, or **Create account** with the email that should own the add-on and confirm it from the email.
2. Turn on two-step authentication for the Mozilla account (https://accounts.firefox.com/settings, **Two-step authentication**, **Add**). AMO requires it before you can submit.
3. Back on https://addons.mozilla.org/developers/, click **Submit Your First Add-on**. Read and accept the **Firefox Add-on Distribution Agreement** and the review policies, and click **Accept and Continue**. There is no fee.
4. Optional: in **Edit My Profile** set **Display Name** to `Dash Sites` and **Homepage** to `https://github.com/PastaPastaPasta/dash-sites`.

### C2. Upload

1. Go to https://addons.mozilla.org/developers/addon/submit/distribution.
2. **How to distribute this version**: choose **On this site** (listed on addons.mozilla.org). Click **Continue**.
3. **Upload a file**: choose `dash-sites-extension-firefox-0.3.0.zip`. Wait for validation: it should show 0 errors and 0 warnings (the release workflow ran the same linter).
4. **Compatible platforms**: tick **Firefox** only. Leave **Firefox for Android** unticked (the build declares Android 142, but it has not been tested there).
5. Click **Continue**.
6. **Do you need to submit source code?** Choose **Yes** (the add-on is bundled and minified). Upload `dash-sites-extension-source-0.3.0.zip`. Click **Continue**.

### C3. Describe the add-on

1. **Name**: `Dash Sites`
2. **Add-on URL**: `dash-sites` (so the listing is https://addons.mozilla.org/firefox/addon/dash-sites/)
3. **Summary**: paste "AMO Summary" from LISTING.md.
4. **Description**: paste "Description" from LISTING.md.
5. **This add-on is experimental**: leave unticked. **This add-on requires payment, non-free services or software, or additional hardware**: leave unticked.
6. **Categories**: **Privacy & Security** and **Other**.
7. **Support email**: leave empty, or a shared address you want public.
8. **Support website**: `https://github.com/PastaPastaPasta/dash-sites/issues`
9. **License**: **MIT License**.
10. **This add-on has a privacy policy**: tick it, and paste the text of the policy. Easiest: open `https://dash-sites.thepasta.org/extension/privacy/`, select from the heading to the end, copy, paste. Add the line `Latest version: https://dash-sites.thepasta.org/extension/privacy/` at the end.
11. **Notes to Reviewer**: paste "Reviewer notes" from Part D.
12. Click **Submit Version**.

### C4. After submitting

1. Open the add-on's **Edit Product Page** (https://addons.mozilla.org/developers/addon/dash-sites/edit).
2. **Images** → **Screenshots**: upload `store/firefox/screenshot-1-open-a-site.png` … `screenshot-5-settings.png` in order, with the captions from LISTING.md. The icon comes from the add-on; there is nothing to upload.
3. **Additional Details** → **Homepage**: `https://github.com/PastaPastaPasta/dash-sites`. Click **Save Changes**.

**What to expect:** automated validation and signing take minutes. A listed add-on usually goes public once the automated review passes, often the same day; a human reviewer may hold it first, or review it after it is public, which can take from a day to a few weeks. Reviewers may email questions through the add-on's **Status & Versions** page, and replies go there too. Because of the source upload, the reviewer builds it with the notes; a failed reproduction is the most common rejection, and the release workflow already checks it.

## Part D. Reviewer notes (paste in both stores)

```
Dash Sites opens websites published on Dash Platform names (e.g. forg3.dash). No account or login is needed, and the developer runs no server.

How to test (mainnet, the default):
1. Type forg3.dash/ (with the slash) in the address bar, or click the toolbar button, type forg3.dash, Open. The first visit verifies the Dash chain from the checkpoint bundled with this release (a few seconds, up to about a minute if the checkpoint is a month old); the badge then says "Verified from Dash Platform" and the site appears. Click the badge to see what was checked.
2. Other sites: built4.dash, d4shhq.dash. A registered name with no site: p2p.dash ("has no site"). An unregistered name: dashhq.dash ("is not registered").
3. Settings (gear icon, or the extension's options page): network, an off-by-default web fallback, and "Forget the verified chain". Chrome only: "Open the site when the address bar turns alice.dash into a search", off until ticked; ticking it asks for the optional search-engine and webNavigation permissions, and then a search whose whole query is a .dash address (e.g. a Google search for forg3.dash) opens that site instead. The Firefox build has no search catching and no optional permissions.

Network: only Dash Core and Platform nodes, by IP address, plus files a site itself lists outside Platform (npm CDNs, IPFS gateways). No analytics or telemetry.

Firefox: sites render without their scripts (no sandboxed extension pages in Firefox). Source build: see store/AMO-SOURCE.md in the source zip (npm ci && npx tsc -b && node packages/extension/build.mjs on Node 22 reproduces the uploaded zip byte for byte).

Chrome: a site's scripts run only in sandbox.html (manifest sandbox, opaque origin, no extension APIs).

Source: https://github.com/PastaPastaPasta/dash-sites (packages/extension). Permissions are explained in store/PERMISSIONS.md.
```

## Part E. If a store rejects it

- **Chrome, remote code (Blue Argon).** Reply through the dashboard's appeal link with the remote-code justification above, pointing at `sandbox.html` and `content_security_policy.sandbox`. If they hold the line, the fallback is a Chrome build with the Firefox renderer (no site scripts): build with `__SANDBOX__` false for Chrome. That needs a small change to `build.mjs` and the viewer's "scripts are off" note; ask an agent for it, then submit that zip as a new version.
- **Chrome, permissions (Purple Potassium).** Point at PERMISSIONS.md: the install-time host access is `*.dash` only; the search engines are optional permissions.
- **AMO, source does not build.** Ask which step failed; the release run's log shows the same build passing on `ubuntu-latest` with Node 22.
- **AMO, search interception.** Not applicable: the Firefox build leaves search catching out (no search rules, no optional permissions), because the policy forbids intercepting searches bound for a search engine.

## Part F. Shipping an update

1. Merge the changes to `main` with the version bumped in `packages/extension/package.json` **and** `packages/extension/static/manifest.json` (e.g. `0.3.1`; each store refuses a version it has seen).
2. Cut the release as in Part A with the new tag (`ext-v0.3.1`), download the same files.
3. Chrome: dashboard → the item → **Package** → **Upload new package** → the new Chrome zip → **Submit for review**. Update screenshots or text on the Store listing tab only if they changed. Updates usually review within 1 to 3 days; permission changes take longer and show users a prompt.
4. AMO: https://addons.mozilla.org/developers/addon/dash-sites/versions → **Upload New Version** → the new Firefox zip → Firefox only → **Yes** to source code, upload the new source zip → add release notes (copy from the GitHub release) and the reviewer notes → **Submit Version**.
5. Both stores update installed copies automatically within a day or so of approval.
6. If `store/` images or text changed, re-render with `npm run build:extension && npm run store:assets` and update the listings.
