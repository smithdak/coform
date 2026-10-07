import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { removeRecordedFixtureContainer } from './owned-container-cleanup.js';

test('actual fixture cleanup refuses a renamed recorded container and a reused name, then removes only its exact owned ID', { skip: process.env['COFORM_FIXTURE_CLEANUP_TEST'] !== '1', timeout: 30_000 }, async () => {
  const execute = promisify(execFile), directory = await mkdtemp('/tmp/coform-owned-cleanup-');
  const docker = (...args: string[]) => execute('docker', ['--host', 'unix:///var/run/docker.sock', '--config', directory, ...args], { timeout: 10_000, maxBuffer: 100_000 });
  const name = 'coform-cleanup-' + randomUUID(), renamed = name + '-retained', ids: string[] = [];
  const create = async (name: string) => { const id = (await docker('create', '--pull', 'never', '--network', 'none', '--name', name, 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e', 'node', '-e', 'process.exit(0)')).stdout.trim(); ids.push(id); return id; };
  try {
    const id = await create(name), input = { docker, name, recordedId: async () => id };
    await docker('rename', id, renamed);
    await assert.rejects(removeRecordedFixtureContainer(input), /was renamed/);
    assert.equal((await docker('inspect', '--format', '{{.Id}}', id)).stdout.trim(), id);
    const replacement = await create(name);
    await docker('rm', id);
    await assert.rejects(removeRecordedFixtureContainer(input), /replacement container/);
    await assert.rejects(removeRecordedFixtureContainer({ docker, name, recordedId: async () => undefined }), /Unrecorded fixture/);
    assert.equal((await docker('inspect', '--format', '{{.Id}}', replacement)).stdout.trim(), replacement);
    let validated = 0;
    await removeRecordedFixtureContainer({ docker, name, recordedId: async () => replacement, validate: async actual => { assert.equal(actual, replacement); validated++; } });
    assert.equal(validated, 1);
    await removeRecordedFixtureContainer({ docker, name, recordedId: async () => replacement });
    assert.equal((await docker('ps', '--all', '--no-trunc', '--filter', `id=${replacement}`, '--format', '{{.ID}}')).stdout.trim(), '');
  } finally {
    for (const id of ids) if ((await docker('ps', '--all', '--no-trunc', '--filter', `id=${id}`, '--format', '{{.ID}}')).stdout.trim()) await docker('rm', '--force', id);
    await rm(directory, { recursive: true, force: true });
  }
});
