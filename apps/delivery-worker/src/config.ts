import { resolve } from 'node:path';
import { z } from 'zod';
import { ScopeSchema } from '@coform/contracts';
import { protectedStaticProfileDigest, ProtectedBrowserProfileSchema, browserProfileDigest, browserRequirementVersions } from '@coform/delivery';

const absolutePath = z.string().min(1).refine((value) => resolve(value) === value, 'Use an absolute operator-configured path');
const profile = z.union([z.strictObject({ version: z.literal('static-campaign-verifier@1'), verifierActorId: z.string().min(1), requiredText: z.array(z.string().min(1)).min(1), navigationPath: z.string().min(1) }), ProtectedBrowserProfileSchema]);
export const DeliveryWorkerConfigSchema = z.strictObject({
  version: z.literal(1), workerId: z.string().min(1).max(100), dataRoot: absolutePath,
  engineeringJournalRoot: absolutePath.optional(),
  buildImage: z.string().regex(/^(?:sha256:[a-f0-9]{64}|[^\s]+@sha256:[a-f0-9]{64})$/),
  buildTimeoutMs: z.number().int().min(100).max(120_000).default(30_000),
  repositories: z.array(z.strictObject({ id: z.string().min(1), scope: ScopeSchema, rootPath: absolutePath, ref: z.string().min(1), revision: z.number().int().positive().default(1), effectLockPath: absolutePath.optional() })).min(1),
  environments: z.array(z.strictObject({
    id: z.string().min(1), scope: ScopeSchema, rootPath: absolutePath, revision: z.number().int().positive(),
    requirementVersions: z.array(z.string().min(1)).min(1), planRevision: z.number().int().positive(), policyVersion: z.string().min(1),
    verificationProfileDigest: z.string().regex(/^[a-f0-9]{64}$/), profile,
  })).min(1),
  preview: z.strictObject({ host: z.literal('127.0.0.2'), port: z.number().int().min(1024).max(65535) }).default({ host: '127.0.0.2', port: 3004 }),
}).superRefine((config, context) => {
  for (const kind of ['repositories', 'environments'] as const) {
    if (new Set(config[kind].map((entry) => entry.id)).size !== config[kind].length) context.addIssue({ code: 'custom', message: `${kind} identifiers must be unique` });
  }
  for (const environment of config.environments) {
    const expected = environment.profile.version === 'browser-application-verifier@1' ? browserProfileDigest(environment.profile) : protectedStaticProfileDigest(environment.profile);
    if (environment.verificationProfileDigest !== expected) context.addIssue({ code: 'custom', message: `Environment ${environment.id} verifier configuration digest differs` });
    if (environment.profile.version === 'browser-application-verifier@1' && JSON.stringify([...environment.requirementVersions].sort()) !== JSON.stringify(browserRequirementVersions(environment.profile).sort())) context.addIssue({ code: 'custom', message: 'Application verification must retain all independently protected scenarios and browser boundary checks' });
  }
});
export type DeliveryWorkerConfig = z.infer<typeof DeliveryWorkerConfigSchema>;
