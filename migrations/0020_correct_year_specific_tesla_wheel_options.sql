-- Correct and expand the factory wheel choices for every existing Tesla year-spec.
-- This updates only wheel_sizes/default_wheel_size; it never creates or changes a model or trim.
UPDATE vehicle_year_specs
SET
  wheel_sizes = (
    SELECT CASE
      -- Model 3: 2017-2023 Legacy; 2024+ Highland. Performance uses 20-inch.
      WHEN lower(m.model)='model 3' AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN '[20]'
      WHEN lower(m.model)='model 3' THEN '[18,19]'
      -- Model Y before Juniper: 19/20 on RWD and Long Range; 21 on Performance.
      WHEN lower(m.model)='model y' AND year<2025 AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN '[21]'
      WHEN lower(m.model)='model y' AND year<2025 THEN '[19,20]'
      -- Juniper 2025+: the user's requested trim-specific factory choices.
      WHEN lower(m.model)='model y' AND year>=2025 AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN '[20,21]'
      WHEN lower(m.model)='model y' AND year>=2025 AND lower(COALESCE(m.trim,'')) LIKE '%long range%' THEN '[19,20]'
      WHEN lower(m.model)='model y' AND year>=2025 THEN '[18,19]'
      -- Current European factory manuals: Model S 19/21; Model X 20/22.
      WHEN lower(m.model)='model s' THEN '[19,21]'
      WHEN lower(m.model)='model x' THEN '[20,22]'
      ELSE COALESCE(wheel_sizes,'[]')
    END
    FROM vehicle_models m WHERE m.id=vehicle_year_specs.vehicle_model_id
  ),
  default_wheel_size = (
    SELECT CASE
      WHEN lower(m.model)='model 3' AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN 20
      WHEN lower(m.model)='model 3' THEN 18
      WHEN lower(m.model)='model y' AND year<2025 AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN 21
      WHEN lower(m.model)='model y' AND year<2025 THEN 19
      WHEN lower(m.model)='model y' AND year>=2025 AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN 21
      WHEN lower(m.model)='model y' AND year>=2025 AND lower(COALESCE(m.trim,'')) LIKE '%long range%' THEN 19
      WHEN lower(m.model)='model y' AND year>=2025 THEN 18
      WHEN lower(m.model)='model s' THEN 19
      WHEN lower(m.model)='model x' THEN 20
      ELSE default_wheel_size
    END
    FROM vehicle_models m WHERE m.id=vehicle_year_specs.vehicle_model_id
  )
WHERE EXISTS (
  SELECT 1 FROM vehicle_models m
  WHERE m.id=vehicle_year_specs.vehicle_model_id
    AND lower(m.brand)='tesla'
    AND lower(m.model) IN ('model 3','model y','model s','model x')
);
