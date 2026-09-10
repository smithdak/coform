import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { BuildOutput, CandidateSnapshot } from './contracts.js';
import { BuildRecordSchema } from './contracts.js';
import { digest, manifest, manifestDigest, readBundle, requireCondition } from './shared.js';

const execute = promisify(execFile);
const DriverOutputSchema = z.strictObject({
  format: z.literal('coform-node-build-output@1'), exitCode: z.literal(0),
  files: z.array(z.strictObject({ path: z.string(), body: z.string() })).min(1).max(256), log: z.string().max(250_000),
});
/** Only a trusted host supervisor receives daemon access. The candidate container never does. */
export function createDockerNodeBuilder(config: { root: string; image: string; timeoutMs?: number; executionDeadlineAt?: string }) {
  requireCondition(/^(?:sha256:[a-f0-9]{64}|[^\s]+@sha256:[a-f0-9]{64})$/.test(config.image), 'UNPINNED_IMAGE', 'A locally cached image must be pinned by SHA-256');
  const timeout = config.timeoutMs ?? 30_000;
  requireCondition(Number.isSafeInteger(timeout) && timeout > 0 && timeout <= 120_000, 'INVALID_LIMIT', 'Build runtime must be bounded to at most two minutes');
  const deadlineMs = config.executionDeadlineAt === undefined ? undefined : Date.parse(config.executionDeadlineAt);
  requireCondition(deadlineMs === undefined || Number.isSafeInteger(deadlineMs), 'INVALID_LIMIT', 'The execution deadline must be a valid absolute timestamp');
  let active = false;
  return {
    async build(snapshot: CandidateSnapshot, signal?: AbortSignal): Promise<BuildOutput> {
      requireCondition(!active, 'CAPACITY_EXHAUSTED', 'This local build supervisor already has an active build');
      active = true;
      const name = `coform-build-${randomUUID()}`;
      try {
        await readBundle(snapshot.directory, snapshot.candidate.files, signal);
        requireCondition(manifestDigest(snapshot.candidate.files) === snapshot.candidate.sourceDigest, 'INTEGRITY_FAILURE', 'The candidate manifest was changed');
        requireCondition(snapshot.candidate.files.some((file) => file.path === 'build.mjs'), 'UNSUPPORTED_PROFILE', 'The offline Node profile requires a real repository build.mjs');
        signal?.throwIfAborted();
        requireCondition(deadlineMs === undefined || deadlineMs > Date.now(), 'EXECUTION_DEADLINE', 'The reserved runtime expired before the container could start');
        const image = await execute('docker', ['image', 'inspect', '--format', '{{.Id}}', config.image], { timeout: 10_000, ...(signal ? { signal } : {}) });
        const imageDigest = image.stdout.trim();
        requireCondition(/^sha256:[a-f0-9]{64}$/.test(imageDigest), 'UNPINNED_IMAGE', 'Docker did not return an immutable cached image identity');
        const source = resolve(snapshot.directory);
        const driver = fileURLToPath(new URL('./build-driver.ts', import.meta.url));
        requireCondition(!source.includes(',') && !driver.includes(','), 'UNSAFE_PATH', 'Docker mount roots cannot contain mount option separators');
        signal?.throwIfAborted();
        requireCondition(deadlineMs === undefined || deadlineMs > Date.now(), 'EXECUTION_DEADLINE', 'The reserved runtime expired before the container could start');
        const args = [
          'run', '--pull', 'never', '--name', name, '--network', 'none', '--read-only',
          '--label', `coform.build.candidate=${snapshot.candidate.id}`, '--log-driver', 'none',
          '--cap-drop', 'ALL', '--cap-add', 'SETUID', '--cap-add', 'SETGID', '--cap-add', 'KILL',
          '--security-opt', 'no-new-privileges', '--pids-limit', '64',
          '--memory', '256m', '--cpus', '1', '--user', '0:0',
          '--tmpfs', '/tmp:rw,nosuid,noexec,size=16777216',
          '--tmpfs', '/output:rw,nosuid,noexec,size=8388608,mode=1777',
          '--mount', `type=bind,src=${source},dst=/source,readonly`,
          '--mount', `type=bind,src=${driver},dst=/coform-build-driver.ts,readonly`,
          '--workdir', '/source', '--env', `COFORM_BUILD_TIMEOUT_MS=${timeout}`, '--entrypoint', 'node',
          ...(deadlineMs === undefined ? [] : ['--env', `COFORM_BUILD_DEADLINE_MS=${deadlineMs}`]),
          config.image, '/coform-build-driver.ts',
        ];
        const result = await execute('docker', args, { timeout: timeout + 10_000, maxBuffer: 32_000_000, ...(signal ? { signal } : {}) });
        await execute('docker', ['rm', '-f', name], { timeout: 10_000 });
        // Output is untrusted even though the protected driver collected it. Validate again on the host.
        const parsed = DriverOutputSchema.parse(JSON.parse(result.stdout));
        const files = parsed.files;
        const entries = manifest(files);
        const log = parsed.log;
        const record = BuildRecordSchema.parse({
          id: randomUUID(), scope: snapshot.candidate.scope, candidateId: snapshot.candidate.id,
          sourceDigest: snapshot.candidate.sourceDigest, profileVersion: 'offline-node-build@1',
          imageDigest, artifactDigest: manifestDigest(entries), files: entries, exitCode: 0, logDigest: digest(log),
        });
        return { record, files, log };
      } finally {
        await execute('docker', ['rm', '-f', name], { timeout: 10_000 }).catch(() => undefined);
        active = false;
      }
    },
  };
}
