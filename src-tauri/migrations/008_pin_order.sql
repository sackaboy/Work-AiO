-- The order of the pinned projects. Those from before start in the order in
-- which they were shown: by space, then by name.
ALTER TABLE pinned_projects ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
UPDATE pinned_projects SET position = (
  SELECT COUNT(*) FROM pinned_projects AS other
  WHERE (other.space_id, lower(other.project)) < (pinned_projects.space_id, lower(pinned_projects.project))
);
