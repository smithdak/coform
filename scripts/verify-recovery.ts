import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

process.loadEnvFile('.env');
const execute = promisify(execFile);
const args = ['compose', '--env-file', '.env', '-f', 'deploy/compose.yaml', '--profile', 'app'];
const docker = async (...command: string[]) => execute('docker', [...args, ...command], { timeout: 25_000 });
type WorkflowState = {
  workflowExecutionInfo: { status: string };
  pendingActivities?: Array<{ activityType: { name: string }; state: string; attempt: number; activityOptions: { heartbeatTimeout: string } }>;
};
const describe = async (id: string): Promise<WorkflowState> => JSON.parse((await docker('exec', '-T', 'temporal', 'temporal', 'workflow', 'describe', '--workflow-id', id, '--output', 'json')).stdout) as WorkflowState;
const base = process.env['COFORM_API_URL'] ?? 'http://127.0.0.1:3001';
const token = process.env['COFORM_SERVICE_TOKEN'];
assert.ok(token, 'Service configuration is required');
let child: ReturnType<typeof spawn> | undefined;
let output = '';
let interruptedWork = '';
try {
  await docker('stop', 'runner');
  child = spawn(process.execPath, ['--import', 'tsx', 'scripts/verify-workflow.ts'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, COFORM_WORKFLOW_POLL_SECONDS: '60' } });
  const finished = new Promise<void>((resolve, reject) => {
    child!.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`Workflow verification exited ${code}: ${output}`)));
    child!.once('error', reject);
  });
  // Attach a rejection handler immediately while waiting for the prepared execution.
  void finished.catch(() => undefined);
  child.stdout!.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr!.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  for (let attempt = 0; attempt < 100; attempt++) {
    const line = output.split('\n').find((entry) => entry.includes('"event":"workflow.requested"'));
    if (line) { interruptedWork = (JSON.parse(line) as { workItemId: string }).workItemId; break; }
    await sleep(100);
  }
  assert.ok(interruptedWork, 'A durable work request must exist before interruption');
  let running = false;
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await fetch(`${base}/api/internal/work-items/${interruptedWork}`, { headers: { Authorization: `Bearer ${token}` } });
    const result = await response.json() as { work: { status: string } };
    if (result.work.status === 'running') { running = true; break; }
    await sleep(250);
  }
  assert.ok(running, 'Temporal must reserve the run before its worker is restarted');
  const workflowId = `prepare:${interruptedWork}:2`;
  let interruptedAttempt = 0;
  for (let attempt = 0; attempt < 30; attempt++) {
    const activity = (await describe(workflowId)).pendingActivities?.find((entry) => entry.activityType.name === 'executeRun' && entry.state === 'PENDING_ACTIVITY_STATE_STARTED');
    if (activity) {
      assert.equal(activity.activityOptions.heartbeatTimeout, '15s', 'The executing activity must have a bounded heartbeat timeout');
      interruptedAttempt = activity.attempt;
      break;
    }
    await sleep(100);
  }
  assert.ok(interruptedAttempt, 'An executeRun activity must be in flight before interruption');
  await docker('restart', '--timeout', '0', 'workflow-worker');
  await docker('start', 'runner');
  await finished;
  let completed = false;
  for (let attempt = 0; attempt < 20; attempt++) {
    if ((await describe(workflowId)).workflowExecutionInfo.status === 'WORKFLOW_EXECUTION_STATUS_COMPLETED') { completed = true; break; }
    await sleep(250);
  }
  assert.ok(completed, 'Temporal itself must complete, independently of the work projection');
  const history = JSON.parse((await docker('exec', '-T', 'temporal', 'temporal', 'workflow', 'show', '--workflow-id', workflowId, '--output', 'json')).stdout) as { events: Array<{ activityTaskStartedEventAttributes?: { attempt: number; lastFailure?: unknown } }> };
  const recovered = history.events.flatMap((event) => event.activityTaskStartedEventAttributes ? [event.activityTaskStartedEventAttributes] : []).find((event) => event.attempt > interruptedAttempt);
  assert.ok(recovered, 'History must prove that an activity retried after worker loss');
  assert.match(JSON.stringify(recovered.lastFailure), /TIMEOUT_TYPE_HEARTBEAT/, 'History must identify the lost activity heartbeat');
  const report = { verifiedAt: new Date().toISOString(), status: 'passed', workItemId: interruptedWork, workflowId, interruptedAttempt, recoveredAttempt: recovered.attempt, checks: ['Runner deliberately unavailable', 'Work persisted and Temporal reserved a run', 'Executing activity observed before immediate worker restart', 'Runner restored before lease expiry', 'Temporal history confirms heartbeat timeout and activity retry', 'Temporal workflow completed', 'Exactly one run; missing provider remained an explicit blocker'] };
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/recovery-verification.json', `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (child && child.exitCode === null) child.kill('SIGTERM');
  await docker('start', 'runner', 'workflow-worker');
}
