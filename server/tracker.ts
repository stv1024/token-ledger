import { closeTurn, createState, markUsageGap, reconcileUsage, noteUsage, settleDraining, startLifecycleTurn, streamTurn, endLifecycleTurn, takeSettled, type AgentState, type AgentSnapshotLike } from "./turns.ts";
import { loadJournal, saveJournal } from "./journal.ts";
import type { PluginHookPayload } from "@getpaseo/plugin/server";
import { subscribeAgents } from "../shared/agents.ts";
import type { CatalogSubscription } from '../shared/catalog-subscription.ts';
import type { PaseoAgent, PaseoAgentTimelineEvent, PaseoApi } from "./paseo-types.ts";
import type { AgentUsageRow, InFlight, OverviewResult, Summary, SyncResult, TurnRecord, UsageSnapshot } from "../shared/ledger.ts";
import { freshInput, lateTurnUsage, tokenScope, usageSemantics } from "../shared/semantics.ts";
import { finalizeTurn } from '../shared/aggregate.ts';
import { ensurePricing, enrichTurn, interpretation } from "./pricing.ts";
import {
  recordedTurn, historyIndex, prepareTotals,
  flushStore,
  appendRecord,
  lastRecordForAgent,
  loadStore,
} from "./store.ts";

import { writeKey } from './history-index.ts';
import { addSummary, coverage, liveRows, readModel, EMPTY_SUMMARY } from "./read-model.ts";
import { Catalog } from "./catalog.ts";
import { TimelinePublisher } from "./timeline.ts";
import { TimelineSubscriptions } from './subscriptions.ts';
import { notifyLedgerFeed, runFeed, type FeedTiming } from './feed.ts';
import { getPreferences } from './preferences.ts';
const catalog = new Catalog();
const publisher = new TimelinePublisher();
const liveRecords = new Set<string>();

const agents = new Map<string, AgentState>();
// Archived, closed, and removed agents keep their full state here until they return.
const retired = new Map<string, AgentState>();
// Retired agents to append to the retired log at the next checkpoint.
const retiredChanged = new Set<string>();
// Set when every retired state changed; the next checkpoint rewrites the snapshot.
let retiredCompact = false;
// Until the journal is read, empty maps must not overwrite it (such as a stop before any start).
let journalLoaded = false;
let writeFailed = false;
let subscriptions: TimelineSubscriptions | null = null;
const agentRevisions = new Map<string, number>();
const needsReconcile = new Set<string>();
let startPromise: Promise<void> | null = null;
let agentCatalog: CatalogSubscription | null = null;
let stopped = false;
let trackerApi: PaseoApi | null = null;
// The tracker owns its subscriptions, never the host's API. Before 0.23 the
// shared client was available only inside the first hook or handler.
export function bindTracker(api: PaseoApi): PaseoApi {
  return trackerApi ??= api;
}
let stopPromise: Promise<void> | null = null;
const pendingRecords = new Map<string, TurnRecord>();
const recovered = new Set<string>();
const terminalTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; settle: () => void }>();
let checkpointTimer: ReturnType<typeof setTimeout> | null = null;
let persistence: Promise<void> = Promise.resolve();

