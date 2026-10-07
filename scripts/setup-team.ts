import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, readdir, realpath, rename, unlink } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import { z } from 'zod';
import { OidcConfigurationSchema } from '../apps/api/src/auth.js';
import { withLocalDispatcher } from './local-dispatcher-config.js';
import { withInstallationLifecycle } from './installation-setup.js';
import { assertTeamStorageOperator, configureTeamStorage } from './team-storage.js';

const SetupConfigurationSchema = z.strictObject({ webOrigin: z.url().max(2048), oidc: OidcConfigurationSchema.omit({ redirectUri: true }).extend({ issuer: z.url().max(2048) }) });
export function teamSettings(value: unknown) {
  const result = SetupConfigurationSchema.safeParse(value);
  if (!result.success) throw new Error('Team configuration must contain webOrigin and valid oidc issuer, clientId, clientSecret and bootstrapEmail settings.');
  const source = result.data; const web = new URL(source.webOrigin); const issuer = new URL(source.oidc.issuer);
  if (/[\\'$\r\n]/u.test(web.origin) || web.username || web.password || web.pathname !== '/' || web.search || web.hash || (web.protocol !== 'https:' && !(web.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(web.hostname)))) throw new Error('webOrigin must be an HTTPS origin, or an HTTP loopback origin for a local rehearsal.');
  if (issuer.protocol !== 'https:' || issuer.username || issuer.password || issuer.search || issuer.hash) throw new Error('The identity issuer must be an HTTPS discovery issuer without credentials, query, or fragment.');
  return { webOrigin: web.origin, secureCookies: web.protocol === 'https:', oidc: OidcConfigurationSchema.parse({ ...source.oidc, redirectUri: `${web.origin}/api/auth/oidc/callback` }) };
}
async function privateFile(path: string, missing = false): Promise<string | undefined> {
  let handle;
  try { handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) { if (missing && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw new Error('Configuration must be an existing private regular file without symbolic links.'); }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 65_536 || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw new Error('Configuration files must be operator-owned, at most 64 KiB, and private (chmod 600).');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}
async function syncDirectory(path: string) { const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY); try { await handle.sync(); } finally { await handle.close(); } }
function validateEnvironment(configuration: string) {
  const env = parseEnv(configuration);
  let oidc: unknown;
  try { oidc = JSON.parse(env['COFORM_OIDC_CONFIG'] ?? ''); }
  catch { throw new Error('Existing configuration has no valid team identity; use a separate fresh checkout instead of converting sample data.'); }
  const parsed = OidcConfigurationSchema.safeParse(oidc);
  if (!parsed.success) throw new Error('Existing team identity configuration is invalid. It was preserved without changes.');
  const { redirectUri, ...input } = parsed.data;
  const settings = teamSettings({ webOrigin: env['WEB_ORIGIN'], oidc: input });
  if (redirectUri !== settings.oidc.redirectUri || env['COFORM_SECURE_COOKIES'] !== String(settings.secureCookies) || env['COFORM_INSTALLATION_PROFILE'] !== 'private-team' || env['COFORM_SESSION_TOKENS'] || env['PGLITE_DATA_DIR'] || !env['DATABASE_URL']?.startsWith('postgres://') || !env['POSTGRES_PASSWORD'] || !env['COFORM_SERVICE_TOKEN']) throw new Error('Existing environment is not a seed-free private-team configuration. It was preserved without changes.');
  return settings;
}
/** Only creates a new private installation; never migrates or overwrites a developer fixture. */
export async function setupTeam(options: { repositoryRoot: string; configurationFile?: string; controlDirectory?: string; dataDirectory?: string }) {
  const root = resolve(options.repositoryRoot);
  if (options.dataDirectory) assertTeamStorageOperator();
  if (await realpath(root) !== root) throw new Error('Use the canonical checkout path without symbolic links.');
  const control = options.controlDirectory ? resolve(options.controlDirectory) : undefined;
  if (control && (control === root || control === resolve(root, 'data') || control.startsWith(resolve(root, 'data') + sep))) throw new Error('Installation control must be outside captured data roots.');
  const lockPath = resolve(root, '.env.setup.lock');
  const lock = await open(lockPath, 'wx', 0o600);
  const environmentPath = resolve(root, '.env'); const pendingPath = resolve(root, '.env.team.pending');
  try {
    const existing = await privateFile(environmentPath, true);
    const pending = await privateFile(pendingPath, true);
    let requested: ReturnType<typeof teamSettings> | undefined;
    if (options.configurationFile) {
      let input: unknown;
      try { input = JSON.parse((await privateFile(resolve(options.configurationFile)))!); }
      catch (error) { if (error instanceof SyntaxError) throw new Error('Team configuration must be valid JSON.'); throw error; }
      requested = teamSettings(input);
    }
    if (existing !== undefined) {
      const retained = validateEnvironment(existing);
      if (!parseEnv(existing)['COFORM_INSTALLATION_BINDING']) throw new Error('The existing installation has no lifecycle binding. Preserve its environment and follow the documented upgrade workflow.');
      if (requested && JSON.stringify(retained) !== JSON.stringify(requested)) throw new Error('Requested identity differs from the retained installation. No credentials were changed.');
      const lifecycle = await withInstallationLifecycle(existing, { repositoryRoot: root, profile: 'private-team', ...(options.controlDirectory ? { controlDirectory: resolve(options.controlDirectory) } : {}) });
      if (lifecycle.added || withLocalDispatcher(existing).added) throw new Error('The existing installation is incomplete. Preserve its environment and follow the documented upgrade workflow.');
      const storage = await configureTeamStorage({ installationDirectory: root, binding: lifecycle.binding, fresh: false, ...(options.dataDirectory ? { dataDirectory: options.dataDirectory } : {}) });
      if (pending !== undefined) {
        const a = await lstat(environmentPath); const b = await lstat(pendingPath);
        if (existing !== pending || a.dev !== b.dev || a.ino !== b.ino) throw new Error('A different pending environment exists. Preserve both files for operator recovery.');
        await unlink(pendingPath); await syncDirectory(root);
      }
      return { created: false, webOrigin: retained.webOrigin, ...(storage ? { storageOverlay: resolve(root, '.coform-team-storage.yaml') } : {}) };
    }
    // Do not point fresh sign-in at retained development state or an unreviewed restore.
    const data = await readdir(resolve(root, 'data')).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error; });
    if (data.length) throw new Error('Fresh team setup requires an empty data directory and fresh PostgreSQL/Temporal volumes. Existing data was preserved.');
    let configuration = pending;
    if (configuration !== undefined) {
      const retained = validateEnvironment(configuration);
      if (requested && JSON.stringify(retained) !== JSON.stringify(requested)) throw new Error('Requested identity differs from the pending installation. No credentials were changed.');
    } else {
      if (!requested) throw new Error('Fresh setup requires --config pointing to a private team JSON configuration.');
      const password = randomBytes(32).toString('hex');
      const oidcJson = JSON.stringify(requested.oidc).replaceAll("'", '\\u0027').replaceAll('$', '\\u0024');
      configuration = [
        'API_HOST=127.0.0.1', 'API_PORT=3001', `WEB_ORIGIN=${requested.webOrigin}`, `COFORM_SECURE_COOKIES=${requested.secureCookies}`,
        `COFORM_OIDC_CONFIG='${oidcJson}'`, `POSTGRES_PASSWORD=${password}`, `DATABASE_URL=postgres://coform:${password}@127.0.0.1:5432/coform`,
        `COFORM_SERVICE_TOKEN=${randomBytes(32).toString('hex')}`, 'COFORM_INSTALLATION_PROFILE=private-team',
        'TEMPORAL_ADDRESS=127.0.0.1:7233', 'TEMPORAL_NAMESPACE=default',
      ].join('\n') + '\n';
      configuration = withLocalDispatcher(configuration).configuration;
      const handle = await open(pendingPath, 'wx', 0o600);
      try { await handle.writeFile(configuration); await handle.sync(); } finally { await handle.close(); }
      await syncDirectory(root);
    }
    const lifecycle = await withInstallationLifecycle(configuration, { repositoryRoot: root, profile: 'private-team', ...(options.controlDirectory ? { controlDirectory: resolve(options.controlDirectory) } : {}) });
    // Update only the private pending record; a crash keeps the generated credentials.
    if (lifecycle.configuration !== configuration) {
      const readyPath = resolve(root, '.env.team.ready');
      const retained = await privateFile(readyPath, true);
      if (retained !== undefined && retained !== lifecycle.configuration) throw new Error('An incomplete team environment publication remains. Preserve .env.team.pending and .env.team.ready for operator recovery.');
      if (retained === undefined) {
        const handle = await open(readyPath, 'wx', 0o600);
        try { await handle.writeFile(lifecycle.configuration); await handle.sync(); } finally { await handle.close(); }
      }
      await rename(readyPath, pendingPath); await syncDirectory(root);
    }
    const storage = await configureTeamStorage({ installationDirectory: root, binding: lifecycle.binding, fresh: true, ...(options.dataDirectory ? { dataDirectory: options.dataDirectory } : {}) });
    // Atomic, no-clobber publication. A crash before unlink is recovered by exact inode matching.
    await link(pendingPath, environmentPath); await syncDirectory(root); await unlink(pendingPath); await syncDirectory(root);
    return { created: true, webOrigin: validateEnvironment(lifecycle.configuration).webOrigin, ...(storage ? { storageOverlay: resolve(root, '.coform-team-storage.yaml') } : {}) };
  } finally { await lock.close(); await unlink(lockPath); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { config: { type: 'string' }, 'control-directory': { type: 'string' }, 'data-directory': { type: 'string' }, help: { type: 'boolean' } }, strict: true });
    if (values.help) console.log('Usage: pnpm setup:team --config /private/team.json [--control-directory /absolute/operator/control] [--data-directory /private/new-data]\nRepeat without --config to verify and preserve the existing private-team installation.');
    else {
      const result = await setupTeam({ repositoryRoot: process.cwd(), ...(values.config ? { configurationFile: values.config } : {}), ...(values['control-directory'] ? { controlDirectory: values['control-directory'] } : {}), ...(values['data-directory'] ? { dataDirectory: values['data-directory'] } : {}) });
      console.log(result.created ? 'Private team configuration created in .env (mode 600). No sample accounts or access tokens were created.' : 'Existing private team credentials and installation generation preserved.');
      console.log(`Application origin: ${result.webOrigin}. ${result.storageOverlay ? `Include ${result.storageOverlay} after the base/release files in every Compose invocation; do not use private:up without that overlay.` : 'Start fresh PostgreSQL/Temporal volumes and the application with pnpm private:up.'} Configure your HTTPS reverse proxy first. See docs/team-onboarding.md.`);
    }
  } catch (error) { console.error(error instanceof Error ? error.message : 'Team setup failed. Existing data was preserved.'); process.exitCode = 1; }
}
