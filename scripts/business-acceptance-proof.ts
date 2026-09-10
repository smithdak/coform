import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium } from '@playwright/test';
import {
  ArtifactVersionSchema, ContextBundleSchema, ContextManifestSchema, EngineeringSpecSchema, EvidenceSchema,
  RequirementAcceptanceSchema, RequirementRefSchema, RequirementVersionSchema, WorkItemSchema,
  businessBindingPayload, engineeringSpecPayload, requirementPayload,
  type ArtifactVersion, type BusinessBinding, type EngineeringJob, type Evidence, type RequirementRef, type WorkItem,
} from '../packages/contracts/src/index.js';
import type { DeliveryJob } from '../packages/delivery/src/index.js';

export type SmokeRequest = <T>(path: string, method?: string, body?: unknown, command?: string) => Promise<T>;
const digest = (body: string) => createHash('sha256').update(body).digest('hex');

/** Explicit decisions in an installation-created synthetic engagement; never rewrites an old fixture. */
export async function selectSmokeCondition(request: SmokeRequest, work: WorkItem, source: ArtifactVersion, label: string, expected: { heading: string; interaction: string; navigation: string }) {
  const title = `${label} condition`;
  const condition = `The preview displays “${expected.heading}”; clicking its check button displays “${expected.interaction}”; its details link opens ${expected.navigation} and offers a route back to the campaign.`;
  const selected = work.businessBinding?.requirements[0];
  if (selected) assert.equal(work.businessBinding!.requirements.length, 1);
  const retained = selected ? await request<{ version: unknown; artifact: unknown; acceptances: unknown[] }>(`/api/requirements/${selected.versionId}`) : undefined;
  const proposed = retained ?? await request<{ version: unknown; artifact: unknown }>(`/api/engagements/${work.scope.engagementId}/requirements`, 'POST', {
    sourceArtifactId: source.id, title, condition,
  }, 'propose-business-condition');
  const version = RequirementVersionSchema.parse(proposed.version); const artifact = ArtifactVersionSchema.parse(proposed.artifact);
  assert.equal(version.title, title); assert.equal(version.condition, condition);
  assert.equal(artifact.body, requirementPayload(version)); assert.equal(digest(artifact.body), version.digest);
  assert.deepEqual(version.source, { artifactVersionId: source.id, artifactDigest: source.digest });
  const decided = retained && selected ? { acceptance: retained.acceptances.map((value) => RequirementAcceptanceSchema.parse(value)).find((value) => value.id === selected.acceptanceId), requirementRef: selected } : await request<{ acceptance: unknown; requirementRef: unknown }>(`/api/requirements/${version.id}/decisions`, 'POST', {
    expectedDigest: version.digest, outcome: 'accepted', reason: 'Synthetic local fixture: explicitly accept this exact condition definition. Deliverable acceptance requires separate independent observation.',
  }, 'accept-business-condition');
  const acceptance = RequirementAcceptanceSchema.parse(decided.acceptance); const ref = RequirementRefSchema.parse(decided.requirementRef);
  assert.equal(acceptance.requirementDigest, version.digest); assert.equal(acceptance.outcome, 'accepted');
  assert.equal(ref.versionId, version.id); assert.equal(ref.requirementId, version.requirementId); assert.equal(ref.artifactVersionId, artifact.id); assert.equal(ref.digest, version.digest); assert.equal(acceptance.requirementVersionId, version.id);
  let current = work;
  if (current.businessBinding) assert.deepEqual(current.businessBinding.requirements, [ref], 'An existing fixture condition selection cannot be silently replaced');
  else current = WorkItemSchema.parse((await request<{ workItem: unknown }>(`/api/work-items/${work.id}/requirements`, 'POST', {
    expectedRevision: current.revision, requirements: [ref],
  }, 'select-business-condition')).workItem);
  assert.deepEqual(current.acceptanceRequirementVersions, [version.id]); assert.ok(current.businessBinding);
  return { workItem: current, version, artifact, acceptance, ref, binding: current.businessBinding };
}

export async function verifySmokeConditionContext(request: SmokeRequest, job: EngineeringJob, binding: BusinessBinding, artifacts: ArtifactVersion[]) {
  const response = await request<{ spec: unknown; contextBundle: unknown }>(`/api/engineering/jobs/${job.id}/context`);
  const spec = EngineeringSpecSchema.parse(response.spec); const context = ContextBundleSchema.parse(response.contextBundle);
  assert.equal(spec.id, job.specId); assert.equal(spec.contextBundleId, context.id); assert.equal(spec.contextBundleDigest, context.digest);
  assert.equal(digest(engineeringSpecPayload(spec)), spec.digest);
  const { digest: _digest, ...manifest } = context;
  assert.equal(digest(JSON.stringify(ContextManifestSchema.parse(manifest))), context.digest);
  assert.equal(businessBindingPayload(spec.work.businessBinding!), businessBindingPayload(binding));
  assert.equal(businessBindingPayload(job.businessBinding!), businessBindingPayload(binding));
  for (const artifact of artifacts) {
    const source = context.sources.find((entry) => entry.kind === 'artifact' && entry.id === artifact.id);
    assert.ok(source); assert.equal(source.body, artifact.body); assert.equal(source.digest, digest(artifact.body));
    assert.ok(!context.omissions.some((entry) => entry.kind === 'artifact' && entry.id === artifact.id));
  }
  return { specId: spec.id, specDigest: spec.digest, contextBundleId: context.id, contextBundleDigest: context.digest, mandatoryArtifactIds: artifacts.map((artifact) => artifact.id) };
}

