import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { readRegular } from './common.js';
import { inspectContainerActivation, observeContainerStart, prepareContainerActivation, prepareContainerRestart, restartContainerActivation, startContainerActivation, stopContainerActivation, verifyContainerActivation } from './activation-container.js';

export async function containerActivationCli(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: { request: { type: 'string' }, directory: { type: 'string' }, reviewer: { type: 'string' }, 'accept-digest': { type: 'string' }, 'timeout-seconds': { type: 'string', default: '120' } } });
  const seconds = Number(values['timeout-seconds']);
  if (positionals.length !== 1 || !Number.isInteger(seconds) || seconds < 1 || seconds > 3600) throw new Error('Use container-activation plan|start|continue-created|observe-start|restart-plan|restart|continue-restart|status|verify|stop with a bounded timeout');
  const controller = new AbortController(), abort = () => controller.abort(); process.once('SIGINT', abort); process.once('SIGTERM', abort);
  const limits = { deadline: Date.now() + seconds * 1000, signal: controller.signal };
  try {
    if (positionals[0] === 'plan') {
      if (!values.request) throw new Error('Container activation plan requires a private --request JSON file');
      const result = await prepareContainerActivation(JSON.parse((await readRegular(values.request, 100_000, limits)).toString()), limits);
      return { planDigest: result.digest, imageId: result.release.imageId, generationId: result.generationId, runtimeDecision: result.runtimeDecision, scope: result.scope };
    }
    if (!values.directory) throw new Error('Container activation requires its exact private --directory');
    switch (positionals[0]) {
      case 'start': return startContainerActivation({ directory: values.directory, acceptedPlanDigest: values['accept-digest'] ?? '' }, { limits });
      case 'continue-created': return startContainerActivation({ directory: values.directory, acceptedPlanDigest: values['accept-digest'] ?? '', continueCreated: true }, { limits });
      case 'observe-start': return observeContainerStart({ directory: values.directory, acceptedDigest: values['accept-digest'] ?? '' }, limits);
      case 'restart-plan': {
        if (!values.reviewer) throw new Error('Restart planning requires an explicit --reviewer');
        const result = await prepareContainerRestart({ directory: values.directory, reviewer: values.reviewer }, { limits });
        return { restartDigest: result.digest, planDigest: result.planDigest, epoch: result.epoch, containerId: result.containerId, service: result.service, decision: result.decision };
      }
      case 'restart': return restartContainerActivation({ directory: values.directory, acceptedRestartDigest: values['accept-digest'] ?? '' }, { limits });
      case 'continue-restart': return restartContainerActivation({ directory: values.directory, acceptedRestartDigest: values['accept-digest'] ?? '', continueUnstarted: true }, { limits });
      case 'status': return inspectContainerActivation(values.directory, limits);
      case 'verify': return verifyContainerActivation(values.directory, limits);
      case 'stop': return stopContainerActivation(values.directory, limits);
      default: throw new Error('Unknown container activation operation');
    }
  } finally { process.removeListener('SIGINT', abort); process.removeListener('SIGTERM', abort); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await containerActivationCli(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(error instanceof z.ZodError || error instanceof SyntaxError ? 'Invalid private container activation configuration or evidence; details withheld' : error instanceof Error ? error.message : 'Container activation refused'); process.exitCode = 1; }
}
