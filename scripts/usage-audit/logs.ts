import { createReadStream } from 'node:fs';
import { lstat, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fields, type Counts, type Correction } from '../../server/corrections.ts';
import type { TurnRecord } from '../../shared/ledger.ts';

export type Target = { record: TurnRecord; previous?: TurnRecord; next?: TurnRecord; offset: number; key: string };
export type Finding = { reason: string; change?: Correction; reference?: string };

export async function locate(roots: string[], sessions: Set<string>) {
  const found = new Map<string, Set<string>>();
  async function visit(dir: string) {
    for await (const entry of await opendir(dir)) {
      if (entry.isSymbolicLink()) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const id = entry.name.slice(-42, -6);
        if (!sessions.has(id)) continue;
        const paths = found.get(id) ?? new Set<string>();
        paths.add(path);
        found.set(id, paths);
      }
    }
  }
  for (const root of roots) {
    if (!(await lstat(root)).isDirectory()) throw new Error('Invalid session root');
    await visit(root);
  }
  return found;
}

// Keep only structured usage metadata. Never log a native parse error or retain
// message bodies. A torn line or concurrent write invalidates this session.
export async function* entries(path: string, codex: boolean) {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile()) throw new Error('Invalid log');
  const input = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      if (codex && line.startsWith('{"timestamp":') &&
          /^\{"timestamp":"[^"]+",(?:"ordinal":\d+,)?"type":"response_item",/.test(line)) continue;
      const obj = JSON.parse(line);
      if (!obj || typeof obj.type !== 'string') throw new Error('Invalid entry');
      yield obj;
    }
  } finally {
    lines.close();
    input.destroy();
  }
  const after = await lstat(path, { bigint: true });
  if (before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs)
    throw new Error('Log changed');
}

export const zero = (): Counts => ({ input: 0, cached: 0, cacheWrite: 0, output: 0 });
export const valid = (x: Counts) => fields.every(k => Number.isSafeInteger(x[k]) && x[k] >= 0);
export const equal = (x: Counts, y: Counts) => fields.every(k => x[k] === y[k]);

export function bounds(record: TurnRecord) {
  const start = Date.parse(record.startedAt ?? '');
  const end = Date.parse(record.endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || record.usageGap) return null;
  return { start, end };
}
