/** Compacte, monotone afstandsaftelling voor de navigatie-HUD. */
export function formatNavigationDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return "—";
  if (meters <= 15) return "NU";
  if (meters >= 10_000) return `${Math.round(meters / 1_000)} km`;
  if (meters >= 1_000) {
    const tenths = Math.floor(meters / 100) / 10;
    return `${tenths.toFixed(1).replace(".", ",")} km`;
  }
  const steps = [900, 750, 625, 500, 450, 400, 350, 300, 200, 150, 100, 75, 50, 25];
  const shown = steps.find((step) => meters >= step) ?? 25;
  return `${shown} m`;
}

/** Schat het extra energieverbruik per kilometer door sneller/langzamer rijden. */
export function speedConsumptionFactor(
  currentSpeedKmh: number | null,
  referenceSpeedKmh: number,
): number {
  if (currentSpeedKmh === null || !Number.isFinite(currentSpeedKmh) || currentSpeedKmh < 0)
    return 1;
  // GPS-ruis en stilstand (bijvoorbeeld wachten voor een verkeerslicht) mogen
  // de resterende actieradius niet kunstmatig veranderen.
  if (currentSpeedKmh <= 3.5) return 1;
  const reference =
    Number.isFinite(referenceSpeedKmh) && referenceSpeedKmh > 0
      ? Math.max(35, Math.min(120, referenceSpeedKmh))
      : 90;
  const ratio = currentSpeedKmh / reference;
  // Rolweerstand blijft bestaan bij lage rijsnelheid; luchtweerstand groeit kwadratisch.
  return Math.max(0.72, Math.min(1.8, 0.55 + 0.45 * ratio * ratio));
}
