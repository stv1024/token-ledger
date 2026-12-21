import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PaseoAgentStream } from '@getpaseo/client';
import { AgentStateSchema, closeTurn, createState, endLifecycleTurn, noteUsage, reconcileUsage, settleDraining, startLifecycleTurn, streamTurn, takeSettled, type AgentState } from './turns.ts';
import { enrichTurn } from './pricing.ts';
import { summaryFromRows } from './read-model.ts';
import { setProviderBases, tokenScope, usageSemantics, minPromptTokens } from '../shared/semantics.ts';

// Issue #17: Paseo's ACP connection (antigravity) has no usage on turn outcomes. It publishes
// each prompt response's usage on agent_update, and later snapshots repeat it while they name
// the next active turn. The counts below are the issue's three consecutive turns.
const P = 'antigravity';
const A = { inputTokens: 418_098, cachedInputTokens: 819_552, outputTokens: 5_767 };
const B = { inputTokens: 2_169, cachedInputTokens: 418_101, outputTokens: 1_304 };
const ctx = { contextWindowUsedTokens: 420_000, contextWindowMaxTokens: 1_000_000 };
const at = (second: number) => `2026-11-27T00:00:${String(second).padStart(2, '0')}.000Z`;
const stream = (event: PaseoAgentStream['event'], second: number): PaseoAgentStream => ({ agentId: 'a', event, timestamp: at(second) });
const started = (turnId: string, second: number) => stream({ type: 'turn_started', provider: P, turnId }, second);
const canceled = (turnId: string, second: number) => stream({ type: 'turn_canceled', provider: P, turnId, reason: 'Interrupted' }, second);
const completed = (turnId: string, second: number) => stream({ type: 'turn_completed', provider: P, turnId }, second);
const snapshot = (state: AgentState, turnId: string | null, lastUsage: object) =>
  noteUsage(state, { id: 'a', provider: P, model: 'gemini-4-hydrogen',
    activeTurn: turnId ? { turnId, startedAt: null } : null, lastUsage });

test('issue #17: a canceled turn keeps its late usage; the next turn does not get it', () => {
  const state = createState();
  streamTurn(state, started('A', 0));
  assert.equal(streamTurn(state, canceled('A', 10)), null, 'the outcome has no usage; wait for the snapshot');
  assert.equal(streamTurn(state, started('B', 10)), null);
  assert.equal(state.draining?.turnId, 'A');
  assert.equal(state.open?.turnId, 'B');
  // The canceled prompt answers after B started; the snapshot names B.
  assert.equal(snapshot(state, 'B', A), null);
  assert.deepEqual(takeSettled(state), [], 'one value cannot identify the prompt');
  snapshot(state, 'B', { ...A, ...ctx });
  assert.equal(state.open?.observations.length, 0);
  assert.deepEqual(takeSettled(state), [], 'a context update is not a new response');
  snapshot(state, 'B', B);
  const [a] = takeSettled(state);
  assert.equal(a.turnId, 'A'); assert.equal(a.status, 'canceled'); assert.equal(a.endedAt, at(10));
  assert.equal(a.input, 418_098); assert.equal(a.cached, 819_552); assert.equal(a.output, 5_767);
  assert.equal(a.quality, 'exact'); assert.equal(a.source, 'turn_snapshot');
  assert.equal(state.draining, null);
  const b = streamTurn(state, canceled('B', 20))!;
  assert.equal(b.turnId, 'B', 'B has its usage, so it settles at the outcome');
  assert.equal(b.input, 2_169); assert.equal(b.cached, 418_101); assert.equal(b.output, 1_304);
  assert.deepEqual(takeSettled(state), []);
});

test('issue #17: the outcome settles at once when the usage snapshot arrived first', () => {
  const state = createState();
  streamTurn(state, started('B', 0));
  snapshot(state, 'B', B);
  const b = streamTurn(state, canceled('B', 20))!;
  assert.equal(b.turnId, 'B'); assert.equal(b.input, 2_169); assert.equal(b.cached, 418_101); assert.equal(b.output, 1_304);
  assert.equal(b.quality, 'exact');
  assert.equal(b.tokenScope, 'turn');
  assert.equal(b.modelCalls, null, 'one prompt response sums an unknown number of model calls');
});

test('issue #17: a turn canceled before any model call stays unavailable after its drain window', () => {
  const state = createState();
  streamTurn(state, started('B', 0));
  snapshot(state, 'B', B);
  streamTurn(state, canceled('B', 20));
  streamTurn(state, started('C', 20));
  streamTurn(state, canceled('C', 38));
  assert.equal(state.open?.ending?.status, 'canceled');
  // C's prompt answers without usage; snapshots repeat B's usage.
  snapshot(state, 'C', { ...B, ...ctx });
  assert.equal(state.open?.observations.length, 0);
  // The tracker closes the open turn when its drain timer fires.
  streamTurn(state, started('D', 40));
  settleDraining('a', state);
  const [c] = takeSettled(state);
  assert.equal(c.turnId, 'C'); assert.equal(c.status, 'canceled'); assert.equal(c.endedAt, at(38));
  assert.equal(c.input, null); assert.equal(c.quality, 'unavailable');
});

