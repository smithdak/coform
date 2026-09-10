import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { dirname, join, parse, resolve } from 'node:path';
import { atomicJson, digest, syncDirectory } from '@coform/delivery';

export async function privateDirectory(path: string) {
  const absolute = resolve(path); let current = parse(absolute).root;
  for (const part of absolute.slice(current.length).split('/').filter(Boolean)) {
    current = join(current, part);
    try { await mkdir(current, { mode: 0o700 }); await syncDirectory(dirname(current)); }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error; }
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Engineering worker storage cannot traverse symbolic links');
  }
  const info = await lstat(absolute);
  if (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) throw new Error('Engineering worker storage must be private and owned by the supervisor');
}
export async function readJournal(path: string): Promise<unknown | undefined> {
  let handle;
  try { handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined; throw error; }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0 || info.size > 2_000_000) throw new Error('Engineering attempt journal is not valid private storage');
    const record = JSON.parse(await handle.readFile('utf8')) as { digest: string; payload: unknown };
    if (record.digest !== digest(JSON.stringify(record.payload))) throw new Error('Engineering attempt journal integrity failed');
    return record.payload;
  } finally { await handle.close(); }
}
export const writeJournal = (path: string, payload: unknown) => atomicJson(path, { digest: digest(JSON.stringify(payload)), payload });
