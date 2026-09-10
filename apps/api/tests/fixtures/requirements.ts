import type { ArtifactVersion, RequirementAcceptance, RequirementRef, RequirementVersion, SharedDocument, WorkItem } from '@coform/contracts';

/** Public protocol fixture: no provider, filesystem effect, or synthetic acceptance rows. */
export type RequirementFixtureRequest = (path: string, method: string, body: unknown) => Promise<Response> | Response;
async function response<T>(pending: Promise<Response> | Response, status: number): Promise<T> {
  const result = await pending; const body: unknown = await result.json();
  if (result.status !== status) throw new Error(`Requirement fixture expected ${status}, received ${result.status}: ${JSON.stringify(body)}`);
  return body as T;
}
export async function acceptRequirement(request: RequirementFixtureRequest, engagementId: string, options: { sourceArtifactId?: string; condition?: string; title?: string } = {}) {
  let sourceArtifactId = options.sourceArtifactId;
  if (!sourceArtifactId) {
    const { document } = await response<{ document: SharedDocument }>(request(`/api/engagements/${engagementId}/documents`, 'POST', {
      title: 'Explicit fixture business source', content: '<p>The deliverable must satisfy the independently reviewed business condition.</p>',
    }), 201);
    const accepted = await response<{ artifact: ArtifactVersion }>(request(`/api/documents/${document.id}/accept`, 'POST', { expectedRevision: document.revision }), 200);
    sourceArtifactId = accepted.artifact.id;
  }
  const proposed = await response<{ version: RequirementVersion; artifact: ArtifactVersion }>(request(`/api/engagements/${engagementId}/requirements`, 'POST', {
    sourceArtifactId, title: options.title ?? 'Fixture business outcome', condition: options.condition ?? 'The deliverable satisfies the requested business outcome, as observed in independent human review.',
  }), 201);
  const decision = await response<{ acceptance: RequirementAcceptance; requirementRef: RequirementRef }>(request(`/api/requirements/${proposed.version.id}/decisions`, 'POST', {
    expectedDigest: proposed.version.digest, outcome: 'accepted', reason: 'Fixture human explicitly accepts this exact condition definition, not the future deliverable.',
  }), 201);
  return { ...proposed, ...decision, sourceArtifactId };
}
export async function selectAcceptedRequirement(request: RequirementFixtureRequest, work: WorkItem, options: { sourceArtifactId?: string; condition?: string; title?: string } = {}) {
  const accepted = await acceptRequirement(request, work.scope.engagementId, options);
  const selected = await response<{ workItem: WorkItem }>(request(`/api/work-items/${work.id}/requirements`, 'POST', { expectedRevision: work.revision, requirements: [accepted.requirementRef] }), 200);
  return { ...accepted, ...selected };
}
