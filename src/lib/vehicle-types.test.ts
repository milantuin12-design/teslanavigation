import { describe, expect, it } from "vitest";
import { hasSeasonalRangeProfile, selectVehicleYearSpec, type VehicleModel } from "./vehicle-types";

function spec(overrides: Partial<VehicleModel>): VehicleModel {
  return {
    id: "vehicle",
    brand: "Tesla",
    model: "Model Y",
    trim: "Long Range AWD",
    yearFrom: 2025,
    yearTo: 2025,
    productionYearFrom: 2020,
    productionYearTo: 2024,
    wheelSizes: [19, 20],
    defaultWheelSize: 19,
    connectors: ["CCS"],
    published: true,
    ...overrides,
  };
}

describe("selectVehicleYearSpec", () => {
  it("selects the exact production generation instead of an older backfilled year row", () => {
    const older = spec({
      id: "legacy",
      yearFrom: 2025,
      yearTo: 2025,
      productionYearFrom: 2020,
      productionYearTo: 2024,
      wheelSizes: [19, 20],
    });
    const juniper = spec({
      id: "juniper",
      yearFrom: 2025,
      yearTo: 2025,
      productionYearFrom: 2025,
      productionYearTo: 2025,
      wheelSizes: [19, 20],
    });
    expect(selectVehicleYearSpec([older, juniper], 2025)?.id).toBe("juniper");
  });

  it("does not select a generation whose production period ended before the requested year", () => {
    const expired = spec({
      id: "expired",
      yearFrom: 2026,
      yearTo: 2026,
      productionYearFrom: 2020,
      productionYearTo: 2024,
    });
    const current = spec({
      id: "current",
      yearFrom: 2026,
      yearTo: 2026,
      productionYearFrom: 2026,
      productionYearTo: 2026,
      wheelSizes: [18, 19],
    });
    expect(selectVehicleYearSpec([expired, current], 2026)?.id).toBe("current");
  });

  it("falls back to the nearest populated seasonal profile when generation metadata is incomplete", () => {
    const earlier = spec({
      id: "2019",
      yearFrom: 2019,
      yearTo: 2019,
      productionYearFrom: 2018,
      productionYearTo: 2022,
      summerRangeKm: 350,
    });
    const later = spec({
      id: "2022",
      yearFrom: 2022,
      yearTo: 2022,
      productionYearFrom: 2018,
      productionYearTo: 2022,
      summerRangeKm: 410,
    });
    expect(selectVehicleYearSpec([earlier, later], 2021)?.id).toBe("2022");
  });

  it("skips an exact-year row with no range and selects the nearest populated profile", () => {
    const emptyExact = spec({
      id: "empty-2019",
      yearFrom: 2019,
      yearTo: 2019,
      productionYearFrom: 2018,
      productionYearTo: 2022,
      summerRangeKm: null,
      winterRangeKm: null,
    });
    const populated = spec({
      id: "profile-2019",
      yearFrom: 2019,
      yearTo: 2019,
      productionYearFrom: 2018,
      productionYearTo: 2022,
      summerRangeKm: 320,
    });
    expect(selectVehicleYearSpec([emptyExact, populated], 2019)?.id).toBe("profile-2019");
  });

  it("uses the nearest populated profile instead of an empty exact-year row", () => {
    const emptyExact = spec({
      id: "empty-2020",
      yearFrom: 2020,
      yearTo: 2020,
      productionYearFrom: 2018,
      productionYearTo: 2022,
      summerRangeKm: null,
      winterRangeKm: null,
    });
    const profile2019 = spec({
      id: "profile-2019",
      yearFrom: 2019,
      yearTo: 2019,
      productionYearFrom: 2018,
      productionYearTo: 2022,
      summerRangeKm: 320,
    });
    const profile2022 = spec({
      id: "profile-2022",
      yearFrom: 2022,
      yearTo: 2022,
      productionYearFrom: 2018,
      productionYearTo: 2022,
      summerRangeKm: 390,
    });
    expect(selectVehicleYearSpec([emptyExact, profile2019, profile2022], 2020)?.id).toBe(
      "profile-2019",
    );
  });

  it("uses the exact-year consumption profile instead of ignoring it for a seasonal profile from another year", () => {
    const exactConsumptionOnly = spec({
      id: "model-3-rwd-2020",
      yearFrom: 2020,
      yearTo: 2020,
      productionYearFrom: 2019,
      productionYearTo: 2022,
      summerRangeKm: null,
      winterRangeKm: null,
      summerConsumptionKWh100: 14.8,
      winterConsumptionKWh100: 19.2,
      batteryKWh: 55,
    });
    const range2019 = spec({
      id: "model-3-rwd-2019",
      yearFrom: 2019,
      yearTo: 2019,
      productionYearFrom: 2019,
      productionYearTo: 2022,
      summerRangeKm: 360,
      winterRangeKm: 280,
    });
    const range2022 = spec({
      id: "model-3-rwd-2022",
      yearFrom: 2022,
      yearTo: 2022,
      productionYearFrom: 2019,
      productionYearTo: 2022,
      summerRangeKm: 410,
      winterRangeKm: 330,
    });
    expect(selectVehicleYearSpec([exactConsumptionOnly, range2019, range2022], 2020)?.id).toBe(
      "model-3-rwd-2020",
    );
  });

  it("does not discard a 2021 admin profile merely because a different generation has a seasonal range profile", () => {
    const entered2021 = spec({
      id: "model-y-awd-2021",
      yearFrom: 2021,
      yearTo: 2021,
      productionYearFrom: 2026,
      productionYearTo: 2026,
      summerRangeKm: null,
      winterRangeKm: null,
      batteryKWh: 82,
      usableKWh: 77,
      summerConsumptionKWh100: 16.4,
      winterConsumptionKWh100: 21.2,
    });
    const juniper2026 = spec({
      id: "model-y-awd-2026",
      yearFrom: 2026,
      yearTo: 2026,
      productionYearFrom: 2026,
      productionYearTo: 2026,
      summerRangeKm: 470,
      winterRangeKm: 360,
    });
    expect(selectVehicleYearSpec([juniper2026, entered2021], 2021)?.id).toBe("model-y-awd-2021");
  });

  it("uses the nearest earlier or later seasonal profile when a requested year is skipped", () => {
    const range2019 = spec({
      id: "range-2019",
      yearFrom: 2019,
      yearTo: 2019,
      productionYearFrom: 2019,
      productionYearTo: 2022,
      summerRangeKm: 360,
    });
    const range2022 = spec({
      id: "range-2022",
      yearFrom: 2022,
      yearTo: 2022,
      productionYearFrom: 2019,
      productionYearTo: 2022,
      summerRangeKm: 410,
    });
    expect(selectVehicleYearSpec([range2019, range2022], 2021)?.id).toBe("range-2022");
  });

  it("prefers the fullest user-entered exact-year profile over a seeded duplicate from matching parent years", () => {
    const seededRow = spec({
      id: "seed-2021",
      yearFrom: 2021,
      yearTo: 2021,
      productionYearFrom: 2020,
      productionYearTo: 2026,
      batteryKWh: 82,
      usableKWh: 72,
      rangeKm: 500,
      summerRangeKm: null,
      winterRangeKm: null,
      summerConsumptionKWh100: null,
      winterConsumptionKWh100: null,
    });
    const adminRow = spec({
      id: "admin-2021",
      yearFrom: 2021,
      yearTo: 2021,
      productionYearFrom: 2026,
      productionYearTo: 2026,
      batteryKWh: 82,
      usableKWh: 72,
      summerRangeKm: 430,
      winterRangeKm: 330,
      summerConsumptionKWh100: 16.4,
      winterConsumptionKWh100: 21.2,
    });
    expect(selectVehicleYearSpec([seededRow, adminRow], 2021)?.id).toBe("admin-2021");
  });

  it("uses the nearest entered year even when its parent production years are wrong", () => {
    const admin2021 = spec({
      id: "admin-2021",
      yearFrom: 2021,
      yearTo: 2021,
      productionYearFrom: 2026,
      productionYearTo: 2026,
      summerConsumptionKWh100: 16.4,
    });
    const seed2026 = spec({
      id: "seed-2026",
      yearFrom: 2026,
      yearTo: 2026,
      productionYearFrom: 2020,
      productionYearTo: 2026,
      summerConsumptionKWh100: 17.8,
    });
    expect(selectVehicleYearSpec([seed2026, admin2021], 2022)?.id).toBe("admin-2021");
  });

  it("uses an exact admin year profile even when the parent production start is later", () => {
    const entered2021 = spec({
      id: "admin-2021",
      yearFrom: 2021,
      yearTo: 2021,
      productionYearFrom: 2026,
      productionYearTo: 2026,
      summerRangeKm: 420,
      winterRangeKm: 330,
    });
    const parentYear2026 = spec({
      id: "admin-2026",
      yearFrom: 2026,
      yearTo: 2026,
      productionYearFrom: 2026,
      productionYearTo: 2026,
      summerRangeKm: 390,
      winterRangeKm: 300,
    });
    expect(selectVehicleYearSpec([parentYear2026, entered2021], 2021)?.id).toBe("admin-2021");
  });

  it("uses an exact year profile before a different year in a matching production generation", () => {
    const exact2021 = spec({
      id: "exact-2021",
      yearFrom: 2021,
      yearTo: 2021,
      productionYearFrom: 2026,
      productionYearTo: 2026,
      summerRangeKm: 420,
    });
    const near2022 = spec({
      id: "near-2022",
      yearFrom: 2022,
      yearTo: 2022,
      productionYearFrom: 2020,
      productionYearTo: 2026,
      summerRangeKm: 410,
    });
    expect(selectVehicleYearSpec([near2022, exact2021], 2021)?.id).toBe("exact-2021");
  });

  it("defines a profile year only when summer or winter practice range is entered", () => {
    expect(hasSeasonalRangeProfile(spec({ summerRangeKm: 360, winterRangeKm: null }))).toBe(true);
    expect(hasSeasonalRangeProfile(spec({ summerRangeKm: null, winterRangeKm: 280 }))).toBe(true);
    expect(
      hasSeasonalRangeProfile(
        spec({
          summerRangeKm: null,
          winterRangeKm: null,
          summerConsumptionKWh100: 14.8,
          batteryKWh: 55,
        }),
      ),
    ).toBe(false);
  });

  it("does not fall back to a generic row when no year profiles exist", () => {
    const onlyRow = spec({
      id: "2025",
      yearFrom: 2025,
      yearTo: 2025,
      summerRangeKm: null,
      winterRangeKm: null,
    });
    expect(selectVehicleYearSpec([onlyRow], 2024)?.id).toBe("2025");
  });
});
