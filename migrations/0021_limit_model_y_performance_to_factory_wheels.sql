-- Keep only Tesla's factory-offered wheel size for the Model Y Performance (Juniper, 2025+).
-- This changes wheel options on existing year-spec rows only; it creates no models or trims.
UPDATE vehicle_year_specs
SET wheel_sizes='[21]',
    default_wheel_size=21
WHERE year >= 2025
  AND vehicle_model_id IN (
    SELECT id
    FROM vehicle_models
    WHERE lower(brand)='tesla'
      AND lower(model)='model y'
      AND lower(COALESCE(trim,'')) LIKE '%performance%'
  );
