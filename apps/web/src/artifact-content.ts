// The package barrel also exports Node-only build drivers. Import its pure
// contract directly so reading a deliverable never loads those drivers.
import { BuildRecordSchema } from '../../../packages/delivery/src/contracts';
import { ArtifactVersionSchema, EngineeringCommitSchema, EngineeringEditsSchema, EngineeringModeSchema, DigestSchema, RequirementBodySchema, requirementMediaType, type ArtifactVersion, type Scope } from '@coform/contracts';
import { designPrototypeMediaType, parseDesignPrototype } from '@coform/contracts';
import { disciplineMediaType, parseDisciplineDeliverable } from '@coform/contracts';

export const buildManifestMediaType = 'application/vnd.coform.build-manifest+json';
export const engineeringPatchMediaType = 'application/vnd.coform.engineering-patch+json';

/** Interpret only recorded Coform formats. Arbitrary JSON is never a status claim. */
export function artifactContent(artifact: Pick<ArtifactVersion, 'body' | 'mediaType'>) {
  const mediaType = artifact.mediaType.split(';')[0]!.trim().toLowerCase();
  if (mediaType === 'text/markdown') return { kind: 'markdown' as const, text: artifact.body };
  if (mediaType === 'text/html') return { kind: 'html' as const, text: artifact.body };
  if (mediaType === 'text/plain') return { kind: 'text' as const, text: artifact.body };
  if (mediaType === disciplineMediaType) {
    try { return { kind: 'discipline' as const, report: parseDisciplineDeliverable(artifact.body) }; }
    catch { return { kind: 'source' as const, reason: 'structured' as const }; }
  }
  if (mediaType === designPrototypeMediaType) {
    try { return { kind: 'design-prototype' as const, prototype: parseDesignPrototype(artifact.body) }; }
    catch { return { kind: 'source' as const, reason: 'structured' as const }; }
  }
  if (mediaType.endsWith('+json') || mediaType === 'application/json') {
    try {
      const value: unknown = JSON.parse(artifact.body);
      if (mediaType === buildManifestMediaType) {
        const parsed = BuildRecordSchema.shape.files.safeParse(value);
        if (parsed.success && new Set(parsed.data.map(file => file.path)).size === parsed.data.length) return { kind: 'build-manifest' as const, files: parsed.data };
      }
      if (mediaType === requirementMediaType) {
        const parsed = RequirementBodySchema.safeParse(value);
        if (parsed.success) return { kind: 'requirement' as const, requirement: parsed.data };
      }
      // This versioned shape is emitted by runtime-engineering/workspace.patchBody.
      if (mediaType === engineeringPatchMediaType && value && typeof value === 'object' && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        const mode = EngineeringModeSchema.safeParse(record.mode);
        const base = EngineeringCommitSchema.safeParse(record.baseCommit);
        const source = DigestSchema.safeParse(record.sourceDigest);
        const changes = EngineeringEditsSchema.safeParse(record.changes);
        if (record.version === 1 && Object.keys(record).length === 5 && mode.success && base.success && source.success && changes.success) {
          return { kind: 'engineering-patch' as const, mode: mode.data, baseCommit: base.data, sourceDigest: source.data, changes: changes.data };
        }
      }
      return { kind: 'source' as const, reason: 'structured' as const };
    } catch { return { kind: 'source' as const, reason: 'invalid-json' as const }; }
  }
  return { kind: 'source' as const, reason: 'unsupported' as const };
}

export function artifactExtension(mediaType: string): string {
  const type = mediaType.split(';')[0]!.trim().toLowerCase();
  return type === 'text/html' ? '.html' : type === 'text/markdown' ? '.md' : type.endsWith('+json') || type === 'application/json' ? '.json' : '.txt';
}

/** The modal must show the exact authorized version its opening control names. */
export async function verifiedArtifact(value: unknown, artifactId: string, scope: Scope, expected?: ArtifactVersion): Promise<ArtifactVersion> {
  const artifact = ArtifactVersionSchema.parse(value);
  if (artifact.id !== artifactId || Object.keys(scope).some(key => artifact.scope[key as keyof Scope] !== scope[key as keyof Scope]) || (expected && (artifact.digest !== expected.digest || artifact.revision !== expected.revision || artifact.sourceRevision !== expected.sourceRevision || artifact.mediaType !== expected.mediaType || artifact.workItemId !== expected.workItemId || artifact.documentId !== expected.documentId))) {
    throw new Error('This deliverable does not match the selected version. Close it and refresh the task before trying again.');
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(artifact.body));
  const actual = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  if (actual !== artifact.digest) throw new Error('This deliverable could not be verified. Close it and refresh the task before trying again.');
  return artifact;
}
