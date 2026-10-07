import { request } from 'node:http';
import { posix } from 'node:path';
import { z } from 'zod';
import { bounded, type Limits } from './common.js';

export type ArchiveEntry = { path: string; mode: number; directory: boolean; bytes: Buffer };
const safe = (path: string) => path.length <= 4096 && !/[\x00-\x1f\x7f\\]/.test(path) && !path.startsWith('/') && path.split('/').every(part => part && part !== '.' && part !== '..');
/** Parse in memory only. Never extract host files, follow links, or accept devices. */
export function parseDockerArchive(bytes: Buffer, maximum: number, limits?: Limits): ArchiveEntry[] {
  if (bytes.length > maximum || bytes.length % 512) throw new Error('Image archive exceeds its bound or is truncated');
  const entries: ArchiveEntry[] = []; const paths = new Set<string>(); let offset = 0; let pending: Record<string, string> | undefined;
  const text = (header: Buffer, start: number, length: number) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
  const number = (header: Buffer, start: number, length: number) => { const value = text(header, start, length).trim(); if (!/^[0-7]+$/.test(value)) throw new Error('Image archive has an unsupported numeric field'); return Number.parseInt(value, 8); };
  while (offset + 512 <= bytes.length) {
    if (limits) bounded(limits);
    const header = bytes.subarray(offset, offset + 512); offset += 512;
    if (header.every(byte => byte === 0)) { if (pending || bytes.subarray(offset).some(byte => byte !== 0)) throw new Error('Image archive has trailing or incomplete records'); return entries; }
    const checksum = [...header].reduce((total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte), 0);
    if (checksum !== number(header, 148, 8)) throw new Error('Image archive checksum mismatch');
    const size = number(header, 124, 12), mode = number(header, 100, 8), type = text(header, 156, 1);
    if (!Number.isSafeInteger(size) || size > maximum || offset + Math.ceil(size / 512) * 512 > bytes.length) throw new Error('Image archive payload is truncated or exceeds its bound');
    const payload = bytes.subarray(offset, offset + size); offset += Math.ceil(size / 512) * 512;
    if (type === 'x') {
      if (pending || size > 100_000) throw new Error('Image archive extended metadata exceeds its bound');
      pending = {}; let cursor = 0;
      while (cursor < payload.length) {
        const space = payload.indexOf(32, cursor), lengthText = payload.subarray(cursor, space).toString();
        if (space < cursor || !/^[1-9][0-9]*$/.test(lengthText)) throw new Error('Image archive extended metadata is malformed');
        const length = Number(lengthText), end = cursor + length;
        if (!Number.isSafeInteger(length) || end > payload.length || end <= space + 1 || payload[end - 1] !== 10) throw new Error('Image archive extended metadata is truncated');
        const assignment = payload.subarray(space + 1, end - 1).toString(), equals = assignment.indexOf('=');
        if (equals < 1) throw new Error('Image archive extended metadata is malformed');
        const key = assignment.slice(0, equals);
        if (!['path', 'mtime', 'atime', 'ctime'].includes(key) || Object.hasOwn(pending, key)) throw new Error('Image archive has an unsupported extension');
        pending[key] = assignment.slice(equals + 1); cursor = end;
      }
      continue;
    }
    if (!['', '0', '5'].includes(type) || text(header, 157, 100)) throw new Error('Image archive links and special files are unsupported');
    const prefix = text(header, 345, 155), headerPath = (prefix ? `${prefix}/` : '') + text(header, 0, 100);
    const path = (pending?.['path'] ?? headerPath).replace(/\/$/, ''); pending = undefined;
    if (!safe(path) || paths.has(path) || entries.length >= 20_000 || (mode & 0o7000) || (type === '5' && size)) throw new Error('Image archive paths, modes or entry count are unsupported');
    paths.add(path);
    entries.push({ path, mode, directory: type === '5', bytes: payload });
  }
  throw new Error('Image archive has no complete end marker');
}

const statSchema = z.object({ name: z.string(), size: z.number().int().nonnegative(), mode: z.number().int().nonnegative(), linkTarget: z.string() });
export type ImagePathStat = z.infer<typeof statSchema>;
export async function imagePath(container: string, path: string, limits: Limits, options: { content: boolean; maximum: number }): Promise<{ stat: ImagePathStat; entries: ArchiveEntry[] } | undefined> {
  bounded(limits); if (!/^[a-f0-9]{64}$/.test(container) || !path.startsWith('/') || posix.resolve(path) !== path || /[\x00-\x1f\x7f\\]/.test(path)) throw new Error('Invalid immutable image filesystem selection');
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: '/var/run/docker.sock', path: `/v1.47/containers/${container}/archive?path=${encodeURIComponent(path)}`, method: options.content ? 'GET' : 'HEAD' });
    let settled = false; const finish = (error?: Error) => { if (settled) return; settled = true; clearTimeout(timer); limits.signal?.removeEventListener('abort', abort); if (error) { req.destroy(); reject(error); } };
    const abort = () => finish(new Error('Image filesystem inspection cancelled'));
    const timer = setTimeout(() => finish(new Error('Image filesystem inspection deadline expired')), Math.max(1, limits.deadline - Date.now()));
    limits.signal?.addEventListener('abort', abort, { once: true });
    req.on('error', () => finish(new Error('Local image filesystem inspection failed')));
    req.on('response', response => {
      if (response.statusCode === 404) { response.resume(); finish(); resolve(undefined); return; }
      if (response.statusCode !== 200) { response.resume(); finish(new Error('Local image filesystem inspection refused')); return; }
      let stat: ImagePathStat;
      try { const encoded = response.headers['x-docker-container-path-stat']; if (typeof encoded !== 'string' || encoded.length > 20_000) throw new Error(); stat = statSchema.parse(JSON.parse(Buffer.from(encoded, 'base64').toString())); }
      catch { response.resume(); finish(new Error('Image filesystem metadata is unavailable')); return; }
      const chunks: Buffer[] = []; let size = 0;
      response.on('data', (chunk: Buffer) => { size += chunk.length; if (size > options.maximum) { response.destroy(); finish(new Error('Image filesystem archive exceeds its byte bound')); } else chunks.push(chunk); });
      response.on('error', () => finish(new Error('Image filesystem archive interrupted')));
      response.on('end', () => {
        if (settled) return;
        try { bounded(limits); const entries = options.content ? parseDockerArchive(Buffer.concat(chunks), options.maximum, limits) : []; finish(); resolve({ stat, entries }); }
        catch { finish(new Error('Image filesystem archive is invalid or interrupted')); }
      });
    });
    req.end(); if (limits.signal?.aborted) abort();
  });
}
