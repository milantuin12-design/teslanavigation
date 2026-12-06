-- Explicit wheel-size matrix for every supported Tesla model year.
-- Values are based on Tesla NL price lists, Tesla factory owner manuals,
-- Tesla's official 2020-2024 Model Y wheel/tire packages, and the user's
-- confirmed 2025+ Juniper trim choices.
-- This migration updates ONLY existing vehicle_year_specs rows. It does not
-- insert or rename vehicle models, trims, users, chargers, or year specs.

WITH model3_rules(model, year, performance_sizes, other_sizes, performance_default, other_default) AS (
VALUES
  ('Model 3', 2018, '[20]', '[18,19]', 20, 18),
  ('Model 3', 2019, '[20]', '[18,19]', 20, 18),
  ('Model 3', 2020, '[20]', '[18,19]', 20, 18),
  ('Model 3', 2021, '[20]', '[18,19]', 20, 18),
  ('Model 3', 2022, '[20]', '[18,19]', 20, 18),
  ('Model 3', 2023, '[20]', '[18,19]', 20, 18),
  ('Model 3', 2024, '[20]', '[18,19]', 20, 18),
  ('Model 3', 2025, '[20]', '[18,19]', 20, 18),
  ('Model 3', 2026, '[20]', '[18,19]', 20, 18)
),
modely_rules(model, year, performance_sizes, long_range_sizes, rwd_sizes, other_sizes, performance_default, long_range_default, rwd_default) AS (
VALUES
  ('Model Y', 2020, '[21]', '[19,20]', '[19,20]', '[19,20]', 21, 19, 19),
  ('Model Y', 2021, '[21]', '[19,20]', '[19,20]', '[19,20]', 21, 19, 19),
  ('Model Y', 2022, '[21]', '[19,20]', '[19,20]', '[19,20]', 21, 19, 19),
  ('Model Y', 2023, '[21]', '[19,20]', '[19,20]', '[19,20]', 21, 19, 19),
  ('Model Y', 2024, '[21]', '[19,20]', '[19,20]', '[19,20]', 21, 19, 19)
),
model_s_rules(model, year, sizes, default_size) AS (
VALUES
  ('Model S', 2013, '[19,21]', 19),
  ('Model S', 2014, '[19,21]', 19),
  ('Model S', 2015, '[19,21]', 19),
  ('Model S', 2016, '[19,21]', 19),
  ('Model S', 2017, '[19,21]', 19),
  ('Model S', 2018, '[19,21]', 19),
  ('Model S', 2019, '[19,21]', 19),
  ('Model S', 2020, '[19,21]', 19),
  ('Model S', 2021, '[19,21]', 19),
  ('Model S', 2022, '[19,21]', 19),
  ('Model S', 2023, '[19,21]', 19),
  ('Model S', 2024, '[19,21]', 19),
  ('Model S', 2025, '[19,21]', 19),
  ('Model S', 2026, '[19,21]', 19)
),
model_x_rules(model, year, sizes, default_size) AS (
VALUES
  ('Model X', 2016, '[20,22]', 20),
  ('Model X', 2017, '[20,22]', 20),
  ('Model X', 2018, '[20,22]', 20),
  ('Model X', 2019, '[20,22]', 20),
  ('Model X', 2020, '[20,22]', 20),
  ('Model X', 2021, '[20,22]', 20),
  ('Model X', 2022, '[20,22]', 20),
  ('Model X', 2023, '[20,22]', 20),
  ('Model X', 2024, '[20,22]', 20),
  ('Model X', 2025, '[20,22]', 20),
  ('Model X', 2026, '[20,22]', 20)
)
UPDATE vehicle_year_specs
SET
  wheel_sizes = COALESCE((
    SELECT CASE
      WHEN lower(m.model) = 'model 3' THEN
        CASE WHEN lower(COALESCE(m.trim,'')) LIKE '%performance%'
          THEN r.performance_sizes ELSE r.other_sizes END
      WHEN lower(m.model) = 'model y' THEN
        CASE
          WHEN lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN y.performance_sizes
          WHEN y.year >= 2025 AND (
            lower(COALESCE(m.trim,'')) LIKE '%long range%'
            OR lower(COALESCE(m.trim,'')) LIKE '%premium%'
          ) THEN y.long_range_sizes
          WHEN y.year >= 2025 AND (
            lower(COALESCE(m.trim,'')) LIKE '%rwd%'
            OR lower(COALESCE(m.trim,'')) LIKE '%standard%'
          ) THEN y.rwd_sizes
          ELSE y.other_sizes
        END
      WHEN lower(m.model) = 'model s' THEN s.sizes
      WHEN lower(m.model) = 'model x' THEN x.sizes
      ELSE vehicle_year_specs.wheel_sizes
    END
    FROM vehicle_models m
    LEFT JOIN model3_rules r ON r.model = m.model AND r.year = vehicle_year_specs.year
    LEFT JOIN modely_rules y ON y.model = m.model AND y.year = vehicle_year_specs.year
    LEFT JOIN model_s_rules s ON s.model = m.model AND s.year = vehicle_year_specs.year
    LEFT JOIN model_x_rules x ON x.model = m.model AND x.year = vehicle_year_specs.year
    WHERE m.id = vehicle_year_specs.vehicle_model_id
      AND lower(m.brand) = 'tesla'
      AND lower(m.model) IN ('model 3','model y','model s','model x')
  ), COALESCE(wheel_sizes, '[]')),
  default_wheel_size = COALESCE((
    SELECT CASE
      WHEN lower(m.model) = 'model 3' THEN
        CASE WHEN lower(COALESCE(m.trim,'')) LIKE '%performance%'
          THEN r.performance_default ELSE r.other_default END
      WHEN lower(m.model) = 'model y' THEN
        CASE
          WHEN lower(COALESCE(m.trim,'')) LIKE '%performance%' THEN y.performance_default
          WHEN y.year >= 2025 AND (
            lower(COALESCE(m.trim,'')) LIKE '%long range%'
            OR lower(COALESCE(m.trim,'')) LIKE '%premium%'
          ) THEN y.long_range_default
          WHEN y.year >= 2025 AND (
            lower(COALESCE(m.trim,'')) LIKE '%rwd%'
            OR lower(COALESCE(m.trim,'')) LIKE '%standard%'
          ) THEN y.rwd_default
          ELSE 19
        END
      WHEN lower(m.model) = 'model s' THEN s.default_size
      WHEN lower(m.model) = 'model x' THEN x.default_size
      ELSE vehicle_year_specs.default_wheel_size
    END
    FROM vehicle_models m
    LEFT JOIN model3_rules r ON r.model = m.model AND r.year = vehicle_year_specs.year
    LEFT JOIN modely_rules y ON y.model = m.model AND y.year = vehicle_year_specs.year
    LEFT JOIN model_s_rules s ON s.model = m.model AND s.year = vehicle_year_specs.year
    LEFT JOIN model_x_rules x ON x.model = m.model AND x.year = vehicle_year_specs.year
    WHERE m.id = vehicle_year_specs.vehicle_model_id
      AND lower(m.brand) = 'tesla'
      AND lower(m.model) IN ('model 3','model y','model s','model x')
  ), default_wheel_size)
WHERE EXISTS (
  SELECT 1 FROM vehicle_models m
  WHERE m.id = vehicle_year_specs.vehicle_model_id
    AND lower(m.brand) = 'tesla'
    AND (
      (lower(m.model) = 'model 3' AND vehicle_year_specs.year BETWEEN 2018 AND 2026)
      OR (lower(m.model) = 'model y' AND vehicle_year_specs.year BETWEEN 2020 AND 2026)
      OR (lower(m.model) = 'model s' AND vehicle_year_specs.year BETWEEN 2013 AND 2026)
      OR (lower(m.model) = 'model x' AND vehicle_year_specs.year BETWEEN 2016 AND 2026)
    )
);
