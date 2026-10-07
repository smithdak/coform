import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { privateDirectory, readPrivate, writePrivate } from '../../packages/runtime-engineering/src/filesystem.js';
import { parseInventoryEnvironment } from '../recovery/inventory-common.js';
import type { InventoryDependencies } from '../recovery/inventory-profile.js';
import { providerSetupSourceFingerprint, type ProductTransport } from '../provider-setup/plan.js';
import { documentSetupAuthority } from './authority.js';
import { inspectDocumentInstallation } from './installation.js';
import { digest, DocumentProviderSetupPlanSchema, DocumentProviderSetupRequestSchema, type DocumentProviderSetupPlan } from './schema.js';

const inside = (parent: string, child: string) => parent === child || child.startsWith(`${parent}/`);
export function separateDocumentSetupPaths(paths: string[], protectedPaths: string[]) {
  for (const path of paths) {
    if (path !== resolve(path) || protectedPaths.some(parent => inside(parent, path) || inside(path, parent))) throw new Error('Private setup files must be separate from current stores, source checkout and control authority');
  }
  for (let a = 0; a < paths.length; a++) for (let b = a + 1; b < paths.length; b++) if (inside(paths[a]!, paths[b]!) || inside(paths[b]!, paths[a]!)) throw new Error('Setup review, output and credential paths must be distinct');
}
/** The setup command never contacts a model. It binds an existing private file
 * for runner-only installation and retains only its digest in review evidence. */
export async function documentCredentialDigest(path: string) {
  const text = await readPrivate(path, 16_384), values = parseInventoryEnvironment(text);
  if (!/^COFORM_DOCUMENT_OPENAI_API_KEY='[^'\r\n\0]+'\n?$/.test(text) || Object.keys(values).length !== 1 || !values['COFORM_DOCUMENT_OPENAI_API_KEY'] || !/^[\x21-\x7e]{16,4096}$/.test(values['COFORM_DOCUMENT_OPENAI_API_KEY']!)) throw new Error('The private credential file must contain only the explicitly selected, literally single-quoted document provider key');
  return createHash('sha256').update(text).digest('hex');
}
export async function documentSetupSourceFingerprint() {
  const sum = createHash('sha256').update(await providerSetupSourceFingerprint());
  const files = ['scripts/tsconfig.document-provider-setup.json', 'scripts/delivery-setup/fixture.ts', 'apps/api/tests/fixtures/requirements.ts'];
  async function walk(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files.push(path);
      else throw new Error('Document setup verification requires ordinary source files');
    }
  }
  for (const directory of ['scripts/document-provider-setup', 'apps/api/src', 'apps/runner/src', 'apps/harness/src', 'apps/delivery-worker/src', 'packages/persistence/src']) await walk(directory);
  for (const directory of ['apps/api', 'apps/runner', 'apps/harness', 'apps/delivery-worker', 'packages/persistence']) for (const file of ['package.json', 'tsconfig.json']) files.push(join(directory, file));
  for (const path of files.sort()) sum.update(path).update('\0').update(await readFile(path)).update('\0');
  return sum.digest('hex');
}
export async function prepareDocumentProviderSetup(input: { request: unknown; directory: string; cookie: string; transport?: ProductTransport; inventoryDependencies?: InventoryDependencies }) {
  const request = DocumentProviderSetupRequestSchema.parse(input.request);
  const installed = await inspectDocumentInstallation(request, input.inventoryDependencies);
  separateDocumentSetupPaths([input.directory, request.credentialFile], installed.protectedPaths);
  const sourceFingerprint = await documentSetupSourceFingerprint();
  const authority = await documentSetupAuthority(request, input.cookie, input.transport), credentialDigest = await documentCredentialDigest(request.credentialFile);
  const body = { version: 1, operationId: randomUUID(), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), request, authority, installation: installed.proof, credentialDigest, sourceFingerprint };
  const plan = DocumentProviderSetupPlanSchema.parse({ ...body, digest: digest(body) });
  if (sourceFingerprint !== await documentSetupSourceFingerprint()) throw new Error('Source changed while preparing the registration');
  await privateDirectory(dirname(input.directory), false); await mkdir(input.directory, { mode: 0o700 });
  await writePrivate(join(input.directory, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
  return plan;
}
export async function readDocumentProviderPlan(directory: string) {
  await privateDirectory(directory, false);
  const plan = DocumentProviderSetupPlanSchema.parse(JSON.parse(await readPrivate(join(directory, 'plan.json'), 300_000)));
  if (Date.parse(plan.expiresAt) <= Date.now() || plan.sourceFingerprint !== await documentSetupSourceFingerprint()) throw new Error('Document provider plan expired or its source changed; prepare a fresh review');
  return plan;
}
export async function recheckDocumentProviderPlan(plan: DocumentProviderSetupPlan, cookie: string, transport?: ProductTransport, dependencies?: InventoryDependencies) {
  const installed = await inspectDocumentInstallation(plan.request, dependencies);
  if (digest(installed.proof) !== digest(plan.installation)) throw new Error('Current installation authority changed after preparation');
  if (digest(await documentSetupAuthority(plan.request, cookie, transport)) !== digest(plan.authority)) throw new Error('Current memberships, provider configuration or engagement allowance changed after preparation');
  if (await documentCredentialDigest(plan.request.credentialFile) !== plan.credentialDigest) throw new Error('Selected provider credential file changed after review');
  return installed;
}
