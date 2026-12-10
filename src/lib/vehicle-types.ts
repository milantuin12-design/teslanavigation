export interface VehicleModel {
  id: string;
  brand: string;
  model: string;
  trim?: string | null;
  batteryKWh?: number | null;
  usableKWh?: number | null;
  rangeKm?: number | null;
  summerRangeKm?: number | null;
  winterRangeKm?: number | null;
  summerConsumptionKWh100?: number | null;
  consumptionKWh100?: number | null;
  winterConsumptionKWh100?: number | null;
  yearFrom?: number | null;
  yearTo?: number | null;
  productionYearFrom?: number | null;
  productionYearTo?: number | null;
  maxChargeKw?: number | null;
  wheelSizes?: number[];
  defaultWheelSize?: number | null;
  connectors: string[];
  imageUrl?: string | null;
  notes?: string | null;
  published: boolean;
}

/** Verwijder jaartallen uit model-/uitvoeringsnamen; het aparte bouwjaarveld bepaalt de variant. */
export function cleanVehicleName(value: string | null | undefined): string {
  return (value ?? "").replace(/\b(?:19|20)\d{2}\b/g, "").replace(/\s+/g, " ").trim();
}

/** Sleutel zoals gebruikt in de routeplanner (zonder jaartallen in de naam). */
export function vehicleKey(v: Pick<VehicleModel, 'model' | 'trim'>): string {
  return [cleanVehicleName(v.model), cleanVehicleName(v.trim)].filter(Boolean).join(" ");
}

export function vehicleLabel(v: VehicleModel): string {
  const parts = [v.brand, vehicleKey(v)];
  return parts.filter(Boolean).join(' ');
}

/**
 * Select the year-spec row from the vehicle generation that was actually
 * produced in the requested model year. Older catalog rows can contain
 * backfilled year specs, so filtering on the spec year alone is not enough.
 */
export function selectVehicleYearSpec(models: VehicleModel[], modelYear: number): VehicleModel | null {
  const matchesProductionGeneration = (vehicle: VehicleModel) =>
    (vehicle.productionYearFrom == null || modelYear >= vehicle.productionYearFrom)
    && (vehicle.productionYearTo == null || modelYear <= vehicle.productionYearTo);
  const matchesSpecYear = (vehicle: VehicleModel) =>
    (vehicle.yearFrom == null || modelYear >= vehicle.yearFrom)
    && (vehicle.yearTo == null || modelYear <= vehicle.yearTo);
  const sortByGeneration = (rows: VehicleModel[]) => [...rows].sort((a, b) => {
    const aStart = a.productionYearFrom ?? -1;
    const bStart = b.productionYearFrom ?? -1;
    if (aStart !== bStart) return bStart - aStart;
    const aSpan = (a.productionYearTo ?? 2100) - (a.productionYearFrom ?? 1900);
    const bSpan = (b.productionYearTo ?? 2100) - (b.productionYearFrom ?? 1900);
    return aSpan - bSpan;
  });

  const hasSeasonalProfile = (vehicle: VehicleModel) =>
    (vehicle.summerRangeKm ?? 0) > 0 || (vehicle.winterRangeKm ?? 0) > 0;

  // An exact year row is only authoritative when it contains a real seasonal
  // range profile. Empty year rows must never mask a populated profile row.
  const exactProfileRows = models.filter((vehicle) =>
    matchesSpecYear(vehicle) && matchesProductionGeneration(vehicle) && hasSeasonalProfile(vehicle),
  );
  if (exactProfileRows.length) return sortByGeneration(exactProfileRows)[0];

  // Prefer the nearest populated profile in the requested production
  // generation. Only use generic rows when this trim has no profiles at all.
  const profiledRows = models.filter(hasSeasonalProfile);
  const fallbackRows = profiledRows.length ? profiledRows : models;
  if (!fallbackRows.length) return null;

  const exactGenericRows = profiledRows.length
    ? []
    : models.filter((vehicle) => matchesSpecYear(vehicle) && matchesProductionGeneration(vehicle));
  if (exactGenericRows.length) return sortByGeneration(exactGenericRows)[0];

  const generationRows = fallbackRows.filter(matchesProductionGeneration);
  const pool = generationRows.length ? generationRows : fallbackRows;
  return [...pool].sort((a, b) => {
    const aYear = a.yearFrom ?? a.yearTo ?? modelYear;
    const bYear = b.yearFrom ?? b.yearTo ?? modelYear;
    const distance = Math.abs(aYear - modelYear) - Math.abs(bYear - modelYear);
    if (distance !== 0) return distance;
    return (b.productionYearFrom ?? -1) - (a.productionYearFrom ?? -1);
  })[0] ?? null;
}

export interface PlateLookupResult {
  found: boolean;
  plate: string;
  brand?: string;
  tradeName?: string;
  year?: number;
  /** Beste match uit de voertuigdatabase, indien gevonden. */
  matchedVehicleId?: string | null;
  message?: string;
}
