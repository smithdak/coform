import { createHash } from 'node:crypto';
import { PluginInstallationSchema, PluginVersionSchema } from '../../packages/contracts/src/index.js';

type Entity = { kind: string; id: string; body: Record<string, unknown> };
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, canonical(child)])) : value;
const equal = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** Disabling or upgrading a plugin after a backup must survive restoration. */
export function validatePluginHistory(current: Entity[], restored: Entity[] = []) {
  const indexed = new Map(current.map(value => [`${value.kind}:${value.id}`, value]));
  for (const entities of [current, restored]) {
    const versions = new Map(entities.filter(value => value.kind === 'plugin-version').map(value => {
      const version = PluginVersionSchema.parse(value.body);
      if (version.id !== value.id || createHash('sha256').update(JSON.stringify(version.manifest)).digest('hex') !== version.digest) throw new Error('Retained plugin package integrity is invalid');
      return [version.id, version];
    }));
    for (const value of entities.filter(value => value.kind === 'plugin-installation')) {
      const installation = PluginInstallationSchema.parse(value.body); const version = versions.get(installation.versionId);
      if (installation.id !== value.id || !version || !equal(version.scope, installation.scope) || version.digest !== installation.digest || version.manifest.id !== installation.pluginId) throw new Error('Plugin installation lost its exact package history');
    }
  }
  for (const before of restored.filter(value => value.kind === 'plugin-version' || value.kind === 'plugin-installation')) {
    const after = indexed.get(`${before.kind}:${before.id}`);
    if (!after || !equal(before.body['scope'], after.body['scope'])) throw new Error('Current plugin authority cannot omit or rescope retained history');
    if (before.kind === 'plugin-version' && !equal(before, after)) throw new Error('An immutable plugin package changed after the backup');
    if (before.kind === 'plugin-installation') {
      const old = PluginInstallationSchema.parse(before.body); const latest = PluginInstallationSchema.parse(after.body);
      if (latest.pluginId !== old.pluginId || latest.revision < old.revision || latest.revision === old.revision && !equal(old, latest)) throw new Error('Current plugin authority cannot rewind or rewrite an installed revision');
    }
  }
}
