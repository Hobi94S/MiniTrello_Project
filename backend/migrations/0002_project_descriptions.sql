ALTER TABLE projects
  ADD COLUMN description text NOT NULL DEFAULT '' CHECK (length(description) <= 300);
