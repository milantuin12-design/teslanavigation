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

  it('falls back to the nearest populated seasonal profile when generation metadata is incomplete', () => {
    const earlier = spec({ id: '2019', yearFrom: 2019, yearTo: 2019, productionYearFrom: 2018, productionYearTo: 2022, summerRangeKm: 350 });
    const later = spec({ id: '2022', yearFrom: 2022, yearTo: 2022, productionYearFrom: 2018, productionYearTo: 2022, summerRangeKm: 410 });
    expect(selectVehicleYearSpec([earlier, later], 2021)?.id).toBe('2022');
  });

  it('does not fall back to a generic row when no year profiles exist', () => {
    const onlyRow = spec({ id: '2025', yearFrom: 2025, yearTo: 2025, summerRangeKm: null, winterRangeKm: null });
    expect(selectVehicleYearSpec([onlyRow], 2024)?.id).toBe('2025');
  });
});
