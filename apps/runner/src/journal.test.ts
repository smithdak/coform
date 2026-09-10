import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { RunJournal } from './journal.js';

test('a crashed invocation is reconciled, never silently invoked twice', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coform-journal-'));
  try {
    const journal = new RunJournal(directory);
    expect(await journal.claim('run-a')).toBe('new');
    expect(await new RunJournal(directory).claim('run-a')).toBe('dispatched');
    await journal.confirm('run-a', { body: 'Durable output' });
    expect(await new RunJournal(directory).claim('run-a')).toEqual({ result: { body: 'Durable output' } });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
