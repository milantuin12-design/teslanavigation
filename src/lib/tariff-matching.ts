export function normalizeTariffMatch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * A bundled tariff match must be a complete name/token phrase.
 * Substring matching lets a short station such as "Ål" match "Ålesund".
 * `name` and `term` may be raw or already normalized; normalization is idempotent.
 */
export function matchesTariffTerm(name: string, term: string): boolean {
  const normalizedName = normalizeTariffMatch(name);
  const normalizedTerm = normalizeTariffMatch(term);
  if (!normalizedName || !normalizedTerm) return false;
  return normalizedName === normalizedTerm || ` ${normalizedName} `.includes(` ${normalizedTerm} `);
}
