import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, mkdir, open, readFile, realpath, rename } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { HarnessConfigurationSchema } from '../apps/harness/src/config.js';

const { values } = parseArgs({ options: Object.fromEntries([
  'host', 'port', 'api-url', 'project-path', 'project-id', 'project-name', 'organization-id',
  'workspace-id', 'client-id', 'client-space-id', 'engagement-id', 'directory',
].map(key => [key, { type: 'string' as const }])) });
const directory = resolve(values['directory'] ?? 'data/harness');
await mkdir(directory, { recursive: true, mode: 0o700 });
await chmod(directory, 0o700);
const configPath = join(directory, 'config.json');
let config: ReturnType<typeof HarnessConfigurationSchema.parse>;
let existing = false;
try { config = HarnessConfigurationSchema.parse(JSON.parse(await readFile(configPath, 'utf8'))); existing = true; }
catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  const required = (key: string) => { const value = values[key]; if (!value) throw new Error(`Provide --${key}. See docs/native-harness.md.`); return value; };
  const projectPath = await realpath(required('project-path'));
  await access(join(projectPath, '.git'));
  const binaries: Partial<Record<'codex' | 'claude', string>> = {};
  for (const provider of ['codex', 'claude'] as const) {
    for (const entry of (process.env['PATH'] ?? '').split(delimiter).filter(Boolean)) {
      const binary = resolve(entry, provider);
      try { await access(binary, constants.X_OK); binaries[provider] = binary; break; } catch { /* The UI reports a missing native client. */ }
    }
  }
  config = HarnessConfigurationSchema.parse({ directory, host: values['host'] ?? '127.0.0.1', port: Number(values['port'] ?? 3104), binaries,
    authority: { url: values['api-url'] ?? 'http://127.0.0.1:3001', token: randomBytes(32).toString('hex') },
    projects: [{ id: required('project-id'), name: required('project-name'), rootPath: projectPath,
      scope: { organizationId: required('organization-id'), workspaceId: required('workspace-id'), clientId: required('client-id'), clientSpaceId: required('client-space-id'), engagementId: required('engagement-id') } }],
  });
}
async function writePrivate(path: string, body: string) {
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try { await handle.writeFile(body); await handle.sync(); } finally { await handle.close(); }
  await rename(temporary, path);
  const parent = await open(directory, 'r'); try { await parent.sync(); } finally { await parent.close(); }
}
if (!existing) await writePrivate(configPath, JSON.stringify(config, null, 2) + '\n');
const env = (key: string, value: string) => {
  if (/['\r\n]/.test(value)) throw new Error(`Cannot serialize ${key} into the private environment file.`);
  return `${key}='${value}'\n`;
};
const host = config.host.includes(':') ? `[${config.host}]` : config.host;
await writePrivate(join(directory, 'api.env'), env('COFORM_HARNESS_URL', `http://${host}:${config.port}`) + env('COFORM_HARNESS_TOKEN', config.authority.token));
console.log(`${existing ? 'Preserved' : 'Created'} native harness configuration in ${directory}.`);
console.log('Native account profiles begin empty. Connect ChatGPT/Codex and Claude from Settings → Agents & execution. Setup does not sign in or send prompts.');
