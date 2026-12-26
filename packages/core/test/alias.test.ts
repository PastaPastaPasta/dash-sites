import { describe, expect, it } from 'vitest';
import {
  aliasTarget,
  buildSite,
  collectGarbage,
  DEFAULT_PRUNE_GRACE_MS,
  FORMATS,
  isDenied,
  NewerFormatError,
  parseDenylist,
  publishAlias,
  publishPointer,
  publishSite,
  resolveName,
  unpublishSite,
  utf8,
} from '../src/index.js';
import { MemoryPlatform } from '../src/memory.js';

const page = (html: string) => buildSite([{ path: '/index.html', bytes: utf8.encode(html) }]);

/** alice.dash has a site; bob.dash and carol.dash belong to other identities and have none. */
async function setup() {
  const platform = new MemoryPlatform();
  for (const [label, owner] of [['Alice', 'alice-id'], ['bob', 'bob-id'], ['carol', 'carol-id']] as const) platform.registerName(label, owner);
  const alice = platform.as('alice-id');
  await publishSite(alice, 'alice', page('one'));
  return { platform, alice, bob: platform.as('bob-id'), carol: platform.as('carol-id'), resolve: (name: string) => resolveName(platform.as('anyone'), name) };
}

describe('aliases', () => {
  it('lets names of several identities lead to one site, storing no content of their own', async () => {
    const { platform, alice, bob, carol, resolve } = await setup();
    const chunks = platform.chunks.size;
    await publishAlias(bob, 'bob', 'Alice.dash');
    await publishAlias(carol, 'carol', 'a1ice');
    expect(platform.chunks.size).toBe(chunks);
    for (const [name, ownerId] of [['bob', 'bob-id'], ['carol', 'carol-id']] as const) {
      const resolution = await resolve(name);
      expect(resolution).toMatchObject({ status: 'alias', ownerId, primary: { label: 'alice', status: 'ok' }, site: { v: 2, content: 'dash-name:v1:a11ce' } });
      expect(aliasTarget(resolution)).toBe('alice');
    }
    const before = await resolve('bob');
    await publishSite(alice, 'alice', page('two'));
    expect(await resolve('bob')).toMatchObject({ status: 'alias', site: { revision: 'site' in before ? before.site.revision : 0 }, primary: { status: 'ok' } });
  });

  it('reads the primary only for an alias, and never follows it further', async () => {
    const { platform, alice, bob, carol } = await setup();
    await publishAlias(bob, 'bob', 'alice');
    await publishSite(carol, 'carol', page('carol'));
    await publishAlias(alice, 'alice', 'carol');
    const inner = platform.as('anyone');
    const asked: string[] = [];
    const reader = { ...inner, getName: (name: string) => (asked.push(name), inner.getName(name)) };
    const resolution = await resolveName(reader, 'bob');
    expect(resolution).toMatchObject({ status: 'alias', primary: { label: 'alice', status: 'alias' } });
    expect(aliasTarget(resolution)).toBeUndefined();
    expect(asked.splice(0)).toEqual(['b0b', 'a11ce']);
    await resolveName(reader, 'carol');
    expect(asked).toEqual(['car01']);
  });

  it('leads nowhere, even in a loop another writer made', async () => {
    const { platform, alice, bob, resolve } = await setup();
    await alice.putSite(platform.domains.get('a11ce')!, 'dash-name:v1:b0b');
    await bob.putSite(platform.domains.get('b0b')!, 'dash-name:v1:a11ce');
    for (const name of ['alice', 'bob']) expect(aliasTarget(await resolve(name))).toBeUndefined();
    await bob.putSite(platform.domains.get('b0b')!, 'dash-name:v1:b0b');
    expect(await resolve('bob')).toMatchObject({ status: 'alias', primary: { label: 'bob', status: 'alias' } });
  });

  it('says what became of the primary', async () => {
    const { platform, alice, bob, resolve } = await setup();
    await publishAlias(bob, 'bob', 'alice');
    await unpublishSite(alice, 'alice');
    expect(await resolve('bob')).toMatchObject({ status: 'alias', primary: { label: 'alice', status: 'no-site' } });
    platform.domains.delete('a11ce');
    expect(await resolve('bob')).toMatchObject({ status: 'alias', primary: { label: 'a11ce', status: 'unregistered' } });
  });

  it('leads to whatever the primary name shows, whoever owns it', async () => {
    const { platform, bob, carol, resolve } = await setup();
    await publishAlias(bob, 'bob', 'alice');
    platform.transferName('alice', 'carol-id');
    expect(aliasTarget(await resolve('bob'))).toBeUndefined();
    await publishSite(carol, 'alice', page('carol'));
    expect(aliasTarget(await resolve('bob'))).toBe('alice');
  });

  it('ends when the alias name changes hands', async () => {
    const { platform, bob, resolve } = await setup();
    await publishAlias(bob, 'bob', 'alice');
    platform.transferName('bob', 'carol-id');
    expect((await resolve('bob')).status).toBe('no-site');
  });

  it('refuses an alias that would lead to no site, and one of a name the writer does not own', async () => {
    const { alice, bob, resolve } = await setup();
    await expect(publishAlias(bob, 'bob', 'bob')).rejects.toThrow(/alias of itself/);
    await expect(publishAlias(bob, 'bob', 'b0b')).rejects.toThrow(/alias of itself/);
    await expect(publishAlias(bob, 'bob', 'carol')).rejects.toThrow(/carol\.dash has no site/);
    await expect(publishAlias(bob, 'bob', 'nobody')).rejects.toThrow(/nobody\.dash is not registered/);
    await expect(publishAlias(bob, 'bob', 'alice.eth')).rejects.toThrow(/not a valid DPNS name/);
    await expect(publishAlias(bob, 'carol', 'alice')).rejects.toThrow(/owned by carol-id/);
    expect((await resolve('bob')).status).toBe('no-site');
    await publishAlias(bob, 'bob', 'alice');
    await expect(publishAlias(alice, 'alice', 'bob')).rejects.toThrow(/bob\.dash is itself an alias of alice\.dash; end that alias first/);
    expect((await resolve('alice')).status).toBe('ok');
  });

  it('points to the primary when asked to make an alias of an alias', async () => {
    const { bob, carol } = await setup();
    await publishAlias(bob, 'bob', 'alice');
    await expect(publishAlias(carol, 'carol', 'bob')).rejects.toThrow(/itself an alias of alice\.dash; use alice\.dash instead/);
    await expect(publishPointer(carol, 'carol', 'dash-name:v1:b0b')).rejects.toThrow(/itself an alias/);
  });

  it('can be taken down, and replaced by a site, which is written as version 1 again', async () => {
    const { bob, resolve } = await setup();
    await publishAlias(bob, 'bob', 'alice');
    expect(await unpublishSite(bob, 'bob')).toBe(true);
    expect((await resolve('bob')).status).toBe('no-site');
    await publishAlias(bob, 'bob', 'alice');
    await publishSite(bob, 'bob', page('bob'));
    expect(await resolve('bob')).toMatchObject({ status: 'ok', site: { v: 1, revision: 4 } });
  });

  it('can be ended while the primary cannot be read', async () => {
    const { bob, resolve } = await setup();
    await publishAlias(bob, 'bob', 'alice');
    const getName = bob.getName.bind(bob);
    bob.getName = (name, preload) => (name === 'a11ce' ? Promise.reject(new Error('different blocks')) : getName(name, preload));
    expect(await unpublishSite(bob, 'bob')).toBe(true);
    expect((await resolve('bob')).status).toBe('no-site');
  });

  it('does not rewrite a record of a newer format', async () => {
    const { platform, bob } = await setup();
    const site = await bob.putSite(platform.domains.get('b0b')!, 'ipfs://bafybob');
    site.v = FORMATS.site + 1;
    await expect(publishAlias(bob, 'bob', 'alice')).rejects.toBeInstanceOf(NewerFormatError);
  });

  it('frees the chunks of the site it replaced, and does not stop gc for the identity', async () => {
    const { platform, bob } = await setup();
    platform.registerName('second', 'bob-id');
    const old = page('old');
    const kept = page('kept');
    await publishSite(bob, 'bob', old);
    await publishSite(bob, 'second', kept);
    await publishAlias(bob, 'bob', 'alice');
    const later = Date.now() + DEFAULT_PRUNE_GRACE_MS + 60_000;
    platform.now = () => later;
    expect((await collectGarbage(bob, { now: later, recheckMs: 0 })).deleted).toBe(old.chunks.size);
    expect([...platform.chunks.values()].filter((chunk) => chunk.ownerId === 'bob-id').map((chunk) => chunk.hash).sort()).toEqual([...kept.chunks.keys()].sort());
  });

  it('deletes nothing while a record too old to be an alias holds an alias address', async () => {
    const { platform, bob } = await setup();
    await publishSite(bob, 'bob', page('old'));
    const [site] = await bob.listSites();
    site!.content = 'dash-name:v1:a11ce';
    const later = Date.now() + DEFAULT_PRUNE_GRACE_MS + 60_000;
    platform.now = () => later;
    await expect(collectGarbage(bob, { now: later, recheckMs: 0 })).rejects.toThrow(/cannot read \(dash-name:v1:a11ce\); nothing is deleted/);
  });

  it('is refused by a denylist under its own name and owner', async () => {
    const { bob, resolve } = await setup();
    await publishAlias(bob, 'bob', 'alice');
    for (const entry of ['name bob', 'owner bob-id', 'content dash-name:v1:a11ce']) expect(isDenied(parseDenylist(entry), await resolve('bob')), entry).toBe(true);
  });
});
