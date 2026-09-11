import { createHash, randomUUID, type Hash } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { HarnessEventSchema, HarnessSessionSchema, HarnessWorkProgressSchema, type HarnessApproval, type HarnessEvent, type HarnessSession, type HarnessWorkProgress, type Scope } from '@coform/contracts';
import { HarnessError, type ExecutionReceipt, type NativeEvent } from './types.js';
import type { WorkspacePlan } from './workspace.js';

export const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const sameScope = (left: Scope, right: Scope) => ['organizationId', 'workspaceId', 'clientId', 'clientSpaceId', 'engagementId'].every(key => left[key as keyof Scope] === right[key as keyof Scope]);
export interface SessionRecord { session: HarnessSession; workspacePath: string; approvals: HarnessApproval[]; executionReceipts: ExecutionReceipt[]; commands?: Record<string, Receipt>; workSharing?: Record<string, { shareResults: boolean }>; pendingWorkReports?: Record<string, { report: HarnessWorkProgress; blocked?: boolean }> }
export interface Receipt { digest: string; response: unknown; status: number }
export interface SessionCreation { digest: string; projectRootPath: string; record: SessionRecord; workspace?: WorkspacePlan }
interface PendingAppend { schemaVersion: 1 | 2; event: HarnessEvent; record: SessionRecord; previousLength: number; previousDigest: string; digest: string }
interface LogCursor { sequence: number; length: number; hash: Hash }

