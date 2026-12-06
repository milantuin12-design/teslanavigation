-- Correct wheel options by exact Tesla model generation, model year and existing trim.
-- Source basis: Tesla NL price lists (2020/2021 Model 3 and Model S),
-- Tesla NL 2022-2025 price lists, Tesla owner manuals and the user's
-- confirmed Juniper wheel choices. Only existing vehicle_year_specs rows
-- are updated; this migration never inserts models, trims or year specs.

UPDATE vehicle_year_specs
SET
  wheel_sizes = (
    SELECT CASE
      -- Model 3: 18/19 on non-Performance; 20 on Performance.
      WHEN lower(m.model) = 'model 3'
        AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN '[20]'
      WHEN lower(m.model) = 'model 3' THEN '[18,19]'

      -- Original Model Y (2020-2024): 19/20 non-Performance, 21 Performance.
      WHEN lower(m.model) = 'model y' AND year BETWEEN 2020 AND 2024
        AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN '[21]'
      WHEN lower(m.model) = 'model y' AND year BETWEEN 2020 AND 2024 THEN '[19,20]'

      -- Juniper / refreshed Model Y (2025 onward): sizes vary by trim.
      WHEN lower(m.model) = 'model y' AND year >= 2025
        AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN '[21]'
      WHEN lower(m.model) = 'model y' AND year >= 2025
        AND (lower(COALESCE(m.trim,'')) LIKE '%long range%'
          OR lower(COALESCE(m.trim,'')) LIKE '%premium%') THEN '[19,20]'
      WHEN lower(m.model) = 'model y' AND year >= 2025
        AND (lower(COALESCE(m.trim,'')) LIKE '%rwd%'
          OR lower(COALESCE(m.trim,'')) LIKE '%standard%') THEN '[18,19]'

      -- Model S factory choices: 19 and 21 inch.
      WHEN lower(m.model) = 'model s' THEN '[19,21]'

      -- Model X factory choices: 20 and 22 inch.
      WHEN lower(m.model) = 'model x' THEN '[20,22]'
      ELSE COALESCE(wheel_sizes, '[]')
    END
    FROM vehicle_models m
    WHERE m.id = vehicle_year_specs.vehicle_model_id
  ),
  default_wheel_size = (
    SELECT CASE
      WHEN lower(m.model) = 'model 3'
        AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN 20
      WHEN lower(m.model) = 'model 3' THEN 18

      WHEN lower(m.model) = 'model y' AND year BETWEEN 2020 AND 2024
        AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN 21
      WHEN lower(m.model) = 'model y' AND year BETWEEN 2020 AND 2024 THEN 19

      WHEN lower(m.model) = 'model y' AND year >= 2025
        AND lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN 21
      WHEN lower(m.model) = 'model y' AND year >= 2025
        AND (lower(COALESCE(m.trim,'')) LIKE '%long range%'
          OR lower(COALESCE(m.trim,'')) LIKE '%premium%') THEN 19
      WHEN lower(m.model) = 'model y' AND year >= 2025
        AND (lower(COALESCE(m.trim,'')) LIKE '%rwd%'
          OR lower(COALESCE(m.trim,'')) LIKE '%standard%') THEN 18

      WHEN lower(m.model) = 'model s' THEN 19
      WHEN lower(m.model) = 'model x' THEN 20
      ELSE default_wheel_size
    END
    FROM vehicle_models m
    WHERE m.id = vehicle_year_specs.vehicle_model_id
  )
WHERE EXISTS (
  SELECT 1
  FROM vehicle_models m
  WHERE m.id = vehicle_year_specs.vehicle_model_id
    AND lower(m.brand) = 'tesla'
    AND lower(m.model) IN ('model 3','model y','model s','model x')
    AND (
      (lower(m.model) = 'model 3' AND year BETWEEN 2018 AND 2026)
      OR (lower(m.model) = 'model y' AND year BETWEEN 2020 AND 2026)
      OR (lower(m.model) = 'model s' AND year BETWEEN 2013 AND 2026)
      OR (lower(m.model) = 'model x' AND year BETWEEN 2016 AND 2026)
    )
);
