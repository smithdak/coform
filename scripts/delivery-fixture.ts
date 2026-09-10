import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Scope } from '../packages/contracts/src/index.js';

const execute = promisify(execFile);

/** Creates new, explicitly synthetic client source for local acceptance checks. Never rewrites a repository. */
export async function createDeliveryFixture(directory: string, scope: Scope) {
  const repositoryPath = resolve(directory);
  await mkdir(repositoryPath, { mode: 0o755 });
  const git = async (...args: string[]): Promise<string> => (await execute('git', ['-C', repositoryPath, ...args], {
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
  })).stdout.trim();
  await git('init', '--quiet', '--initial-branch=main');
  await git('config', 'user.name', 'Coform local acceptance fixture');
  await git('config', 'user.email', 'fixture@localhost');
  await mkdir(join(repositoryPath, 'src'), { mode: 0o755 });
  await writeFile(join(repositoryPath, 'build.mjs'), `import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { heading } from './src/content.mjs';
const output = process.env.COFORM_OUTPUT_DIR;
if (!output) throw new Error('The isolated build output directory is required');
await mkdir(output, { recursive: true });
for (const name of ['index.html', 'details.html', 'site.css', 'client.js']) {
  const source = await readFile(new URL('./src/' + name, import.meta.url), 'utf8');
  await writeFile(join(output, name), source.replaceAll('{{heading}}', heading));
}
console.log('Built the committed synthetic campaign website');
`);
  await writeFile(join(repositoryPath, 'src/content.mjs'), "export const heading = 'Campaign draft';\n");
  await writeFile(join(repositoryPath, 'src/index.html'), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Coform campaign fixture</title><link rel="stylesheet" href="/site.css"><script src="/client.js" defer></script></head>
<body><main><p class="eyebrow">Northstar · Local acceptance fixture</p><h1>{{heading}}</h1><p>A versioned campaign, built from committed source and reviewed through Coform.</p><a href="/details.html">Read launch details</a><button type="button" id="check">Check the preview</button><p id="result" role="status"></p></main><footer>Synthetic evaluation content. No client campaign has been published.</footer></body></html>
`);
  await writeFile(join(repositoryPath, 'src/details.html'), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Launch details</title><link rel="stylesheet" href="/site.css"></head><body><main><h1>Launch details</h1><p>This private staging page is part of the same immutable release.</p><a href="/index.html">Back to campaign</a></main></body></html>
`);
  await writeFile(join(repositoryPath, 'src/site.css'), 'body{margin:0;background:#f6f5f1;color:#243633;font:18px/1.6 system-ui,sans-serif}main,footer{max-width:48rem;margin:auto;padding:3rem 1.5rem}h1{line-height:1.15;font-size:clamp(2rem,6vw,3.5rem)}.eyebrow{font-size:.8rem;letter-spacing:.1em;text-transform:uppercase}a,button{display:inline-block;margin:.75rem 1rem .75rem 0;color:#145c4f}button{font:inherit;padding:.5rem 1rem;border:1px solid;border-radius:.4rem;background:white}a:focus-visible,button:focus-visible{outline:3px solid #9b5300;outline-offset:4px}footer{font-size:.85rem}\n');
  await writeFile(join(repositoryPath, 'src/client.js'), "document.querySelector('#check')?.addEventListener('click', () => { document.querySelector('#result').textContent = 'Preview interaction passed.'; });\n");
  await git('add', '.');
  await git('commit', '--quiet', '-m', 'Create the local campaign source fixture');
  const baseCommit = await git('rev-parse', 'HEAD');
  await writeFile(join(repositoryPath, 'src/content.mjs'), "export const heading = 'Campaign ready for review';\n");
  await git('add', 'src/content.mjs');
  await git('commit', '--quiet', '-m', 'Prepare the campaign heading for independent review');
  const candidateCommit = await git('rev-parse', 'HEAD');
  return {
    scope: structuredClone(scope), repositoryPath, baseCommit, candidateCommit,
    profile: {
      version: 'static-campaign-verifier@1' as const, verifierActorId: 'service-delivery-verifier',
      requiredText: ['<h1>Campaign ready for review</h1>'], navigationPath: '/details.html',
    },
    requirementsContent: '<h1>Campaign release requirements</h1><p>The landing page must display “Campaign ready for review”, link to /details.html, and serve every built file with its recorded content digest.</p><p>This is a synthetic local acceptance fixture.</p>',
  };
}
