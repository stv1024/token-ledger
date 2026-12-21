import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setProviderBases } from '../shared/semantics.ts';
import { UsageTimelineSchema } from '../shared/timeline.ts';
import { enrichTurn } from './pricing.ts';
import { summaryFromRows } from './read-model.ts';
import { createState, streamTurn } from './turns.ts';

// PR #19's shape can be a replay of the preceding prompt in Paseo's ACP adapter.
const usage = { inputTokens: 12000, cachedInputTokens: 9000, outputTokens: 400 };
function session(provider: string) {
  const state = createState();
  state.model = 'gpt-test';
  return (turnId: string, outcome: 'turn_completed' | 'turn_canceled', value?: typeof usage) => {
    const agentId = 'a';
    const timestamp = '2026-12-01T00:00:00Z';
    streamTurn(state, { agentId, timestamp, event: { type: 'turn_started', turnId, provider } });
    const event = outcome === 'turn_completed'
      ? { type: outcome, turnId, provider, usage: value }
      : { type: outcome, turnId, provider, reason: 'Interrupted' };
    return streamTurn(state, { agentId, timestamp, event })!;
  };
}

test('Cursor ACP stopReason without usage: explain missing data without inventing a snapshot', () => {
  setProviderBases({ 'acme-editor': 'cursor' });
  try {
    const turn = session('acme-editor');
    const raw = turn('one', 'turn_completed');
    assert.equal(raw.harness, 'cursor');
    assert.equal(raw.quality, 'unavailable');
    const row = enrichTurn(raw, 1);
    assert.equal(row.input, null);
    assert.equal(row.effectiveCostUsd, null);
    assert.equal(UsageTimelineSchema.parse(row).cursorUsageMissing, true);
    assert.equal(enrichTurn({ ...raw, usageGap: true }, 1).cursorUsageMissing, undefined);
    assert.equal(enrichTurn(session('other')('one', 'turn_completed'), 1).cursorUsageMissing, undefined);
  } finally { setProviderBases({}); }
});

test('Cursor terminal values and possible carryover after cancellation stay out of totals and pricing', () => {
  const turn = session('cursor');
  const records = [
    turn('one', 'turn_completed', usage),
    turn('two', 'turn_completed', usage),
    turn('three', 'turn_canceled'),
    turn('four', 'turn_completed', usage),
  ].map((record, i) => enrichTurn(record, i + 1));
  for (const i of [0, 1, 3]) {
    assert.equal(records[i].tokenScope, 'unknown');
    assert.equal(records[i].input, usage.inputTokens);
    assert.equal(records[i].cached, usage.cachedInputTokens);
    assert.equal(records[i].effectiveCostUsd, null);
    assert.equal(records[i].cursorUsageMissing, undefined);
  }
  const totals = summaryFromRows(records);
  assert.equal(totals.input, null);
  assert.equal(totals.output, null);
  assert.equal(totals.cached, null);
  assert.equal(totals.effectiveCostUsd, null);
});
