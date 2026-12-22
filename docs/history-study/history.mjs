// Experiment only. The caller owns a synthetic file and its single writer.
import { open } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { TurnRecordSchema } from '../../shared/ledger.ts';
import { enrichTurn } from '../../server/pricing.ts';
import { addSummary, EMPTY_SUMMARY, summaryFromRows } from '../../server/read-model.ts';

const utf8 = new TextDecoder('utf-8', { fatal: true });
function decode(bytes) {
  return TurnRecordSchema.parse(JSON.parse(utf8.decode(bytes)));
}

// Compare byte offsets, not JS string lengths. A line may span chunks.
async function scan(file, visit) {
  let rest = Buffer.alloc(0);
  let start = 0;
  for await (const chunk of file.createReadStream({ autoClose: false, start: 0 })) {
    const data = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    let pos = 0;
    for (;;) {
      const end = data.indexOf(10, pos);
      if (end < 0) break;
      visit(start + pos, data.subarray(pos, end));
      pos = end + 1;
    }
    start += pos;
    rest = data.subarray(pos);
  }
  if (rest.length) visit(start, rest);
  return { size: start + rest.length, needsLF: rest.length > 0 };
}

function lowerBound(entries, before) {
  let lo = 0, hi = entries.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (entries[mid].offset < before) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export async function build(path, mode, generation) {
  if (!['memory', 'offset'].includes(mode)) throw Error('invalid mode');
  const file = await open(path, 'a+');
  const groups = new Map();
  const ids = new Map();
  const stats = { valid: 0, invalid: 0, repeatedIds: 0, undated: 0, gaps: 0,
    minEndedAtMs: null, maxEndedAtMs: null };

  function index(record, offset, length) {
    const group = groups.get(record.agentId) ?? { entries: [], totals: { ...EMPTY_SUMMARY } };
    groups.set(record.agentId, group);
    const entry = { offset, length, seq: group.entries.length + 1 };
    const row = enrichTurn(record, entry.seq);
    if (mode === 'memory') entry.row = row;
    group.entries.push(entry);
    const previous = ids.get(record.id);
    if (previous) {
      stats.repeatedIds++;
      if (Array.isArray(previous)) previous.push(entry);
      else ids.set(record.id, [previous, entry]);
    } else ids.set(record.id, entry);

    // Keep unrounded costs between additions. Round once when reading the total.
    const part = summaryFromRows([row]);
    if (row.tokenScope === 'turn') {
      part.costUsd = row.costUsd;
      part.effectiveCostUsd = row.effectiveCostUsd;
    }
    addSummary(group.totals, part);
    stats.valid++;
    if (record.usageGap) stats.gaps++;
    const ms = Date.parse(record.endedAt);
    if (!Number.isFinite(ms)) stats.undated++;
    else {
      stats.minEndedAtMs = Math.min(stats.minEndedAtMs ?? ms, ms);
      stats.maxEndedAtMs = Math.max(stats.maxEndedAtMs ?? ms, ms);
    }
  }

  let tail;
  try {
    tail = await scan(file, (offset, bytes) => {
      if (!bytes.length || (bytes[0] <= 32 && !bytes.toString().trim())) return;
      let record;
      try { record = decode(bytes); }
      catch { stats.invalid++; return; }
      index(record, offset, bytes.length);
    });
  } catch (err) {
    await file.close();
    throw err;
  }

  async function raw({ offset, length }) {
    const bytes = Buffer.allocUnsafe(length);
    for (let pos = 0; pos < length;) {
      const { bytesRead } = await file.read(bytes, pos, length - pos, offset + pos);
      if (!bytesRead) throw Error('short read');
      pos += bytesRead;
    }
    return decode(bytes);
  }

  // Failure after a partial write requires a fresh scan before ANY retry.
  let queue = Promise.resolve();
  function append(input) {
    const record = TurnRecordSchema.parse(input);
    queue = queue.then(async () => {
      const matches = ids.get(record.id);
      if (matches) {
        for (const entry of Array.isArray(matches) ? matches : [matches]) {
          if (isDeepStrictEqual(await raw(entry), record)) return false;
        }
      }
      const text = JSON.stringify(record);
      const prefix = tail.needsLF ? '\n' : '';
      await file.appendFile(prefix + text + '\n');
      const offset = tail.size + prefix.length;
      const length = Buffer.byteLength(text);
      tail = { size: offset + length + 1, needsLF: false };
      index(record, offset, length);
      return true;
    });
    return queue;
  }

  function summary(agent) {
    const result = { ...(groups.get(agent)?.totals ?? EMPTY_SUMMARY) };
    for (const key of ['costUsd', 'effectiveCostUsd']) {
      if (result[key] !== null) result[key] = Number(result[key].toFixed(6));
    }
    return result;
  }

  async function page(agent, limit = 50, cursor) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw Error('invalid limit');
    const entries = groups.get(agent)?.entries ?? [];
    // Exclusive byte fence, captured before the first await.
    const high = cursor ? cursor.high : tail.size;
    const before = cursor ? cursor.before : high;
    if (cursor && (cursor.generation !== generation || cursor.agent !== agent ||
        !Number.isSafeInteger(high) || !Number.isSafeInteger(before) ||
        before < 0 || before >= high || high > tail.size)) throw Error('stale cursor');
    const end = lowerBound(entries, before);
    const start = Math.max(0, end - limit);
    const selected = entries.slice(start, end).reverse();
    const next = start ? { generation, agent, high, before: selected.at(-1).offset } : null;
    const rows = await Promise.all(selected.map(async entry =>
      entry.row ?? enrichTurn(await raw(entry), entry.seq)));
    return { rows, next, high };
  }

  return { page, summary, stats, append, close: () => file.close() };
}
