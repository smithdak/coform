ALTER TABLE document_updates ADD COLUMN IF NOT EXISTS canonical_metadata jsonb;
INSERT INTO schema_migrations (version) VALUES (2) ON CONFLICT DO NOTHING;
