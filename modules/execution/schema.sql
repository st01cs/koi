ALTER TABLE members ADD COLUMN IF NOT EXISTS capacity integer NOT NULL DEFAULT 4 CHECK (capacity BETWEEN 0 AND 100);
CREATE UNIQUE INDEX IF NOT EXISTS execution_one_primary ON runs (workspace_id, issue_id) WHERE status IN ('running','suspended');
CREATE INDEX IF NOT EXISTS execution_expiry ON runs (workspace_id, lease_until) WHERE status='running';
CREATE INDEX IF NOT EXISTS execution_capacity ON runs (workspace_id, actor_id, lease_until) WHERE status='running';
CREATE INDEX IF NOT EXISTS execution_records ON records (workspace_id,issue_id,kind,id DESC);
