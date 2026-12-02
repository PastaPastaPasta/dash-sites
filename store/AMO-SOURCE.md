# Building the add-on from source (for AMO reviewers)

The uploaded add-on is bundled and minified with esbuild. This archive
(`dash-sites-extension-source-<version>.zip`) is the repository at the release
commit, with `packages/core/src/chain/checkpoints.ts` as the release workflow
moved it, so the build below reproduces the uploaded zip byte for byte. The
release workflow runs exactly this check before it publishes.

## Environment

- Ubuntu 24.04 LTS (any Linux or macOS works; the release builds on GitHub's `ubuntu-latest`)
- Node.js 22 LTS (`node >= 22`), with the npm it ships (10.x)
- Network access to the npm registry during `npm ci`. No other tool is needed.

## Steps

```sh
unzip dash-sites-extension-source-0.3.1.zip -d dash-sites && cd dash-sites
npm ci
npx tsc -b
node packages/extension/build.mjs
sha256sum packages/extension/build/dash-sites-extension-firefox-0.3.1.zip
```

The last line should print the same hash as the uploaded file
(`SHA256SUMS` on the GitHub release lists both). The unpacked add-on is in
`packages/extension/build/firefox/`.

## Where each file in the add-on comes from

| File | Source |
| --- | --- |
| `background.js` | `packages/extension/src/background.ts` and what it imports (`packages/core/src`, `@dashevo/evo-sdk` 5.1.0, `@dashevo/x11-hash-js` 1.0.2, `@noble/hashes`, `@noble/secp256k1`, `@scure/base`, `brotli`, `fflate`), bundled by `packages/extension/build.mjs` |
| `site.js`, `popup.js`, `options.js`, `chunks/*` | `packages/extension/src/{site,popup,options}.ts` and their imports (including `es-module-lexer`) |
| `verifier.wasm` | Taken unchanged from `@dashevo/evo-sdk` 5.1.0 on npm (`dist/evo-sdk.module.js` carries it as base64 of gzip). Its source is [dashpay/platform](https://github.com/dashpay/platform) (`packages/wasm-sdk`). `scripts/evo-wasm.mjs` extracts it so the background page compiles it from a file. |
| `x11.wasm` | Copied unchanged from `packages/core/x11/x11.wasm` in this source archive. Built from the C sources in `packages/core/x11/` (`packages/core/x11/build.sh`, sphlib X11 as Dash Core v20.0.0 ships it) to speed up Dash Core block-header proof-of-work hashing in the background worker. |
| `*.html`, `*.css`, `icons/*`, `manifest.json` | `packages/extension/static/` (the build adds the version and the Firefox settings to `manifest.json`) |

All dependencies come from the npm registry, pinned by `package-lock.json`.

## Changes the build makes to third-party code

`scripts/evo-wasm.mjs`, each checked to match exactly once or the build stops:

1. Moves the SDK's inline WebAssembly to `verifier.wasm` (above).
2. Replaces the SDK's two `Function` constructors with code that throws:
   wasm-bindgen's `Function::new_no_args` import and a Node-only `import("node:zlib")`.
   Extension pages forbid `eval`, so both threw there already.
3. `@dashevo/x11-hash-js` `groestl.js` reads `this.hi` where it means `x.hi`; bundled as
   strict-mode ES modules that throws, so the build reads `x.hi`. Same output bytes.

## What the add-on does on the network

Only what opening a `.dash` name needs: block headers, masternode lists and
Platform data from Dash nodes, by IP address (DAPI over gRPC-web). Files a site
keeps outside Platform come from where the site lists them (npm CDNs, IPFS
gateways, `https://` addresses). The Firefox build runs none of a site's
scripts: it renders the verified HTML in an opaque-origin frame with scripts
removed. No analytics, no remote code, no `eval`.

`web-ext lint` on the built add-on reports 0 errors, 0 warnings and 0 notices.
