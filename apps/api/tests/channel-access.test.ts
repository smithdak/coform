import { expect, test } from 'vitest';
import { DomainError } from '@coform/domain';
import type { SqlConnection } from '@coform/persistence';
import { observeAuthorizedChannel, traceChannelAuthority } from '../src/channel-access.js';

test('channel dependency observations remain local to one authority walk and are removed on denial or failure', async () => {
  const sql: SqlConnection = { query: async () => [] };
  let firstReader!: SqlConnection;
  const [first, second] = await Promise.all([
    traceChannelAuthority(sql, async reader => { firstReader = reader; observeAuthorizedChannel(reader, 'private-a'); await Promise.resolve(); observeAuthorizedChannel(reader, 'private-a-child'); throw new DomainError('ACCESS_DENIED', 'Expected removed source.'); }),
    traceChannelAuthority(sql, async reader => { observeAuthorizedChannel(reader, 'private-b'); await reader.query('SELECT 1'); }),
  ]);
  expect(first.authorized).toBe(false); expect([...first.channels]).toEqual(['private-a', 'private-a-child']);
  expect(second.authorized).toBe(true); expect([...second.channels]).toEqual(['private-b']);
  observeAuthorizedChannel(firstReader, 'must-not-survive');
  expect([...first.channels]).toEqual(['private-a', 'private-a-child']);
  await expect(traceChannelAuthority(sql, async reader => { observeAuthorizedChannel(reader, 'broken'); throw new Error('Broken immutable provenance'); })).rejects.toThrow('Broken immutable provenance');
  expect((await traceChannelAuthority(sql, async () => {})).channels.size).toBe(0);
});
