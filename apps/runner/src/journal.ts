import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const receiptSchema = z.object({ state: z.enum(['dispatched', 'confirmed']), result: z.unknown().optional() });
export class RunJournal {
  constructor(private readonly directory: string) {}
  private path(id: string): string { return join(this.directory, `${createHash('sha256').update(id).digest('hex')}.json`); }
  private async syncDirectory(): Promise<void> {
    const directory = await open(this.directory, 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  }
  async claim(id: string): Promise<'new' | 'dispatched' | { result: unknown }> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    try {
      const file = await open(this.path(id), 'wx', 0o600);
      try { await file.writeFile(JSON.stringify({ state: 'dispatched' })); await file.sync(); }
      finally { await file.close(); }
      await this.syncDirectory();
      return 'new';
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      const receipt = receiptSchema.parse(JSON.parse(await readFile(this.path(id), 'utf8')));
      return receipt.state === 'confirmed' ? { result: receipt.result } : 'dispatched';
    }
  }
  async confirm(id: string, result: unknown): Promise<void> {
    const temporary = `${this.path(id)}.next`;
    const file = await open(temporary, 'w', 0o600);
    try { await file.writeFile(JSON.stringify({ state: 'confirmed', result })); await file.sync(); }
    finally { await file.close(); }
    await rename(temporary, this.path(id));
    await this.syncDirectory();
  }
}
