import type { DomainErrorCode } from '@coform/contracts';

export class DomainError extends Error {
  readonly code: DomainErrorCode;

  constructor(code: DomainErrorCode, message: string) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
  }
}

export function invariant(
  condition: unknown,
  code: DomainErrorCode,
  message: string,
): asserts condition {
  if (!condition) throw new DomainError(code, message);
}

export function assertRevision(actual: number, expected: number): void {
  invariant(
    Number.isSafeInteger(actual) && Number.isSafeInteger(expected) && actual > 0 && actual === expected,
    'REVISION_CONFLICT',
    `The record changed: expected revision ${expected}, current revision ${actual}`,
  );
}

export function instant(value: string): number {
  const time = Date.parse(value);
  invariant(Number.isFinite(time), 'ACCESS_DENIED', 'An invalid timestamp cannot establish authority');
  return time;
}
