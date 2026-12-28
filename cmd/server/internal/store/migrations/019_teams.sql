-- Responsibility is independent of personal assignment and workspace access.
CREATE TABLE tracker_team (
  workspace_id text NOT NULL REFERENCES tracker_workspace(id) ON DELETE CASCADE,
  id           text NOT NULL,
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  description  text NOT NULL DEFAULT '' CHECK (octet_length(description) <= 4096),
  creator_sub  text NOT NULL,
  archived_at  timestamptz,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, name)
);

CREATE TABLE tracker_team_member (
  workspace_id text NOT NULL,
  team_id      text NOT NULL,
  member_sub   text NOT NULL,
  member_name  text NOT NULL,  -- display snapshot from the signed-in member
  PRIMARY KEY (workspace_id, team_id, member_sub),
  FOREIGN KEY (workspace_id, team_id) REFERENCES tracker_team(workspace_id, id) ON DELETE CASCADE
);

ALTER TABLE tracker_issue
  ADD COLUMN team_id text,
  ADD FOREIGN KEY (workspace_id, team_id) REFERENCES tracker_team(workspace_id, id);
CREATE INDEX tracker_issue_team ON tracker_issue (workspace_id, team_id)
  WHERE deleted_at IS NULL AND team_id IS NOT NULL;
