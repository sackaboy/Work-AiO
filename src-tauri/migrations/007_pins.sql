-- Projects kept at the top of the list in Carson CLI. `project` names a
-- repository inside a folder space and is empty for the space itself.
CREATE TABLE pinned_projects (
  space_id INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  project TEXT NOT NULL,
  PRIMARY KEY (space_id, project)
);
