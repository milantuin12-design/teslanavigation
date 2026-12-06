-- Correct Model Y wheel options/defaults for every existing model-year row.
-- In particular, keep Juniper Performance at 21 inch and Juniper RWD at 18 inch by default.
-- Only existing vehicle_year_specs rows are updated; no models, trims, users or chargers are inserted.
UPDATE vehicle_year_specs
SET
  wheel_sizes = (
    SELECT CASE
      WHEN lower(m.trim) LIKE '%performance%' THEN '[21]'
      WHEN vehicle_year_specs.year >= 2025
        AND (lower(m.trim) LIKE '%long range%' OR lower(m.trim) LIKE '%premium%') THEN '[19,20]'
      WHEN vehicle_year_specs.year >= 2025
        AND (lower(m.trim) LIKE '%rwd%' OR lower(m.trim) LIKE '%standard%') THEN '[18,19]'
      WHEN vehicle_year_specs.year BETWEEN 2020 AND 2024 THEN '[19,20]'
      ELSE vehicle_year_specs.wheel_sizes
    END
    FROM vehicle_models m
    WHERE m.id = vehicle_year_specs.vehicle_model_id
      AND lower(m.brand) = 'tesla'
      AND lower(m.model) = 'model y'
  ),
  default_wheel_size = (
    SELECT CASE
      WHEN lower(m.trim) LIKE '%performance%' THEN 21
      WHEN vehicle_year_specs.year >= 2025
        AND (lower(m.trim) LIKE '%long range%' OR lower(m.trim) LIKE '%premium%') THEN 19
      WHEN vehicle_year_specs.year >= 2025
        AND (lower(m.trim) LIKE '%rwd%' OR lower(m.trim) LIKE '%standard%') THEN 18
      WHEN vehicle_year_specs.year BETWEEN 2020 AND 2024 THEN 19
      ELSE vehicle_year_specs.default_wheel_size
    END
    FROM vehicle_models m
    WHERE m.id = vehicle_year_specs.vehicle_model_id
      AND lower(m.brand) = 'tesla'
      AND lower(m.model) = 'model y'
  )
WHERE year BETWEEN 2020 AND 2026
  AND EXISTS (
    SELECT 1
    FROM vehicle_models m
    WHERE m.id = vehicle_year_specs.vehicle_model_id
      AND lower(m.brand) = 'tesla'
      AND lower(m.model) = 'model y'
  );
