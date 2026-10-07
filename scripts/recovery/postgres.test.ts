import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { captureArchive, stageRestore, verifyArchive } from './archive.js';
import { fixture } from './fixtures.js';
import { assertNoOpenSourceFiles, postgresAdapter, rehearsePostgresRestore } from './postgres.js';

test('Linux process preflight detects another process holding source data', async () => {
  const value = await fixture();
  const child = spawn(process.execPath, ['-e', 'const fs=require("fs");fs.openSync(process.argv[1],"r");process.stdout.write("ready\\n");setInterval(()=>{},1000)', join(value.state, 'runner/run.json')], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await new Promise<void>((resolve, reject) => { child.stdout.once('data', () => resolve()); child.once('error', reject); });
    await assert.rejects(assertNoOpenSourceFiles([value.state]), /running process still uses|Cannot inspect all Linux processes/);
  } finally { child.kill('SIGKILL'); await new Promise(resolve => child.once('exit', resolve)); await value.cleanup(); }
});

const container = process.env['COFORM_RECOVERY_TEST_CONTAINER'];
test('PostgreSQL 18 custom archive restores actual schema, Yjs updates, outbox progress and uncertain operation evidence in a disposable database', { skip: !container }, async () => {
  const execute = promisify(execFile); const value = await fixture();
  const suffix = randomBytes(8).toString('hex'); const database = `coform-backup-${suffix}`; const target = `coform_restore_${suffix}`;
  const sql = async (name: string, query: string) => (await execute('docker', ['exec', container!, 'psql', '-U', 'coform', '-d', name, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', query], { maxBuffer: 1_000_000 })).stdout.trim();
  let held: ReturnType<typeof spawn> | undefined;
  try {
    const published = (await execute('docker', ['port', container!, '5432/tcp'])).stdout.trim();
    const port = Number(published.match(/^127\.0\.0\.1:(\d+)$/)?.[1]); assert.ok(port);
    value.configuration.database.name = database; value.configuration.database.port = port;
    const environmentPath = value.configuration.configuration.environment[0]!;
    await writeFile(environmentPath, (await readFile(environmentPath, 'utf8')).replace('127.0.0.1:5432/coform', `127.0.0.1:${port}/${database}`));
    await sql('postgres', `CREATE DATABASE "${database}"`); await sql('postgres', `CREATE DATABASE "${target}"`);
    for (const file of (await readdir(new URL('../../packages/persistence/migrations/', import.meta.url))).filter(file => file.endsWith('.sql')).sort()) {
      await sql(database, await readFile(new URL(`../../packages/persistence/migrations/${file}`, import.meta.url), 'utf8'));
    }
    await sql(database, `INSERT INTO entities(kind,id,client_id,engagement_id,revision,body) VALUES('work','work-recovery','client-test','eng-test',7,'{"status":"unknown","operationId":"uncertain-operation"}');
      INSERT INTO document_updates(document_id,revision,actor_id,update_base64,canonical_metadata) VALUES('document-test',1,'human-test','AQID','{"digest":"original-document"}');
      INSERT INTO outbox(client_id,engagement_id,event_type,aggregate_id,body) VALUES('client-test','eng-test','work.updated','work-recovery','{"revision":7}');
      INSERT INTO dispatcher_consumers(id,binding,binding_digest,cursor) VALUES('consumer-test','{"consumerId":"consumer-test","namespace":"default"}','${'a'.repeat(64)}',1);
      INSERT INTO operation_journal(id,run_id,idempotency_key,operation,target,fencing_generation,state,receipt) VALUES('operation-test','run-test','once-only','publish','repository-test',3,'unknown','{"intent":"original:inode"}');`);
    await sql(database, `INSERT INTO sessions(token_hash,actor_id,expires_at) VALUES('old-session','human-test',now()+interval '1 hour');
      INSERT INTO login_transactions(state_hash,browser_hash,code_verifier,nonce,issuer,expires_at) VALUES('state','browser','old-verifier','old-nonce','https://identity.example.test',now()+interval '1 hour');
      INSERT INTO identities(issuer,subject,actor_id,email) VALUES('https://identity.example.test','subject-test','human-test','human@example.test');
      INSERT INTO invitations(id,token_hash,email,issuer,scope,role,channel_ids,invited_by,expires_at) VALUES('invitation-test','token-hash','invite@example.test','https://identity.example.test','{"engagementId":"eng-test"}','member','[]','human-test',now()+interval '1 day');`);
    const signatureQuery = "SELECT json_build_object('entities',(SELECT json_agg(t) FROM entities t),'documents',(SELECT json_agg(t) FROM document_updates t),'outbox',(SELECT json_agg(t) FROM outbox t),'dispatcher',(SELECT json_agg(t) FROM dispatcher_consumers t),'operations',(SELECT json_agg(t) FROM operation_journal t),'identities',(SELECT json_agg(t) FROM identities t),'invitations',(SELECT json_agg(to_jsonb(t)-'revoked_at') FROM invitations t))::text";
    const before = await sql(database, signatureQuery);
    const password = process.env['COFORM_RECOVERY_TEST_PASSWORD']; assert.ok(password, 'Set the isolated PostgreSQL test password privately');
    // This is the database integration boundary. The real process guard is tested separately above;
    // Docker host process visibility may require a privileged offline operator in deployment.
    const adapter = postgresAdapter({ configuration: value.configuration, container: container!, password }, { inspectProcesses: async () => {} });
    held = spawn('docker', ['exec', '-i', container!, 'psql', '-U', 'coform', '-d', database, '-X', '-A', '-t'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const ready = new Promise<void>((resolve, reject) => { held!.stdout!.once('data', () => resolve()); held!.once('error', reject); });
    held.stdin!.write("SELECT 'connected';\n"); await ready;
    await assert.rejects(adapter.checkQuiescence(value.configuration), /no other client sessions/);
    held.stdin!.end('\\q\n'); await new Promise(resolve => held!.once('exit', resolve)); held = undefined;
    const receipt = await captureArchive({ ...value, adapter });
    await verifyArchive(value.destination, receipt.manifestSha256);
    const restored = await rehearsePostgresRestore({ configuration: value.configuration, archiveDump: join(value.destination, 'postgres.dump'), targetDatabase: target, container: container!, password });
    assert.ok(restored.tables >= 10);
    assert.equal(await sql(target, signatureQuery), before);
    assert.equal(await sql(database, signatureQuery), before);
    assert.equal(await sql(target, 'SELECT (SELECT count(*) FROM sessions) + (SELECT count(*) FROM login_transactions)'), '0');
    assert.equal(await sql(database, 'SELECT (SELECT count(*) FROM sessions) + (SELECT count(*) FROM login_transactions)'), '2');
    assert.equal(await sql(target, 'SELECT count(*) FROM invitations WHERE revoked_at IS NOT NULL'), '1');
    assert.equal(await sql(database, 'SELECT count(*) FROM invitations WHERE revoked_at IS NOT NULL'), '0');
    assert.equal(await sql(target, "INSERT INTO outbox(client_id,engagement_id,event_type,aggregate_id,body) VALUES('client-test','eng-test','probe','probe','{}') RETURNING sequence"), '2\nINSERT 0 1');
    await assert.rejects(rehearsePostgresRestore({ configuration: value.configuration, archiveDump: join(value.destination, 'postgres.dump'), targetDatabase: target, container: container!, password }), /not an empty/);
    const destination = join(value.base, 'staged'); await stageRestore({ archive: value.destination, destination, manifestSha256: receipt.manifestSha256 });
    assert.equal(await readFile(join(destination, 'roots/state/candidate-journal/intent.json'), 'utf8'), value.files['candidate-journal/intent.json']);
  } finally {
    held?.stdin?.end('\\q\n');
    await sql('postgres', `DROP DATABASE IF EXISTS "${target}" WITH (FORCE)`);
    await sql('postgres', `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await value.cleanup();
  }
});
