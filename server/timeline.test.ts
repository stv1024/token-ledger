import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginServerContext, PluginSettingsState } from '@getpaseo/plugin/server';
import { finalizeTurn, type UsageLike } from '../shared/aggregate.ts';
import { DEFAULT_PREFERENCES, preferences } from '../shared/preferences.ts';
import type { PaseoApi } from './paseo-types.ts';
import { initializePreferences } from './preferences.ts';
import { TimelinePublisher } from './timeline.ts';

type State = PluginSettingsState<typeof preferences.schema>;

const endedAt = (second: number) => `2026-12-01T00:00:0${second}.000Z`;

test('summaries without usage follow the Timeline setting and never change other turns', async () => {
  const home = await mkdtemp(join(tmpdir(), 'token-ledger-timeline-'));
  const oldHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  let notify!: (state: State) => void;
  const settings = initializePreferences({ registerSettings: () => ({
    read: async () => ({ status: 'ready', revision: 'read', values: DEFAULT_PREFERENCES }),
    subscribe: (listener: typeof notify) => { notify = listener; return () => {}; },
  }) } as unknown as PluginServerContext);
  const appended: string[] = [];
  const paseo = { agents: { ref: (agentId: string) => ({
    timeline: { append: async (item: { id: string }) => { appended.push(item.id); } },
  }) } } as unknown as PaseoApi;
  const turn = (turnId: string, second: number, finalUsage: UsageLike | null = null) => finalizeTurn({
    agentId: 'a', turnId, provider: 'claude', model: 'claude-opus-5.5',
    startedAt: endedAt(0), endedAt: endedAt(second), status: 'completed',
    observations: [], finalUsage, prevSessionCostUsd: null,
  });
  const unavailable = turn('t-empty', 1);
  const exact = turn('t-usage', 2, { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 });
  assert.equal(unavailable.quality, 'unavailable');
  assert.equal(exact.quality, 'exact');
  try {
    await settings.ready;
    const publisher = new TimelinePublisher();
    publisher.publish(paseo, unavailable);
    await publisher.flush();
    assert.deepEqual(appended, [`token-ledger:${unavailable.id}`], 'shown by default');

    notify({ status: 'ready', revision: 'off', values: { ...DEFAULT_PREFERENCES, timelineUnavailableSummaries: false } });
    const skipped = turn('t-empty-2', 3);
    const shown = turn('t-usage-2', 4, { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 });
    publisher.publish(paseo, skipped);
    publisher.publish(paseo, shown);
    await publisher.flush();
    assert.deepEqual(appended, [`token-ledger:${unavailable.id}`, `token-ledger:${shown.id}`], 'only the turn without usage is skipped');

    notify({ status: 'ready', revision: 'all-off', values: { ...DEFAULT_PREFERENCES, timelineSummaries: false } });
    publisher.publish(paseo, turn('t-empty-3', 5));
    publisher.publish(paseo, turn('t-usage-3', 6, { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 }));
    await publisher.flush();
    assert.equal(appended.length, 2, 'the Timeline switch still disables every summary');
  } finally {
    await settings.dispose();
    if (oldHome === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = oldHome;
    await rm(home, { recursive: true, force: true });
  }
});
