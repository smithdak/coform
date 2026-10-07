CREATE TABLE IF NOT EXISTS login_transactions (
  state_hash text PRIMARY KEY,
  browser_hash text NOT NULL,
  code_verifier text NOT NULL,
  nonce text NOT NULL,
  invitation_hash text,
  issuer text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_transactions_expiry ON login_transactions (expires_at);
CREATE TABLE IF NOT EXISTS identities (
  issuer text NOT NULL,
  subject text NOT NULL,
  actor_id text NOT NULL,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer,subject),
  UNIQUE (actor_id)
);
CREATE TABLE IF NOT EXISTS invitations (
  id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  email text NOT NULL,
  issuer text NOT NULL,
  scope jsonb NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','member','guest')),
  channel_ids jsonb NOT NULL,
  invited_by text NOT NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_by text,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invitations_engagement ON invitations ((scope->>'engagementId'));
INSERT INTO schema_migrations (version) VALUES (4) ON CONFLICT DO NOTHING;
