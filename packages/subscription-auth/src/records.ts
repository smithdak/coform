import { join } from 'node:path';
import { z } from 'zod';
import { hash, privateDirectory, readPrivate } from './store.js';
import { RecordSchema, SelectionSchema, fail, type Registration, type Selection, type SubscriptionConnectionRef } from './types.js';

export const HostSchema = z.object({ version: z.literal(1), app: z.literal('Coform'), hostId: z.string().regex(/^urn:uuid:[0-9a-f-]{36}$/) }).strict();
export function parsePrivateJson(raw: string): unknown { try { return JSON.parse(raw); } catch { fail('SUBSCRIPTION_RECORD_INVALID'); } }
export const connectionPath = (directory: string, selection: Selection) => join(directory, `connection-${hash(JSON.stringify(SelectionSchema.parse(selection)))}.json`);
export function connectionReference(record: Registration): SubscriptionConnectionRef {
  const { ownerId, connectionId, revision, bindingNonce, hostId, clientId, identity } = record;
  return { id: connectionId, ownerId, revision, digest: hash(JSON.stringify({ ownerId, connectionId, revision, bindingNonce, hostId, clientId, identity: identity && { issuer: identity.issuer, subject: identity.subject } })) };
}
export async function readHost(directory: string): Promise<string> {
  try { await privateDirectory(directory); return HostSchema.parse(parsePrivateJson(await readPrivate(join(directory, 'host.json')))).hostId; }
  catch { fail('SUBSCRIPTION_HOST_INVALID'); }
}
export async function readRegistration(directory: string, selection: Selection, hostId: string): Promise<Registration | undefined> {
  let record: Registration;
  try { const parsed = RecordSchema.safeParse(parsePrivateJson(await readPrivate(connectionPath(directory, selection)))); if (!parsed.success) fail('SUBSCRIPTION_RECORD_INVALID'); record = parsed.data; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  if (record.ownerId !== selection.ownerId || record.connectionId !== selection.connectionId || record.hostId !== hostId) fail('SUBSCRIPTION_RECORD_BINDING_INVALID');
  return record;
}
