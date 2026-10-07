import type { SqlConnection } from '../../packages/persistence/src/index.js';

/** The private archive deliberately omits SQL owners and privileges. Refuse
 * authority that the stock PG18 restore profile cannot reproduce. Application
 * memberships and revocations are separate retained table data. The caller owns
 * the read-only transaction, deadline and stopped-administrative-writer proof. */
export async function assertStockPostgresAuthority(sql: SqlConnection, expectedOwner: string): Promise<void> {
  const orderedAcl = (expression: string) => `ARRAY(SELECT item::text FROM unnest(${expression}) item ORDER BY item::text)`;
  const database = await sql.query<{ owner: string; supported: boolean }>(`
    SELECT pg_get_userbyid(d.datdba) AS owner,
      current_setting('server_version_num')::int BETWEEN 180000 AND 189999
      AND ${orderedAcl('COALESCE(d.datacl,acldefault(\'d\',d.datdba))')} = ${orderedAcl('acldefault(\'d\',d.datdba)')} AS supported
    FROM pg_database d WHERE d.datname=current_database()`);
  if (database.length !== 1 || database[0]!.owner !== expectedOwner || !database[0]!.supported) throw new Error('Custom SQL database ownership or grants are outside the retained archive profile');
  const schema = await sql.query<{ supported: boolean }>(`
    SELECT pg_get_userbyid(n.nspowner)='pg_database_owner'
      AND ${orderedAcl('n.nspacl')} = ${orderedAcl("ARRAY['=U/pg_database_owner','pg_database_owner=UC/pg_database_owner']::aclitem[]")} AS supported
    FROM pg_namespace n WHERE n.nspname='public'`);
  if (schema.length !== 1 || !schema[0]!.supported) throw new Error('Custom SQL schema ownership or grants are outside the retained archive profile');
  const relations = await sql.query(`
    SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND (
      pg_get_userbyid(c.relowner)<>$1 OR c.relrowsecurity OR c.relforcerowsecurity
      OR ${orderedAcl("COALESCE(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's'::\"char\" ELSE 'r'::\"char\" END,c.relowner))")}
         <> ${orderedAcl("acldefault(CASE WHEN c.relkind='S' THEN 's'::\"char\" ELSE 'r'::\"char\" END,c.relowner)")}
    ) LIMIT 1`, [expectedOwner]);
  if (relations.length) throw new Error('Custom SQL relation ownership, grants or row policies are outside the retained archive profile');
  const columns = await sql.query("SELECT a.attrelid FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid WHERE c.relnamespace='public'::regnamespace AND COALESCE(cardinality(a.attacl),0)>0 LIMIT 1");
  const types = await sql.query(`
    SELECT t.oid FROM pg_type t WHERE t.typnamespace='public'::regnamespace AND (
      pg_get_userbyid(t.typowner)<>$1 OR ${orderedAcl("COALESCE(t.typacl,acldefault('T',t.typowner))")} <> ${orderedAcl("acldefault('T',t.typowner)")}
    ) LIMIT 1`, [expectedOwner]);
  const policies = await sql.query("SELECT p.oid FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid WHERE c.relnamespace='public'::regnamespace LIMIT 1");
  const defaults = await sql.query('SELECT oid FROM pg_default_acl LIMIT 1');
  if (columns.length || types.length || policies.length || defaults.length) throw new Error('Custom SQL column/type grants, policies or default privileges are outside the retained archive profile');
}
