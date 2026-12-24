import { fields, project, sumCounts, type Counts, type Correction } from '../../server/corrections.ts';
import type { TurnRecord } from '../../shared/ledger.ts';
import { bounds, entries, valid, zero, type Finding, type Target } from './logs.ts';

type Point = { counts: Counts; cost: number };
type Step = Point & { model: string; time: number; stopReason: string };
type Prompt = {
  start: number; before: Point; after: Point; steps: Step[]; invalid: boolean;
};

function matches(record: TurnRecord, point: Point) {
  return record.sessionCostUsd != null && Math.abs(point.cost - record.sessionCostUsd) < 1e-6 &&
    fields.every(k => k === 'cacheWrite' && record[k] == null || record[k] === point.counts[k]);
}

/** Only a single linear branch can be compared to the session counter.
 * Auxiliary usage may establish an earlier baseline but never a turn charge. */
async function parse(path: string, session: string) {
  let header = false;
  const ids = new Set<string>();
  let parent: string | null = null;
  let point: Point = { counts: zero(), cost: 0 };
  const prompts: Prompt[] = [];
  for await (const entry of entries(path, false)) {
    if (entry.type === 'title') continue;
    if (entry.type === 'session') {
      if (header || entry.id !== session || entry.parentSession) throw new Error('Ambiguous session');
      header = true;
      continue;
    }
    if (!header || !entry.id || ids.has(entry.id) || (entry.parentId ?? null) !== parent)
      throw new Error('Nonlinear branch');
    ids.add(entry.id);
    parent = entry.id;
    if (['branch_summary', 'compaction', 'branch'].includes(entry.type)) throw new Error('Branch changed');
    const m = entry.type === 'message' ? entry.message : undefined;
    const time = Date.parse(entry.timestamp);
    if (m?.role === 'user') {
      prompts.push({ start: time, steps: [], before: point, after: point, invalid: !Number.isFinite(time) });
      continue;
    }
    const auxiliary = entry.type === 'model_usage';
    if (!auxiliary && m?.role !== 'assistant') continue;
    const u = auxiliary ? entry.usage : m.usage;
    const counts = { input: u.input, cached: u.cacheRead, cacheWrite: u.cacheWrite, output: u.output };
    const cost = u.cost?.total;
    if (!valid(counts) || !Number.isFinite(cost) || cost < 0 || !Number.isFinite(time))
      throw new Error('Missing counters');
    point = { counts: sumCounts([point.counts, counts]), cost: point.cost + cost };
    const active = prompts.at(-1);
    if (!active) throw new Error('Missing prompt');
    active.after = point;
    if (auxiliary || m.stopReason === 'error' || m.stopReason === 'aborted' || !m.provider || !m.model ||
        (m.upstreamModel && m.upstreamModel !== m.model)) active.invalid = true;
    else active.steps.push({ counts, cost, time, stopReason: m.stopReason, model: m.provider + '/' + m.model });
  }
  return prompts;
}

export async function omp(path: string, session: string, targets: Target[]): Promise<Finding[]> {
  const prompts = await parse(path, session);
  const used = new Set<Prompt>();
  return targets.map(({ record, previous, offset, key }) => {
    const times = bounds(record);
    if (!times || record.status !== 'completed') return { reason: 'missingBoundary' };
    const matchesTime = prompts.filter(p => p.start >= times.start - 250 && p.start <= times.end + 250);
    if (matchesTime.length !== 1) return { reason: 'ambiguousPrompt' };
    const prompt = matchesTime[0];
    if (used.has(prompt)) throw new Error('Reused prompt');
    used.add(prompt);
    if (prompt.invalid || prompt.steps.at(-1)?.stopReason !== 'stop' || prompt.steps.some(s =>
        s.time < prompt.start || s.time > times.end + 250 || s.model !== record.model))
      return { reason: 'incompletePrompt' };
    if (previous ? previous.usageGap || previous.tokenScope !== 'session' ||
        Date.parse(previous.endedAt) > times.start || !matches(previous, prompt.before) : prompt !== prompts[0])
      return { reason: 'missingBaseline' };
    if (!matches(record, prompt.after) || prompts.filter(p => matches(record, p.after)).length !== 1)
      return { reason: 'ambiguousSnapshot' };
    const change: Correction = { kind: 'omp', offset, key,
      steps: prompt.steps.map(s => s.counts), cost: prompt.steps.reduce((sum, s) => sum + s.cost, 0) };
    try { project(record, change); } catch { return { reason: 'aggregateMismatch' }; }
    return { reason: 'omp', change };
  });
}
