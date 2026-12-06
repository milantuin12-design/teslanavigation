-- Fill two early performance years that were present in the historical catalogue
-- but were not attached to the compact picker trims ("Performance").
-- Reuse the existing Model 3 / Model Y Performance model rows; do not create trims.
UPDATE vehicle_models
SET year_from = CASE WHEN year_from IS NULL OR year_from > 2018 THEN 2018 ELSE year_from END
WHERE lower(brand)='tesla'
  AND lower(model)='model 3'
  AND lower(COALESCE(trim,''))='performance';

UPDATE vehicle_models
SET year_from = CASE WHEN year_from IS NULL OR year_from > 2021 THEN 2021 ELSE year_from END
WHERE lower(brand)='tesla'
  AND lower(model)='model y'
  AND lower(COALESCE(trim,''))='performance';

-- 2018 Model 3 Performance: Tesla's factory Performance wheel is 20 inch.
INSERT OR IGNORE INTO vehicle_year_specs
  (id, vehicle_model_id, year, battery_kwh, usable_kwh, wheel_sizes, default_wheel_size)
SELECT lower(hex(randomblob(16))), id, 2018, 79, 73.5, '[20]', 20
FROM vehicle_models
WHERE lower(brand)='tesla'
  AND lower(model)='model 3'
  AND lower(COALESCE(trim,''))='performance';

-- 2021 Model Y Performance: the factory Performance wheel is 21 inch.
INSERT OR IGNORE INTO vehicle_year_specs
  (id, vehicle_model_id, year, battery_kwh, usable_kwh, wheel_sizes, default_wheel_size)
SELECT lower(hex(randomblob(16))), id, 2021, 82, 75, '[21]', 21
FROM vehicle_models
WHERE lower(brand)='tesla'
  AND lower(model)='model y'
  AND lower(COALESCE(trim,''))='performance';

-- Also repair an existing placeholder row if one was already present.
UPDATE vehicle_year_specs
SET battery_kwh=COALESCE(battery_kwh,79),
    usable_kwh=COALESCE(usable_kwh,73.5),
    wheel_sizes='[20]',
    default_wheel_size=20
WHERE year=2018 AND vehicle_model_id IN (
  SELECT id FROM vehicle_models
  WHERE lower(brand)='tesla' AND lower(model)='model 3'
    AND lower(COALESCE(trim,''))='performance'
);

UPDATE vehicle_year_specs
SET battery_kwh=COALESCE(battery_kwh,82),
    usable_kwh=COALESCE(usable_kwh,75),
    wheel_sizes='[21]',
    default_wheel_size=21
WHERE year=2021 AND vehicle_model_id IN (
  SELECT id FROM vehicle_models
  WHERE lower(brand)='tesla' AND lower(model)='model y'
    AND lower(COALESCE(trim,''))='performance'
);
