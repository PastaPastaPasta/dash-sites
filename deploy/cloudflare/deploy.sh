#!/usr/bin/env bash
# Builds the static shell for dash.site and the /new page, and deploys each as an
# assets-only Cloudflare Worker.
#   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… deploy/cloudflare/deploy.sh
# dash.site serves mainnet names; NETWORK=testnet deploys a testnet build instead.
# Uses `wrangler versions upload` + `versions deploy` so a Workers-only API token
# works without zone route permissions; set DEPLOY_ROUTES=1 for first-time route setup.
set -euo pipefail
cd "$(dirname "$0")/../.."
export NETWORK=${NETWORK:-mainnet} GATEWAY_DOMAIN=dash.site DENYLIST=0
export BUILDER_URL="https://dash.site/new"
unset PEER_GATEWAY
npx tsc -b
node packages/shell/build.mjs >/dev/null
SITE=1 node packages/builder/build.mjs >/dev/null
cat packages/shell/dist/shell.json

rev=$(git rev-parse --short HEAD 2>/dev/null || true)
out_dir=$(mktemp -d)
trap 'rm -rf "$out_dir"' EXIT

deploy_worker() {
  local config=$1
  if [ "${DEPLOY_ROUTES:-0}" = "1" ]; then
    npx --yes wrangler@4 deploy --config "$config"
    return
  fi

  local out="$out_dir/${config##*/}.jsonl"
  local -a args=(versions upload --config "$config")
  if [ -n "$rev" ]; then
    args+=(--tag "$rev" --message "deploy ${rev}")
  fi

  WRANGLER_OUTPUT_FILE_PATH="$out" npx --yes wrangler@4 "${args[@]}"

  local version_id
  version_id=$(node --input-type=module -e '
    import fs from "node:fs";
    const lines = fs.readFileSync(process.argv[1], "utf8").split(/\r?\n/).filter(Boolean);
    let id = "";
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (entry.type === "version-upload" && entry.version_id) id = entry.version_id;
      } catch {}
    }
    if (!id) {
      console.error("Failed to read version_id from wrangler output:", process.argv[1]);
      process.exit(1);
    }
    process.stdout.write(id);
  ' "$out")

  npx --yes wrangler@4 versions deploy --config "$config" "${version_id}@100" --yes
}

deploy_worker deploy/cloudflare/app.jsonc
deploy_worker deploy/cloudflare/wrangler.jsonc
