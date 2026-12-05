-- Populate wheel choices only on already-existing year-spec rows.
-- No vehicle_models or vehicle_year_specs rows are inserted or deleted.
UPDATE vehicle_year_specs
SET
  wheel_sizes = (
    SELECT CASE
      WHEN lower(m.model)='model 3' AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN '[20]'
      WHEN lower(m.model)='model 3' AND lower(COALESCE(m.trim,'')) LIKE '%long range%' THEN '[18,19]'
      WHEN lower(m.model)='model 3' THEN '[18,19]'
      WHEN lower(m.model)='model y' AND lower(COALESCE(m.trim,'')) LIKE '%performance%' AND vehicle_year_specs.year>=2025 THEN '[20,21]'
      WHEN lower(m.model)='model y' AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN '[21]'
      WHEN lower(m.model)='model y' AND (lower(COALESCE(m.trim,'')) LIKE '%long range awd%' OR lower(COALESCE(m.trim,'')) LIKE '%long range rwd%') THEN '[19,20]'
      WHEN lower(m.model)='model y' THEN '[18,19]'
      WHEN lower(m.model)='model s' THEN '[19,21]'
      WHEN lower(m.model)='model x' THEN '[20,22]'
      ELSE '[]'
    END
    FROM vehicle_models m WHERE m.id=vehicle_year_specs.vehicle_model_id
  ),
  default_wheel_size = (
    SELECT CASE
      WHEN lower(m.model)='model 3' AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN 20
      WHEN lower(m.model)='model 3' THEN 18
      WHEN lower(m.model)='model y' AND lower(COALESCE(m.trim,'')) LIKE '%performance%' AND vehicle_year_specs.year>=2025 THEN 21
      WHEN lower(m.model)='model y' AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN 21
      WHEN lower(m.model)='model y' AND (lower(COALESCE(m.trim,'')) LIKE '%long range awd%' OR lower(COALESCE(m.trim,'')) LIKE '%long range rwd%') THEN 19
      WHEN lower(m.model)='model y' THEN 19
      WHEN lower(m.model)='model s' THEN 19
      WHEN lower(m.model)='model x' THEN 20
      ELSE NULL
    END
    FROM vehicle_models m WHERE m.id=vehicle_year_specs.vehicle_model_id
  )
WHERE EXISTS (
  SELECT 1 FROM vehicle_models m
  WHERE m.id=vehicle_year_specs.vehicle_model_id
    AND lower(m.brand)='tesla'
    AND lower(m.model) IN ('model 3','model y','model s','model x')
);