function checkpoint(): void {
  if (stopped || checkpointTimer) return;
  checkpointTimer = setTimeout(() => {
    checkpointTimer = null;
    void saveCheckpoint().catch((error) => {
      writeFailed = true;
      notifyLedgerFeed();
      console.error("token-ledger: checkpoint failed", error);
    });
  }, 250);
}
function saveCheckpoint(): Promise<void> {
  if (!journalLoaded) return Promise.resolve();
  const ids = [...retiredChanged];
  const compact = retiredCompact;
  retiredChanged.clear();
  retiredCompact = false;
  // An agent that returned before this save is in the live journal instead.
  const changed = ids.flatMap((id): [string, AgentState][] => { const state = retired.get(id); return state ? [[id, state]] : []; });
  const index = historyIndex();
  return saveJournal(agents, pendingRecords, { changed, all: retired, compact },
    { generation: index.meta.generation, end: index.end })
    .catch((error) => {
      for (const id of ids) retiredChanged.add(id);
      if (compact) retiredCompact = true;
      throw error;
    });
}
/** Reads without reviving a retired agent. */
function peekState(agentId: string): AgentState | undefined {
  return agents.get(agentId) ?? retired.get(agentId);
}
function moveToRetired(agentId: string): void {
  const state = agents.get(agentId);
  if (!state || state.open || state.draining) return;
  agents.delete(agentId);
  retired.set(agentId, state);
  retiredChanged.add(agentId);
  checkpoint();
}
async function drainRecords(): Promise<void> {
  if (!journalLoaded) return;
  // Write-ahead: a crash between append and checkpoint can safely retry the
  // same immutable v1 payload. Failed appends remain pending for the next drain.
  const batch = [...pendingRecords];
  try {
    await saveCheckpoint();
    for (const [key, record] of batch) {
      await appendRecord(record);
      pendingRecords.delete(key);
      notifyLedgerFeed();
      if (liveRecords.delete(key) && trackerApi && !stopped) publisher.publish(trackerApi, record);
    }
    if (batch.length) await saveCheckpoint();
    if (writeFailed) { writeFailed = false; notifyLedgerFeed(); }
  } catch (error) {
    writeFailed = true;
    notifyLedgerFeed();
    throw error;
  }
}
function scheduleDrain() {
  persistence = persistence.catch(() => undefined).then(drainRecords);
  void persistence.catch((error) => console.error("token-ledger: failed to persist turn", error));
}
function persist(record: TurnRecord | null): void {
  checkpoint();
  if (!record) return;
  const key = writeKey(record);
  pendingRecords.set(key, record);
  if (!record.source.startsWith("recovered_")) liveRecords.add(key);
  notifyLedgerFeed();
  scheduleDrain();
}
/** Persists a transition's record and the drained turns it settled, then arms drain timers. */
function settle(agentId: string, state: AgentState, record: TurnRecord | null = null): void {
  for (const drained of takeSettled(state)) persist(drained);
  persist(record);
  if (state.open?.ending) scheduleSettle(agentId, state, state.open);
  if (state.draining) scheduleSettle(agentId, state, state.draining);
}
/** Resolves after the records closed so far are on disk. RPC reads do not need it. */
export async function whenPersisted(): Promise<void> {
  await persistence.catch(() => undefined);
  await flushStore();
}

