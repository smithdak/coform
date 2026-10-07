import type { DeliveryJob, IntegrationConflict } from '@coform/delivery';
import { dateTime } from './components';

export function IntegrationQueueEvidence({ job }: { job: DeliveryJob }) {
  if (!job.integrationQueue) return null;
  return <section aria-label="Integration queue decision"><h4>Integration decision #{job.integrationQueue.sequence}</h4>
    <p>Recorded {dateTime(job.integrationQueue.admittedAt)}. Earlier decisions and running or uncertain repository operations must finish first.</p>
    {job.integrationAuthorization ? <p>This decision expires {dateTime(job.integrationAuthorization.expiresAt)}. Waiting does not extend it. An expired decision requires a new human review.</p> : null}
    {job.status === 'queued' ? <p>You can withdraw this decision before execution. Its unused allowance is released; started or uncertain effects require reconciliation.</p> : null}
  </section>;
}

export function IntegrationConflictDetails({ conflict }: { conflict: IntegrationConflict }) {
  return <section aria-label="Recorded integration conflict"><h4>The development branch advanced</h4>
    <p>Observed {dateTime(conflict.observedAt)}. This candidate did not dispatch an integration effect. The recorded head is an observation, and may have changed since.</p>
    <dl className="delivery-metadata"><div><dt>Reviewed base</dt><dd><code>{conflict.expectedBase}</code></dd></div><div><dt>Observed development head</dt><dd><code>{conflict.currentHead}</code></dd></div><div><dt>Retained candidate</dt><dd><code>{conflict.candidateCommit}</code></dd></div></dl>
    {conflict.conflictingPaths.length ? <><p>Both changes modified these files differently:</p><ul>{conflict.conflictingPaths.map(path => <li key={path}><code>{path}</code></li>)}</ul></> : <p>No differing edits to the same file were observed. A changed base still needs a new reviewed candidate and fresh verification.</p>}
    <details><summary>All observed changed paths</summary><p>Candidate changes</p><ul>{conflict.candidateChangedPaths.map(path => <li key={path}><code>{path}</code></li>)}</ul><p>Development changes</p><ul>{conflict.headChangedPaths.map(path => <li key={path}><code>{path}</code></li>)}</ul><p>Evidence fingerprint <code>{conflict.digest}</code></p></details>
    <p>Review the current base and request rework. Preserve both candidates; the revised implementation needs its own build, protected checks and human integration decision.</p>
  </section>;
}
