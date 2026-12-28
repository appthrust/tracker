-- Store only display snapshots; assigning a lead or team grants no membership.
ALTER TABLE tracker_project
  ADD UNIQUE (workspace_id, id),
  ADD COLUMN lead_sub text CHECK (char_length(lead_sub) BETWEEN 1 AND 4096 AND lead_sub NOT LIKE 'agent:%'),
  ADD COLUMN lead_name text,
  ADD CHECK ((lead_sub IS NULL) = (lead_name IS NULL));

CREATE TABLE tracker_project_team (
  workspace_id text NOT NULL,
  project_id   text NOT NULL,
  team_id      text NOT NULL,
  PRIMARY KEY (workspace_id, project_id, team_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES tracker_project(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, team_id) REFERENCES tracker_team(workspace_id, id)
);

CREATE TABLE tracker_project_update (
  id           text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id   text NOT NULL,
  author_sub   text NOT NULL,
  author_name  text NOT NULL,
  health       text NOT NULL CHECK (health IN ('on_track', 'at_risk', 'off_track')),
  body         text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 8192 AND btrim(body) <> ''),
  created_at   timestamptz NOT NULL,
  FOREIGN KEY (workspace_id, project_id) REFERENCES tracker_project(workspace_id, id) ON DELETE RESTRICT
);

-- The history head is also the project's health snapshot.
CREATE INDEX tracker_project_update_history ON tracker_project_update
  (workspace_id, project_id, created_at DESC, id DESC) INCLUDE (health);