function stateFor(agentId: string): AgentState {
  let state = agents.get(agentId);
  if (!state) {
    state = retired.get(agentId);
    // The retired copy stays on disk until a compaction; the live copy wins on load.
    if (state) { retired.delete(agentId); checkpoint(); }
    else state = createState(lastRecordForAgent(agentId));
    agents.set(agentId, state);
  }
  return state;
}
export function observeStream(payload: PaseoAgentTimelineEvent): void {
  if (stopped) return;
  const state = stateFor(payload.agentId);
  settle(payload.agentId, state, streamTurn(state, payload));
}
// OMP publishes its final usage only when it changed, so a missing drain
// snapshot is normal. The bound covers its async stats read, not its 3s poll.
const SESSION_DRAIN_MS = 2000;
// An ACP prompt reports its usage when the agent answers the prompt, also after
// a cancel. The bound covers that answer; usage after it is not attributed.
const LATE_USAGE_MS = 5000;
const STREAM_SETTLE_MS = 250;
function scheduleSettle(agentId: string, state: AgentState, turn: NonNullable<AgentState['open']> | null = state.open): void {
  if (!turn?.ending) return;
  const key = turn.key;
  if (terminalTimers.has(key)) return;
  const provider = turn.provider ?? state.provider;
  const delay = lateTurnUsage(provider) ? LATE_USAGE_MS
    : tokenScope({ provider }) === 'session' ? SESSION_DRAIN_MS : STREAM_SETTLE_MS;
  // The stream carries terminal usage; the hook independently carries outcome.
  // Give the usage a brief chance to settle, then finalize observed facts only.
  const fire = () => {
    terminalTimers.delete(key);
    if (state.open?.key === key) persist(closeTurn(agentId, state, state.open.ending?.status ?? 'unknown', null, new Date().toISOString()));
    else if (state.draining?.key === key) settleDraining(agentId, state);
    for (const drained of takeSettled(state)) persist(drained);
  };
  terminalTimers.set(key, { timer: setTimeout(fire, delay), settle: fire });
}
export async function observeStart(event: PluginHookPayload<"agent.turn.before">, paseo: PaseoApi): Promise<void> {
  await ensureTracker(paseo);
  if (stopped) return;
  const state = stateFor(event.agent.id);
  state.provider = event.agent.provider;
  settle(event.agent.id, state, startLifecycleTurn(event.agent.id, state, event.turnId, new Date().toISOString()));
  notifyLedgerFeed();
  await prepareAgent(paseo, event.agent.id);
}
export async function observeEnd(event: PluginHookPayload<"agent.turn.after">, paseo: PaseoApi): Promise<void> {
  await ensureTracker(paseo);
  if (stopped) return;
  const state = stateFor(event.agent.id);
  if (!endLifecycleTurn(state, event.turnId, event.outcome.kind, new Date().toISOString())) return;
  checkpoint();
  settle(event.agent.id, state);
  notifyLedgerFeed();
}
function retireAgent(id: string, gap = false): void {
  needsReconcile.delete(id);
  const state = agents.get(id);
  if (state) {
    if (gap) markUsageGap(state);
    settleDraining(id, state);
    for (const drained of takeSettled(state)) persist(drained);
    const record = closeTurn(id, state, gap ? 'unknown' : 'canceled', null, new Date().toISOString());
    if (record && gap) record.source = `recovered_gap:${record.source}`;
    persist(record);
    moveToRetired(id);
  } else if (gap && retired.has(id)) {
    markUsageGap(retired.get(id)!);
    retiredChanged.add(id);
    checkpoint();
  }
  notifyLedgerFeed();
  subscriptions?.unwatch(id);
}
function watchAgent(agent: AgentSnapshotLike, restored = false): void {
  if (stopped) return;
  if (recovered.delete(agent.id) && !agent.activeTurn && stateFor(agent.id).open) {
    const record = closeTurn(agent.id, stateFor(agent.id), "canceled", null, new Date().toISOString());
    if (record) record.source = `recovered_interruption:${record.source}`;
    persist(record);
  }
  const state = stateFor(agent.id);
  if (restored) {
    for (const record of reconcileUsage(state, agent)) persist(record);
    settle(agent.id, state);
  } else settle(agent.id, state, noteUsage(state, agent));
  notifyLedgerFeed();
  void subscriptions?.watch(agent.id).catch(() => {});
}
export async function prepareAgent(paseo: PaseoApi, agentId: string): Promise<void> {
  await ensureTracker(paseo);
  if (stopped) return;
  const handle = paseo.agents.ref(agentId);
  await handle.refresh();
  if (stopped) return;
  watchAgent(handle.current() ?? { id: agentId });
  await subscriptions?.watch(agentId, true);
}
export function ensureTracker(api: PaseoApi): Promise<void> {
  if (stopped) return Promise.resolve();
  const paseo = bindTracker(api);
  agentCatalog?.ensure();
  startPromise ??= (async () => {
    await ensurePricing();
    const journal = await loadJournal();
    await loadStore(!!journal.history);
    const index = historyIndex();
    if (journal.history && (journal.history.generation !== index.meta.generation || journal.history.end > index.end))
      throw new Error('History generation does not match the saved checkpoint');
    for (const [id, state] of journal.retired) retired.set(id, state);
    for (const [id, state] of journal.states) {
      // A crash after an agent returned can leave both copies; the live one is newer.
      retired.delete(id);
      agents.set(id, state);
      if (state.open) recovered.add(id);
    }
    for (const record of journal.pending) pendingRecords.set(writeKey(record), record);
    // Recover an already-appended turn from a checkpoint taken before closure.
    for (const [id, state] of agents) {
      // The drain window of a checkpointed draining turn has passed during the restart.
      if (state.draining && await recordedTurn(id, state.draining)) state.draining = null;
      settleDraining(id, state);
      for (const drained of takeSettled(state)) pendingRecords.set(writeKey(drained), drained);
      const record = state.open ? await recordedTurn(id, state.open) : undefined;
      if (record) {
        state.open = null;
        state.lastClosedTurnId = record.turnId;
        state.lastClosedAt = record.endedAt;
        state.prevSessionCostUsd = record.sessionCostUsd ?? state.prevSessionCostUsd;
      }
    }
    if (stopped) return;
    journalLoaded = true;
    if (pendingRecords.size) scheduleDrain();
    else checkpoint();
    const bump = (id: string) => agentRevisions.set(id, (agentRevisions.get(id) ?? 0) + 1);
    subscriptions = new TimelineSubscriptions(paseo, {
      event: (event) => {
        bump(event.agentId);
        const open = agents.get(event.agentId)?.open;
        observeStream(event);
        if (open && !agents.get(event.agentId)?.open) needsReconcile.delete(event.agentId);
      },
      gap: (id) => { needsReconcile.add(id); markUsageGap(stateFor(id)); checkpoint(); },
      restored: (id) => reconcileAgent(id, true),
      error: (id, error) => console.error('token-ledger: timeline subscription failed', id, error),
    });
    // Re-read one agent by ID; a ref resolves agents that lists may hide.
    const reconcileAgent = async (id: string, restored: boolean) => {
      const revision = agentRevisions.get(id);
      const handle = paseo.agents.ref(id);
      await handle.refresh();
      if (stopped || agentRevisions.get(id) !== revision) return;
      const snapshot = handle.current();
      if (!snapshot) { catalog.remove(id); retireAgent(id, restored); return; }
      applyAgent(snapshot, restored);
    };
    const applyAgent = (agent: PaseoAgent, restored = false) => {
      restored = needsReconcile.delete(agent.id) || restored;
      bump(agent.id);
      catalog.note(agent);
      if (agent.archivedAt || agent.status === 'closed') retireAgent(agent.id, restored);
      else watchAgent(agent, restored);
    };
    try {
      agentCatalog = subscribeAgents(paseo, {
        onSnapshot: (entries, restored) => {
          if (stopped) return;
          const ids = new Set(entries.map((agent) => agent.id));
          for (const id of catalog.agents.keys()) if (!ids.has(id)) {
            bump(id); catalog.remove(id); retireAgent(id, restored);
          }
          for (const agent of entries) applyAgent(agent, restored);
        },
        onUpdate: (update) => {
          if (stopped) return;
          if (update.kind === 'upsert') applyAgent(update.agent);
          else {
            // A remove can mean the agent left this list's filter (such as a
            // background workspace), not that it was archived or deleted.
            const id = update.agentId;
            bump(id);
            const revision = agentRevisions.get(id);
            void reconcileAgent(id, false).catch((error) => {
              console.error('token-ledger: could not confirm agent removal', id, error);
              if (stopped || agentRevisions.get(id) !== revision) return;
              catalog.remove(id); retireAgent(id);
            });
          }
        },
        onError: (error) => {
          for (const [id, state] of agents) { needsReconcile.add(id); markUsageGap(state); }
          for (const state of retired.values()) markUsageGap(state);
          if (retired.size) retiredCompact = true;
          checkpoint();
          console.error('token-ledger: agent catalog failed', error);
        },
      });
      await agentCatalog.ready;
      // A checkpoint can outlive an archived/deleted agent. After a complete
      // catalog read, remaining recovered turns cannot still be active here.
      for (const id of recovered) {
        const record = closeTurn(id, stateFor(id), "canceled", null, new Date().toISOString());
        if (record) record.source = `recovered_interruption:${record.source}`;
        persist(record);
      }
      recovered.clear();
      // Journals written before v0.8.3 hold every agent ever seen.
      for (const id of [...agents.keys()]) {
        const agent = catalog.agents.get(id);
        if (!agent || agent.archivedAt || agent.status === 'closed') moveToRetired(id);
      }
      await Promise.allSettled([...catalog.agents.values()].filter((agent) => agent.status !== 'closed' && !agent.archivedAt)
        .map((agent) => subscriptions!.watch(agent.id)));
      notifyLedgerFeed();
      console.log(`token-ledger: tracking ${subscriptions.size} agent(s)`);
    } catch (error) {
      await agentCatalog?.release();
      agentCatalog = null;
      await subscriptions?.dispose();
      subscriptions = null;
      throw error;
    }
  })().catch((error) => { startPromise = null; throw error; });
  return startPromise;
}
export function stopTracker(): Promise<void> {
  stopped = true;
  stopPromise ??= (async () => {
    // The host kills a plugin that stops slowly. Save the ledger before the
    // daemon round trips, which are slow when the daemon is busy.
    if (checkpointTimer) clearTimeout(checkpointTimer);
    for (const pending of [...terminalTimers.values()]) { clearTimeout(pending.timer); pending.settle(); }
    await persistence.catch(() => undefined);
    try {
      await drainRecords();
      await flushStore();
    } finally {
      await agentCatalog?.release();
      agentCatalog = null;
      await subscriptions?.dispose();
      await catalog.dispose();
    }
    // Timeline rows are optional; the ledger already has these records.
    await Promise.race([publisher.flush(), new Promise((resolve) => setTimeout(resolve, 250).unref())]);
  })();
  return stopPromise;
}

