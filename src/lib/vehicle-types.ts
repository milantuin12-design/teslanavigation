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
/** Een jaarspecificatie telt als profiel zodra ten minste één bruikbare adminwaarde is ingevuld. */
export function hasAnyVehicleProfile(vehicle: Pick<VehicleModel, "batteryKWh" | "usableKWh" | "rangeKm" | "summerRangeKm" | "winterRangeKm" | "summerConsumptionKWh100" | "consumptionKWh100" | "winterConsumptionKWh100" | "maxChargeKw" | "wheelSizes" | "defaultWheelSize">): boolean {
  return [vehicle.batteryKWh, vehicle.usableKWh, vehicle.rangeKm, vehicle.summerRangeKm,
    vehicle.winterRangeKm, vehicle.summerConsumptionKWh100, vehicle.consumptionKWh100,
    vehicle.winterConsumptionKWh100, vehicle.maxChargeKw, vehicle.defaultWheelSize]
    .some((value) => typeof value === "number" && Number.isFinite(value) && value > 0)
    || (Array.isArray(vehicle.wheelSizes) && vehicle.wheelSizes.length > 0);
}

export function hasSeasonalRangeProfile(vehicle: Pick<VehicleModel, "summerRangeKm" | "winterRangeKm">): boolean {
  return [vehicle.summerRangeKm, vehicle.winterRangeKm]
    .some((value) => typeof value === "number" && Number.isFinite(value) && value > 0);
}

/**
 * Select the closest year row with a real seasonal practice-range profile.
 * Rows containing only battery/consumption/WLTP values must never override
 * the nearest year that has an administrator-entered summer or winter range.
 */
export function selectVehicleYearSpec(models: VehicleModel[], modelYear: number): VehicleModel | null {
  const matchesProductionGeneration = (vehicle: VehicleModel) =>
    (vehicle.productionYearFrom == null || modelYear >= vehicle.productionYearFrom)
    && (vehicle.productionYearTo == null || modelYear <= vehicle.productionYearTo);
  const matchesSpecYear = (vehicle: VehicleModel) =>
    (vehicle.yearFrom == null || modelYear >= vehicle.yearFrom)
    && (vehicle.yearTo == null || modelYear <= vehicle.yearTo);
  const hasAnySavedSpec = (vehicle: VehicleModel) =>
    [vehicle.batteryKWh, vehicle.usableKWh, vehicle.rangeKm, vehicle.summerRangeKm,
      vehicle.winterRangeKm, vehicle.summerConsumptionKWh100, vehicle.consumptionKWh100,
      vehicle.winterConsumptionKWh100, vehicle.maxChargeKw, vehicle.defaultWheelSize]
      .some((value) => typeof value === "number" && Number.isFinite(value) && value > 0)
      || (Array.isArray(vehicle.wheelSizes) && vehicle.wheelSizes.length > 0);
  const sortByGeneration = (rows: VehicleModel[]) => [...rows].sort((a, b) => {
    const aStart = a.productionYearFrom ?? -1;
    const bStart = b.productionYearFrom ?? -1;
    if (aStart !== bStart) return bStart - aStart;
    const aSpan = (a.productionYearTo ?? 2100) - (a.productionYearFrom ?? 1900);
    const bSpan = (b.productionYearTo ?? 2100) - (b.productionYearFrom ?? 1900);
    return aSpan - bSpan;
  });
  const distanceSort = (rows: VehicleModel[]) => [...rows].sort((a, b) => {
    const aYear = a.yearFrom ?? a.yearTo ?? modelYear;
    const bYear = b.yearFrom ?? b.yearTo ?? modelYear;
    const distance = Math.abs(aYear - modelYear) - Math.abs(bYear - modelYear);
    if (distance !== 0) return distance;
    return bYear - aYear;
  });

  // Elk ingevuld jaarspecificatieprofiel telt mee: een profiel met accu,
  // verbruik of laadvermogen mag niet worden weggefilterd omdat zomer-/winter-
  // bereik leeg is. Dat veroorzaakte dat een ouder exact profiel werd genegeerd
  // zodra ergens in dezelfde uitvoering een seizoensbereik was ingevuld.
  const populatedRows = models.filter(hasAnySavedSpec);
  if (!populatedRows.length) return models.length ? sortByGeneration(models)[0] : null;

  // Het exacte bouwjaar heeft altijd voorrang op een ander jaar. De
  // productiegrenzen van de hoofdregel mogen een expliciet ingevuld profieljaar
  // niet overrulen (bijv. 2021 onder een hoofdregel die vanaf 2026 staat).
  const exactRows = populatedRows.filter(matchesSpecYear);
  if (exactRows.length) {
    const exactGenerationRows = exactRows.filter(matchesProductionGeneration);
    return sortByGeneration(exactGenerationRows.length ? exactGenerationRows : exactRows)[0] ?? null;
  }

  // Alleen als het exacte jaar ontbreekt, kies een ingevuld profiel uit de
  // juiste generatie en daarna het dichtstbijzijnde bouwjaar. Een seizoens-
  // bereik is geen voorwaarde om een adminprofiel te mogen gebruiken.
  const generationRows = populatedRows.filter(matchesProductionGeneration);
  const pool = generationRows.length ? generationRows : populatedRows;
  return distanceSort(pool)[0] ?? null;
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
