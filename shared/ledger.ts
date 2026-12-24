import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const TurnRecordSchema = z.object({
  v: z.literal(1),
  id: z.string(),
  agentId: z.string(),
  turnId: z.string().nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  /** Base harness of a custom provider declared with `extends`, resolved when recorded. */
  harness: z.string().nullable().optional(),
  /** Omitted in v1 history; inferred only from verified harness semantics. */
  tokenScope: z.enum(['turn', 'session', 'unknown']).optional(),
  /** Provider session identity, when observed; optional for pre-0.8 records. */
  sessionId: z.string().nullable().optional(),
  startedAt: z.string().nullable(),
  endedAt: z.string(),
  durationMs: z.number().nullable(),
  status: z.enum(["completed", "failed", "canceled", "unknown"]),
  /** A subscription gap may have hidden requests or the terminal outcome. */
  usageGap: z.boolean().optional(),
  /**
   * Raw observed counts on disk. Only turn-scoped observations enter totals.
   * Session/unknown snapshots remain visible but cannot be added across turns.
   * RPC input is uncached input for known harnesses, possibly including writes
   * when their count was not exposed. Null means unavailable, not zero.
   */
  input: z.number().nullable(),
  cached: z.number().nullable(),
  /** Cache creation tokens, when reported; absent in historical/Paseo 0.8 usage. */
  cacheWrite: z.number().finite().nonnegative().nullable().optional(),
  output: z.number().nullable(),
  /** Cost attributed to this turn (delta of a cumulative session cost when detected). */
  costUsd: z.number().nullable(),
  /** Raw cost value reported at turn end, before any delta interpretation. */
  sessionCostUsd: z.number().nullable(),
  /** Explicit cost interpretation; absent on historical records. */
  costScope: z.enum(['session', 'unknown']).optional(),
  /** Raw per-request observations, when the harness contract is verified. */
  requests: z.array(z.object({
    input: z.number().nullable(), cached: z.number().nullable(), output: z.number().nullable(),
    cacheWrite: z.number().finite().nonnegative().nullable().optional(),
  })).optional(),
  /**
   * Number of distinct token-bearing usage observations during the turn; null for
   * session/unknown scope where snapshots do not map 1:1 to model calls.
   */
  modelCalls: z.number().nullable(),
  quality: z.enum(["exact", "partial", "unavailable"]),
  /** How the token totals were derived: turn_usage | turn_snapshot | ambiguous_snapshot | summed_observations | last_observation | none */
  source: z.string(),
});
export type TurnRecord = z.infer<typeof TurnRecordSchema>;

export const CostSourceSchema = z.enum(["reported", "override", "openrouter", "builtin"]);
export type CostSource = z.infer<typeof CostSourceSchema>;

export const CostBreakdownSchema = z.object({
  inUsd: z.number().nullable(),
  cacheUsd: z.number().nullable(),
  cacheWriteUsd: z.number().nullable().optional(),
  outUsd: z.number().nullable(),
  otherUsd: z.number().nullable(),
});

/** A record enriched at read time. The JSONL remains untouched and contains only upstream facts. */
export const TurnRowSchema = TurnRecordSchema.extend({
  seq: z.number().int().positive(),
  cursorUsageMissing: z.boolean().optional(),
  tokenScope: z.enum(['turn', 'session', 'unknown']),
  /** Null when the prompt denominator cannot be established. */
  promptTokens: z.number().nullable(),
  /** Lower bound of the prompt: promptTokens, or input + read when only the cache write is unknown. */
  minPromptTokens: z.number().nullable().optional(),
  incompleteUsage: z.boolean(),
  /** Some components or rates are unavailable; cost is only a partial estimate. */
  partialCost: z.boolean(),
  pricingWarning: z.string().nullable(),
  effectiveCostUsd: z.number().nullable(),
  costSource: CostSourceSchema.nullable(),
  costBreakdown: CostBreakdownSchema.nullable(),
});
export type TurnRow = z.infer<typeof TurnRowSchema>;

