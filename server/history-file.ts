import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, open, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { TurnRecordSchema, type TurnRecord } from '../shared/ledger.ts';

export const dataDir = join(process.env.PASEO_HOME ?? join(homedir(), '.paseo'), 'plugins', 'token-ledger');
const legacy = join(dataDir, 'ledger.jsonl');
const directory = join(dataDir, 'history-v1');
const file = (dir: string) => join(dir, 'turns.jsonl');
export const dataFilePath = () => file(directory);
const manifest = z.object({
  v: z.literal(1), generation: z.uuid(), secret: z.uuid(),
  legacy: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  initialBytes: z.number().int().nonnegative(),
});
export type Manifest = z.infer<typeof manifest>;

async function exists(path: string) {
  try { await stat(path); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function fingerprint(path: string) {
  if (!await exists(path)) return null;
  const hash = createHash('sha256');
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.allocUnsafe(128 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(buffer);
      if (!bytesRead) return hash.digest('hex');
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally { await handle.close(); }
}

/** Only the final directory is authoritative. An interrupted staging copy is inert. */
export async function openGeneration<T>(build: (path: string, meta: Manifest) => Promise<T>, requireExisting = false) {
  const original = await fingerprint(legacy);
  if (await exists(directory)) {
    const meta = manifest.parse(JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')));
    if (original !== meta.legacy) throw new Error('Legacy ledger changed. Reconcile both histories before resuming.');
    if ((await stat(dataFilePath())).size < meta.initialBytes) throw new Error('Truncated history generation');
    return build(dataFilePath(), meta);
  }
  if (requireExisting) throw new Error('Missing checkpointed history generation');
  await mkdir(dataDir, { recursive: true });
  const stage = await mkdtemp(join(dataDir, '.history-stage-'));
  const path = file(stage);
  if (original === null) await writeFile(path, '', { flag: 'wx' });
  else await copyFile(legacy, path, constants.COPYFILE_EXCL);
  const meta: Manifest = {
    v: 1, generation: randomUUID(), secret: randomUUID(), legacy: original,
    initialBytes: (await stat(path)).size,
  };
  const result = await build(path, meta);
  if ((original !== null && await fingerprint(path) !== original) || await fingerprint(legacy) !== original)
    throw new Error('Legacy ledger changed during migration');
  await writeFile(join(stage, 'manifest.json'), JSON.stringify(meta), { flag: 'wx' });
  await rename(stage, directory);
  return result;
}

const decoder = new TextDecoder('utf-8', { fatal: true });
function parse(bytes: Buffer) {
  const line = decoder.decode(bytes).trim();
  return line ? TurnRecordSchema.parse(JSON.parse(line)) : null;
}
export type Location = { offset: number; length: number };
type Visit = (record: TurnRecord | null, offset: number, length: number) => void;

/** LF is one byte even in UTF-8. Decode only whole lines, including a complete final row without LF. */
export async function scan(path: string, start: number, end: number, visit: Visit) {
  const handle = await open(path, 'r');
  let offset = start;
  let parts: Buffer[] = [];
  const line = (last: Buffer) => {
    const bytes = parts.length ? Buffer.concat([...parts, last]) : last;
    parts = [];
    let record;
    try { record = parse(bytes); }
    catch { visit(null, offset, bytes.length); return; }
    if (record) visit(record, offset, bytes.length);
  };
  try {
    for (let position = start; position < end;) {
      const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, end - position));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (!bytesRead) throw new Error('Short history scan');
      const chunk = buffer.subarray(0, bytesRead);
      let from = 0;
      for (let lf = chunk.indexOf(10); lf >= 0; lf = chunk.indexOf(10, from)) {
        line(chunk.subarray(from, lf));
        from = lf + 1;
        offset = position + from;
      }
      if (from < bytesRead) parts.push(chunk.subarray(from));
      position += bytesRead;
    }
    if (parts.length) line(Buffer.alloc(0));
    return offset < end;
  } finally { await handle.close(); }
}

export async function readPositions(positions: readonly Location[], inode: bigint): Promise<TurnRecord[]> {
  if (!positions.length) return [];
  const handle = await open(dataFilePath(), 'r');
  const rows: TurnRecord[] = [];
  try {
    if ((await handle.stat({ bigint: true })).ino !== inode) throw new Error('History file replaced');
    for (let i = 0; i < positions.length; i += 16) {
      const batch = positions.slice(i, i + 16);
      rows.push(...await Promise.all(batch.map(async ({ offset, length }) => {
        const buffer = Buffer.allocUnsafe(length);
        for (let n = 0; n < length;) {
          const { bytesRead } = await handle.read(buffer, n, length - n, offset + n);
          if (!bytesRead) throw new Error('Short indexed history read');
          n += bytesRead;
        }
        const record = parse(buffer);
        if (!record) throw new Error('Missing indexed row');
        return record;
      })));
    }
    return rows;
  } finally { await handle.close(); }
}
