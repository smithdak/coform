CREATE TABLE IF NOT EXISTS schema_migrations (
  version integer PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS entities (
  kind text NOT NULL,
  id text NOT NULL,
  client_id text NOT NULL,
  engagement_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind,id)
);
CREATE INDEX IF NOT EXISTS entities_scope ON entities (engagement_id,kind);
CREATE INDEX IF NOT EXISTS entities_client ON entities (client_id,kind);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  actor_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS outbox (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  client_id text NOT NULL,
  engagement_id text NOT NULL,
  event_type text NOT NULL,
  aggregate_id text NOT NULL,
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outbox_scope_cursor ON outbox (engagement_id,sequence);
CREATE TABLE IF NOT EXISTS command_receipts (
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id,idempotency_key)
);
CREATE TABLE IF NOT EXISTS document_updates (
  document_id text NOT NULL,
  revision integer NOT NULL,
  actor_id text NOT NULL,
  update_base64 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id,revision)
);
CREATE TABLE IF NOT EXISTS operation_journal (
  id text PRIMARY KEY,
  run_id text NOT NULL,
  idempotency_key text NOT NULL,
  operation text NOT NULL,
  target text NOT NULL,
  fencing_generation integer NOT NULL,
  state text NOT NULL CHECK (state IN ('prepared','succeeded','failed','unknown')),
  receipt jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id,idempotency_key)
);
INSERT INTO schema_migrations (version) VALUES (1) ON CONFLICT DO NOTHING;
