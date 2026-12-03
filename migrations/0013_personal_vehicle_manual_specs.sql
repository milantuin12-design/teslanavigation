-- Additive personal-vehicle specification fields for manual vehicle profiles.
-- Existing vehicle rows and route-critical battery_kwh values remain untouched.
ALTER TABLE user_vehicles ADD COLUMN gross_battery_kwh REAL;
ALTER TABLE user_vehicles ADD COLUMN usable_battery_kwh REAL;
ALTER TABLE user_vehicles ADD COLUMN wltp_range_km REAL;
ALTER TABLE user_vehicles ADD COLUMN summer_range_km REAL;
ALTER TABLE user_vehicles ADD COLUMN winter_range_km REAL;
ALTER TABLE user_vehicles ADD COLUMN connectors_json TEXT NOT NULL DEFAULT '[]';
