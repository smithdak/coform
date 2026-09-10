import { z } from 'zod';
import { DigestSchema, IdSchema } from './core.js';

/** References only: this module must not import work, artifacts, or requirements. */
export const DependencyPlanBindingSchema = z.strictObject({
  revisionId: IdSchema, revisionDigest: DigestSchema, decisionId: IdSchema, decisionDigest: DigestSchema,
});
export type DependencyPlanBinding = z.infer<typeof DependencyPlanBindingSchema>;
export function sameDependencyPlanBinding(left: DependencyPlanBinding | undefined, right: DependencyPlanBinding | undefined): boolean {
  return left === undefined ? right === undefined : right !== undefined && left.revisionId === right.revisionId && left.revisionDigest === right.revisionDigest && left.decisionId === right.decisionId && left.decisionDigest === right.decisionDigest;
}
export const PrerequisiteAcceptanceBindingRefSchema = z.strictObject({ id: IdSchema, digest: DigestSchema });
export type PrerequisiteAcceptanceBindingRef = z.infer<typeof PrerequisiteAcceptanceBindingRefSchema>;

export function samePrerequisiteBinding(left: PrerequisiteAcceptanceBindingRef | undefined, right: PrerequisiteAcceptanceBindingRef | undefined): boolean {
  return left === undefined ? right === undefined : right !== undefined && left.id === right.id && left.digest === right.digest;
}
