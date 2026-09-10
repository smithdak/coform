-- Applied through the existing serialized migration runner.
-- No dollar-quoted bodies: the current runner splits statements on semicolons.
CREATE TABLE IF NOT EXISTS dispatcher_consumers (
  id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  binding jsonb NOT NULL CHECK (jsonb_typeof(binding) = 'object'),
  binding_digest text NOT NULL CHECK (binding_digest ~ '^[a-f0-9]{64}$'),
  cursor bigint NOT NULL DEFAULT 0 CHECK (cursor >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (binding->>'consumerId' = id)
);
CREATE TABLE IF NOT EXISTS dispatcher_pending_work (
  consumer_id text NOT NULL REFERENCES dispatcher_consumers(id) ON DELETE RESTRICT,
  work_item_id text NOT NULL CHECK (length(work_item_id) BETWEEN 1 AND 128),
  client_id text NOT NULL CHECK (length(client_id) BETWEEN 1 AND 128),
  engagement_id text NOT NULL CHECK (length(engagement_id) BETWEEN 1 AND 128),
  scope jsonb NOT NULL CHECK (jsonb_typeof(scope) = 'object'),
  newest_event_sequence bigint NOT NULL CHECK (newest_event_sequence > 0),
  next_eligible_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_considered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (consumer_id,work_item_id),
  CHECK (scope->>'clientId' = client_id AND scope->>'engagementId' = engagement_id),
  CHECK (last_considered_at IS NULL OR next_eligible_at >= last_considered_at)
);
CREATE INDEX IF NOT EXISTS dispatcher_pending_due
  ON dispatcher_pending_work (consumer_id,next_eligible_at,last_considered_at,work_item_id);
CREATE INDEX IF NOT EXISTS dispatcher_pending_generation
  ON dispatcher_pending_work (consumer_id,newest_event_sequence);
INSERT INTO schema_migrations (version) VALUES (3) ON CONFLICT DO NOTHING;
