import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { rehearseDocumentProviderInstallation } from './document-provider-installation.js';

const packageDirectory = process.env['COFORM_DOCUMENT_PROVIDER_INSTALLATION_PACKAGE'];
const enabled = process.env['COFORM_TEST_DOCUMENT_PROVIDER_INSTALLATION'] === '1';
if (enabled && !packageDirectory) throw new Error('The explicitly enabled Docker/PostgreSQL installation rehearsal requires its verified release package.');
test('actual original Compose team installs reviewed scoped document provider configuration without executing work', { skip: !enabled, timeout: 300_000 }, async t => {
  const result = await rehearseDocumentProviderInstallation({ packageDirectory: packageDirectory!, signal: t.signal, onProgress: phase => t.diagnostic(`Document provider installation: ${phase}`) });
  await mkdir(resolve('artifacts'), { recursive: true });
  await writeFile(resolve(process.env['COFORM_DOCUMENT_PROVIDER_INSTALLATION_REPORT'] ?? 'artifacts/document-provider-installation-verification.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  t.diagnostic(JSON.stringify({ passed: true, durationMs: result.durationMs, cleanup: result.cleanup }));
});
