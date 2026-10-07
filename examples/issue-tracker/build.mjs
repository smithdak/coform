import { mkdir, copyFile } from 'node:fs/promises';
import { join } from 'node:path';

const output = process.env.COFORM_OUTPUT_DIR;
if (!output) throw new Error('COFORM_OUTPUT_DIR must name the isolated build output');
await mkdir(output, { recursive: true });
for (const file of ['index.html', 'client.js', 'site.css']) await copyFile(join('src', file), join(output, file));
console.log('Built the issue tracker from its exact committed source without fetching dependencies.');
