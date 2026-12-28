CREATE TABLE tracker_milestone (
  workspace_id text NOT NULL REFERENCES tracker_workspace(id) ON DELETE CASCADE,
  project_id   text NOT NULL,
  id           text NOT NULL,
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  description  text NOT NULL DEFAULT '' CHECK (octet_length(description) <= 4096),
  target_date  date CHECK (target_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  PRIMARY KEY (workspace_id, project_id, id),
  UNIQUE (workspace_id, project_id, name),
  FOREIGN KEY (workspace_id, project_id) REFERENCES tracker_project(workspace_id, id)
);

-- A composite FK alone skips a row when project_id is null. A milestone
-- always requires a project, while existing issues need no backfill.
ALTER TABLE tracker_issue
  ADD COLUMN milestone_id text,
  ADD CHECK (milestone_id IS NULL OR project_id IS NOT NULL),
  ADD FOREIGN KEY (workspace_id, project_id, milestone_id)
    REFERENCES tracker_milestone(workspace_id, project_id, id) ON DELETE RESTRICT;
CREATE INDEX tracker_issue_milestone ON tracker_issue (workspace_id, milestone_id)
  WHERE milestone_id IS NOT NULL;
