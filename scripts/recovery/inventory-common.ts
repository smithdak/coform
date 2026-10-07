import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { z } from 'zod';
import { canonical } from './archive.js';
import type { InspectionLimits } from './inventory-compose.js';

export const InventoryPathSchema = z.string().max(4096).refine(path => isAbsolute(path) && resolve(path) === path && path !== '/' && !/[\x00-\x1f\\]/.test(path));
export const InventoryDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const inventoryDigest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export function inventoryObjectDigest(value: unknown): string {
  const stable = (input: unknown): unknown => Array.isArray(input) ? input.map(stable) : input && typeof input === 'object' ? Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stable(item)])) : input;
  return inventoryDigest(JSON.stringify(stable(value)));
}
export function inventoryBounded(limits: InspectionLimits): void { limits.signal?.throwIfAborted(); if (Date.now() >= limits.deadline) throw new Error('Recovery inventory inspection exceeded its deadline'); }
export function inventoryParse<T>(schema: z.ZodType<T>, input: unknown, label: string): T { const parsed = schema.safeParse(input); if (!parsed.success) throw new Error(`Invalid ${label}; private settings are withheld`); return parsed.data; }
export async function privateInventoryDirectory(path: string): Promise<void> { await canonical(path, true); const info = await lstat(path); if (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) throw new Error('Inventory configuration directories must be operator-owned and private'); }
export async function readInventoryFile(path: string, limits: InspectionLimits, maximum = 5_000_000): Promise<string> {
  inventoryBounded(limits); await canonical(path, false);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await file.stat(); if (!before.isFile() || before.nlink !== 1 || before.uid !== process.getuid?.() || (before.mode & 0o077) !== 0 || before.size > maximum) throw new Error('Inventory authority files must be private, bounded regular files owned by this operator');
    const content = await file.readFile(); inventoryBounded(limits); const after = await file.stat(), named = await lstat(path);
    if ([after, named].some(value => value.dev !== before.dev || value.ino !== before.ino || value.mode !== before.mode || value.size !== before.size || value.mtimeMs !== before.mtimeMs || value.ctimeMs !== before.ctimeMs) || content.length !== before.size) throw new Error('Inventory authority changed during inspection');
    return content.toString('utf8');
  } finally { await file.close(); }
}
export function parseInventoryEnvironment(content: string): Record<string, string> {
  const keys = [...content.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map(match => match[1]);
  if (new Set(keys).size !== keys.length || content.includes('\0')) throw new Error('Ambiguous environment assignments are unsupported by inventory');
  const result = parseEnv(content); if (Object.values(result).some(value => value === undefined)) throw new Error('Environment file contains an unavailable value');
  return result as Record<string, string>;
}
export function encodeInventoryEnvironment(values: Record<string, string>): string {
  return Object.entries(values).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || /[\x00-\x08\x0b-\x1f\x7f]/.test(value)) throw new Error('Effective environment cannot be represented safely in a private recovery snapshot');
    for (const quote of ["'", '"', '`']) { const line = `${key}=${quote}${value}${quote}\n`; if (!value.includes(quote) && parseEnv(line)[key] === value) return line; }
    throw new Error('Effective environment cannot be represented safely in a private recovery snapshot');
  }).join('');
}
export async function syncInventoryDirectory(path: string): Promise<void> { const file = await open(path, 'r'); try { await file.sync(); } finally { await file.close(); } }
export async function replaceInventoryFile(path: string, content: string): Promise<void> {
  const temporary = `${path}.pending-${randomUUID()}`; const file = await open(temporary, 'wx', 0o600);
  try { await file.writeFile(content); await file.sync(); } finally { await file.close(); }
  try { await rename(temporary, path); await syncInventoryDirectory(dirname(path)); } catch (error) { await rm(temporary, { force: true }); throw error; }
}
