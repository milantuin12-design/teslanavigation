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
  return (value ?? "")
    .replace(/\b(?:19|20)\d{2}\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Sleutel zoals gebruikt in de routeplanner (zonder jaartallen in de naam). */
export function vehicleKey(v: Pick<VehicleModel, "model" | "trim">): string {
  return [cleanVehicleName(v.model), cleanVehicleName(v.trim)].filter(Boolean).join(" ");
}

export function vehicleLabel(v: VehicleModel): string {
  const parts = [v.brand, vehicleKey(v)];
  return parts.filter(Boolean).join(" ");
}

/**
 * Select the year-spec row from the vehicle generation that was actually
 * produced in the requested model year. Older catalog rows can contain
 * backfilled year specs, so filtering on the spec year alone is not enough.
 */
/** Een jaarspecificatie telt als profiel zodra ten minste één bruikbare adminwaarde is ingevuld. */
export function hasAnyVehicleProfile(
  vehicle: Pick<
    VehicleModel,
    | "batteryKWh"
    | "usableKWh"
    | "rangeKm"
    | "summerRangeKm"
    | "winterRangeKm"
    | "summerConsumptionKWh100"
    | "consumptionKWh100"
    | "winterConsumptionKWh100"
    | "maxChargeKw"
  >,
): boolean {
  return [
    vehicle.batteryKWh,
    vehicle.usableKWh,
    vehicle.rangeKm,
    vehicle.summerRangeKm,
    vehicle.winterRangeKm,
    vehicle.summerConsumptionKWh100,
    vehicle.consumptionKWh100,
    vehicle.winterConsumptionKWh100,
    vehicle.maxChargeKw,
  ].some((value) => typeof value === "number" && Number.isFinite(value) && value > 0);
}

export function hasSeasonalRangeProfile(
  vehicle: Pick<VehicleModel, "summerRangeKm" | "winterRangeKm">,
): boolean {
  return [vehicle.summerRangeKm, vehicle.winterRangeKm].some(
    (value) => typeof value === "number" && Number.isFinite(value) && value > 0,
  );
}

/**
 * Select the closest year row with a real seasonal practice-range profile.
 * Rows containing only battery/consumption/WLTP values must never override
 * the nearest year that has an administrator-entered summer or winter range.
 */
export function selectVehicleYearSpec(
  models: VehicleModel[],
  modelYear: number,
): VehicleModel | null {
  const matchesProductionGeneration = (vehicle: VehicleModel) =>
    (vehicle.productionYearFrom == null || modelYear >= vehicle.productionYearFrom) &&
    (vehicle.productionYearTo == null || modelYear <= vehicle.productionYearTo);
  const matchesSpecYear = (vehicle: VehicleModel) =>
    (vehicle.yearFrom == null || modelYear >= vehicle.yearFrom) &&
    (vehicle.yearTo == null || modelYear <= vehicle.yearTo);
  const hasAnySavedSpec = (vehicle: VehicleModel) =>
    [
      vehicle.batteryKWh,
      vehicle.usableKWh,
      vehicle.rangeKm,
      vehicle.summerRangeKm,
      vehicle.winterRangeKm,
      vehicle.summerConsumptionKWh100,
      vehicle.consumptionKWh100,
      vehicle.winterConsumptionKWh100,
      vehicle.maxChargeKw,
    ].some((value) => typeof value === "number" && Number.isFinite(value) && value > 0);
  const profileCompleteness = (vehicle: VehicleModel) => {
    const seasonal = [
      vehicle.summerRangeKm,
      vehicle.winterRangeKm,
      vehicle.summerConsumptionKWh100,
      vehicle.winterConsumptionKWh100,
    ].filter((value) => typeof value === "number" && Number.isFinite(value) && value > 0).length;
    const technical = [vehicle.batteryKWh, vehicle.usableKWh, vehicle.maxChargeKw].filter(
      (value) => typeof value === "number" && Number.isFinite(value) && value > 0,
    ).length;
    const wltp =
      typeof vehicle.rangeKm === "number" && Number.isFinite(vehicle.rangeKm) && vehicle.rangeKm > 0
        ? 1
        : 0;
    // Real-world seasonal fields outrank indicative WLTP data when duplicate
    // year rows exist for the same compact Tesla trim.
    return seasonal * 100 + technical * 10 + wltp;
  };
  const distanceSort = (rows: VehicleModel[]) =>
    [...rows].sort((a, b) => {
      const aYear = a.yearFrom ?? a.yearTo ?? modelYear;
      const bYear = b.yearFrom ?? b.yearTo ?? modelYear;
      const distance = Math.abs(aYear - modelYear) - Math.abs(bYear - modelYear);
      if (distance !== 0) return distance;
      const aGenerationMatch = matchesProductionGeneration(a);
      const bGenerationMatch = matchesProductionGeneration(b);
      if (aGenerationMatch !== bGenerationMatch) return aGenerationMatch ? -1 : 1;
      const completeness = profileCompleteness(b) - profileCompleteness(a);
      if (completeness !== 0) return completeness;
      return bYear - aYear;
    });

  // Een expliciet jaarspecificatieprofiel is leidend. De grenzen op de
  // hoofdregel kunnen verkeerd of later aangepast zijn en mogen een exact
  // ingevuld jaarprofiel nooit wegdrukken.
  const populatedRows = models.filter(hasAnySavedSpec);
  if (!populatedRows.length) return models.length ? distanceSort(models)[0] : null;

  const exactRows = populatedRows.filter(matchesSpecYear);
  if (exactRows.length) {
    return (
      [...exactRows].sort((a, b) => {
        const completeness = profileCompleteness(b) - profileCompleteness(a);
        if (completeness !== 0) return completeness;
        const aGenerationMatch = matchesProductionGeneration(a);
        const bGenerationMatch = matchesProductionGeneration(b);
        if (aGenerationMatch !== bGenerationMatch) return aGenerationMatch ? -1 : 1;
        const aStart = a.productionYearFrom ?? -1;
        const bStart = b.productionYearFrom ?? -1;
        return bStart - aStart;
      })[0] ?? null
    );
  }

  // Bij ontbrekende exacte jaren wint het dichtstbijzijnde werkelijk
  // ingevulde profiel. Productiegrenzen van de hoofdregel zijn slechts
  // een tie-breaker en mogen oudere/nieuwere ingevulde jaren niet verbergen.
  return distanceSort(populatedRows)[0] ?? null;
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
