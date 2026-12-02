#!/usr/bin/env node
// Publishes the write site on testnet under its name (WIDGET_SITES in @dash-sites/core/widgets),
// registering the name first if the identity does not own it yet. Testnet only.
//   node packages/widgets-site/build.mjs && node packages/widgets-site/publish.mjs <identity.json>
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSite, formatDash, networkConfig, normalizeLabel, publishSite } from '@dash-sites/core';
import { EvoWriter } from '@dash-sites/core/evo';
import { WIDGET_PATHS, WIDGET_SDK, WIDGET_SITES } from '@dash-sites/core/widgets';

const NETWORK = 'testnet';
const root = dirname(fileURLToPath(import.meta.url));
const file = process.argv[2];
if (!file) throw new Error('usage: publish.mjs <identity.json>');
let identity;
try {
  identity = JSON.parse(readFileSync(file, 'utf8'));
} catch {
  throw new Error(`${file} is not a readable identity file`);
}
const high = identity.identityKeys?.find((key) => key.purpose === 'AUTHENTICATION' && key.securityLevel === 'HIGH');
const critical = identity.identityKeys?.find((key) => key.purpose === 'AUTHENTICATION' && key.securityLevel === 'CRITICAL');
if (!identity.identityId || !high) throw new Error(`${file} has no AUTHENTICATION/HIGH key`);
const name = WIDGET_SITES[NETWORK].name;
const config = networkConfig(NETWORK);

const types = { 'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'styles.css': 'text/css; charset=utf-8' };
const files = readdirSync(join(root, 'dist')).map((entry) => ({ path: `/${entry}`, bytes: new Uint8Array(readFileSync(join(root, 'dist', entry))), type: types[entry] }));
files.push({ path: WIDGET_PATHS.sdk, bytes: new Uint8Array(0), type: 'text/javascript; charset=utf-8', npm: WIDGET_SDK });
const bundle = buildSite(files);

const writer = await EvoWriter.connectAs(config, { identityId: identity.identityId, privateKeyWif: high.privateKeyWif });
const owned = await writer.listOwnedNames(identity.identityId);
const start = await writer.balance();
if (!owned.some((domain) => domain.normalizedLabel === normalizeLabel(name))) {
  if (!critical) throw new Error('registering a name needs the CRITICAL key');
  const registrar = await EvoWriter.connectAs(config, { identityId: identity.identityId, privateKeyWif: critical.privateKeyWif });
  await registrar.registerName(name);
  const after = await writer.balance();
  console.log(`registered ${name}.dash for ${formatDash(start - after)}`);
}
const before = await writer.balance();
const result = await publishSite(writer, name, bundle, (step) => step.step === 'upload' && console.log(`stored ${step.done} of ${step.total}`));
console.log(JSON.stringify({ name: `${name}.dash`, files: bundle.stats.files, storedBytes: bundle.stats.storedBytes, revision: result.site.revision, cost: formatDash(before - (await writer.balance())) }));
writer.forget();
process.exit(0);
