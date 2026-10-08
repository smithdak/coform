import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { TransferSchema, RESOURCE, SelectionSchema, fail, type Registration, type Selection, type SubscriptionConnectionRef, type SubscriptionObservation, type OperationOptions } from './types.js';
import { discovery, validateToken, type AuthTransport } from './oauth.js';
import { atomicPrivate, hash, privateDirectory, readPrivate, withStoreLock } from './store.js';

type Context = {
  transport: AuthTransport;
  locked<T>(selection: Selection, operation: OperationOptions, action: (record: Registration | undefined, save: (record: Registration) => Promise<void>, signal: AbortSignal) => Promise<T>): Promise<T>;
  initializeHost(operation: OperationOptions): Promise<string>;
  readHost(): Promise<string>;
  observation(record: Registration, now: number): SubscriptionObservation;
  reference(record: Registration): SubscriptionConnectionRef;
  sameReference(a: SubscriptionConnectionRef, b: SubscriptionConnectionRef): boolean;
};
async function publishTransfer(path: string, bundle: unknown): Promise<void> {
  if (resolve(path) !== path) fail('SUBSCRIPTION_TRANSFER_PATH_INVALID');
  await privateDirectory(dirname(path));
  await withStoreLock(dirname(path), `transfer:${path}`, undefined, async (check) => {
    const bytes = `${JSON.stringify(bundle)}\n`;
    try { if (await readPrivate(path) !== bytes) fail('SUBSCRIPTION_TRANSFER_ALREADY_EXISTS'); return; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    await atomicPrivate(path, bundle, check);
  });
}
export function transferOperations(context: Context) {
  async function exportForTransfer(input: { expectedConnection: SubscriptionConnectionRef; path: string; signal?: AbortSignal }) {
    const expected = input.expectedConnection;
    return context.locked({ ownerId: expected.ownerId, connectionId: expected.id }, input.signal ? { signal: input.signal } : {}, async (record, save) => {
      if (!record) fail('SUBSCRIPTION_CONNECTION_NOT_FOUND');
      if (record.transferPending) {
        // Source has already relinquished refresh ownership; finish the exact private publication only.
        if (record.transferPending.path !== input.path || record.transferPending.bundle.expiresAt <= context.transport.now()) fail('SUBSCRIPTION_TRANSFER_PENDING');
        await publishTransfer(input.path, record.transferPending.bundle);
        const { transferPending, ...settled } = record; await save(settled);
        return { transferDigest: hash(JSON.stringify(transferPending.bundle)), connection: context.reference(settled) };
      }
      if (!context.sameReference(context.reference(record), expected) || !record.clientId || !record.identity || !record.credentials || record.refreshPending || context.observation(record, context.transport.now()).status !== 'ready') fail('SUBSCRIPTION_TRANSFER_REFUSED');
      await privateDirectory(dirname(input.path));
      const bundle = TransferSchema.parse({ version: 1, app: 'Coform', transferId: randomUUID(), ownerId: record.ownerId, connectionId: record.connectionId,
        label: record.label, clientId: record.clientId, identity: record.identity, credentials: record.credentials, sourceHostId: record.hostId, expiresAt: context.transport.now() + 600_000 });
      const { credentials: _credentials, pending: _pending, ...base } = record;
      const moved: Registration = { ...base, status: 'transferred', revision: record.revision + 1, transferPending: { path: input.path, bundle } };
      // The source loses credential checkout authority before transferable bytes become visible.
      await save(moved); await publishTransfer(input.path, bundle);
      const { transferPending: _transfer, ...settled } = moved; await save(settled);
      return { transferDigest: hash(JSON.stringify(bundle)), connection: context.reference(settled) };
    });
  }
  async function importTransfer(input: Selection & { path: string; acceptedTransferDigest: string; signal?: AbortSignal }) {
    const selection = SelectionSchema.parse({ ownerId: input.ownerId, connectionId: input.connectionId });
    if (resolve(input.path) !== input.path) fail('SUBSCRIPTION_TRANSFER_PATH_INVALID');
    await privateDirectory(dirname(input.path));
    const text = await readPrivate(input.path);
    let raw: unknown; try { raw = JSON.parse(text); } catch { fail('SUBSCRIPTION_TRANSFER_INVALID'); }
    const parsed = TransferSchema.safeParse(raw); if (!parsed.success) fail('SUBSCRIPTION_TRANSFER_INVALID'); const bundle = parsed.data;
    const digest = hash(JSON.stringify(bundle));
    if (digest !== input.acceptedTransferDigest || bundle.ownerId !== selection.ownerId || bundle.connectionId !== selection.connectionId || bundle.expiresAt <= context.transport.now()) fail('SUBSCRIPTION_TRANSFER_INVALID');
    await context.initializeHost(input.signal ? { signal: input.signal } : {});
    return context.locked(selection, input.signal ? { signal: input.signal } : {}, async (record, save, signal) => {
      if (record?.importedTransferDigest === digest) {
        await unlink(input.path); return context.observation(record, context.transport.now());
      }
      if (record?.credentials || record?.transferPending || record?.refreshPending) fail('SUBSCRIPTION_DESTINATION_NOT_DISCONNECTED');
      if (record && (record.clientId && record.clientId !== bundle.clientId || record.identity && (record.identity.subject !== bundle.identity.subject || record.identity.issuer !== bundle.identity.issuer))) fail('SUBSCRIPTION_TRANSFER_IDENTITY_CHANGED');
      const config = await discovery(context.transport, signal);
      const identity = await validateToken(context.transport, config, bundle.credentials.idToken, { audience: bundle.clientId, subject: bundle.identity.subject }, signal);
      const access = await validateToken(context.transport, config, bundle.credentials.accessToken, { audience: RESOURCE, subject: bundle.identity.subject, clientId: bundle.clientId }, signal);
      const signedScopes = typeof access.scope === 'string' ? [...new Set(access.scope.split(/\s+/).filter(Boolean))].sort().join(' ') : '';
      if (signedScopes !== [...bundle.credentials.scopes].sort().join(' ') || !signedScopes.split(' ').includes('chatgpt.tokens.use.direct') || bundle.credentials.expiresAt > Number(access.exp) * 1000 + 1000) fail('SUBSCRIPTION_TRANSFER_SCOPE_INVALID');
      const hostId = await context.readHost();
      if (hostId === bundle.sourceHostId) fail('SUBSCRIPTION_TRANSFER_SAME_HOST');
      const next: Registration = { version: 1, app: 'Coform', ...selection, hostId, bindingNonce: record?.bindingNonce ?? randomUUID(), revision: (record?.revision ?? 0) + 1,
        label: bundle.label, clientId: bundle.clientId, identity: { issuer: bundle.identity.issuer, subject: bundle.identity.subject, ...(typeof identity.email === 'string' ? { email: identity.email } : {}) },
        credentials: bundle.credentials, status: 'ready', refreshPending: false, importedTransferDigest: digest };
      if (await readPrivate(input.path) !== text) fail('SUBSCRIPTION_TRANSFER_CHANGED');
      await save(next);
      // Operator transports only this Coform export over SSH and removes any remote copy. The source already relinquished refresh ownership.
      await unlink(input.path);
      const parent = await open(dirname(input.path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { await parent.sync(); } finally { await parent.close(); }
      return context.observation(next, context.transport.now());
    });
  }
  return { exportForTransfer, importTransfer };
}
