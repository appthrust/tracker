-- A retired approval cannot be reactivated, even by an older server with a
-- still-valid configuration. Keep the routing pin separate: recovery and
-- deletion need the original authority, not permission to disclose an issue.
CREATE TABLE tracker_sandbox_approval (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES tracker_workspace(id) ON DELETE CASCADE,
  route_sha256 text NOT NULL,
  policy_sha256 text NOT NULL,
  agent_id text NOT NULL,
  owner_sub text NOT NULL,
  delegator_sub text NOT NULL,
  model text NOT NULL,
  prompt_version text NOT NULL,
  revoked_at timestamptz
);
CREATE UNIQUE INDEX tracker_sandbox_current_approval ON tracker_sandbox_approval(workspace_id) WHERE revoked_at IS NULL;

-- NULL approval_id exclusively identifies the existing same-Project path.
-- Do not backfill a grant from an assignment or copy issue content here.
ALTER TABLE tracker_sandbox_run
  ADD COLUMN approval_id text REFERENCES tracker_sandbox_approval(id),
  ADD COLUMN issue_version timestamptz,
  ADD COLUMN input_sha256 text CHECK (input_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN input_bytes integer CHECK (input_bytes > 0),
  ADD COLUMN title_bytes integer CHECK (title_bytes > 0),
  ADD COLUMN inference_request_id text,
  ADD COLUMN inference_at timestamptz,
  ADD COLUMN output_comment_id text UNIQUE REFERENCES tracker_comment(id),
  ADD CHECK (num_nonnulls(approval_id,issue_version,input_sha256,input_bytes,title_bytes) IN (0,5)),
  ADD CHECK ((inference_request_id IS NULL) = (inference_at IS NULL)),
  ADD CHECK (inference_request_id IS NULL OR (approval_id IS NOT NULL AND pod_uid IS NOT NULL)),
  ADD CHECK (output_comment_id IS NULL OR inference_request_id IS NOT NULL);
CREATE INDEX tracker_sandbox_approval_runs ON tracker_sandbox_run(approval_id) WHERE approval_id IS NOT NULL;
