import { createLocalEnvironmentLock } from '@coform/delivery';
import { engineeringDigest } from '@coform/domain';
import { join } from 'node:path';
import { engineeringFixture, engineeringRequest } from '../../domain/src/engineering-fixture.js';
import { createEngineeringWorkspaceStore } from '../src/index.js';

const parent = process.argv[2]!; const stopAt = process.argv[3]!;
const fixture = await engineeringFixture(); let armed = false;
const store = await createEngineeringWorkspaceStore({ root: join(parent, 'workspaces'),
  withWorkspaceLock: createLocalEnvironmentLock(join(parent, 'locks')),
  loadAuthority: async () => ({ ...fixture, toolEffectsAllowed: true }), loadBase: async () => ({ baseCommit: fixture.attempt.baseCommit, files: fixture.files }), now: () => fixture.now,
  observeDurableBoundary: async (boundary) => {
    if (armed && boundary === stopAt) { process.stdout.write('kill-boundary\n'); await new Promise(() => undefined); }
  } });
const read = await engineeringRequest(fixture, { operation: 'repository.readFiles', paths: ['src/client.js'] }); read.request.id = 'child-initialize';
await store.execute(read.request, read.action);
const edit = await engineeringRequest(fixture, { operation: 'workspace.applyChanges', edits: [{ path: 'src/client.js', expectedDigest: await engineeringDigest(fixture.files[1]!.body), content: 'child changed' }] });
edit.request.id = 'crash-edit'; armed = true;
await store.execute(edit.request, edit.action);
throw new Error('The crash driver should be killed at its durable boundary');
