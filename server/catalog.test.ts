import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPaseoApi } from '@getpaseo/client';
import { ownedSnapshot } from '../shared/subscription-test-helpers.ts';
import { Catalog } from './catalog.ts';

test('workspace catalog uses real 0.9 owned subscriptions and replaces stale names on restore', async () => {
  const initial = { entries: [{ id: 'w1', title: 'First', name: 'one' }], pageInfo: { nextCursor: 'next' as string | null } };
  let released = 0;
  const owned = ownedSnapshot(initial, () => { released++; });
  const paseo = createPaseoApi({
    observeWorkspaces: () => owned.page.subscription,
    fetchWorkspaces: async () => ({ entries: [{ id: 'w2', title: null, name: 'two' }], pageInfo: { nextCursor: null } }),
  } as unknown as Parameters<typeof createPaseoApi>[0]);
  const catalog = new Catalog();
  try {
    await catalog.ensureWorkspaces(paseo);
    assert.deepEqual([...catalog.workspaceNames], [['w1', 'First'], ['w2', 'two']]);
    owned.snapshot({ entries: [{ id: 'w3', title: 'Restored', name: 'three' }], pageInfo: { nextCursor: null } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual([...catalog.workspaceNames], [['w3', 'Restored']]);
  } finally { await catalog.dispose(); await paseo.dispose(); }
  assert.equal(released, 1);
});

test('archive metadata follows pagination, renames, removal and restoration without adding live agents', async () => {
  const archived = { id: 'old', title: 'Example', workspaceId: 'w', archivedAt: '2026-01-01T00:00:00Z' };
  const first = { entries: [] as { agent: typeof archived }[], pageInfo: { nextCursor: 'next' as string | null } };
  let released = 0;
  const owned = ownedSnapshot(first, () => { released++; });
  const filters: unknown[] = [];
  const paseo = { agents: {
    list: async ({ filter, subscribe }: { filter: unknown; subscribe?: object }) => {
      filters.push(filter);
      return subscribe ? owned.page : { entries: [{ agent: archived }], pageInfo: { nextCursor: null } };
    },
  } } as unknown as Parameters<Catalog['historicalAgent']>[0];
  const catalog = new Catalog();
  const lookup = () => catalog.historicalAgent(paseo, 'old');
  try {
    assert.equal(lookup(), undefined);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(lookup()?.title, 'Example');
    assert.equal(lookup()?.workspaceId, 'w');
    assert.equal(catalog.agents.size, 0);
    const filter = { includeBackground: true, includeArchived: true };
    assert.deepEqual(filters, [filter, filter]);
    owned.update({ type: 'agent_update', payload: { kind: 'upsert', agent: { ...archived, title: 'Renamed' } } } as Parameters<typeof owned.update>[0]);
    assert.equal(lookup()?.title, 'Renamed');
    owned.update({ type: 'agent_update', payload: { kind: 'remove', agentId: 'old' } } as Parameters<typeof owned.update>[0]);
    assert.equal(lookup(), undefined);
    owned.snapshot({ entries: [{ agent: archived }], pageInfo: { nextCursor: null } });
    assert.equal(lookup()?.title, 'Example');
    owned.snapshot({ entries: [], pageInfo: { nextCursor: null } });
    assert.equal(lookup(), undefined);
  } finally { await catalog.dispose(); }
  assert.equal(released, 1);
});
