import { z } from 'zod';
import type { Database, Row, SqlConnection } from '../../packages/persistence/src/index.js';
import { bounded, digest, type Limits } from './common.js';

export type UpgradeStateLimits = Limits & { maxRows: number; maxBytes: number };
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const UpgradeDatabaseStateSchema = z.strictObject({
  version: z.literal(1), database: z.strictObject({ systemIdentifier: z.string().regex(/^\d+$/), oid: z.string().regex(/^\d+$/), name: z.string().min(1), serverVersion: z.string().regex(/^18\d{4}$/) }),
  versions: z.tuple([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  schemaDigest: hash,
  tables: z.array(z.strictObject({ name: z.string(), rows: z.number().int().nonnegative(), bytes: z.number().int().nonnegative(), sha256: hash })).min(12).max(100),
  sequences: z.array(z.strictObject({ name: z.string(), lastValue: z.string().regex(/^\d+$/), isCalled: z.boolean() })).max(100),
  digest: hash,
}).superRefine((value, context) => { const { digest: expected, ...payload } = value; if (digest(payload) !== expected) context.addIssue({ code: 'custom', message: 'Upgrade database state digest mismatch' }); });
export type UpgradeDatabaseState = z.infer<typeof UpgradeDatabaseStateSchema>;

const supportedTables = ['command_receipts', 'dispatcher_consumers', 'dispatcher_pending_work', 'document_updates', 'entities', 'identities', 'invitations', 'login_transactions', 'operation_journal', 'outbox', 'schema_migrations', 'sessions'];
const name = (value: string) => { if (!/^[a-z_][a-z0-9_]{0,62}$/.test(value)) throw new Error('Upgrade database contains an unsupported object name'); return `"${value}"`; };

/** Complete logical application-state checkpoint. Includes every entities row
 * and column (also recovery receipts and timestamps), all public tables, schema
 * definitions/ACLs, database/role settings, and sequence last_value/is_called.
 * This is the stock PostgreSQL 18 profile, without user extensions, routines,
 * types, secondary schemas, foreign objects, publications, or large objects.
 * Unsupported catalog objects refuse capture rather than disappear from proof.
 * Unlike activation's
 * authority projection, this snapshot permits no domain-state exceptions.
 * The caller must separately prove all writers are stopped: sequences are not
 * MVCC state and a repeatable-read transaction alone is not quiescence. */
export async function captureUpgradeDatabaseState(database: Database, limits: UpgradeStateLimits): Promise<UpgradeDatabaseState> {
  if (database.kind !== 'postgres') throw new Error('Application upgrade checkpoints require PostgreSQL');
  bounded(limits);
  return database.transaction(async sql => {
    await sql.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    await sql.query("SET LOCAL statement_timeout='10s'"); await sql.query("SET LOCAL lock_timeout='2s'"); await sql.query("SET LOCAL TIME ZONE 'UTC'");
    return captureUpgradeTransactionState(sql, limits);
  });
}
/** Caller owns a read-only repeatable-read transaction and stopped-writer proof. */
export async function captureUpgradeTransactionState(sql: SqlConnection, limits: UpgradeStateLimits): Promise<UpgradeDatabaseState> {
  const query = async <T extends Row>(text: string): Promise<T[]> => { bounded(limits); const rows = await sql.query<T>(text); bounded(limits); return rows; };
  const database = (await query<{ systemIdentifier: string; oid: string; name: string; serverVersion: string }>(`SELECT (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier", (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid, current_database() AS name, current_setting('server_version_num') AS "serverVersion"`))[0];
  if (!database || !/^18\d{4}$/.test(database.serverVersion)) throw new Error('Upgrade checkpoints require the supported PostgreSQL 18 profile');
  const schemas = await query<{ name: string }>("SELECT nspname AS name FROM pg_namespace WHERE nspname NOT IN ('public','pg_catalog','pg_toast','information_schema') LIMIT 1");
  if (schemas.length) throw new Error('Upgrade checkpoint has an unsupported secondary or temporary schema');
  // FirstNormalObjectId is PostgreSQL's fixed boundary for non-bootstrap OIDs.
  // The pinned stock PG18 profile creates only Coform relations and their
  // automatically generated row/array types; arbitrary extra SQL behavior is
  // intentionally outside this bounded recovery compatibility implementation.
  const unsupportedCatalogs = ['pg_proc', 'pg_operator', 'pg_cast', 'pg_collation', 'pg_conversion', 'pg_ts_config', 'pg_ts_dict', 'pg_ts_parser', 'pg_ts_template', 'pg_opclass', 'pg_opfamily', 'pg_transform', 'pg_language', 'pg_extension', 'pg_event_trigger', 'pg_foreign_data_wrapper', 'pg_foreign_server', 'pg_user_mapping', 'pg_publication', 'pg_subscription', 'pg_default_acl', 'pg_largeobject_metadata', 'pg_rewrite', 'pg_statistic_ext'];
  for (const catalog of unsupportedCatalogs) {
    if ((await query(`SELECT oid FROM pg_catalog.${catalog} WHERE oid>=16384 LIMIT 1`)).length) throw new Error(`Upgrade checkpoint has unsupported custom objects in ${catalog}`);
  }
  const unsupportedTypes = await query(`SELECT t.oid FROM pg_type t LEFT JOIN pg_class c ON c.oid=t.typrelid LEFT JOIN pg_type e ON e.oid=t.typelem LEFT JOIN pg_class ec ON ec.oid=e.typrelid WHERE t.oid>=16384 AND NOT (t.typtype='c' AND c.relnamespace='public'::regnamespace AND c.relkind='r' AND c.reltype=t.oid OR t.typtype='b' AND t.typelem<>0 AND ec.relnamespace='public'::regnamespace AND ec.relkind='r' AND ec.reltype=e.oid AND e.typarray=t.oid) LIMIT 1`);
  if (unsupportedTypes.length) throw new Error('Upgrade checkpoint has unsupported custom types, domains or enums');
  const versions = (await query<{ version: number }>('SELECT version FROM public.schema_migrations ORDER BY version')).map(row => row.version);
  if (JSON.stringify(versions) !== '[1,2,3,4]') throw new Error('The initial application upgrade bridge requires exact schema 4 history');
  const relations = await query<{ name: string; kind: string }>("SELECT c.relname AS name,c.relkind::text AS kind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname");
  if (relations.length > 200 || relations.some(row => !['r', 'i', 'S'].includes(row.kind))) throw new Error('Upgrade checkpoint has unsupported public relations');
  const tableNames = relations.filter(row => row.kind === 'r').map(row => row.name);
  if (JSON.stringify(tableNames) !== JSON.stringify(supportedTables)) throw new Error('Upgrade checkpoint has unknown or missing application tables');
  const schemaQueries = [
    "SELECT jsonb_build_object('name',c.relname,'kind',c.relkind,'owner',pg_get_userbyid(c.relowner),'acl',c.relacl,'options',c.reloptions,'rls',c.relrowsecurity,'forceRls',c.relforcerowsecurity,'persistence',c.relpersistence,'accessMethod',c.relam,'tablespace',c.reltablespace,'replicaIdentity',c.relreplident) AS body FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname",
    "SELECT jsonb_build_object('table',c.relname,'position',a.attnum,'name',a.attname,'type',format_type(a.atttypid,a.atttypmod),'required',a.attnotnull,'identity',a.attidentity,'generated',a.attgenerated,'default',pg_get_expr(d.adbin,d.adrelid),'acl',a.attacl,'dropped',a.attisdropped,'storage',a.attstorage,'compression',a.attcompression,'statisticsTarget',a.attstattarget,'options',a.attoptions,'collation',a.attcollation) AS body FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE n.nspname='public' AND c.relkind='r' AND a.attnum>0 ORDER BY c.relname,a.attnum",
    "SELECT jsonb_build_object('table',c.relname,'name',k.conname,'definition',pg_get_constraintdef(k.oid,true),'validated',k.convalidated,'deferrable',k.condeferrable,'deferred',k.condeferred) AS body FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname,k.conname",
    "SELECT jsonb_build_object('table',c.relname,'name',i.relname,'definition',pg_get_indexdef(i.oid),'valid',x.indisvalid,'ready',x.indisready) AS body FROM pg_index x JOIN pg_class c ON c.oid=x.indrelid JOIN pg_class i ON i.oid=x.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname,i.relname",
    "SELECT jsonb_build_object('table',c.relname,'name',t.tgname,'enabled',t.tgenabled,'definition',pg_get_triggerdef(t.oid,true)) AS body FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal ORDER BY c.relname,t.tgname",
    "SELECT jsonb_build_object('name',p.proname,'arguments',pg_get_function_identity_arguments(p.oid),'definition',pg_get_functiondef(p.oid),'owner',pg_get_userbyid(p.proowner),'acl',p.proacl) AS body FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind IN ('f','p') ORDER BY p.proname,pg_get_function_identity_arguments(p.oid)",
    "SELECT to_jsonb(p) AS body FROM pg_policies p WHERE schemaname='public' ORDER BY tablename,policyname",
    "SELECT jsonb_build_object('schema',n.nspname,'owner',pg_get_userbyid(n.nspowner),'acl',n.nspacl,'databaseOwner',pg_get_userbyid(d.datdba),'databaseAcl',d.datacl,'encoding',d.encoding,'collation',d.datcollate,'ctype',d.datctype) AS body FROM pg_namespace n CROSS JOIN pg_database d WHERE n.nspname='public' AND d.datname=current_database()",
    "SELECT jsonb_build_object('name',c.relname,'type',format_type(s.seqtypid,NULL),'start',s.seqstart::text,'increment',s.seqincrement::text,'min',s.seqmin::text,'max',s.seqmax::text,'cache',s.seqcache::text,'cycle',s.seqcycle) AS body FROM pg_sequence s JOIN pg_class c ON c.oid=s.seqrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname",
    "SELECT to_jsonb(t) AS body FROM pg_type t WHERE t.typnamespace='public'::regnamespace ORDER BY t.oid",
    "SELECT to_jsonb(d) AS body FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid IN (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace) OR d.classid='pg_type'::regclass AND d.objid IN (SELECT oid FROM pg_type WHERE typnamespace='public'::regnamespace) ORDER BY to_jsonb(d)::text",
    "SELECT to_jsonb(s) AS body FROM pg_db_role_setting s WHERE s.setdatabase=0 OR s.setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database()) ORDER BY s.setdatabase,s.setrole",
    "SELECT to_jsonb(r) AS body FROM pg_roles r ORDER BY r.rolname",
    "SELECT to_jsonb(m) AS body FROM pg_auth_members m ORDER BY to_jsonb(m)::text",
    "SELECT to_jsonb(d) AS body FROM pg_description d WHERE d.objoid>=16384 OR d.classoid='pg_namespace'::regclass AND d.objoid='public'::regnamespace ORDER BY to_jsonb(d)::text",
    "SELECT to_jsonb(s) AS body FROM pg_seclabel s WHERE s.objoid>=16384 OR s.classoid='pg_namespace'::regclass AND s.objoid='public'::regnamespace ORDER BY to_jsonb(s)::text",
    "SELECT to_jsonb(d) AS body FROM pg_shdescription d WHERE d.classoid='pg_database'::regclass AND d.objoid=(SELECT oid FROM pg_database WHERE datname=current_database()) OR d.classoid IN ('pg_authid'::regclass,'pg_tablespace'::regclass) ORDER BY to_jsonb(d)::text",
    "SELECT to_jsonb(s) AS body FROM pg_shseclabel s WHERE s.classoid='pg_database'::regclass AND s.objoid=(SELECT oid FROM pg_database WHERE datname=current_database()) OR s.classoid IN ('pg_authid'::regclass,'pg_tablespace'::regclass) ORDER BY to_jsonb(s)::text",
  ];
  const definitions: Row[][] = []; let totalBytes = 0, totalRows = 0;
  for (const statement of schemaQueries) {
    const rows = await query(statement); totalBytes += Buffer.byteLength(JSON.stringify(rows)); totalRows += rows.length;
    if (totalBytes > limits.maxBytes || totalRows > limits.maxRows) throw new Error('Upgrade schema checkpoint exceeds its declared bound'); definitions.push(rows);
  }
  const tables: UpgradeDatabaseState['tables'] = [];
  for (const table of tableNames) {
    const size = (await query<{ rows: number; bytes: string }>(`SELECT count(*)::int AS rows,COALESCE(sum(octet_length(to_jsonb(t)::text)),0)::text AS bytes FROM public.${name(table)} t`))[0]!;
    totalRows += size.rows; totalBytes += Number(size.bytes);
    if (totalRows > limits.maxRows || totalBytes > limits.maxBytes) throw new Error('Upgrade database checkpoint exceeds its declared bound');
    const rows = await query<{ body: string }>(`SELECT to_jsonb(t)::text AS body FROM public.${name(table)} t ORDER BY to_jsonb(t)::text LIMIT ${limits.maxRows + 1}`);
    if (rows.length !== size.rows) throw new Error('Upgrade state changed during checkpoint');
    tables.push({ name: table, rows: size.rows, bytes: Number(size.bytes), sha256: digest(rows.map(row => row.body)) });
  }
  const sequences: UpgradeDatabaseState['sequences'] = [];
  for (const sequence of relations.filter(row => row.kind === 'S')) {
    const state = (await query<{ lastValue: string; isCalled: boolean }>(`SELECT last_value::text AS "lastValue",is_called AS "isCalled" FROM public.${name(sequence.name)}`))[0]!;
    sequences.push({ name: sequence.name, ...state });
  }
  const payload = { version: 1 as const, database, versions, schemaDigest: digest(definitions), tables, sequences };
  bounded(limits); return UpgradeDatabaseStateSchema.parse({ ...payload, digest: digest(payload) });
}
export function assertUpgradeStateUnchanged(before: UpgradeDatabaseState, after: UpgradeDatabaseState): void {
  UpgradeDatabaseStateSchema.parse(before); UpgradeDatabaseStateSchema.parse(after);
  if (before.digest !== after.digest) throw new Error('Candidate startup changed database state; original-release restoration bridge is refused. Keep writes closed and use forward repair or separately reviewed compatibility support.');
}