test('a lifecycle hook that starts the next turn first does not hand it the interrupted usage', () => {
  const state = createState();
  state.provider = P; // observeStart sets it from the hook payload
  startLifecycleTurn('a', state, 'A', at(0));
  // agent.turn.before for B runs before the daemon cancels A.
  assert.equal(startLifecycleTurn('a', state, 'B', at(10)), null);
  assert.equal(state.draining?.ending?.status, 'canceled');
  // The cancel's usage on a snapshot that still names A.
  snapshot(state, 'A', A);
  const [a] = takeSettled(state);
  assert.equal(a.turnId, 'A'); assert.equal(a.input, 418_098);
  // The stream outcome and the A snapshot replay are late; they do not touch B.
  assert.equal(streamTurn(state, started('A', 0)), null);
  assert.equal(streamTurn(state, canceled('A', 11)), null);
  snapshot(state, 'A', A);
  snapshot(state, 'B', A);
  assert.equal(state.open?.turnId, 'B');
  assert.equal(state.open?.observations.length, 0);
  assert.equal(endLifecycleTurn(state, 'A', 'canceled', at(11)), false);
});

test('the stream outcome of a draining turn replaces the assumed one', () => {
  const state = createState();
  state.provider = P; // observeStart sets it from the hook payload
  startLifecycleTurn('a', state, 'A', at(0));
  startLifecycleTurn('a', state, 'B', at(10));
  streamTurn(state, completed('A', 9));
  snapshot(state, null, A);
  const [a] = takeSettled(state);
  assert.equal(a.status, 'completed'); assert.equal(a.endedAt, at(9));
});

test('a completed turn settles on its usage snapshot after the outcome', () => {
  const state = createState();
  streamTurn(state, started('A', 0));
  assert.equal(streamTurn(state, completed('A', 5)), null);
  const record = snapshot(state, 'A', A)!;
  assert.equal(record.status, 'completed'); assert.equal(record.endedAt, at(5));
  assert.equal(record.input, 418_098); assert.equal(record.quality, 'exact');
  // A replay of the closed turn opens nothing.
  snapshot(state, 'A', A);
  assert.equal(state.open, null);
});

test('a draining turn survives a checkpoint', () => {
  const state = createState();
  streamTurn(state, started('A', 0));
  streamTurn(state, canceled('A', 10));
  streamTurn(state, started('B', 10));
  snapshot(state, 'B', A);
  const restored = AgentStateSchema.parse(JSON.parse(JSON.stringify(state)));
  assert.equal(restored.draining?.turnId, 'A');
  assert.equal(restored.draining?.ending?.from, 'stream');
  snapshot(restored, 'B', B);
  const [a] = takeSettled(restored);
  assert.equal(a.id, state.draining!.key, 'the record keeps the turn key');
  assert.equal(a.input, 418_098);
  assert.equal(streamTurn(restored, completed('B', 12))!.input, B.inputTokens);
});

test('cancel without usage and immediate retry: a lone snapshot cannot be charged to either prompt', () => {
  const state = createState();
  streamTurn(state, started('A', 0));
  streamTurn(state, canceled('A', 1));
  streamTurn(state, started('B', 1));
  snapshot(state, 'B', B);
  assert.equal(streamTurn(state, completed('B', 2)), null);
  settleDraining('a', state);
  const b = closeTurn('a', state, 'completed', null, at(7))!;
  const [a] = takeSettled(state);
  assert.equal(a.input, null);
  assert.equal(a.quality, 'unavailable');
  assert.equal(b.input, B.inputTokens);
  assert.equal(b.tokenScope, 'unknown');
  assert.equal(b.quality, 'partial');
  assert.equal(b.source, 'ambiguous_snapshot');
  const row = enrichTurn(b, 2);
  assert.equal(row.effectiveCostUsd, null);
  assert.equal(summaryFromRows([enrichTurn(a, 1), row]).input, null);
  streamTurn(state, started('C', 3));
  snapshot(state, 'C', B);
  assert.equal(state.open?.observations.length, 0);
});

