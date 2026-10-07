import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDockerArchive } from './filesystem.js';

function tar(path: string, type = '0', content = Buffer.from('reviewed'), mode = 0o600) {
  const header = Buffer.alloc(512); header.write(path, 0, 100); header.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8); header.write(content.length.toString(8).padStart(11, '0') + '\0', 124, 12); header.write(type, 156, 1);
  header.fill(32, 148, 156); const checksum = [...header].reduce((total, value) => total + value, 0); header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return Buffer.concat([header, content, Buffer.alloc((512 - content.length % 512) % 512), Buffer.alloc(1024)]);
}
test('Docker archive parser verifies checksums, bounded regular bytes and directories without extraction', () => {
  const entry = parseDockerArchive(tar('src/main.ts'), 4096)[0]!; assert.equal(entry.path, 'src/main.ts'); assert.equal(entry.bytes.toString(), 'reviewed'); assert.equal(entry.mode, 0o600);
  assert.equal(parseDockerArchive(tar('src/', '5', Buffer.alloc(0), 0o700), 4096)[0]!.directory, true);
  const corrupt = tar('src/main.ts'); corrupt[0] = 88; assert.throws(() => parseDockerArchive(corrupt, 4096), /checksum/);
});
test('Docker archive parser refuses links, devices, traversal, ambiguous duplicates and truncation', () => {
  for (const type of ['1', '2', '3', '4', '6', 'L', 'g']) assert.throws(() => parseDockerArchive(tar('src/main.ts', type), 4096), /unsupported/);
  for (const path of ['../escape', '/absolute', 'src/../escape', 'src//escape', 'src\\escape']) assert.throws(() => parseDockerArchive(tar(path), 4096), /paths/);
  assert.throws(() => parseDockerArchive(tar('src/main.ts', '0', Buffer.from('x'), 0o4600), 4096), /modes/);
  assert.throws(() => parseDockerArchive(tar('src/main.ts').subarray(0, 513), 4096), /truncated/);
  assert.throws(() => parseDockerArchive(tar('src/main.ts'), 512), /bound/);
  const duplicate = Buffer.concat([tar('src/main.ts').subarray(0, 1024), tar('src/main.ts')]); assert.throws(() => parseDockerArchive(duplicate, 4096), /paths/);
});
