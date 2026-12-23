import { fields, project, type Counts, type Correction } from '../../server/corrections.ts';
import { bounds, entries, equal, valid, zero, type Finding, type Target } from './logs.ts';

type Window = {
  id: string; start: number; end: number; model?: string; canceled?: boolean;
  requests: Counts[]; invalid: boolean;
};

function counts(raw: Record<string, number>, allowEmptyReplay = false): Counts {
  const value = { input: raw.input_tokens, cached: raw.cached_input_tokens,
    cacheWrite: raw.cache_write_input_tokens, output: raw.output_tokens };
  if (!valid(value) || value.input < value.cached + value.cacheWrite ||
      (raw.total_tokens !== value.input + value.output && !(allowEmptyReplay && equal(value, zero()))))
    throw new Error('Incomplete native counters');
  return value;
}

/** Cumulative counters distinguish retransmission from another equal-sized request. */
async function parse(path: string, session: string) {
  let previous = zero();
  let lastTime = -Infinity;
  let last: Counts | undefined;
  let active: Window | undefined;
  let started = false, openAI = false;
  const windows: Window[] = [];
  const ids = new Set<string>();
  for await (const event of entries(path, true)) {
    const p = event.payload;
    if (event.type === 'session_meta') {
      if (started || p.id !== session || p.forked_from_id) throw new Error('Ambiguous session');
      started = true;
      openAI = p.model_provider === 'openai';
      continue;
    }
    if (!started) throw new Error('Missing session header');
    if (event.type === 'turn_context' && active) {
      if (p.turn_id !== active.id || (active.model && active.model !== p.model)) active.invalid = true;
      active.model = p.model;
    }
    if (event.type !== 'event_msg') continue;
    const time = Date.parse(event.timestamp);
    if (['task_started', 'task_complete', 'turn_aborted', 'token_count'].includes(p.type)) {
      if (!Number.isFinite(time) || time < lastTime) throw new Error('Out of order events');
      lastTime = time;
    }
    if (p.type === 'task_started') {
      if (typeof p.turn_id !== 'string' || !p.turn_id || ids.has(p.turn_id))
        throw new Error('Ambiguous turn');
      // A previous task may have failed without a terminal. It never enters
      // windows. Do not reset the cumulative baseline at the new boundary.
      ids.add(p.turn_id);
      active = { id: p.turn_id, start: time, end: NaN, requests: [], invalid: false };
    } else if (p.type === 'turn_aborted' || p.type === 'task_complete') {
      if (!active || active.id !== p.turn_id || !(time >= active.start)) throw new Error('Invalid terminal');
      active.end = time;
      active.canceled = p.type === 'turn_aborted';
      windows.push(active);
      active = undefined;
    } else if (p.type === 'token_count' && p.info != null) {
      if (p.turn_id && p.turn_id !== active?.id) throw new Error('Wrong native turn');
      const total = counts(p.info.total_token_usage);
      const use = counts(p.info.last_token_usage, equal(previous, total));
      if (equal(previous, total)) {
        if (equal(use, zero()) || (last && equal(use, last))) continue;
        throw new Error('Unexplained replay');
      }
      if (!active || time < active.start || !Number.isFinite(time) ||
          !fields.every(k => total[k] - previous[k] === use[k])) throw new Error('Unverified delta');
      active.requests.push(use);
      previous = total;
      last = use;
    }
  }
  return { windows, openAI };
}

export async function codex(path: string, session: string, targets: Target[]): Promise<Finding[]> {
  const { windows, openAI } = await parse(path, session);
  const used = new Set<string>();
  return targets.map(({ record, next: retry, key, offset }) => {
    const times = bounds(record);
    if (!times || !record.model) return { reason: 'missingBoundary' };
    // Timing only selects candidates. Identity, outcome, model, request order,
    // counters and aggregates must all agree before considering a correction.
    const candidates = windows.filter(w => Math.abs(w.start - times.start) <= 5000 &&
      Math.abs(w.end - times.end) <= 2000);
    if (candidates.length !== 1) return { reason: 'ambiguousBoundary' };
    const w = candidates[0];
    if (used.has(w.id)) throw new Error('Reused native window');
    used.add(w.id);
    if (w.invalid || w.model !== record.model || record.status !== (w.canceled ? 'canceled' : 'completed'))
      return { reason: 'identityOrOutcome' };
    const requests = record.requests ?? [];
    const writes: number[] = [];
    let cursor = 0;
    for (const r of requests) {
      // A zero observation cannot establish a new request.
      if (r.input === 0 && r.cached === 0 && r.output === 0 && !r.cacheWrite) { writes.push(0); continue; }
      const next = w.requests[cursor++];
      if (!next || next.input !== r.input || next.cached !== r.cached || next.output !== r.output ||
          (r.cacheWrite != null && next.cacheWrite !== r.cacheWrite)) return { reason: 'requestMismatch' };
      writes.push(next.cacheWrite);
    }
    const tail = w.requests[cursor];
    if (tail && (!w.canceled || cursor + 1 !== w.requests.length)) return { reason: 'unexpectedRequests' };
    // An untagged late snapshot may already have been attributed to the retry.
    // Never add that observation twice or move it without independent evidence.
    if (tail && retry && (retry.requests?.length ? retry.requests : [retry]).some(r =>
      r.input === tail.input && r.cached === tail.cached && r.output === tail.output)) {
      return { reason: 'possibleReplay' };
    }
    if (!w.requests.length) return { reason: 'noUsage' };
    const change: Correction = tail ? { kind: 'cancel', offset, key, writes, tail }
      : { kind: 'cache', offset, key, writes };
    try { project(record, change); } catch { return { reason: 'aggregateMismatch' }; }
    const reference = openAI && !record.model.includes('/') ? 'openai/' + record.model : undefined;
    if (!tail && record.cacheWrite != null && requests.every(r => r.cacheWrite != null))
      return { reason: 'alreadyComplete', reference };
    return { reason: change.kind, change, reference };
  });
}
