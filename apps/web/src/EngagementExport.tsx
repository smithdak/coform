import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { EngagementExportPayloadSchema, EngagementExportSchema, EXPORT_BYTE_LIMIT, type EngagementExport as ReadableExport } from '@coform/contracts';
import { api, errorMessage } from './api';

export async function readEngagementExport(raw: unknown, engagementId: string): Promise<ReadableExport> {
  const parsed = EngagementExportSchema.safeParse(raw);
  if (!parsed.success) throw new Error('The export is incomplete or uses an unsupported format. Retry the download.');
  const value = parsed.data;
  if (value.scope.engagementId !== engagementId || value.engagement.id !== engagementId) throw new Error('The export belongs to another engagement. Retry from the intended engagement.');
  const { digest, ...payload } = value;
  const bytes = new TextEncoder().encode(JSON.stringify(EngagementExportPayloadSchema.parse(payload)));
  if (bytes.length > EXPORT_BYTE_LIMIT || new TextEncoder().encode(JSON.stringify(value, null, 2) + '\n').length > EXPORT_BYTE_LIMIT) throw new Error('The export exceeds the readable download limit. Ask an operator about a private backup.');
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
  if (hash !== digest.replace(/^sha256:/, '')) throw new Error('The export failed its integrity check. Retry the download.');
  return value;
}

export function EngagementExport({ engagementId }: { engagementId: string }) {
  const [pending, setPending] = useState(false), [error, setError] = useState<string>(), [status, setStatus] = useState<string>();
  const operation = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => operation.current?.abort(), [engagementId]);
  async function download() {
    operation.current?.abort(); const controller = new AbortController(); operation.current = controller;
    setPending(true); setError(undefined); setStatus(undefined);
    try {
      const result = await readEngagementExport(await api<unknown>(`/api/engagements/${encodeURIComponent(engagementId)}/export`, { signal: controller.signal }), engagementId);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2) + '\n'], { type: 'application/json' }));
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'coform-engagement.json'; document.body.append(anchor);
      try { anchor.click(); } finally { anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
      setStatus(`Download prepared with ${result.records.length} readable shared records.`);
    } catch (cause) { if (!controller.signal.aborted) setError(errorMessage(cause)); }
    finally { if (!controller.signal.aborted) setPending(false); }
  }
  return <section aria-labelledby="engagement-export-title" className="settings-field">
    <h4 id="engagement-export-title">Download shared engagement records</h4>
    <p>A readable JSON copy of shared messages, documents, task results and review history you can currently access.</p>
    <p>Downloaded copies keep their contents after access changes. Follow your team’s sharing and retention decisions when storing or sending the file.</p>
    <button type="button" className="button secondary" disabled={pending} onClick={() => { void download(); }}><Download size={16} aria-hidden="true" />{pending ? 'Preparing download…' : 'Download engagement JSON'}</button>
    {error ? <p role="alert">{error}</p> : null}
    <p role="status">{pending ? 'Checking readable records and saved content…' : status}</p>
    <p className="settings-tip">The file supports reading and portability. An operator’s private backup is required for a complete installation restore.</p>
  </section>;
}
