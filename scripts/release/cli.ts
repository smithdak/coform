import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageRelease, verifyReleasePackage } from './package.js';
import { buildRelease, verifyBuiltRelease } from './image.js';

export async function releaseCli(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: { repository: { type: 'string' }, revision: { type: 'string' }, directory: { type: 'string' }, 'timeout-seconds': { type: 'string', default: '1200' } } });
  const seconds = Number(values['timeout-seconds']);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600 || !values.directory || positionals.length !== 1) throw new Error('Usage: release stage|inspect|build|verify --directory /private/new-release [--repository /checkout --revision exact-commit] [--timeout-seconds 1..3600]');
  const controller = new AbortController(); const cancel = () => controller.abort(); process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
  const limits = { deadline: Date.now() + seconds * 1000, signal: controller.signal };
  try {
    switch (positionals[0]) {
      case 'stage': {
        if (!values.repository || !values.revision) throw new Error('Stage requires --repository and an exact --revision');
        const result = await stageRelease({ repository: values.repository, revision: values.revision, destination: values.directory, limits });
        return { revision: result.revision, sourceDigest: result.digest, sourceFiles: result.sourceFiles.length, directory: values.directory };
      }
      case 'inspect': { const result = await verifyReleasePackage(values.directory, limits); return { revision: result.revision, sourceDigest: result.digest, sourceFiles: result.sourceFiles.length }; }
      case 'build': { const result = await buildRelease(values.directory, limits); return { imageId: result.imageId, sourceDigest: result.sourceDigest, receiptDigest: result.digest }; }
      case 'verify': { const result = await verifyBuiltRelease(values.directory, limits); return { imageId: result.imageId, sourceDigest: result.sourceDigest, receiptDigest: result.digest }; }
      default: throw new Error('Unknown release operation');
    }
  } finally { process.removeListener('SIGINT', cancel); process.removeListener('SIGTERM', cancel); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await releaseCli(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(error instanceof Error ? error.message : 'Release operation failed'); process.exitCode = 1; }
}
