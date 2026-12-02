# Permissions and why each one is there

The manifest asks for the least the extension can work with. At install it asks
only to act on `.dash` addresses. Catching searches (Chrome only) is opt-in: it
asks for its two optional permissions when the user turns it on, in the settings
or the popup, and gives them back when it is turned off. The Firefox build has
no optional permissions.

Install warning in Chrome: "Read and change your data on all dash sites".
Firefox: "Access your data for sites in the dash domain".

## Required

| Permission | What it does here | Why nothing smaller works |
| --- | --- | --- |
| `declarativeNetRequestWithHostAccess` | Redirects `http(s)://alice.dash/…` to the extension's viewer page, and blocks every other request to a `.dash` host (missing files, nested names), before it reaches DNS. | Redirects need host access, and `declarativeNetRequest` alone would also let the extension block on every site. This variant acts only where host access is granted: `*.dash` and, when the user opts in, the listed search engines. No `webRequest` is used. |
| `storage` | Keeps the settings, the verified chain state (headers, quorum keys, nodes), the learned seed nodes and the recently fastest nodes (a subset of the proven list) in `chrome.storage.local`. | The chain proof takes seconds from the bundled checkpoint; storing it and remembering responsive nodes is what makes later visits fast. Nothing is synced (`storage.sync` is not used). |
| Host `*://*.dash/*` | Lets the redirect and block rules act on `.dash` addresses. | Only the `.dash` top-level domain, which no DNS root serves. The extension reads no page content and injects no scripts there. |

## Optional, Chrome only (asked for when the user turns on "Open the site when the address bar turns alice.dash into a search")

The Firefox build has no search catching and no optional permissions: AMO's
policies forbid intercepting searches bound for a search engine.

| Permission | What it does here | Why |
| --- | --- | --- |
| Hosts of the listed search engines (google.com and 14 Google country domains, Bing, DuckDuckGo, Brave Search, Yahoo Search, Ecosia, Startpage, Kagi, Qwant) | A redirect rule turns a search for exactly a `.dash` address into a visit to that site before the search leaves the browser. | Typing `alice.dash` without a slash makes the browser search for it. Only a query that is exactly a `.dash` address matches; any other search is left alone. The extension reads no page on these hosts. |
| `webNavigation` | For engines without a rule (Yandex, Baidu and a few others), it sees that a tab started loading a search for exactly a `.dash` address and moves the tab to the site. | The only way to catch those without asking for all sites. The URL is checked in the background worker and never stored or sent. |

## Not used

No `tabs`, `scripting`, `activeTab`, `cookies`, `history`, `webRequest`,
`<all_urls>` host access, content scripts, `storage.sync`, `identity`,
`nativeMessaging` or `unlimitedStorage`. `chrome.tabs.update` and
`chrome.tabs.create` (opening the viewer from the omnibox, the popup and the
search fallback) need no permission.

## Other manifest entries a reviewer will ask about

| Entry | Why |
| --- | --- |
| `web_accessible_resources`: `site.html` (and `sandbox.html` in Chrome) for `<all_urls>` | A redirect rule can only send a navigation to an extension page that is web accessible, and a `.dash` link can be clicked on any site. The side effect is that a page can detect the extension is installed; the README says so. |
| `sandbox.pages`: `sandbox.html` (Chrome only) | The site the user opened runs here: an opaque origin, with no extension APIs and no access to the viewer, other tabs or the extension's storage. |
| `content_security_policy.extension_pages`: `script-src 'self' 'wasm-unsafe-eval'` | The proof verifier (`verifier.wasm`) and X11 header hasher (`x11.wasm`) are WebAssembly bundled in the package. No remote script, no `eval`. |
| `content_security_policy.sandbox` (Chrome only) | The sandbox renders a third-party website the user navigated to, so it allows what a web page may do (its inline and blob: scripts, https: resources). It still blocks form submission (`form-action 'none'`) and top-level navigation. |
| `omnibox` keyword `dash` | Type `dash`, then a name, in the address bar. |
| Firefox `data_collection_permissions.required: ["browsingActivity"]` | The name a user opens is sent to Dash Platform nodes (independent operators) to read the site. Nothing goes to the developer. |