/** One bridge process owns this directory. API requests never supply file paths. */
export class HarnessStore {
  private queues = new Map<string, Promise<unknown>>();
  private cursors = new Map<string, LogCursor>();
  constructor(readonly directory: string) {}
  private sessionPath(id: string) { return join(this.directory, 'sessions', fingerprint(id), 'session.json'); }
  private eventsPath(id: string) { return join(dirname(this.sessionPath(id)), 'events.jsonl'); }
  private pendingPath(id: string) { return join(dirname(this.sessionPath(id)), 'pending-append.json'); }
  async exclusive<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => { await this.recoverAppend(key); return operation(); }); this.queues.set(key, next);
    try { return await next; } finally { if (this.queues.get(key) === next) this.queues.delete(key); }
  }
  async atomic(path: string, value: unknown) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${randomUUID()}.tmp`;
    const file = await open(temporary, 'wx', 0o600);
    try { await file.writeFile(JSON.stringify(value) + '\n'); await file.sync(); } finally { await file.close(); }
    await rename(temporary, path);
    const directory = await open(dirname(path), 'r'); try { await directory.sync(); } finally { await directory.close(); }
  }
  async initialize() {
    await mkdir(join(this.directory, 'sessions'), { recursive: true, mode: 0o700 });
    for (const entry of await readdir(join(this.directory, 'sessions'))) {
      const path = join(this.directory, 'sessions', entry, 'session.json');
      let record: SessionRecord;
      try { record = JSON.parse(await readFile(path, 'utf8')) as SessionRecord; HarnessSessionSchema.parse(record.session); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw new Error('A stored harness session is unreadable. Restore it before starting the harness.'); }
      await this.recoverAppend(record.session.id);
      record = JSON.parse(await readFile(path, 'utf8')) as SessionRecord;
      const cursor = await this.logCursor(record.session.id);
      record.session.lastSequence = cursor.sequence;
      if (['running', 'waiting-approval'].includes(record.session.status)) {
        record.session.status = 'interrupted'; record.session.revision++;
        record.session.error = 'The harness restarted while this turn was active. Its prior process stop is unconfirmed; no prompt was replayed.';
        for (const receipt of record.executionReceipts) if (receipt.status === 'running' || receipt.status === 'not-started') receipt.status = 'uncertain';
        for (const approval of record.approvals) if (approval.status === 'pending') { approval.status = 'expired'; approval.revision++; }
        for (const receipt of record.executionReceipts) if (receipt.status === 'uncertain' && record.workSharing?.[receipt.attemptId]) {
          this.retainUnconfirmedWork(record, receipt, record.session.lastSequence + 1);
          await this.append(record, { kind: 'status', turnId: receipt.turnId, title: 'Session interrupted', text: 'The bridge restarted. The prior native stop remains unconfirmed.', operation: 'event' });
        }
      }
      await this.save(record);
    }
  }
  async load(id: string, actorId: string, scope: Scope): Promise<SessionRecord> {
    let record: SessionRecord;
    try { record = JSON.parse(await readFile(this.sessionPath(id), 'utf8')) as SessionRecord; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HarnessError(404, 'SESSION_NOT_FOUND', 'This session is not available in this client space.'); throw error; }
    HarnessSessionSchema.parse(record.session);
    if (record.session.id !== id || record.session.ownerId !== actorId || !sameScope(record.session.scope, scope)) throw new HarnessError(404, 'SESSION_NOT_FOUND', 'This session is not available in this client space.');
    return record;
  }
  async list(actorId: string, scope: Scope): Promise<HarnessSession[]> {
    const sessions: HarnessSession[] = [];
    for (const entry of await readdir(join(this.directory, 'sessions'))) {
      try { const record = JSON.parse(await readFile(join(this.directory, 'sessions', entry, 'session.json'), 'utf8')) as SessionRecord;
        if (record.session.ownerId === actorId && sameScope(record.session.scope, scope)) {
          const pending = record.approvals.filter(approval => approval.status === 'pending' && approval.turnId === record.session.currentTurnId);
          sessions.push(HarnessSessionSchema.parse({ ...record.session, ...(pending.length ? { pendingApprovalCount: pending.length, pendingApprovalId: pending[0]!.id } : {}) }));
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  save(record: SessionRecord) { return this.atomic(this.sessionPath(record.session.id), record); }
  async pendingWorkSessions(): Promise<Array<{ sessionId: string; actorId: string; scope: Scope }>> {
    const pending: Array<{ sessionId: string; actorId: string; scope: Scope }> = [];
    for (const entry of await readdir(join(this.directory, 'sessions'))) {
      let record: SessionRecord;
      try { record = JSON.parse(await readFile(join(this.directory, 'sessions', entry, 'session.json'), 'utf8')) as SessionRecord; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
      const session = HarnessSessionSchema.parse(record.session);
      if (Object.values(record.pendingWorkReports ?? {}).some(value => !value.blocked)) pending.push({ sessionId: session.id, actorId: session.ownerId, scope: session.scope });
    }
    return pending;
  }
  async events(id: string): Promise<HarnessEvent[]> {
    let content: string;
    try { content = await readFile(this.eventsPath(id), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    // An incomplete last line after a host failure is an explicit damaged trace,
    // never silently ignored and reported as complete.
    const lines = content.split('\n').filter(Boolean);
    const events = lines.map(line => HarnessEventSchema.parse(JSON.parse(line)));
    if (events.some((event, index) => event.sessionId !== id || event.sequence !== index + 1)) throw new Error('The stored trajectory has a sequence gap. Restore its log before continuing.');
    return events;
  }
  async append(record: SessionRecord, event: NativeEvent): Promise<HarnessEvent> {
    const stored = HarnessEventSchema.parse({ ...event, id: randomUUID(), sessionId: record.session.id, sequence: record.session.lastSequence + 1, createdAt: new Date().toISOString() });
    const cursor = await this.logCursor(record.session.id);
    if (cursor.sequence !== record.session.lastSequence) throw new Error('The session does not match its durable trajectory. Recover it before appending.');
    record.session.lastSequence = stored.sequence; record.session.updatedAt = stored.createdAt;
    const intent = { schemaVersion: 2 as const, event: stored, record: structuredClone(record), previousLength: cursor.length, previousDigest: cursor.hash.copy().digest('hex') };
    // The complete command receipt and execution intent precede the log write.
    // A failure after either fsync can therefore be recovered without replay.
    await this.atomic(this.pendingPath(record.session.id), { ...intent, digest: fingerprint(intent) });
    const line = Buffer.from(JSON.stringify(stored) + '\n');
    const file = await open(this.eventsPath(record.session.id), 'a', 0o600);
    try { await file.writeFile(line); await file.sync(); } finally { await file.close(); }
    await this.save(record);
    await this.clearPending(record.session.id);
    cursor.hash.update(line); cursor.length += line.length; cursor.sequence = stored.sequence;
    return stored;
  }
  private async logCursor(id: string): Promise<LogCursor> {
    const current = this.cursors.get(id); if (current) return current;
    const bytes = await this.logBytes(id);
    const events = bytes.toString('utf8').split('\n').filter(Boolean).map(line => HarnessEventSchema.parse(JSON.parse(line)));
    if (events.some((event, index) => event.sessionId !== id || event.sequence !== index + 1)) throw new Error('The stored trajectory has a sequence gap. Restore its log before continuing.');
    const cursor = { sequence: events.at(-1)?.sequence ?? 0, length: bytes.length, hash: createHash('sha256').update(bytes) };
    this.cursors.set(id, cursor); return cursor;
  }
  private async logBytes(id: string): Promise<Buffer> {
    try { return await readFile(this.eventsPath(id)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Buffer.alloc(0); throw error; }
  }
  private async clearPending(id: string) {
    await rm(this.pendingPath(id));
    const directory = await open(dirname(this.sessionPath(id)), 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  }
  private async recoverAppend(id: string) {
    let pending: PendingAppend;
    try { pending = JSON.parse(await readFile(this.pendingPath(id), 'utf8')) as PendingAppend; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw new Error('A pending trajectory record is unreadable. Restore it before continuing.'); }
    const { digest, ...intent } = pending;
    if (![1, 2].includes(pending.schemaVersion) || digest !== fingerprint(intent) || !Number.isSafeInteger(pending.previousLength) || pending.previousLength < 0) throw new Error('A pending trajectory record failed its integrity check.');
    HarnessEventSchema.parse(pending.event); HarnessSessionSchema.parse(pending.record.session);
    if (pending.event.sessionId !== id || pending.record.session.id !== id || pending.record.session.lastSequence !== pending.event.sequence) throw new Error('A pending trajectory record belongs to a different session or sequence.');
    const bytes = await this.logBytes(id), prefix = bytes.subarray(0, pending.previousLength);
    const prefixHash = createHash('sha256').update(prefix);
    const prefixDigest = pending.schemaVersion === 1 ? fingerprint(prefix.toString('base64')) : prefixHash.copy().digest('hex');
    if (prefix.length !== pending.previousLength || prefixDigest !== pending.previousDigest) throw new Error('The durable trajectory prefix changed during recovery.');
    const prior = prefix.toString('utf8').split('\n').filter(Boolean).map(line => HarnessEventSchema.parse(JSON.parse(line)));
    if (prior.some((event, index) => event.sessionId !== id || event.sequence !== index + 1) || (prior.at(-1)?.sequence ?? 0) + 1 !== pending.event.sequence) throw new Error('The pending trajectory has a sequence gap.');
    const line = Buffer.from(JSON.stringify(pending.event) + '\n'), suffix = bytes.subarray(pending.previousLength);
    if (suffix.length > line.length || !line.subarray(0, suffix.length).equals(suffix)) throw new Error('The pending trajectory suffix changed during recovery.');
    if (!suffix.equals(line)) {
      const file = await open(this.eventsPath(id), 'a', 0o600);
      try { await file.truncate(pending.previousLength); await file.writeFile(line); await file.sync(); } finally { await file.close(); }
    }
    const record = pending.record;
    if (['running', 'waiting-approval'].includes(record.session.status)) {
      record.session.status = 'interrupted'; record.session.revision++;
      record.session.error = 'The harness recovered an interrupted write. Its prior process stop is unconfirmed; no prompt was replayed.';
      for (const receipt of record.executionReceipts) if (receipt.status === 'running' || receipt.status === 'not-started') receipt.status = 'uncertain';
      for (const approval of record.approvals) if (approval.status === 'pending') { approval.status = 'expired'; approval.revision++; }
      for (const receipt of record.executionReceipts) if (receipt.status === 'uncertain') this.retainUnconfirmedWork(record, receipt, pending.event.sequence);
    }
    await this.save(record); await this.clearPending(id);
    this.cursors.set(id, { sequence: pending.event.sequence, length: prefix.length + line.length, hash: prefixHash.update(line) });
  }
  private retainUnconfirmedWork(record: SessionRecord, receipt: ExecutionReceipt, sequence: number) {
    if (!record.workSharing?.[receipt.attemptId]) return;
    record.pendingWorkReports ??= {};
    record.pendingWorkReports[receipt.attemptId] = { report: HarnessWorkProgressSchema.parse({ sessionId: record.session.id, turnId: receipt.turnId, attemptId: receipt.attemptId, deadlineAt: receipt.deadlineAt, sequence, phase: 'unconfirmed' }) };
  }
  private receiptPath(key: string) { return join(this.directory, 'commands', fingerprint(key) + '.json'); }
  async commandReceipt(key: string, digest: string): Promise<Receipt | undefined> {
    let receipt: Receipt;
    try { receipt = JSON.parse(await readFile(this.receiptPath(key), 'utf8')) as Receipt; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
    if (receipt.digest !== digest) throw new HarnessError(409, 'IDEMPOTENCY_CONFLICT', 'This command key belongs to a different request. Review the recorded result before trying a new action.');
    return receipt;
  }
  saveCommand(key: string, receipt: Receipt) { return this.atomic(this.receiptPath(key), receipt); }
  async creation(key: string, digest: string): Promise<SessionCreation | undefined> {
    let creation: SessionCreation;
    try { creation = JSON.parse(await readFile(join(this.directory, 'creations', fingerprint(key) + '.json'), 'utf8')) as SessionCreation; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
    if (creation.digest !== digest) throw new HarnessError(409, 'IDEMPOTENCY_CONFLICT', 'This session creation key belongs to a different request.');
    HarnessSessionSchema.parse(creation.record.session); return creation;
  }
  saveCreation(key: string, creation: SessionCreation) { return this.atomic(join(this.directory, 'creations', fingerprint(key) + '.json'), creation); }
}
