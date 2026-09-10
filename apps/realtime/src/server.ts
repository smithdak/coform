import { createRealtimeService } from './application.js';

const serviceToken = process.env['COFORM_SERVICE_TOKEN'];
if (!serviceToken) throw new Error('COFORM_SERVICE_TOKEN is required');
const service = createRealtimeService({
  apiUrl: process.env['COFORM_API_URL'] ?? 'http://127.0.0.1:3001',
  serviceToken,
  webOrigins: process.env['WEB_ORIGIN'] ?? 'http://localhost:5173',
  port: Number(process.env['REALTIME_PORT'] ?? 3002),
  host: process.env['REALTIME_HOST'] ?? '127.0.0.1',
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void service.stop(); });
const port = await service.start();
console.log(JSON.stringify({ event: 'realtime.ready', port }));
