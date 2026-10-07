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
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void service.stop(); });
const port = await service.start();
installation?.monitor(() => service.stop());
console.log(JSON.stringify({ event: 'realtime.ready', port }));
