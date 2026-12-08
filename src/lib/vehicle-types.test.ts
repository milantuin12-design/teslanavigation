import { describe, expect, it } from 'vitest';
import { selectVehicleYearSpec, type VehicleModel } from './vehicle-types';

function spec(overrides: Partial<VehicleModel>): VehicleModel {
  return {
    id: 'vehicle', brand: 'Tesla', model: 'Model Y', trim: 'Long Range AWD',
    yearFrom: 2025, yearTo: 2025, productionYearFrom: 2020, productionYearTo: 2024,
    wheelSizes: [19, 20], defaultWheelSize: 19, connectors: ['CCS'], published: true,
    ...overrides,
  };
}

describe('selectVehicleYearSpec', () => {
  it('selects the exact production generation instead of an older backfilled year row', () => {
    const older = spec({ id: 'legacy', yearFrom: 2025, yearTo: 2025, productionYearFrom: 2020, productionYearTo: 2024, wheelSizes: [19, 20] });
    const juniper = spec({ id: 'juniper', yearFrom: 2025, yearTo: 2025, productionYearFrom: 2025, productionYearTo: 2025, wheelSizes: [19, 20] });
    expect(selectVehicleYearSpec([older, juniper], 2025)?.id).toBe('juniper');
  });

  it('does not select a generation whose production period ended before the requested year', () => {
    const expired = spec({ id: 'expired', yearFrom: 2026, yearTo: 2026, productionYearFrom: 2020, productionYearTo: 2024 });
    const current = spec({ id: 'current', yearFrom: 2026, yearTo: 2026, productionYearFrom: 2026, productionYearTo: 2026, wheelSizes: [18, 19] });
    expect(selectVehicleYearSpec([expired, current], 2026)?.id).toBe('current');
  });

  it('returns no row instead of showing wheels from an expired generation', () => {
    const expired = spec({ id: 'expired', yearFrom: 2026, yearTo: 2026, productionYearFrom: 2020, productionYearTo: 2024 });
    expect(selectVehicleYearSpec([expired], 2026)).toBeNull();
  });

  it('returns no row when the selected model year has no year-specific data', () => {
    expect(selectVehicleYearSpec([spec({ yearFrom: 2025, yearTo: 2025 })], 2024)).toBeNull();
  });
});
