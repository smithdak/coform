import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, unlink, open } from 'node:fs/promises';
import { withLocalDispatcher } from './local-dispatcher-config.js';

const lock = await open('.env.setup.lock', 'wx', 0o600);
try {
try {
  const original = await readFile('.env', 'utf8');
  const updated = withLocalDispatcher(original);
  if (updated.added) {
    const temporary = `.env.setup-${process.pid}`;
    try {
      await writeFile(temporary, updated.configuration, { mode: 0o600, flag: 'wx' });
      await rename(temporary, '.env');
    } finally { await unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; }); }
  }
  console.log(updated.added ? 'Local dispatcher identity added. Existing credentials and settings preserved.' : 'Existing local configuration and dispatcher identity preserved.');
  console.log('Local access instructions are in data/local-access.json.');
} catch (error) {
  if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  const tokens = { alex: randomBytes(32).toString('hex'), jordan: randomBytes(32).toString('hex'), morgan: randomBytes(32).toString('hex') };
  const sessionTokens = { [tokens.alex]: 'human-alex', [tokens.jordan]: 'human-jordan', [tokens.morgan]: 'human-morgan' };
  const databasePassword = randomBytes(24).toString('hex');
  const configuration = [
    'API_HOST=127.0.0.1', 'API_PORT=3001', 'WEB_ORIGIN=http://localhost:5173,http://127.0.0.1:5173,http://localhost:3001,http://127.0.0.1:3001',
    'PGLITE_DATA_DIR=../../data/postgres', `COFORM_SESSION_TOKENS='${JSON.stringify(sessionTokens)}'`,
    `COFORM_SERVICE_TOKEN=${randomBytes(32).toString('hex')}`, `POSTGRES_PASSWORD=${databasePassword}`,
    'TEMPORAL_ADDRESS=127.0.0.1:7233', 'TEMPORAL_NAMESPACE=default',
  ].join('\n');
  await writeFile('.env', withLocalDispatcher(`${configuration}\n`).configuration, { mode: 0o600, flag: 'wx' });
  await mkdir('data', { recursive: true, mode: 0o700 });
  await writeFile('data/local-access.json', JSON.stringify({ url: 'http://localhost:5173', instructions: 'Paste one access token into the local sign-in form. Alex and Jordan share Northstar; Morgan can access only Cedar. These are private local development credentials.', tokens }, null, 2), { mode: 0o600, flag: 'wx' });
  console.log('Local setup complete. Access tokens: data/local-access.json. Start the workspace with pnpm dev.');
}
} finally {
  await lock.close();
  await unlink('.env.setup.lock');
}
