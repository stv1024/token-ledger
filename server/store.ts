import { open, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { loadCorrections } from './corrections.ts';
import { TurnRecordSchema, type TurnRecord } from '../shared/ledger.ts';
import { HistoryIndex, Totals, writeKey, type Position } from './history-index.ts';
import { dataFilePath, openGeneration, readPositions, scan } from './history-file.ts';
import { notifyLedgerFeed } from './feed.ts';

export { dataFilePath };
let current: HistoryIndex | undefined;
let loading: Promise<void> | undefined;
let rebuilding: Promise<void> | undefined;
let writes = Promise.resolve();
let uncertain = false;
export function historyIndex() {
  if (!current) throw new Error('History is not initialized');
  return current;
}
export function lastRecordForAgent(id: string) { return current?.agents.get(id)?.last ?? null; }

export function loadStore(requireExisting = false): Promise<void> {
  loading ??= openGeneration(async (path, meta) => {
    const file = await stat(path, { bigint: true });
    const build = async (overlay?: Awaited<ReturnType<typeof loadCorrections>>) => {
      const index = new HistoryIndex(meta, file.ino, overlay);
      index.end = Number(file.size);
      let seen = 0;
      index.needsLF = await scan(path, 0, index.end, (row, offset, length) => {
        index.add(row, offset, length);
        if (overlay && row && overlay.changes.has(offset)) seen++;
      });
      if (overlay && seen !== overlay.changes.size) throw new Error('Missing correction target');
      return index;
    };
    // Reject the entire overlay on conflict. Raw history and tracking remain available.
    try {
      const overlay = await loadCorrections(join(dirname(path), 'corrections'), meta.generation);
      if (overlay.changes.size) return await build(overlay);
    } catch {
      console.error('token-ledger: cannot verify usage corrections, using original history');
      const raw = await build();
      raw.correctionError = true;
      return raw;
    }
    return build();
  }, requireExisting).then(index => { current = index; }).catch(error => { loading = undefined; throw error; });
  return loading;
}

/** Build into a separate set of totals. Catch up concurrent appends before swapping. */
export async function prepareTotals(): Promise<void> {
  await loadStore();
  const index = historyIndex();
  while (!index.totals.isCurrent()) {
    rebuilding ??= (async () => {
      const next = new Totals();
      let from = 0;
      while (from < index.end) {
        const end = index.end;
        await scan(dataFilePath(), from, end, (record, offset) => { if (record) next.add(index.view(record, offset)); });
        from = end;
        if (!next.isCurrent()) return;
      }
      for (const [id, agent] of index.agents) {
        if (next.agents.get(id)?.length !== agent.positions.length) throw new Error('History changed while repricing');
      }
      index.totals = next;
      notifyLedgerFeed();
    })().finally(() => { rebuilding = undefined; });
    await rebuilding;
  }
}

// A quiet agent's head can be scattered far outside the append tail.
const liveCache = new Map<number, TurnRecord>();
export async function indexedRecords(positions: Position[], live = false) {
  const index = historyIndex();
  const rows = positions.map(p => live ? index.recent(p.offset) ?? liveCache.get(p.offset) : undefined);
  const missing = positions.filter((_, i) => !rows[i]);
  const disk = await readPositions(missing, index.inode);
  let i = 0;
  return positions.map((p, j) => {
    if (rows[j]) return rows[j];
    const row = disk[i++];
    if (writeKey(row) !== p.key) throw new Error('Indexed history changed');
    if (live) {
      if (liveCache.size >= 1024) liveCache.delete(liveCache.keys().next().value!);
      liveCache.set(p.offset, row);
    }
    return row;
  });
}

export async function recordedTurn(agentId: string, turn: { key: string; startedAt: string; turnId: string | null }) {
  const candidates = historyIndex().candidates(turn.key);
  for (const record of await indexedRecords(candidates, true)) {
    if (record.agentId === agentId && record.startedAt === turn.startedAt && record.turnId === turn.turnId) return record;
  }
  return null;
}

async function recoverTail(index: HistoryIndex, size: number) {
  const extra: [TurnRecord | null, number, number][] = [];
  const needsLF = await scan(dataFilePath(), index.end, size, (...args) => extra.push(args));
  for (const args of extra) index.add(...args);
  index.end = size;
  index.needsLF = needsLF;
  uncertain = false;
}

async function append(record: TurnRecord) {
  await loadStore();
  const index = historyIndex();
  const parsed = TurnRecordSchema.parse(record);
  if (!uncertain && index.has(parsed)) return;
  // Never create a missing referenced file. A failed write may have committed a
  // whole line, a prefix, or nothing. Inspect only that tail before retrying.
  const handle = await open(dataFilePath(), 'r+');
  try {
    const file = await handle.stat({ bigint: true });
    if (file.ino !== index.inode) throw new Error('History file replaced');
    const size = Number(file.size);
    if (size < index.end || (!uncertain && size !== index.end)) throw new Error('Unexpected history size');
    if (size > index.end) await recoverTail(index, size);
    uncertain = false;
    if (index.has(parsed)) return;
    const prefix = index.needsLF ? '\n' : '';
    const bytes = Buffer.from(prefix + JSON.stringify(record) + '\n');
    uncertain = true;
    for (let n = 0; n < bytes.length;) {
      const { bytesWritten } = await handle.write(bytes, n, bytes.length - n, size + n);
      if (!bytesWritten) throw new Error('Short history append');
      n += bytesWritten;
    }
    index.add(parsed, size + prefix.length, bytes.length - prefix.length - 1);
    index.end += bytes.length;
    index.needsLF = false;
    uncertain = false;
  } finally { await handle.close(); }
}

export function appendRecord(record: TurnRecord): Promise<void> {
  const write = writes.then(() => append(record));
  writes = write.catch(() => undefined);
  return write;
}
export function flushStore() { return writes; }
