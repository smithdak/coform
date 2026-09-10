import { createHash, randomBytes } from 'node:crypto';
import * as Y from 'yjs';
import { getEntity, type Database } from '@coform/persistence';
import { CreateDocumentProposalSchema, type Actor, type CreateDocumentProposal } from '@coform/contracts';
import { decodeCanonical } from '@coform/document-sync/canonical';
import type { CanonicalDocumentState } from '../../src/document-state.js';

/** Isolated protocol-test identity only: no trusted proposal rows or provider calls. */
export async function syntheticAgentSession(database: Database, actorId = 'agent-analyst'): Promise<string> {
  const actor = await getEntity<Actor>(database, 'actor', actorId);
  if (!actor || actor.kind !== 'agent') throw new Error('The isolated fixture requires an existing scoped agent');
  const token = randomBytes(32).toString('base64url');
  await database.query('INSERT INTO sessions(token_hash,actor_id,expires_at) VALUES($1,$2,$3)', [createHash('sha256').update(token).digest('hex'), actorId, new Date(Date.now() + 300_000).toISOString()]);
  return `coform_session=${token}`;
}

export function proposalInput(state: CanonicalDocumentState, from: number, to: number, replacement: string, reason = 'Synthetic attributed proposal for the isolated API protocol test.'): CreateDocumentProposal {
  const document = decodeCanonical(state.updateBase64);
  try {
    const text = (document.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText;
    const plain = text.toDelta().map((part: { insert: string }) => part.insert).join('');
    return CreateDocumentProposalSchema.parse({ baseRevision: state.revision, baseStateDigest: state.stateDigest, anchor: { profile: 'yjs-span-v1', start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, from, 0)), end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, to, -1)), expectedText: plain.slice(from, to) }, replacement, reason });
  } finally { document.destroy(); }
}
