import { serve } from '@hono/node-server';
import { installationFromEnvironment } from '@coform/installation';
import { createDatabase, createFileBlobStore } from '@coform/persistence';
import { ExecutionLimitsSchema } from './budgets.js';
import { createApp } from './app.js';
import { createSubscriptionObserver } from './subscription.js';
import { resolve } from 'node:path';
import { DocumentProviderConfigurationSchema, EngineeringConfigurationSchema, DispatcherBindingsSchema, GitHubSourceConfigurationSchema } from '@coform/contracts';
import { DeliveryConfigurationSchema } from '@coform/delivery';
import { OidcConfigurationSchema } from './auth.js';
import { parseMaintenanceSetting } from './maintenance.js';

const maintenance = parseMaintenanceSetting(process.env['COFORM_INSTALLATION_MAINTENANCE']);
const documentProvider = process.env['COFORM_DOCUMENT_PROVIDER_CONFIG'] ? DocumentProviderConfigurationSchema.parse(JSON.parse(process.env['COFORM_DOCUMENT_PROVIDER_CONFIG'])) : undefined;
if (process.env['COFORM_DOCUMENT_OPENAI_API_KEY'] || documentProvider && (process.env['OPENAI_API_KEY'] || process.env['OPENAI_MODEL'])) throw new Error('Scoped document credentials belong only to the runner; scoped and legacy configurations cannot be combined.');
const installation = await installationFromEnvironment(process.env, { allowMaintenance: maintenance });
const artifactStore = createFileBlobStore(resolve(process.env['COFORM_ARTIFACT_DIR'] ?? '../../data/artifacts'));
await artifactStore.initialize();
const database = await createDatabase({
  ...(process.env['DATABASE_URL'] ? { url: process.env['DATABASE_URL'] } : {}),
  directory: resolve(process.env['PGLITE_DATA_DIR'] ?? '../../data/coform'),
});
let tokens: unknown;
try { tokens = JSON.parse(process.env['COFORM_SESSION_TOKENS'] ?? '{}'); }
catch { throw new Error('COFORM_SESSION_TOKENS must be a JSON object mapping private access tokens to human actor IDs.'); }
if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens) || Object.entries(tokens).some(([key, value]) => key.length < 16 || typeof value !== 'string')) throw new Error('COFORM_SESSION_TOKENS contains invalid token mappings.');
const oidc = process.env['COFORM_OIDC_CONFIG'] ? OidcConfigurationSchema.parse(JSON.parse(process.env['COFORM_OIDC_CONFIG'])) : undefined;
if (!Object.keys(tokens).length && !oidc) console.warn('No sign-in configured. Configure COFORM_OIDC_CONFIG for team sign-in or run local development setup.');
const app = await createApp({
  ...(process.env['COFORM_RUNNER_URL'] && process.env['COFORM_SERVICE_TOKEN'] ? { subscriptionObserver: createSubscriptionObserver({ runnerUrl: process.env['COFORM_RUNNER_URL'], token: process.env['COFORM_SERVICE_TOKEN'] }) } : {}),
  maintenance,
  ...(installation ? { installation } : {}),
  database,
  artifactStore,
  sessionTokens: tokens as Record<string, string>,
  ...(oidc ? { oidc, seedSample: false } : {}),
  dispatcherBindings: DispatcherBindingsSchema.parse(JSON.parse(process.env['COFORM_DISPATCHER_BINDINGS'] ?? '[]')),
  ...(process.env['COFORM_HARNESS_URL'] && process.env['COFORM_HARNESS_TOKEN'] ? { harness: { url: process.env['COFORM_HARNESS_URL'], token: process.env['COFORM_HARNESS_TOKEN'] } } : {}),
  ...(process.env['COFORM_EXECUTION_LIMITS'] ? { executionLimits: ExecutionLimitsSchema.parse(JSON.parse(process.env['COFORM_EXECUTION_LIMITS'])) } : {}),
  webOrigin: process.env['WEB_ORIGIN'] ?? 'http://localhost:5173',
  ...(process.env['COFORM_SERVICE_TOKEN'] ? { serviceToken: process.env['COFORM_SERVICE_TOKEN'] } : {}),
  ...(process.env['COFORM_DELIVERY_SERVICE_TOKEN'] ? { deliveryServiceToken: process.env['COFORM_DELIVERY_SERVICE_TOKEN'] } : {}),
  ...(process.env['COFORM_ENGINEERING_SERVICE_TOKEN'] ? { engineeringServiceToken: process.env['COFORM_ENGINEERING_SERVICE_TOKEN'] } : {}),
  ...(process.env['COFORM_ENGINEERING_CONFIG'] ? { engineering: EngineeringConfigurationSchema.parse(JSON.parse(process.env['COFORM_ENGINEERING_CONFIG'])) } : {}),
  ...(process.env['COFORM_DELIVERY_BINDINGS'] ? { delivery: DeliveryConfigurationSchema.parse(JSON.parse(process.env['COFORM_DELIVERY_BINDINGS'])) } : {}),
  ...(process.env['COFORM_GITHUB_SOURCES'] ? { githubSources: GitHubSourceConfigurationSchema.parse(JSON.parse(process.env['COFORM_GITHUB_SOURCES'])), githubCredentials: (reference: string) => process.env[reference] } : {}),
  secureCookies: process.env['COFORM_SECURE_COOKIES'] === 'true',
  workflowConfigured: Boolean(process.env['TEMPORAL_ADDRESS']),
  runnerConfigured: Boolean(process.env['COFORM_RUNNER_URL']),
  providersConfigured: Boolean(process.env['OPENAI_API_KEY'] && process.env['OPENAI_MODEL']),
  ...(documentProvider ? { documentProvider } : {}),
  ...(process.env['WEB_DIST_DIR'] ? { webDistDir: process.env['WEB_DIST_DIR'] } : {}),
});
const server = serve({ fetch: app.fetch, port: Number(process.env['API_PORT'] ?? 3001), hostname: process.env['API_HOST'] ?? '127.0.0.1' });
installation?.monitor(shutdown, { allowMaintenance: maintenance });
console.log(`Coform API listening at http://${process.env['API_HOST'] ?? '127.0.0.1'}:${process.env['API_PORT'] ?? 3001} (${database.kind})`);
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  server.close();
  await database.close();
}
process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });
