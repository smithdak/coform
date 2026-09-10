import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { ArtifactVersion, RequirementAcceptance, RequirementRef, RequirementVersion, WorkItem } from '../../packages/contracts/src/index.js';

/** Explicit synthetic fixture decisions. This never infers acceptance from a source. */
export async function acceptedConditionFixture(page: Page, engagementId: string, source: ArtifactVersion, title: string, condition: string): Promise<{ version: RequirementVersion; ref: RequirementRef }> {
  const snapshot = await (await page.request.get(`/api/engagements/${engagementId}`)).json() as { requirementVersions?: RequirementVersion[]; requirementAcceptances?: RequirementAcceptance[] };
  const matches = (snapshot.requirementVersions ?? []).filter((item) => item.title === title && item.source.artifactVersionId === source.id && item.condition === condition);
  expect(matches.length, 'The explicit browser fixture condition must be unambiguous.').toBeLessThanOrEqual(1);
  let version = matches[0];
  if (!version) ({ version } = await command<{ version: RequirementVersion }>(page, `/api/engagements/${engagementId}/requirements`, { sourceArtifactId: source.id, title, condition }));
  let acceptance = snapshot.requirementAcceptances?.find((item) => item.requirementVersionId === version!.id);
  if (!acceptance) ({ acceptance } = await command<{ acceptance: RequirementAcceptance }>(page, `/api/requirements/${version.id}/decisions`, { expectedDigest: version.digest, outcome: 'accepted', reason: 'Explicit human acceptance of this synthetic browser fixture condition definition; this does not accept its eventual deliverable.' }));
  expect(acceptance.outcome).toBe('accepted');
  expect(acceptance.requirementDigest).toBe(version.digest);
  return { version, ref: { requirementId: version.requirementId, versionId: version.id, artifactVersionId: version.artifactVersionId, digest: version.digest, acceptanceId: acceptance.id } };
}

export async function selectFixtureCondition(page: Page, work: WorkItem, ref: RequirementRef): Promise<WorkItem> {
  if (work.businessBinding) {
    expect(work.businessBinding.requirements).toEqual([ref]);
    return work;
  }
  expect(work.status, 'Do not migrate previously executed fixture work or rewrite its historical receipts. Provision a fresh binding.').toBe('proposed');
  return (await command<{ workItem: WorkItem }>(page, `/api/work-items/${work.id}/requirements`, { expectedRevision: work.revision, requirements: [ref] })).workItem;
}

async function command<T>(page: Page, path: string, body: unknown): Promise<T> {
  const origin = new URL(page.url()).origin;
  const response = await page.request.post(`${origin}${path}`, { headers: { Origin: origin, 'Idempotency-Key': randomUUID() }, data: body });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}
