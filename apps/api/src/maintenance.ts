/** Explicit operator mode; a misspelled boolean must never reopen writes. */
export function parseMaintenanceSetting(value: string | undefined): boolean {
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error('COFORM_INSTALLATION_MAINTENANCE must be exactly true or false when configured.');
}