function inFlightFor(agentId: string): InFlight | null {
  const state = peekState(agentId);
  const open = state?.open;
  if (!state || !open) return null;
  const record = finalizeTurn({ agentId, turnId: open.turnId, provider: open.provider, model: open.model,
    startedAt: open.startedAt, endedAt: new Date().toISOString(), status: 'unknown',
    observations: open.observations, finalUsage: null, prevSessionCostUsd: state.prevSessionCostUsd });
  if (open.usageGap) record.usageGap = true;
  if (state.costBaselineUncertain) record.costUsd = null;
  const row = enrichTurn(record, 1);
  return {
    ...(open.usageGap ? { usageGap: true } : {}),
    turnId: open.turnId, startedAt: open.startedAt, modelCalls: row.modelCalls,
    tokenScope: row.tokenScope, promptTokens: row.promptTokens, minPromptTokens: row.minPromptTokens, partialCost: row.partialCost,
    pricingWarning: row.pricingWarning,
    input: row.input, cached: row.cached, cacheWrite: row.cacheWrite, output: row.output,
    effectiveCostUsd: row.effectiveCostUsd, costSource: row.costSource,
    ctxUsed: open.lastUsage?.contextWindowUsedTokens ?? null,
    ctxMax: open.lastUsage?.contextWindowMaxTokens ?? null,
  };
}

