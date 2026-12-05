-- Add per-build-year factory wheel options without creating or changing vehicle variants.
ALTER TABLE vehicle_year_specs ADD COLUMN wheel_sizes TEXT NOT NULL DEFAULT '[]';
ALTER TABLE vehicle_year_specs ADD COLUMN default_wheel_size INTEGER;