export const InFlightSchema = z.object({
  usageGap: z.boolean().optional(),
  turnId: z.string().nullable(),
  startedAt: z.string(),
  modelCalls: z.number().nullable(),
  tokenScope: z.enum(['turn', 'session', 'unknown']),
  promptTokens: z.number().nullable(),
  minPromptTokens: z.number().nullable().optional(),
  partialCost: z.boolean(),
  pricingWarning: z.string().nullable(),
  input: z.number().nullable(),
  cached: z.number().nullable(),
  cacheWrite: z.number().nullable().optional(),
  output: z.number().nullable(),
  /** Current turn estimate from the same server-side pricing path as settled rows. */
  effectiveCostUsd: z.number().nullable(),
  costSource: CostSourceSchema.nullable(),
  ctxUsed: z.number().nullable(),
  ctxMax: z.number().nullable(),
});
export type InFlight = z.infer<typeof InFlightSchema>;

export const SummarySchema = z.object({
  turns: z.number(),
  input: z.number().nullable(),
  cached: z.number().nullable(),
  cacheWrite: z.number().nullable().optional(),
  output: z.number().nullable(),
  costUsd: z.number().nullable(),
  /** Reported + estimated costs for priced turns. */
  effectiveCostUsd: z.number().nullable(),
  estimatedTurns: z.number().int().nonnegative(),
  unpricedTurns: z.number().int().nonnegative(),
  /** Observations that are not attributable to an individual turn. */
  unmeasuredTurns: z.number().int().nonnegative(),
  incompleteTurns: z.number().int().nonnegative(),
  partialCostTurns: z.number().int().nonnegative(),
  pricingWarningTurns: z.number().int().nonnegative(),
  /** Complete prompts (fresh input + cache read + cache write) of turns with a known denominator. */
  promptTokens: z.number().nullable().optional(),
  /** Cache reads of the same turns, so promptCached / promptTokens is the hit rate. */
  promptCached: z.number().nullable().optional(),
  /** Prompt floors (input + read) of turns whose cache write is unknown. Kept apart from complete prompts. */
  promptFloorTokens: z.number().nullable().optional(),
  /** Cache reads of the same turns; with them, the summary rate is only an upper bound. */
  promptFloorCached: z.number().nullable().optional(),
  /** Turns left out of the hit rate because even a prompt floor is unknown. */
  unknownPromptTurns: z.number().int().nonnegative().optional(),
});
export type Summary = z.infer<typeof SummarySchema>;

const count = z.number().int().nonnegative();
/** Committed observations for the agent (or whole ledger), before time filters. */
export const HistoryCoverageSchema = z.object({
  validRows: count,
  minEndedAt: z.string().nullable(),
  maxEndedAt: z.string().nullable(),
  undatedRows: count,
  usageGapRows: count,
  invalidLinesGlobal: count,
  repeatedIdsGlobal: count,
  priorHistory: z.enum(['new', 'unknown', 'trimmed']),
  lastTrim: z.object({
    previousGeneration: z.string(), removedEndExclusive: count, removedRows: count,
    removedMinEndedAt: z.string().nullable(), removedMaxEndedAt: z.string().nullable(),
    firstRetainedOffset: count.nullable(),
  }).nullable(),
});
export type HistoryCoverage = z.infer<typeof HistoryCoverageSchema>;

const HistoryQuery = z.object({
  agentId: z.string().optional(),
  /** UTC instants, inclusive lower and exclusive upper bound. */
  since: z.iso.datetime().optional(),
  until: z.iso.datetime().optional(),
});
const token = z.string().min(1).max(2048);
const HistoryPageInput = HistoryQuery.extend({
  agentId: z.string(), limit: z.number().int().min(1).max(200).optional(), cursor: token.optional(),
});
const HistorySummaryInput = HistoryQuery.extend({ snapshot: token.optional() });
const HistoryResult = z.object({
  snapshot: token, coverage: HistoryCoverageSchema, pricingRevision: z.string(),
});
const HistoryPageOutput = HistoryResult.extend({
  rows: z.array(z.object({ rowKey: z.string(), row: TurnRowSchema })),
  nextCursor: token.nullable(),
});
const HistorySummaryOutput = HistoryResult.extend({
  summary: SummarySchema, matchedRows: count,
  /** Largest known token sum for one matching turn. Null means no known counts.
   * Older servers omit this field. */
  maxTurnTokens: z.number().nonnegative().nullable().optional(),
});
export type HistoryPageQuery = z.infer<typeof HistoryPageInput>;
export type HistorySummaryQuery = z.infer<typeof HistorySummaryInput>;
export type HistoryPage = z.infer<typeof HistoryPageOutput>;
export type HistorySummary = z.infer<typeof HistorySummaryOutput>;
export const ledgerHistoryPage = defineRpc({
  name: 'ledger.history.page', input: HistoryPageInput, output: HistoryPageOutput,
});
export const ledgerHistorySummary = defineRpc({
  name: 'ledger.history.summary', input: HistorySummaryInput, output: HistorySummaryOutput,
});