function usageSnapshotFor(agentId: string): UsageSnapshot | null {
  const state = peekState(agentId);
  const previous = lastRecordForAgent(agentId);
  const provider = state?.provider ?? previous?.provider ?? null;
  const scope = tokenScope({ provider });
  if (scope === 'turn') return null;
  const compatible = !state?.sessionId || state.sessionId === previous?.sessionId;
  const observation = state?.lastObservation ?? (compatible && previous ? {
    input: previous.input, cached: previous.cached, cacheWrite: previous.cacheWrite,
    output: previous.output, cost: previous.sessionCostUsd,
  } : null);
  if (!observation) return null;
  return {
    scope, input: freshInput(usageSemantics(provider), observation.input, observation.cached, observation.cacheWrite),
    cached: observation.cached, cacheWrite: observation.cacheWrite ?? null, output: observation.output,
    reportedCostUsd: observation.cost,
    observedAt: state?.lastObservedAt ?? previous?.endedAt ?? null,
  };
}

/** An incomplete initial index or repricing pass must not hold the live feed. */
async function readyForRead(paseo: PaseoApi) {
  const ready = (async () => {
    await ensureTracker(paseo);
    await ensurePricing();
    await prepareTotals();
    return true;
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([ready, new Promise<false>(resolve => {
      timer = setTimeout(() => resolve(false), 150);
    })]);
  } finally { clearTimeout(timer); }
}

function liveHistory(pendingRows: number, agentId?: string): NonNullable<SyncResult['history']> {
  const index = historyIndex();
  return { status: writeFailed ? 'write_failed' : 'ready', pendingRows,
    coverage: coverage(index.end, agentId), pricingRevision: index.viewRevision,
    ...(index.correctionError ? { correctionError: true } : {}) };
}
const loading = { status: 'loading' as const, pendingRows: 0, coverage: null, pricingRevision: null };

export async function handleSync(
  input: { agentId: string; limit?: number; knownRecordsRevision?: string },
  context: { paseo: PaseoApi },
): Promise<SyncResult> {
  const { agentId, limit = 50 } = input;
  if (!await readyForRead(context.paseo)) return {
    history: loading, recordsRevision: 'loading', records: [], summary: { ...EMPTY_SUMMARY },
    inFlight: inFlightFor(agentId), ctx: peekState(agentId)?.lastCtx ?? null, usageSnapshot: usageSnapshotFor(agentId),
  };
  const model = readModel(pendingRecords.values(), agentId);
  const recordsRevision = `${model.revision}:${agentId}:${limit}`;
  const history = liveHistory(model.pendingRows, agentId);
  const result = {
    history, recordsRevision, inFlight: inFlightFor(agentId), ctx: peekState(agentId)?.lastCtx ?? null,
    usageSnapshot: usageSnapshotFor(agentId), summary: model.groups.get(agentId)?.summary ?? { ...EMPTY_SUMMARY },
    records: input.knownRecordsRevision === recordsRevision ? [] : await liveRows(agentId, limit, model.staged.get(agentId)),
  };
  if (!historyIndex().totals.isCurrent() || history.pricingRevision !== historyIndex().viewRevision) return handleSync(input, context);
  return result;
}

export async function handleOverview(input: { since?: string }, context: { paseo: PaseoApi }): Promise<OverviewResult> {
  const since = input.since ? Date.parse(input.since) : undefined;
  if (!await readyForRead(context.paseo)) return { history: loading, groups: [], totals: { ...EMPTY_SUMMARY } };
  const owner = bindTracker(context.paseo);
  await catalog.ensureWorkspaces(owner);
  if (historyIndex().totals.revision !== interpretation()) return handleOverview(input, context);
  const model = readModel(pendingRecords.values(), undefined, { since });
  const byAgent = model.groups;
  const snapshots = catalog.agents;
  const workspaceNames = catalog.workspaceNames;

  // Every agent with recorded usage, plus live agents the daemon knows about.
  const agentIds = new Set<string>([...byAgent.keys(), ...snapshots.keys()]);
  const rows = new Map<string | null, AgentUsageRow[]>();
  const totals: Summary = { ...EMPTY_SUMMARY };
  for (const agentId of agentIds) {
    const stored = byAgent.get(agentId);
    const snapshot = snapshots.get(agentId) ?? catalog.historicalAgent(owner, agentId);
    const state = peekState(agentId);
    const open = state?.open ?? null;
    const summary = stored?.summary ?? { ...EMPTY_SUMMARY };
    // A range lists only the agents that used tokens in it or that work now.
    if (since !== undefined && summary.turns === 0 && open === null) continue;
    addSummary(totals, summary);
    const row: AgentUsageRow = {
      agentId,
      title: snapshot?.title ?? null,
      archived: !!snapshot?.archivedAt,
      provider: snapshot?.provider ?? state?.provider ?? null,
      model: snapshot?.model ?? state?.model ?? null,
      status: snapshot?.status ?? null,
      active: open !== null,
      lastActivityAt: open?.startedAt ?? stored?.lastEndedAt ?? snapshot?.updatedAt ?? null,
      summary,
    };
    const workspaceId = snapshot?.workspaceId ?? null;
    const group = rows.get(workspaceId);
    if (group) group.push(row);
    else rows.set(workspaceId, [row]);
  }
  if (totals.costUsd !== null) totals.costUsd = Number(totals.costUsd.toFixed(6));
  if (totals.effectiveCostUsd !== null) totals.effectiveCostUsd = Number(totals.effectiveCostUsd.toFixed(6));

  const byLatestActivity = (a: AgentUsageRow, b: AgentUsageRow) =>
    (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? "");
  const groups = [...rows.entries()]
    .map(([workspaceId, groupAgents]) => ({
      workspaceId,
      workspaceName: workspaceId ? (workspaceNames.get(workspaceId) ?? null) : null,
      // The overview is a monitoring entry point: live sessions always lead,
      // followed by the most recently active history within the workspace.
      agents: groupAgents.sort((a, b) => Number(b.active) - Number(a.active) || byLatestActivity(a, b)),
    }))
    .sort((a, b) => {
      const aActive = a.agents.some((agent) => agent.active);
      const bActive = b.agents.some((agent) => agent.active);
      if (aActive !== bActive) return Number(bActive) - Number(aActive);
      // "Other sessions" participates by activity just like named workspaces.
      // A deterministic name/id fallback prevents equal timestamps from jumping.
      return byLatestActivity(a.agents[0]!, b.agents[0]!)
        || (a.workspaceName ?? a.workspaceId ?? "Other sessions")
          .localeCompare(b.workspaceName ?? b.workspaceId ?? "Other sessions");
    });

  return { groups, totals, history: liveHistory(model.pendingRows) };
}

type FeedContext<Event> = { paseo: PaseoApi; push(event: Event): Promise<void>; signal: AbortSignal };

/**
 * Streams the panel and pill payload. After the first push, records are empty
 * while their revision stays the same, so live usage does not resend history.
 */
export function serveSync(
  input: { agentId: string; limit?: number },
  context: FeedContext<SyncResult>,
  timing?: FeedTiming,
): Promise<void> {
  let previous: SyncResult | undefined;
  return runFeed(context, async () => {
    const result = await handleSync({ ...input, knownRecordsRevision: previous?.recordsRevision }, context);
    if (result.history?.status === 'loading' && previous) {
      return { ...result, recordsRevision: previous.recordsRevision, summary: previous.summary };
    }
    previous = { ...result, records: [] };
    return result;
  }, timing ?? feedCadence());
}

/** A relaxed preference slows live pushes; changes apply to newly opened views. */
function feedCadence(): FeedTiming {
  return getPreferences().refreshInterval === 'relaxed'
    ? { debounceMs: 10_000, safetyMs: 60_000 }
    : {};
}

/** Streams the overview payload for one client range. */
export function serveOverview(
  input: { since?: string },
  context: FeedContext<OverviewResult>,
  timing?: FeedTiming,
): Promise<void> {
  let previous: OverviewResult | undefined;
  return runFeed(context, async () => {
    const result = await handleOverview(input, context);
    if (result.history?.status === 'loading' && previous) return { ...previous, history: result.history };
    previous = result;
    return result;
  }, timing ?? feedCadence());
}

export async function handleEnsure(_input: object, context: { paseo: PaseoApi }): Promise<{ tracking: boolean }> {
  await ensureTracker(context.paseo);
  return { tracking: true };
}
