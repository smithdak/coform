import { createRealtimeService } from './application.js';
import { installationFromEnvironment } from '@coform/installation';

const installation = await installationFromEnvironment(process.env);
const serviceToken = process.env['COFORM_SERVICE_TOKEN'];
if (!serviceToken) throw new Error('COFORM_SERVICE_TOKEN is required');
const service = createRealtimeService({
  ...(installation ? { assertInstallationActive: installation.assertActive } : {}),
  apiUrl: process.env['COFORM_API_URL'] ?? 'http://127.0.0.1:3001',
  serviceToken,
  webOrigins: process.env['WEB_ORIGIN'] ?? 'http://localhost:5173',
  port: Number(process.env['REALTIME_PORT'] ?? 3002),
  host: process.env['REALTIME_HOST'] ?? '127.0.0.1',
});
let stopping: Promise<void> | undefined;
function stop(): Promise<void> {
  stopping ??= service.stop().catch((error: unknown) => {
    // Keep an unsuccessful drain visible without printing session data. The
    // lifecycle monitor retains its independent hard-stop deadline on fencing.
    console.error(JSON.stringify({ event: 'realtime.shutdown.failed', message: 'Document shutdown could not be confirmed; restart must reload durable API state.' }));
    process.exitCode = 1;
    throw error;
  });
  return stopping;
}
// stop() has already exhausted its bounded drain and closed TCP transports
// before rejecting. Do not let a stalled library hook keep this process alive.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void stop().catch(() => process.exit(1)); });
const port = await service.start();
installation?.monitor(stop);
console.log(JSON.stringify({ event: 'realtime.ready', port }));
