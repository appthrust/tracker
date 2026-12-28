-- Either end of a plan can be unknown. Existing projects have no start date.
ALTER TABLE tracker_project
  ADD COLUMN start_date date CHECK (start_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  ADD CHECK (start_date <= target_date);

CREATE INDEX tracker_milestone_timeline ON tracker_milestone (workspace_id, target_date, id)
  WHERE target_date IS NOT NULL;