export async function reviewSmokeCondition(input: {
  request: SmokeRequest; work: WorkItem; release: DeliveryJob; ref: RequirementRef; previewUrl: string;
  expected: { heading: string; interaction: string; navigation: string }; screenshotPath: string;
}) {
  const { request, work, release, ref, expected } = input;
  assert.ok(release.artifactVersionId && release.receipt);
  const browser = await chromium.launch({ ...(process.env['COFORM_CHROMIUM_PATH'] ? { executablePath: process.env['COFORM_CHROMIUM_PATH'] } : {}), headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const page = await context.newPage();
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(input.previewUrl, { waitUntil: 'networkidle' });
    assert.equal(await page.locator('h1').textContent(), expected.heading);
    await page.locator('#check').click(); await page.locator('#result').filter({ hasText: expected.interaction }).waitFor();
    assert.equal(await page.locator('#result').textContent(), expected.interaction);
    await page.screenshot({ path: input.screenshotPath, fullPage: true });
    await page.locator(`a[href="${expected.navigation}"]`).click(); await page.waitForURL(`**${expected.navigation}`);
    assert.ok((await page.locator('body').textContent())?.includes('Back to campaign'));
    assert.ok(!(await context.cookies()).some((cookie) => cookie.name === 'coform_session'));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
  const summary = `Synthetic local browser review: heading “${expected.heading}” displayed, clicking the button produced “${expected.interaction}”, and ${expected.navigation} opened with a route back. This attributed fixture review is separate from protected service checks.`;
  const snapshot = await request<{ workItems: WorkItem[]; evidence: Evidence[]; decisions: Array<{ id: string; workItemId: string; evidenceIds: string[]; outcome: string }> }>(`/api/engagements/${work.scope.engagementId}`);
  const current = snapshot.workItems.find((entry) => entry.id === work.id); assert.ok(current);
  const decisions = snapshot.decisions.filter((entry) => entry.workItemId === work.id && entry.outcome === 'accepted');
  assert.ok(decisions.length <= 1, 'The retained customer acceptance must be unambiguous');
  let decision = decisions[0];
  if (current.customerAcceptance === 'accepted') assert.ok(decision, 'Restore the original decision before checking completed work');
  if (decision) assert.equal(decision.evidenceIds.length, 1);
  const observation = decision ? { evidence: snapshot.evidence.find((entry) => entry.id === decision!.evidenceIds[0]) } : await request<{ evidence: unknown }>(`/api/work-items/${work.id}/evidence`, 'POST', {
    artifactVersionId: release.artifactVersionId, requirementVersion: ref.versionId,
    environment: `${new URL(input.previewUrl).origin} / operation ${release.receipt.operationId}`,
    evaluatorVersion: 'human-review@1', result: 'passed', summary,
  }, 'independent-business-evidence');
  const evidence = EvidenceSchema.parse(observation.evidence);
  assert.equal(evidence.purpose, 'business-acceptance'); assert.equal(evidence.requirementDigest, ref.digest); assert.equal(evidence.acceptanceId, ref.acceptanceId);
  assert.equal(evidence.workItemId, work.id); assert.equal(evidence.artifactVersionId, release.artifactVersionId); assert.equal(evidence.requirementVersion, ref.versionId); assert.equal(evidence.result, 'passed');
  assert.equal(evidence.createdBy.kind, 'human'); assert.notEqual(evidence.createdBy.id, work.assignee.id);
  if (decision) {
    assert.deepEqual(decision.evidenceIds, [evidence.id]); assert.equal(current.customerAcceptance, 'accepted');
  } else {
    const result = await request<{ workItem: unknown; decision: { id: string; workItemId: string; evidenceIds: string[]; outcome: string } }>(`/api/work-items/${work.id}/decisions`, 'POST', {
      expectedRevision: current.revision, artifactVersionId: release.artifactVersionId, evidenceIds: [evidence.id], outcome: 'accepted',
      reason: 'Explicit synthetic customer decision after independent browser observation of the accepted business condition. Protected checks and staging alone did not establish acceptance.',
    }, 'customer-business-decision');
    assert.equal(WorkItemSchema.parse(result.workItem).customerAcceptance, 'accepted'); decision = result.decision;
  }
  return { businessEvidence: evidence as Evidence, customerDecisionId: decision.id, browser: { heading: expected.heading, interaction: expected.interaction, navigation: expected.navigation, pageErrors: errors, screenshotPath: input.screenshotPath } };
}
