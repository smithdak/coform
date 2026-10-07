import assert from 'node:assert/strict';

type Docker = (...args: string[]) => Promise<{ stdout: string; stderr: string }>;

/** Disposable fixture cleanup only. A missing name is insufficient: a renamed
 * recorded container may still hold the fixture's mounts. */
export async function removeRecordedFixtureContainer(input: { docker: Docker; name: string; recordedId: () => Promise<string | undefined>; validate?: (id: string) => Promise<void> }) {
  assert.match(input.name, /^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/);
  const byName = async () => (await input.docker('ps', '--all', '--no-trunc', '--filter', `name=^/${input.name}$`, '--format', '{{.ID}}')).stdout.trim();
  const recorded = await input.recordedId();
  if (!recorded) {
    assert.equal(await byName(), '', 'Unrecorded fixture container must remain for explicit cleanup');
    return;
  }
  assert.match(recorded, /^[a-f0-9]{64}$/);
  const byId = async () => (await input.docker('ps', '--all', '--no-trunc', '--filter', `id=${recorded}`, '--format', '{{.ID}} {{.Names}}')).stdout.trim();
  const actual = await byId(), named = await byName();
  if (actual) {
    assert.equal(actual, `${recorded} ${input.name}`, 'Recorded fixture container was renamed; retain its data');
    assert.equal(named, recorded, 'Fixture cleanup cannot adopt a replacement container');
    await input.validate?.(recorded);
    await input.docker('rm', '--force', recorded);
  } else assert.equal(named, '', 'Fixture name belongs to a replacement container; retain its data');
  assert.equal(await byId(), '', 'Recorded fixture ID must be absent before deleting fixture files');
  assert.equal(await byName(), '', 'Fixture name must be absent before deleting fixture files');
}
