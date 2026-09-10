import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { VerificationRecordSchema, requiredStaticChecks, type BuildOutput, type Candidate, type VerificationRecord } from './contracts.js';
import { assertScope, digest, manifest, manifestDigest, requireCondition } from './shared.js';

export interface ProtectedStaticProfile {
  version: 'static-campaign-verifier@1';
  verifierActorId: string;
  requiredText: string[];
  navigationPath: string;
}
export const protectedStaticProfileDigest = (profile: ProtectedStaticProfile): string => digest(JSON.stringify([
  profile.version, profile.verifierActorId, profile.requiredText, profile.navigationPath,
]));
/** The profile is installed outside the candidate repository and cannot be changed by its author. */
export function createProtectedStaticVerifier(profile: ProtectedStaticProfile) {
  const installed = structuredClone(profile);
  const profileDigest = protectedStaticProfileDigest(installed);
  return {
    profileDigest,
    async verify(candidate: Candidate, output: BuildOutput, signal?: AbortSignal): Promise<VerificationRecord> {
      signal?.throwIfAborted();
      assertScope(candidate.scope, output.record.scope);
      requireCondition(output.record.candidateId === candidate.id && output.record.sourceDigest === candidate.sourceDigest, 'STALE_BUILD', 'The build belongs to another source candidate');
      requireCondition(output.record.artifactDigest === manifestDigest(manifest(output.files)), 'INTEGRITY_FAILURE', 'The built bytes do not match their immutable artifact digest');
      const files = new Map(output.files.map((file) => [`/${file.path}`, file.body]));
      const index = files.get('/index.html');
      requireCondition(index && /^<!doctype html>/i.test(index.trim()), 'CHECK_FAILED', 'The candidate must produce a real HTML document');
      requireCondition(installed.requiredText.length > 0 && installed.requiredText.every((text) => index.includes(text)), 'CHECK_FAILED', 'The protected required-content check failed');
      requireCondition(/^\/[A-Za-z0-9._/-]+$/.test(installed.navigationPath) && files.has(installed.navigationPath) && index.includes(`href="${installed.navigationPath}"`), 'CHECK_FAILED', 'The protected local-navigation check failed');
      // HTTP checks run in the trusted verifier, outside the generator's container.
      const server = createServer((request, response) => {
        const path = request.url === '/' ? '/index.html' : request.url;
        const body = files.get(path ?? '');
        response.writeHead(body === undefined ? 404 : 200, { 'Content-Type': path?.endsWith('.css') ? 'text/css' : 'text/html', 'Cache-Control': 'no-store' });
        response.end(body ?? 'Not found');
      });
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      const checks: string[] = [];
      try {
        const address = server.address() as AddressInfo;
        for (const [path, body] of files) {
          signal?.throwIfAborted();
          const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5_000)]) : AbortSignal.timeout(5_000), redirect: 'error' });
          requireCondition(response.status === 200 && digest(await response.text()) === digest(body), 'CHECK_FAILED', `HTTP verification failed for ${path}`);
          checks.push(`GET ${path}: 200; content digest matched`);
        }
      } finally { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
      signal?.throwIfAborted();
      return VerificationRecordSchema.parse({
        id: randomUUID(), scope: candidate.scope, buildId: output.record.id, candidateId: candidate.id,
        artifactDigest: output.record.artifactDigest, sourceDigest: candidate.sourceDigest, profileVersion: installed.version, profileDigest,
        verifier: { id: installed.verifierActorId, kind: 'service' },
        checks: requiredStaticChecks.map((requirementVersion) => ({ requirementVersion, result: 'passed' })), logDigest: digest(checks.join('\n')),
      });
    },
  };
}
