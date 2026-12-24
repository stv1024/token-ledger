import { createHash } from 'node:crypto';
import { TurnRecordSchema, type Summary, type TurnRecord } from '../shared/ledger.ts';
import type { Location, Manifest } from './history-file.ts';
import { enrichTurn, interpretation, pricingRevision } from './pricing.ts';
import { Contributions, EMPTY_SUMMARY } from './summary.ts';
import { project, type Correction } from './corrections.ts';

export type Position = Location & { time: number; gap: boolean; key: string };
export type Range = { since?: number; until?: number };

export function matches(time: number, { since, until }: Range) {
  return (since === undefined || time >= since) && (until === undefined || time < until);
}

export function lowerBound<T>(array: T[], end: number, offset: (entry: T) => number) {
  let lo = 0, hi = array.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (offset(array[mid]) < end) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function digest(parsed: TurnRecord) {
  return createHash('sha256').update(JSON.stringify(parsed)).digest('base64url');
}
/** Schema order and optional fields must compare identically before and after journal serialization. */
export const writeKey = (record: TurnRecord) => digest(TurnRecordSchema.parse(record));

export const emptyStats = () => ({ validRows: 0, undatedRows: 0, usageGapRows: 0, min: Infinity, max: -Infinity });
type Stats = ReturnType<typeof emptyStats>;
function observe(stats: Stats, position: Position) {
  stats.validRows++;
  if (position.gap) stats.usageGapRows++;
  if (!Number.isFinite(position.time)) stats.undatedRows++;
  else {
    stats.min = Math.min(stats.min, position.time);
    stats.max = Math.max(stats.max, position.time);
  }
}

const BLOCK = 128;
export class AgentIndex {
  positions: Position[] = [];
  last!: TurnRecord;
  stats = emptyStats();
  private prefixes: Stats[] = [];

  add(pos: Position, record: TurnRecord) {
    this.positions.push(pos);
    this.last = record.requests ? { ...record, requests: undefined } : record;
    observe(this.stats, pos);
    if (this.positions.length % BLOCK === 0) this.prefixes.push({ ...this.stats });
  }

  count(end: number) {
    return lowerBound(this.positions, end, p => p.offset);
  }

  coverage(count: number) {
    if (count === this.positions.length) return this.stats;
    const blocks = Math.floor(count / BLOCK);
    const stats = blocks ? { ...this.prefixes[blocks - 1] } : emptyStats();
    for (let i = blocks * BLOCK; i < count; i++) observe(stats, this.positions[i]);
    return stats;
  }
}

type Aggregate = { summary: Summary; maxTurnTokens: number | null };
const emptyAggregate = (): Aggregate => ({ summary: { ...EMPTY_SUMMARY }, maxTurnTokens: null });

export class AgentTotals {
  private rows = new Contributions();
  get length() { return this.rows.length; }
  private total = emptyAggregate();
  // Most live ranges are stable local midnights. Extend hot ranges on each append.
  private ranges = new Map<string, { range: Range; value: Aggregate }>();

  private accumulate(value: Aggregate, ordinal: number) {
    const tokens = this.rows.addTo(value.summary, ordinal);
    if (tokens !== null && (value.maxTurnTokens === null || tokens > value.maxTurnTokens)) {
      value.maxTurnTokens = tokens;
    }
  }

  add(record: TurnRecord) {
    const i = this.rows.length;
    this.rows.push(enrichTurn(record, i + 1));
    this.accumulate(this.total, i);
    if (this.ranges.size) {
      const time = Date.parse(record.endedAt);
      for (const { range, value } of this.ranges.values()) if (matches(time, range)) this.accumulate(value, i);
    }
  }

  sum(index: AgentIndex, count: number, range: Range): { summary: Readonly<Summary>; readonly maxTurnTokens: number | null } {
    const current = count === this.rows.length;
    if (current && range.since === undefined && range.until === undefined) return this.total;
    const key = JSON.stringify([range.since, range.until]);
    const hit = current && this.ranges.get(key);
    if (hit) return hit.value;
    const value = emptyAggregate();
    for (let i = 0; i < count; i++) {
      if (matches(index.positions[i].time, range)) this.accumulate(value, i);
    }
    if (current) {
      if (this.ranges.size >= 8) this.ranges.delete(this.ranges.keys().next().value!);
      this.ranges.set(key, { range, value });
    }
    return value;
  }
}

export class Totals {
  revision = interpretation();
  private source = pricingRevision();
  // The content fingerprint alone cannot detect A -> B -> A during a scan.
  isCurrent() { return this.source === pricingRevision(); }
  agents = new Map<string, AgentTotals>();
  add(record: TurnRecord) {
    let group = this.agents.get(record.agentId);
    if (!group) this.agents.set(record.agentId, group = new AgentTotals());
    group.add(record);
  }
}

export class HistoryIndex {
  meta: Manifest;
  inode: bigint;
  end = 0;
  needsLF = false;
  agents = new Map<string, AgentIndex>();
  invalid: number[] = [];
  repeated: number[] = [];
  totals = new Totals();
  private ids = new Map<string, Position | Position[]>();
  // Fixed-size raw tail for live reads. Older positions remain available on disk.
  private tail = new Map<number, TurnRecord>();

  private corrections: ReadonlyMap<number, Correction>;
  private correctionRevision: string;
  correctionError = false;
  constructor(meta: Manifest, inode: bigint, corrections = { changes: new Map<number, Correction>(), revision: '' }) {
    this.meta = meta;
    this.inode = inode;
    this.corrections = corrections.changes;
    this.correctionRevision = corrections.revision;
  }

  get viewRevision() { return this.totals.revision + this.correctionRevision; }

  view(record: TurnRecord, offset: number) {
    if (!this.corrections.size) return record;
    const change = this.corrections.get(offset);
    return change ? project(record, change) : record;
  }

  candidates(id: string) {
    const hit = this.ids.get(id);
    return !hit ? [] : Array.isArray(hit) ? hit : [hit];
  }

  has(record: TurnRecord, key = writeKey(record)) {
    return this.candidates(record.id).some(p => p.key === key);
  }

  recentRecords() { return [...this.tail.values()]; }
  recent(offset: number) { return this.tail.get(offset); }

  add(record: TurnRecord | null, offset: number, length: number) {
    if (!record) { this.invalid.push(offset); return; }
    const pos = { offset, length, time: Date.parse(record.endedAt), gap: !!record.usageGap, key: digest(record) };
    const hit = this.ids.get(record.id);
    if (!hit) this.ids.set(record.id, pos);
    else {
      this.repeated.push(offset);
      if (Array.isArray(hit)) hit.push(pos);
      else this.ids.set(record.id, [hit, pos]);
    }
    let agent = this.agents.get(record.agentId);
    if (!agent) this.agents.set(record.agentId, agent = new AgentIndex());
    agent.add(pos, record);
    this.totals.add(this.view(record, offset));
    if (this.tail.size >= 512) this.tail.delete(this.tail.keys().next().value!);
    this.tail.set(offset, record);
  }
}