/** Live totals include pending turns. History pages and coverage exclude them. */
const LiveHistorySchema = z.object({
  correctionError: z.boolean().optional(),
  status: z.enum(['loading', 'ready', 'write_failed']),
  pendingRows: count,
  coverage: HistoryCoverageSchema.nullable(),
  pricingRevision: z.string().nullable(),
});

export const CtxSchema = z.object({
  used: z.number(),
  max: z.number(),
});
export type Ctx = z.infer<typeof CtxSchema>;
export const UsageSnapshotSchema = z.object({
  scope: z.enum(['session', 'unknown']),
  input: z.number().nullable(), cached: z.number().nullable(),
  cacheWrite: z.number().nullable(), output: z.number().nullable(),
  reportedCostUsd: z.number().nullable(),
  observedAt: z.string().nullable(),
});
export type UsageSnapshot = z.infer<typeof UsageSnapshotSchema>;


const SyncInputSchema = z.object({
  agentId: z.string(),
  knownRecordsRevision: z.string().optional(),
  limit: z.number().int().positive().max(200).optional(),
});

const SyncOutputSchema = z.object({
  history: LiveHistorySchema.optional(),
  recordsRevision: z.string(),
  inFlight: InFlightSchema.nullable(),
  records: z.array(TurnRowSchema),
  summary: SummarySchema,
  /** Last known context-window usage for the agent, in or out of a turn. */
  ctx: CtxSchema.nullable(),
  /** Latest cumulative/unknown observation, including late idle updates. Not a turn total. */
  usageSnapshot: UsageSnapshotSchema.nullable(),
});
export type SyncResult = z.infer<typeof SyncOutputSchema>;

export const ledgerSync = defineRpc({
  name: "ledger.sync",
  input: SyncInputSchema,
  output: SyncOutputSchema,
});

/** Pushes the same payload as `ledger.sync` when the panel or pill data changes. */
export const ledgerSyncFeed = defineSubscription({
  name: "ledger.sync.subscribe",
  input: SyncInputSchema.omit({ knownRecordsRevision: true }),
  event: SyncOutputSchema,
});

export const AgentUsageRowSchema = z.object({
  agentId: z.string(),
  /** Missing metadata does not prove deletion. */
  title: z.string().nullable(),
  archived: z.boolean().optional(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  status: z.string().nullable(),
  /** True while a turn is in flight. */
  active: z.boolean(),
  lastActivityAt: z.string().nullable(),
  summary: SummarySchema,
});
export type AgentUsageRow = z.infer<typeof AgentUsageRowSchema>;

export const OverviewGroupSchema = z.object({
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable(),
  agents: z.array(AgentUsageRowSchema),
});
export type OverviewGroup = z.infer<typeof OverviewGroupSchema>;

const OverviewInputSchema = z.object({
  /** Only turns that ended at or after this instant. The client owns the time zone. */
  since: z.iso.datetime().optional(),
});

const OverviewOutputSchema = z.object({
  history: LiveHistorySchema.optional(),
  groups: z.array(OverviewGroupSchema),
  totals: SummarySchema,
});
export type OverviewResult = z.infer<typeof OverviewOutputSchema>;

export const ledgerOverview = defineRpc({
  name: "ledger.overview",
  input: OverviewInputSchema,
  output: OverviewOutputSchema,
});

/** Pushes the same payload as `ledger.overview` when the overview changes. */
export const ledgerOverviewFeed = defineSubscription({
  name: "ledger.overview.subscribe",
  input: OverviewInputSchema,
  event: OverviewOutputSchema,
});

export const ledgerEnsure = defineRpc({
  name: "ledger.ensure",
  input: z.object({}),
  output: z.object({ tracking: z.boolean() }),
});
