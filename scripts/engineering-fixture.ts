import { basename, join } from 'node:path';
import type { Scope } from '../packages/contracts/src/index.js';
import { createDeliveryFixture } from './delivery-fixture.js';

/** Creates a separate synthetic repository; it never changes the existing delivery fixture or a client checkout. */
export async function createEngineeringFixture(directory: string, scope: Scope) {
  const source = await createDeliveryFixture(directory, scope);
  const heading = 'Engineering candidate ready for review';
  const interaction = 'Engineering candidate interaction passed.';
  return {
    scope, repositoryPath: source.repositoryPath, baseCommit: source.candidateCommit,
    pathPolicy: { version: 'engineering-fixture-paths@1', allowedPaths: ['src/content.mjs', 'src/client.js', 'src/site.css'], protectedPaths: ['build.mjs'] },
    replacements: [
      { path: 'src/content.mjs', content: `export const heading = '${heading}';\n` },
      { path: 'src/client.js', content: `document.querySelector('#check')?.addEventListener('click', () => { document.querySelector('#result').textContent = '${interaction}'; });\n` },
      { path: 'src/site.css', content: 'body{margin:0;background:#eef4f0;color:#183e35;font:18px/1.6 system-ui,sans-serif}main,footer{max-width:48rem;margin:auto;padding:3rem 1.5rem}h1{line-height:1.15;font-size:clamp(2rem,6vw,3.5rem)}.eyebrow{font-size:.8rem;letter-spacing:.1em;text-transform:uppercase}a,button{display:inline-block;margin:.75rem 1rem .75rem 0;color:#145c4f}button{font:inherit;padding:.5rem 1rem;border:1px solid;border-radius:.4rem;background:white}a:focus-visible,button:focus-visible{outline:3px solid #9b5300;outline-offset:4px}footer{font-size:.85rem}\n' },
    ],
    profile: { ...source.profile, requiredText: [`<h1>${heading}</h1>`] },
    requirementsContent: `<h1>Engineering fixture requirements</h1><p>The landing page must display “${heading}”, link to /details.html, and preserve the bounded offline build.</p><p>The preview button must display “${interaction}”. This synthetic local fixture applies configured JavaScript, content, and stylesheet edits without a model.</p>`,
    expectedHeading: heading, expectedInteraction: interaction,
    effectLockPath: join(directory, '..', 'effect-locks', `${basename(directory)}.lock`),
  };
}
