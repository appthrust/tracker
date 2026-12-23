-- One durable dispatch per managed Run. Keep the incarnation after cleanup:
-- neither a Sandbox nor a Pod may become a different Run's authority.
CREATE TABLE tracker_sandbox_run (
  run_id text PRIMARY KEY REFERENCES tracker_run(id) ON DELETE CASCADE,
  action text NOT NULL DEFAULT 'create' CHECK (action IN ('create','exec','review','delete','done')),
  claim text,
  claim_until timestamptz,
  retry_at timestamptz,
  create_uncertain boolean NOT NULL DEFAULT false,
  sandbox_id text,
  assignment_id text UNIQUE CHECK (assignment_id ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz,
  pod_uid text UNIQUE,
  CHECK ((claim IS NULL) = (claim_until IS NULL)),
  CHECK ((sandbox_id IS NULL) = (assignment_id IS NULL)),
  CHECK ((sandbox_id IS NULL) = (expires_at IS NULL)),
  CHECK (sandbox_id IS NOT NULL OR action IN ('create','done'))
);
CREATE INDEX tracker_sandbox_pending ON tracker_sandbox_run(run_id) WHERE action <> 'done';

-- Gateway request IDs are single-use across operations and assignments. No
-- request body, credential or issue content belongs in this ledger.
CREATE TABLE tracker_sandbox_audit (
  workspace_id text NOT NULL REFERENCES tracker_workspace(id) ON DELETE CASCADE,
  request_id text NOT NULL,
  assignment_id text NOT NULL,
  pod_uid text NOT NULL,
  agent_id text NOT NULL,
  run_id text NOT NULL REFERENCES tracker_sandbox_run(run_id) ON DELETE CASCADE,
  issue_id text NOT NULL,
  operation text NOT NULL,
  outcome text NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id,request_id)
);
CREATE INDEX tracker_sandbox_audit_run ON tracker_sandbox_audit(run_id,at);