test('retry outcome before the last snapshot still allows two responses to settle in order', () => {
  const state = createState();
  streamTurn(state, started('A', 0));
  streamTurn(state, canceled('A', 1));
  streamTurn(state, started('B', 1));
  snapshot(state, 'B', A);
  assert.equal(streamTurn(state, completed('B', 2)), null);
  const b = snapshot(state, null, B)!;
  assert.equal(takeSettled(state)[0].input, A.inputTokens);
  assert.equal(b.input, B.inputTokens);
  assert.equal(b.tokenScope, 'turn');
});

test('a terminal value matching the pending snapshot belongs to the retry only', () => {
  const state = createState();
  streamTurn(state, started('A', 0));
  streamTurn(state, canceled('A', 1));
  streamTurn(state, started('B', 1));
  snapshot(state, 'B', B);
  const b = streamTurn(state, stream({ type: 'turn_completed', provider: P, turnId: 'B', usage: B }, 2))!;
  assert.equal(takeSettled(state)[0].input, null);
  assert.equal(b.input, B.inputTokens);
  assert.equal(b.quality, 'exact');
});

test('a third turn never inherits the unresolved cancel and retry', () => {
  const state = createState();
  streamTurn(state, started('A', 0));
  streamTurn(state, canceled('A', 1));
  streamTurn(state, started('B', 1));
  snapshot(state, 'B', B);
  streamTurn(state, completed('B', 2));
  const b = streamTurn(state, started('C', 3))!;
  assert.equal(b.tokenScope, 'unknown');
  assert.equal(takeSettled(state)[0].input, null);
  assert.equal(state.draining, null);
  snapshot(state, 'C', A);
  assert.equal(streamTurn(state, completed('C', 4))!.input, A.inputTokens);
});

test('a session change or a delivery gap settles a draining turn without later usage', () => {
  const state = createState();
  state.sessionId = 's1';
  streamTurn(state, started('A', 0));
  streamTurn(state, canceled('A', 10));
  streamTurn(state, started('B', 10));
  noteUsage(state, { id: 'a', provider: P, runtimeInfo: { sessionId: 's2' }, activeTurn: { turnId: 'B', startedAt: null }, lastUsage: A });
  const [a] = takeSettled(state);
  assert.equal(a.turnId, 'A'); assert.equal(a.input, null);
  const gapped = createState();
  streamTurn(gapped, started('A', 0));
  streamTurn(gapped, canceled('A', 10));
  streamTurn(gapped, started('B', 10));
  reconcileUsage(gapped, { id: 'a', provider: P, activeTurn: { turnId: 'B', startedAt: at(10) }, lastUsage: A });
  const [g] = takeSettled(gapped);
  assert.equal(g.turnId, 'A'); assert.equal(g.input, null); assert.equal(g.usageGap, true);
});

// The same misattribution path exists on every harness: a snapshot that names an older turn
// arrives after a lifecycle hook opened the next one, and a later snapshot repeats its usage.
test('provider agnostic: usage follows the turn that a snapshot names', () => {
  const state = createState();
  const usage = { inputTokens: 100, cachedInputTokens: 40, outputTokens: 10 };
  startLifecycleTurn('a', state, 't1', at(0));
  startLifecycleTurn('a', state, 't2', at(10));
  noteUsage(state, { id: 'a', provider: 'codex', activeTurn: { turnId: 't1', startedAt: at(0) }, lastUsage: usage });
  assert.equal(state.open?.turnId, 't2');
  assert.equal(state.open?.observations.length, 0);
  noteUsage(state, { id: 'a', provider: 'codex', activeTurn: { turnId: 't2', startedAt: at(10) }, lastUsage: usage });
  assert.equal(state.open?.observations.length, 0, 'a repeat of usage that named another turn is not new');
  noteUsage(state, { id: 'a', provider: 'codex', activeTurn: { turnId: 't2', startedAt: at(10) }, lastUsage: { ...usage, inputTokens: 300 } });
  const record = streamTurn(state, stream({ type: 'turn_completed', provider: 'codex', turnId: 't2' }, 20))!;
  assert.equal(record.input, 300); assert.equal(record.modelCalls, 1);
  assert.equal(state.draining, undefined, 'only a late-usage harness drains');
});

test('antigravity usage is per turn, its input excludes cache reads, and extends resolves to it', () => {
  assert.equal(tokenScope({ provider: 'antigravity' }), 'turn');
  assert.deepEqual(usageSemantics('antigravity'), { inputIncludesCached: false });
  assert.equal(minPromptTokens('antigravity', { input: 2_169, cached: 418_101 }), 420_270);
  setProviderBases({ 'acme-gemini': 'antigravity' });
  try { assert.equal(tokenScope({ provider: 'acme-gemini' }), 'turn'); }
  finally { setProviderBases({}); }
  // Records written before this release keep the scope stored with them.
  assert.equal(tokenScope({ provider: 'antigravity', tokenScope: 'unknown' }), 'unknown');
});
