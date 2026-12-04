-- One shared photo per base Tesla model, independent of trim and model year.
-- Additive only; existing vehicle variants and year specifications are preserved.
CREATE TABLE IF NOT EXISTS vehicle_model_photos (
  model_name TEXT PRIMARY KEY,
  image_url TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
