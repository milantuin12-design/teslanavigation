-- Year-by-year Tesla factory wheel options for existing catalogue entries only.
-- The rows in vehicle_year_specs remain keyed to the existing model/trim and exact year.
-- No vehicle_models, trims, users, or unrelated specifications are created or changed.
UPDATE vehicle_year_specs
SET
  wheel_sizes = (
    SELECT CASE
      WHEN lower(m.model)='model 3' AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN '[20]'
      WHEN lower(m.model)='model 3' THEN '[18,19]'

      WHEN lower(m.model)='model y'
        AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN '[21]'
      WHEN lower(m.model)='model y' AND year>=2025
        AND lower(COALESCE(m.trim,'')) LIKE '%long range%' THEN '[19,20]'
      WHEN lower(m.model)='model y' AND year>=2025
        AND (lower(COALESCE(m.trim,'')) LIKE '%rwd%' OR lower(COALESCE(m.trim,'')) LIKE '%standard%') THEN '[18,19]'
      WHEN lower(m.model)='model y' THEN '[19,20]'

      WHEN lower(m.model)='model s' THEN '[19,21]'
      WHEN lower(m.model)='model x' THEN '[20,22]'
      ELSE COALESCE(wheel_sizes,'[]')
    END
    FROM vehicle_models m
    WHERE m.id=vehicle_year_specs.vehicle_model_id
  ),
  default_wheel_size = (
    SELECT CASE
      WHEN lower(m.model)='model 3' AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN 20
      WHEN lower(m.model)='model 3' THEN 18

      WHEN lower(m.model)='model y' AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN 21
      WHEN lower(m.model)='model y' AND year>=2025
        AND lower(COALESCE(m.trim,'')) LIKE '%long range%' THEN 19
      WHEN lower(m.model)='model y' AND year>=2025
        AND (lower(COALESCE(m.trim,'')) LIKE '%rwd%' OR lower(COALESCE(m.trim,'')) LIKE '%standard%') THEN 18
      WHEN lower(m.model)='model y' THEN 19

      WHEN lower(m.model)='model s' THEN 19
      WHEN lower(m.model)='model x' THEN 20
      ELSE default_wheel_size
    END
    FROM vehicle_models m
    WHERE m.id=vehicle_year_specs.vehicle_model_id
  )
WHERE EXISTS (
  SELECT 1
  FROM vehicle_models m
  WHERE m.id=vehicle_year_specs.vehicle_model_id
    AND lower(m.brand)='tesla'
    AND lower(m.model) IN ('model 3','model y','model s','model x')
);
