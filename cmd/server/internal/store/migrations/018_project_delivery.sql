-- Delivery plans are explicit, independent of issue status and archiving.
ALTER TABLE tracker_project
  ADD COLUMN outcome text NOT NULL DEFAULT '' CHECK (octet_length(outcome) <= 1024),
  ADD COLUMN target_date date CHECK (target_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  ADD COLUMN phase text CHECK (phase IN ('planned','active','completed'));
