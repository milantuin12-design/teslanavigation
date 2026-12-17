-- The published Model Y Long Range AWD catalogue has a real, populated
-- 2021 year-spec row. Keep the parent model's first year aligned with the
-- earliest entered year profile so admin metadata cannot claim 2022 onward.
UPDATE vehicle_models
SET year_from = 2021,
    updated_at = CURRENT_TIMESTAMP
WHERE id = 'tesla-default-model-y-lr-awd'
  AND brand = 'Tesla'
  AND model = 'Model Y'
  AND trim = 'Long Range AWD'
  AND year_from > 2021
  AND EXISTS (
    SELECT 1
    FROM vehicle_year_specs s
    WHERE s.vehicle_model_id = vehicle_models.id
      AND s.year = 2021
      AND (
        s.battery_kwh IS NOT NULL
        OR s.usable_kwh IS NOT NULL
        OR s.range_km IS NOT NULL
        OR s.summer_range_km IS NOT NULL
        OR s.winter_range_km IS NOT NULL
        OR s.summer_consumption_kwh100 IS NOT NULL
        OR s.winter_consumption_kwh100 IS NOT NULL
        OR s.max_charge_kw IS NOT NULL
      )
  );
