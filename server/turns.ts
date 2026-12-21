import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PaseoAgentTimelineEvent } from "./paseo-types.ts";
import { finalizeTurn, mergeObservation, sameTokens, tokenObservation, type Observation, type UsageLike } from "../shared/aggregate.ts";
import type { TurnRecord } from "../shared/ledger.ts";
import { lateTurnUsage, tokenScope } from '../shared/semantics.ts';

const nullableCount = z.number().finite().nonnegative().nullable();
const observationSchema = z.object({ input: nullableCount, cached: nullableCount, cacheWrite: nullableCount.optional(), output: nullableCount, cost: nullableCount });
const contextSchema = z.object({ contextWindowUsedTokens: z.number().optional(), contextWindowMaxTokens: z.number().optional() });
const openSchema = z.object({ key: z.string(), turnId: z.string().nullable(), startedAt: z.string(),
  usageGap: z.boolean().optional(),
  /** Known outcome whose settlement waits for usage that drains after the terminal event. */
  ending: z.object({ status: z.enum(['completed', 'failed', 'canceled', 'unknown']), endedAt: z.string(),
    from: z.enum(['stream', 'hook']) }).optional(),
  provider: z.string().nullable(), model: z.string().nullable(), sessionId: z.string().nullable(),
  // A single snapshot on a retry may belong to the canceled prompt or to the retry.
  pendingUsage: observationSchema.optional(),
  observations: z.array(observationSchema), lastUsage: contextSchema.nullable(),
});
type OpenTurn = z.infer<typeof openSchema>;
export const AgentStateSchema = z.object({
  provider: z.string().nullable(), model: z.string().nullable(), sessionId: z.string().nullable(),
  open: openSchema.nullable(),
  /**
   * An ended turn of a late-usage harness that still waits for its usage while a
   * newer turn is open. Its usage arrives on snapshots that name the newer turn.
   */
  draining: openSchema.nullable().optional(),
  prevSessionCostUsd: nullableCount, lastObservation: observationSchema.nullable(),
  costBaselineUncertain: z.boolean().optional(),
  lastObservedAt: z.string().nullable().optional(),
  usageGapPending: z.boolean().optional(),
  lastCtx: z.object({ used: z.number(), max: z.number() }).nullable(),
  lastClosedTurnId: z.string().nullable(), lastClosedAt: z.string().nullable(),
});
export type AgentState = z.infer<typeof AgentStateSchema>;
export type AgentSnapshotLike = {
  id: string; provider?: string; model?: string | null;
  runtimeInfo?: { sessionId: string | null; model?: string | null } | null;
  activeTurn?: { turnId: string; startedAt: string | null } | null;
  lastUsage?: UsageLike;
};
export function createState(previous: TurnRecord | null = null): AgentState {
  return { provider: previous?.provider ?? null, model: previous?.model ?? null, sessionId: previous?.sessionId ?? null,
    open: null, prevSessionCostUsd: previous?.sessionCostUsd ?? null, lastObservation: null, lastCtx: null,
    lastClosedTurnId: previous?.turnId ?? null, lastClosedAt: previous?.endedAt ?? null };
}
// Records settled as a side effect of another transition. The tracker takes
// them after every call; they are never journaled.
const settled = new WeakMap<AgentState, TurnRecord[]>();
/** Returns and clears the records that drained turns settled since the last call. */
export function takeSettled(state: AgentState): TurnRecord[] {
  const records = settled.get(state) ?? [];
  settled.delete(state);
  return records;
}
const late = (state: AgentState, turn: OpenTurn | null | undefined = state.open) => lateTurnUsage(turn?.provider ?? state.provider);
/** Settles the draining turn with the usage that arrived for it, if any. */
export function settleDraining(agentId: string, state: AgentState, observation: Observation | null = null, at = new Date().toISOString()): void {
  const draining = state.draining;
  if (!draining) return;
  state.draining = null;
  if (observation) {
    draining.observations.push(observation);
    if (state.open?.pendingUsage && sameTokens(state.open.pendingUsage, observation)) {
      delete state.open.pendingUsage;
    }
  }
  const open = state.open;
  const gapPending = state.usageGapPending;
  state.open = draining;
  const record = closeTurn(agentId, state, draining.ending?.status ?? 'unknown', null, draining.ending?.endedAt ?? at);
  // The newer turn stays open; lastClosedTurnId now blocks replays of the drained one.
  state.open = open;
  state.usageGapPending = gapPending;
  if (record) settled.set(state, [...(settled.get(state) ?? []), record]);
}
/** Ends the open turn but keeps it waiting for its usage while the next turn opens. */
function drainOpenTurn(agentId: string, state: AgentState, at: string): void {
  const open = state.open;
  if (!open) return;
  settleDraining(agentId, state, null, at);
  open.ending ??= { status: open.usageGap ? 'unknown' : 'canceled', endedAt: at, from: 'hook' };
  state.draining = open;
  state.open = null;
}
function openTurn(state: AgentState, turnId: string | null, startedAt: string) {
  state.open = { key: randomUUID(), turnId, startedAt, provider: state.provider, model: state.model,
    sessionId: state.sessionId, observations: [], lastUsage: null,
    ...(state.usageGapPending ? { usageGap: true } : {}) };
  state.usageGapPending = false;
  return state.open;
}
export function closeTurn(agentId: string, state: AgentState, status: TurnRecord["status"], finalUsage: UsageLike | null, endedAt: string): TurnRecord | null {
  const open = state.open;
  if (!open) return null;
  // Interruption or a drain timeout cannot overrule an outcome already reported.
  if (open.ending) { status = open.ending.status; endedAt = open.ending.endedAt; }
  // Never let the older canceled prompt reach through this retry into a third turn.
  const final = tokenObservation(finalUsage);
  if (open.pendingUsage && state.draining) {
    settleDraining(agentId, state, final && !sameTokens(final, open.pendingUsage) ? open.pendingUsage : null);
  }
  state.open = null;
  state.usageGapPending = false;
  state.lastClosedTurnId = open.turnId;
  state.lastClosedAt = endedAt;
  if (final) state.lastObservation = state.lastObservation && sameTokens(state.lastObservation, final)
    ? mergeObservation(state.lastObservation, final) : final;
  const record = finalizeTurn({ agentId, turnId: open.turnId, provider: open.provider ?? state.provider,
    model: open.model ?? state.model, startedAt: open.startedAt, endedAt, status,
    observations: open.observations, finalUsage, prevSessionCostUsd: state.prevSessionCostUsd });
  if (open.pendingUsage && !final && !open.observations.length) {
    // Preserve the snapshot without charging either turn.
    const { input, cached, output, cacheWrite } = open.pendingUsage;
    Object.assign(record, { input, cached, output, cacheWrite, tokenScope: 'unknown',
      quality: 'partial', source: 'ambiguous_snapshot', modelCalls: null });
  }
  // Stable across replay/reload, even if settlement is retried at another time.
  record.id = open.key;
  record.sessionId = open.sessionId ?? state.sessionId;
  if (open.usageGap) {
    record.usageGap = true;
    if (record.quality === 'exact') record.quality = 'partial';
  }
  // A session delta across a delivery gap can contain other, unobserved turns.
  if (state.costBaselineUncertain) record.costUsd = null;
  state.prevSessionCostUsd = record.sessionCostUsd ?? state.prevSessionCostUsd;
  if (typeof finalUsage?.totalCostUsd === 'number' && Number.isFinite(finalUsage.totalCostUsd)
      && finalUsage.totalCostUsd >= 0) state.costBaselineUncertain = false;
  return record;
}
function sessionChanged(agentId: string, state: AgentState, sessionId: string | null | undefined): TurnRecord | null {
  if (!sessionId || sessionId === state.sessionId) return null;
  let interrupted: TurnRecord | null = null;
  if (state.sessionId !== null) {
    settleDraining(agentId, state);
    interrupted = closeTurn(agentId, state, "canceled", null, new Date().toISOString());
    state.prevSessionCostUsd = null;
    state.costBaselineUncertain = false;
    state.usageGapPending = false;
    state.lastObservation = null;
    state.lastObservedAt = null;
    state.lastClosedTurnId = null;
    state.lastClosedAt = null;
  }
  state.sessionId = sessionId;
  if (state.open && state.open.sessionId === null) state.open.sessionId = sessionId;
  return interrupted;
}
export function noteUsage(state: AgentState, snapshot: AgentSnapshotLike): TurnRecord | null {
  let interrupted = sessionChanged(snapshot.id, state, snapshot.runtimeInfo?.sessionId);
  if (snapshot.provider) state.provider = snapshot.provider;
  if (snapshot.model !== undefined) state.model = snapshot.model;
  // Fill metadata that wasn't available at start; don't reattribute an old turn
  // to a newly selected model at its end.
  if (state.open) {
    state.open.provider ??= state.provider;
    state.open.model ??= state.model;
  }
  const active = snapshot.activeTurn;
  const observation = tokenObservation(snapshot.lastUsage);
  const isNew = observation !== null && (state.lastObservation === null || !sameTokens(state.lastObservation, observation));
  // Every snapshot becomes the replay baseline, also one that names another turn:
  // a later snapshot that repeats it is not new usage for the open turn.
  if (observation) {
    state.lastObservation = state.lastObservation && !isNew
      ? mergeObservation(state.lastObservation, observation) : observation;
    state.lastObservedAt = new Date().toISOString();
  }
  const usage = snapshot.lastUsage;
  if (usage && Number.isFinite(usage.contextWindowUsedTokens) && Number.isFinite(usage.contextWindowMaxTokens)) {
    state.lastCtx = { used: usage.contextWindowUsedTokens!, max: usage.contextWindowMaxTokens! };
  }
  // Usage follows the turn that the snapshot names, never the turn that happens to be open.
  if (state.draining && active?.turnId === state.draining.turnId) {
    if (isNew || (observation && state.open?.pendingUsage && sameTokens(state.open.pendingUsage, observation))) {
      settleDraining(snapshot.id, state, observation);
    }
    return interrupted;
  }
  if (active && state.open && active.turnId !== state.open.turnId) {
    // A newer turn proves that an ending turn has finished draining, except on a
    // late-usage harness, whose interrupted prompt reports its usage after that.
    if (!state.open.ending) return interrupted;
    if (late(state) && !state.open.observations.length && !state.open.pendingUsage) drainOpenTurn(snapshot.id, state, new Date().toISOString());
    else interrupted = closeTurn(snapshot.id, state, 'unknown', null, new Date().toISOString());
  }
  const closedReplay = active && active.turnId === state.lastClosedTurnId && active.turnId !== state.open?.turnId
    && (!active.startedAt || !state.lastClosedAt || Date.parse(active.startedAt) <= Date.parse(state.lastClosedAt));
  // Cumulative/unknown late observations remain visible as snapshots only.
  if (closedReplay) return interrupted;
  if (isNew && state.open?.pendingUsage) {
    // Two distinct replies in order resolve the overlap (#17). A context
    // update repeating the first value is not a second reply.
    settleDraining(snapshot.id, state, state.open.pendingUsage);
    delete state.open.pendingUsage;
  } else if (state.draining && isNew && (!state.open?.ending || state.draining.ending?.status === 'canceled')) {
    if (state.open && state.draining.ending?.status === 'canceled') {
      state.open.pendingUsage = observation;
    } else {
      settleDraining(snapshot.id, state, observation);
    }
    return interrupted;
  }
  if (active?.turnId === state.lastClosedTurnId) state.lastClosedTurnId = null;
  if (!state.open && !active) {
    state.usageGapPending = false;
    if (typeof usage?.totalCostUsd === "number" && Number.isFinite(usage.totalCostUsd) && usage.totalCostUsd >= 0) {
      state.prevSessionCostUsd = usage.totalCostUsd;
      state.costBaselineUncertain = false;
    }
    return interrupted;
  }
  const open = state.open ?? openTurn(state, active?.turnId ?? null, active?.startedAt ?? new Date().toISOString());
  if (state.usageGapPending) open.usageGap = true;
  state.usageGapPending = false;
  if (usage) open.lastUsage = {
    contextWindowUsedTokens: usage.contextWindowUsedTokens ?? open.lastUsage?.contextWindowUsedTokens,
    contextWindowMaxTokens: usage.contextWindowMaxTokens ?? open.lastUsage?.contextWindowMaxTokens,
  };
  if (observation && isNew) open.observations.push(observation);
  else if (observation && open.observations.length) {
    const last = open.observations.length - 1;
    if (sameTokens(open.observations[last], observation)) {
      open.observations[last] = mergeObservation(open.observations[last], observation);
    }
  }
  // The first changed session snapshot after the outcome is the final drain:
  // the harness publishes it only once, and only when usage changed.
  if (open.ending && isNew && (late(state, open) || tokenScope({ provider: open.provider ?? state.provider }) === 'session')) {
    return closeTurn(snapshot.id, state, open.ending.status, null, open.ending.endedAt) ?? interrupted;
  }
  return interrupted;
}

