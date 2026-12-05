-- Ensure every existing Tesla model/trim has a wheel specification for each
-- year in its already-configured production span. This creates year-spec rows only;
-- it does not create, rename, or duplicate vehicle_models.
WITH RECURSIVE year_rows(vehicle_model_id,model,trim,year,last_year) AS (
  SELECT id,model,COALESCE(trim,''),year_from,COALESCE(year_to,year_from)
  FROM vehicle_models
  WHERE lower(brand)='tesla'
    AND lower(model) IN ('model 3','model y','model s','model x')
    AND year_from IS NOT NULL
    AND COALESCE(year_to,year_from)>=year_from
  UNION ALL
  SELECT vehicle_model_id,model,trim,year+1,last_year
  FROM year_rows
  WHERE year<last_year
)
INSERT OR IGNORE INTO vehicle_year_specs
  (vehicle_model_id,year,wheel_sizes,default_wheel_size)
SELECT
  vehicle_model_id,
  year,
  CASE
    WHEN lower(model)='model 3' AND lower(trim) LIKE '%performance%' THEN '[20]'
    WHEN lower(model)='model 3' THEN '[18,19]'
    WHEN lower(model)='model y' AND lower(trim) LIKE '%performance%' AND year>=2025 THEN '[20,21]'
    WHEN lower(model)='model y' AND lower(trim) LIKE '%performance%' THEN '[21]'
    WHEN lower(model)='model y' AND (lower(trim) LIKE '%long range awd%' OR lower(trim) LIKE '%long range rwd%') THEN '[19,20]'
    WHEN lower(model)='model y' THEN '[18,19]'
    WHEN lower(model)='model s' THEN '[19,21]'
    WHEN lower(model)='model x' THEN '[20,22]'
    ELSE '[]'
  END,
  CASE
    WHEN lower(model)='model 3' AND lower(trim) LIKE '%performance%' THEN 20
    WHEN lower(model)='model 3' THEN 18
    WHEN lower(model)='model y' AND lower(trim) LIKE '%performance%' THEN 21
    WHEN lower(model)='model y' AND (lower(trim) LIKE '%long range awd%' OR lower(trim) LIKE '%long range rwd%') THEN 19
    WHEN lower(model)='model y' THEN 19
    WHEN lower(model)='model s' THEN 19
    WHEN lower(model)='model x' THEN 20
    ELSE NULL
  END
FROM year_rows;
