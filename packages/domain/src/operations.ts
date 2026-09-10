import type { Operation } from '@coform/contracts';
import { invariant } from './errors.js';

/** An uncertain external effect requires reconciliation, never a blind dispatch retry. */
export function transitionOperation(
  operation: Operation,
  next: Operation['status'],
  now: string,
  receiptRef?: string,
): Operation {
  const allowed: Record<Operation['status'], readonly Operation['status'][]> = {
    prepared: ['dispatched'],
    dispatched: ['confirmed', 'uncertain'],
    uncertain: ['confirmed'],
    confirmed: [],
  };
  invariant(allowed[operation.status].includes(next), 'INVALID_TRANSITION', `An operation cannot move from ${operation.status} to ${next}`);
  invariant(next !== 'confirmed' || (receiptRef !== undefined && receiptRef.length > 0), 'ACCEPTANCE_REQUIRED', 'A confirmed effect requires a receipt or reconciliation reference');
  return { ...operation, status: next, updatedAt: now, ...(receiptRef === undefined ? {} : { receiptRef }) };
}
