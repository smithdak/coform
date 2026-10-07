import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { VerificationRecordSchema, type BuildOutput, type Candidate } from './contracts.js';
import { ProtectedBrowserProfileSchema, browserProfileDigest, browserRequirementVersions, type ProtectedBrowserProfile } from './browser-profile.js';
import { assertScope, digest, manifest, manifestDigest, requireCondition } from './shared.js';

const execute = promisify(execFile);
const require = createRequire(import.meta.url);
const OutputSchema = z.strictObject({ format: z.literal('coform-browser-verification@1'), artifactDigest: z.string(), checks: z.array(z.string()).max(10), log: z.string().max(250_000), logDigest: z.string().regex(/^[a-f0-9]{64}$/) });
/** The image, dependencies and scenario are operator installed, never source-controlled by the candidate. */
export function createProtectedBrowserVerifier(rawProfile: ProtectedBrowserProfile, config: { root: string; timeoutMs?: number; executionDeadlineAt?: string }) {
  const profile = ProtectedBrowserProfileSchema.parse(structuredClone(rawProfile));
  const profileDigest = browserProfileDigest(profile);
  const root = resolve(config.root);
  requireCondition(root === config.root, 'UNSAFE_PATH', 'Browser verification requires an absolute private supervisor root');
  const timeout = config.timeoutMs ?? 60_000;
  requireCondition(Number.isSafeInteger(timeout) && timeout > 0 && timeout <= 120_000, 'INVALID_LIMIT', 'Browser verification is bounded to two minutes');
  const deadlineMs = config.executionDeadlineAt === undefined ? undefined : Date.parse(config.executionDeadlineAt);
  requireCondition(deadlineMs === undefined || Number.isSafeInteger(deadlineMs), 'INVALID_LIMIT', 'The verification deadline must be a valid absolute timestamp');
  let active = false;
  return {
    profileDigest,
    async verify(candidate: Candidate, output: BuildOutput, signal?: AbortSignal) {
      signal?.throwIfAborted(); assertScope(candidate.scope, output.record.scope);
      requireCondition(!active, 'CAPACITY_EXHAUSTED', 'This independent browser supervisor already has an active check');
      requireCondition(deadlineMs === undefined || deadlineMs > Date.now(), 'EXECUTION_DEADLINE', 'The fixed execution allowance expired before browser verification');
      requireCondition(output.record.candidateId === candidate.id && output.record.sourceDigest === candidate.sourceDigest, 'STALE_BUILD', 'The build belongs to another source candidate');
      requireCondition(output.record.artifactDigest === manifestDigest(manifest(output.files)), 'INTEGRITY_FAILURE', 'The built bytes differ from the artifact selected for browser checks');
      active = true;
      const name = `coform-browser-${randomUUID()}`;
      let directory: string | undefined;
      try {
        await mkdir(root, { recursive: true, mode: 0o700 }); directory = await mkdtemp(join(root, 'browser-'));
        const input = join(directory, 'input.json');
        await writeFile(input, JSON.stringify({ profile, artifactDigest: output.record.artifactDigest, files: output.files }), { mode: 0o644, flag: 'wx' });
        const driver = fileURLToPath(new URL('./browser-driver.ts', import.meta.url));
        const seccomp = fileURLToPath(new URL('./browser-seccomp.json', import.meta.url));
        const playwright = dirname(require.resolve('playwright-core/package.json'));
        const axe = dirname(require.resolve('axe-core/package.json'));
        for (const path of [input, driver, seccomp, playwright, axe]) requireCondition(!path.includes(','), 'UNSAFE_PATH', 'Verifier mount paths cannot contain Docker mount separators');
        const installedPlaywright = JSON.parse(await readFile(join(playwright, 'package.json'), 'utf8')) as { version: string };
        const installedAxe = JSON.parse(await readFile(join(axe, 'package.json'), 'utf8')) as { version: string };
        requireCondition(installedPlaywright.version === profile.playwrightVersion && installedAxe.version === profile.axeVersion, 'STALE_CONFIGURATION', 'Installed browser verification dependencies do not match the pinned profile');
        const inspected = await execute('docker', ['image', 'inspect', '--format', '{{.Id}} {{.Os}}/{{.Architecture}}', profile.browserImage], { timeout: 10_000, ...(signal ? { signal } : {}) });
        const [imageDigest, platform] = inspected.stdout.trim().split(' ');
        requireCondition(imageDigest && /^sha256:[a-f0-9]{64}$/.test(imageDigest) && platform === 'linux/amd64', 'UNPINNED_IMAGE', 'The cached browser image does not match the supported Linux amd64 profile');
        signal?.throwIfAborted();
        const remaining = deadlineMs === undefined ? timeout : Math.min(timeout, deadlineMs - Date.now());
        requireCondition(remaining > 0, 'EXECUTION_DEADLINE', 'The fixed execution allowance expired before browser verification');
        const result = await execute('docker', [
          'run', '--pull', 'never', '--name', name, '--init', '--network', 'none', '--read-only', '--user', '1000:1000',
          '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--security-opt', `seccomp=${seccomp}`,
          '--pids-limit', '128', '--memory', '768m', '--cpus', '1', '--log-driver', 'none', '--shm-size', '128m',
          '--tmpfs', '/tmp:rw,nosuid,nodev,size=134217728,mode=1777', '--workdir', '/tmp',
          '--env', 'HOME=/tmp', '--env', 'PLAYWRIGHT_BROWSERS_PATH=/ms-playwright', '--env', `COFORM_BROWSER_TIMEOUT_MS=${remaining}`,
          '--mount', `type=bind,src=${input},dst=/coform/input.json,readonly`,
          '--mount', `type=bind,src=${driver},dst=/coform/browser-driver.ts,readonly`,
          '--mount', `type=bind,src=${playwright},dst=/coform/playwright,readonly`,
          '--mount', `type=bind,src=${axe},dst=/coform/axe,readonly`,
          '--entrypoint', 'node', profile.browserImage, '/coform/browser-driver.ts',
        ], { timeout: remaining + 10_000, maxBuffer: 1_000_000, ...(signal ? { signal } : {}) });
        const report = OutputSchema.parse(JSON.parse(result.stdout));
        requireCondition(report.artifactDigest === output.record.artifactDigest && report.logDigest === digest(report.log) && JSON.stringify(report.checks) === JSON.stringify(browserRequirementVersions(profile)), 'INTEGRITY_FAILURE', 'The independent browser result differs from the exact artifact and protected scenario');
        // Termination and cleanup must complete before this result can authorize any later integration.
        await execute('docker', ['rm', '-f', name], { timeout: 10_000 });
        const log = `Browser image: ${imageDigest}\nPlaywright: ${profile.playwrightVersion}\naxe-core: ${profile.axeVersion}\n${report.log}`;
        return VerificationRecordSchema.parse({ id: randomUUID(), scope: candidate.scope, buildId: output.record.id, candidateId: candidate.id,
          artifactDigest: output.record.artifactDigest, sourceDigest: candidate.sourceDigest, profileVersion: profile.version, profileDigest,
          verifier: { id: profile.verifierActorId, kind: 'service' }, checks: report.checks.map(requirementVersion => ({ requirementVersion, result: 'passed' })), logDigest: digest(log), protectedLog: log,
        });
      } finally {
        await execute('docker', ['rm', '-f', name], { timeout: 10_000 }).catch(() => undefined);
        try { if (directory) await rm(directory, { recursive: true, force: true }); } finally { active = false; }
      }
    },
  };
}
