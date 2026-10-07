import { disciplineMediaType, parseDisciplineDeliverable, type DisciplineCitation, type WorkItem } from '@coform/contracts';
import { DomainError } from '@coform/domain';

/** Selection is part of the work specification, never inferred from model output. */
export function assertDisciplinePublication(work: Pick<WorkItem, 'documentProfile'>, artifact: { body: string; mediaType: string }, sources?: readonly DisciplineCitation[]) {
  const type = artifact.mediaType.split(';')[0]!.trim().toLowerCase();
  if (!work.documentProfile) {
    if (type === disciplineMediaType) throw new DomainError('IMMUTABLE_VERSION', 'Choose the discipline when creating the task before publishing a classified deliverable.');
    return;
  }
  if (type !== disciplineMediaType) throw new DomainError('IMMUTABLE_VERSION', 'This task requires its selected discipline deliverable format.');
  try { parseDisciplineDeliverable(artifact.body, work.documentProfile, sources); }
  catch (error) { throw new DomainError('IMMUTABLE_VERSION', error instanceof Error ? error.message.slice(0, 2000) : 'The discipline deliverable does not match its selected profile and sources.'); }
}
