import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentUsageRow, Summary } from '../shared/ledger.ts';
import { hitRate, summaryHitRate } from '../shared/pricing.ts';
import { amount, compact, costSource, dayLabel, hitLabel, knownTokens, measure, sessions } from './metrics.ts';

const empty: Summary = {
  turns: 0, input: null, cached: null, cacheWrite: null, output: null, costUsd: null,
  effectiveCostUsd: null, estimatedTurns: 0, unpricedTurns: 0, unmeasuredTurns: 0, incompleteTurns: 0,
  partialCostTurns: 0, pricingWarningTurns: 0,
};

test('known tokens keep true zeros and floor every abbreviated lower bound', () => {
  assert.equal(knownTokens(empty), null);
  assert.equal(knownTokens({ ...empty, output: 0 }), 0);
  assert.equal(knownTokens({ input: 5, cached: 10, cacheWrite: 3, output: 4 }), 22);
  assert.equal(compact(null, true), 'Unknown');
  assert.equal(compact(0), '0');
  assert.equal(compact(1299, true), '≥1.2k');
  assert.equal(compact(2_026_095, true), '≥2.02M');
  assert.equal(compact(2_026_095), '2.03M');
  assert.equal(compact(1_999_999_999, true), '≥1.99B');
});

test('excluded snapshots do not turn complete measurements into lower bounds or unpriced turns', () => {
  const s = { ...empty, input: 50, output: 10, cached: 30, cacheWrite: 0, turns: 3,
    unmeasuredTurns: 1, incompleteTurns: 1, unpricedTurns: 1, effectiveCostUsd: 0 };
  assert.deepEqual(measure(s), {
    turns: 2, tokens: 90, partial: false, priced: 2, missingCost: 0, tokenLabel: '90', costLabel: '$0.00',
  });
  assert.equal(measure({ ...s, incompleteTurns: 2 }).tokenLabel, '≥90');
  assert.equal(measure({ ...s, unpricedTurns: 2 }).missingCost, 1);
  assert.equal(measure({ ...s, estimatedTurns: 1, effectiveCostUsd: .23 }).costLabel, '≈$0.23');
  assert.equal(measure(empty).costLabel, 'Unknown');
});

test('missing amounts have no source, zero is priced and small positive amounts remain positive', () => {
  assert.equal(measure({ ...empty, turns: 1, unpricedTurns: 1 }).costLabel, 'No usage');
  assert.equal(measure({ ...empty, turns: 1, unpricedTurns: 1, input: 0 }).costLabel, 'Unpriced');
  assert.equal(measure({ ...empty, turns: 1, unpricedTurns: 1, output: 2, pricingWarningTurns: 1 }).costLabel, 'Check price');
  assert.equal(amount(0), '$0.00');
  assert.equal(amount(.000001), '$0.000001');
  assert.equal(amount(null, true), 'Unknown');
  assert.equal(costSource({ effectiveCostUsd: null, costSource: 'reported' }), null);
  assert.equal(costSource({ effectiveCostUsd: 0, costSource: 'reported' }), 'Runtime report');
  assert.equal(costSource({ effectiveCostUsd: 1, costSource: null }), null);
  assert.equal(costSource({ effectiveCostUsd: 1, costSource: 'override' }), 'Local pricing');
});

test('cache hit preserves upper bounds, exact zero and unknown denominators', () => {
  assert.equal(hitLabel(hitRate(0, null, 100)), '0%');
  assert.equal(hitLabel(hitRate(994, null, 1000)), '≤99.4%');
  assert.equal(hitLabel(hitRate(995, null, 1000)), '?');
  assert.equal(hitLabel(hitRate(995, 1000)), '100%');
  assert.equal(hitLabel(hitRate(null, null)), '?');
  assert.equal(hitLabel(summaryHitRate({ promptFloorCached: 1, promptFloorTokens: 3,
    promptTokens: 4, promptCached: 2 })), '≤43%');
});

function agent(title: string, price: number | null, tokens: number | null): AgentUsageRow {
  return { agentId: title, title, active: false, status: null, model: 'acme-model', provider: 'codex',
    lastActivityAt: price === null ? 'undated' : new Date(price).toISOString(),
    summary: { ...empty, turns: 1, input: tokens, effectiveCostUsd: price } };
}

test('all matching sessions sort together, with missing values last in either direction', () => {
  const groups = [
    { workspaceId: 'a', workspaceName: 'Acme-web', agents: [agent('Missing', null, null), agent('Zero', 0, 200)] },
    { workspaceId: 'b', workspaceName: 'Other', agents: [agent('Priced', 1, 0)] },
  ];
  for (const key of ['cost', 'recent'] as const) {
    assert.deepEqual(sessions(groups, '', key, true).map(x => x.title), ['Priced', 'Zero', 'Missing']);
    assert.deepEqual(sessions(groups, '', key, false).map(x => x.title), ['Zero', 'Priced', 'Missing']);
  }
  assert.deepEqual(sessions(groups, ' CODEX ', 'tokens', true).map(x => x.title), ['Zero', 'Priced', 'Missing']);
  assert.deepEqual(sessions(groups, 'acme-WEB', 'tokens', false).map(x => x.title), ['Zero', 'Missing']);
  assert.equal(sessions(groups, 'priced', 'turns', false).length, 1);
  assert.equal(sessions(groups, 'acme-model', 'turns', false).length, 3);
  assert.equal(sessions(groups, 'nothing', 'cost', false).length, 0);
  assert.equal(groups[0].agents[0].title, 'Missing');
  assert.equal(dayLabel('invalid'), 'Undated');
});

test('sessions distinguish missing titles from unavailable metadata and accept full IDs', () => {
  const rows = [
    { ...agent('Untitled', 0, 0), agentId: '12345678-unique', title: '  ', status: 'idle' },
    { ...agent('Missing', 0, 0), agentId: 'abcdef01-unknown', title: null },
    { ...agent('Archived example', 0, 0), agentId: '87654321-history', archived: true, status: 'closed' },
  ];
  const groups = [{ workspaceId: null, workspaceName: null, agents: rows }];
  assert.deepEqual(sessions(groups, '', 'cost', true).map(item => item.title),
    ['12345678 \u00b7 Untitled', 'abcdef01 \u00b7 Unavailable', 'Archived example']);
  assert.deepEqual(sessions(groups, '87654321-HISTORY', 'cost', true).map(item => item.title), ['Archived example']);
});
