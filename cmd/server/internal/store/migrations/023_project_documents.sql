-- A document keeps its identity and creator when archived. Only its head moves.
CREATE TABLE tracker_project_document (
  workspace_id text NOT NULL,
  project_id   text NOT NULL,
  id           text NOT NULL,
  author       jsonb NOT NULL,
  created_at   timestamptz NOT NULL,
  revision     bigint NOT NULL,
  PRIMARY KEY (workspace_id, project_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES tracker_project(workspace_id, id) ON DELETE RESTRICT
);

-- Append-only snapshots. The primary key supports both a point read and a
-- descending keyset scan of one document's history.
CREATE TABLE tracker_project_document_revision (
  workspace_id text NOT NULL,
  project_id   text NOT NULL,
  document_id  text NOT NULL,
  revision     bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160 AND btrim(title) <> ''),
  kind         text NOT NULL CHECK (kind IN ('design', 'decision', 'note')),
  body         text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 65536 AND btrim(body) <> ''),
  archived     boolean NOT NULL,
  editor       jsonb NOT NULL,
  updated_at   timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, project_id, document_id, revision),
  FOREIGN KEY (workspace_id, project_id, document_id)
    REFERENCES tracker_project_document(workspace_id, project_id, id) ON DELETE RESTRICT
);

-- Creation inserts the document and its first revision in the same transaction.
ALTER TABLE tracker_project_document ADD FOREIGN KEY (workspace_id, project_id, id, revision)
  REFERENCES tracker_project_document_revision(workspace_id, project_id, document_id, revision)
  DEFERRABLE INITIALLY DEFERRED;