export function markUsageGap(state: AgentState): void {
  state.costBaselineUncertain = true;
  state.usageGapPending = true;
  if (state.open) state.open.usageGap = true;
  if (state.draining) state.draining.usageGap = true;
}

/** Only a refreshed/restored snapshot can establish what survived a delivery gap. */
export function reconcileUsage(state: AgentState, snapshot: AgentSnapshotLike): TurnRecord[] {
  markUsageGap(state);
  // Its usage may have arrived during the gap; it is not attributed after the fact.
  settleDraining(snapshot.id, state);
  const records: TurnRecord[] = [];
  const active = snapshot.activeTurn;
  const open = state.open;
  if (open && (!active || active.turnId !== open.turnId
      || (active.startedAt && Date.parse(active.startedAt) > Date.parse(open.startedAt)))) {
    const record = closeTurn(snapshot.id, state, 'unknown', null, new Date().toISOString());
    if (record) { record.source = `recovered_gap:${record.source}`; records.push(record); }
    if (active) state.usageGapPending = true;
  }
  const interrupted = noteUsage(state, snapshot);
  if (interrupted) records.push(interrupted);
  return records;
}
/** Records a hook outcome; the stream outcome, when present, remains authoritative. */
export function endLifecycleTurn(state: AgentState, turnId: string | null, status: TurnRecord['status'], at: string): boolean {
  const turn = state.open?.turnId === turnId ? state.open : state.draining?.turnId === turnId ? state.draining : null;
  if (!turn) return false;
  turn.ending ??= { status, endedAt: at, from: 'hook' };
  return true;
}
export function startLifecycleTurn(agentId: string, state: AgentState, turnId: string | null, at: string): TurnRecord | null {
  // A delayed hook must not resurrect the turn already completed on the stream.
  if (state.open?.turnId === turnId || state.lastClosedTurnId === turnId || state.draining?.turnId === turnId) return null;
  const previous = interruptOpenTurn(agentId, state, at);
  openTurn(state, turnId, at);
  return previous;
}
function interruptOpenTurn(agentId: string, state: AgentState, at: string): TurnRecord | null {
  // An interrupted prompt of a late-usage harness reports its usage after the next turn starts.
  if (state.open && late(state) && !state.open.observations.length && !state.open.pendingUsage) {
    drainOpenTurn(agentId, state, at);
    return null;
  }
  const gap = !!state.open?.usageGap;
  const previous = closeTurn(agentId, state, gap ? 'unknown' : 'canceled', null, at);
  if (previous && gap) previous.source = `recovered_gap:${previous.source}`;
  return previous;
}
export function streamTurn(state: AgentState, payload: PaseoAgentTimelineEvent): TurnRecord | null {
  const event = payload.event;
  if (event.type === "replacement") return null;
  if ("provider" in event) state.provider ??= event.provider;
  const at = "timestamp" in payload ? payload.timestamp : new Date().toISOString();
  switch (event.type) {
    case "thread_started": return sessionChanged(payload.agentId, state, event.sessionId);
    case "turn_started": {
      const id = event.turnId ?? null;
      if (state.open?.turnId === id || (id !== null && state.draining?.turnId === id)) return null;
      if (id === state.lastClosedTurnId && state.lastClosedAt && Date.parse(at) <= Date.parse(state.lastClosedAt)) return null;
      const previous = interruptOpenTurn(payload.agentId, state, at);
      openTurn(state, id, at);
      return previous;
    }
    case "turn_completed":
    case "turn_failed":
    case "turn_canceled": {
      const status = event.type === "turn_completed" ? "completed" : event.type === "turn_failed" ? "failed" : "canceled";
      const usage = event.type === "turn_completed" ? event.usage ?? null : null;
      const draining = state.draining;
      if (draining && event.turnId && event.turnId === draining.turnId && event.turnId !== state.open?.turnId) {
        // The stream outcome of a draining turn replaces the outcome assumed at interruption.
        if (draining.ending?.from !== 'stream') draining.ending = { status, endedAt: at, from: 'stream' };
        const final = tokenObservation(usage);
        if (final) settleDraining(payload.agentId, state, final);
        return null;
      }
      if (event.turnId && state.open?.turnId && event.turnId !== state.open.turnId) return null;
      if (!state.open) return null;
      if (state.open.ending?.from !== 'stream') state.open.ending = { status, endedAt: at, from: 'stream' };
      const final = tokenObservation(usage);
      // OMP reports no terminal usage and publishes its final session snapshot
      // only after turn_completed, on the separate agent_update channel.
      if (status === 'completed' && !final
          && tokenScope({ provider: state.open.provider ?? state.provider }) === 'session') return null;
      // Keep waiting for a distinct retry snapshot even if a canceled prompt
      // already produced a candidate. Either response may omit usage.
      if (!final && late(state) && !state.open.observations.length) return null;
      return closeTurn(payload.agentId, state, status, usage, at);
    }
    default: return null;
  }
}
