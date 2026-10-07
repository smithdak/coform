import { z } from 'zod';
import { DigestSchema, IdSchema } from './core.js';

export const DelegationBindingSchema = z.strictObject({
  mandateId: IdSchema, mandateDigest: DigestSchema, allocationId: IdSchema, nodeId: IdSchema,
});
export type DelegationBinding = z.infer<typeof DelegationBindingSchema>;
export function sameDelegationBinding(left: DelegationBinding | undefined, right: DelegationBinding | undefined): boolean {
  return JSON.stringify(left ? DelegationBindingSchema.parse(left) : undefined) === JSON.stringify(right ? DelegationBindingSchema.parse(right) : undefined);
}
