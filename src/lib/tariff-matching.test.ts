import { describe, expect, it } from "vitest";
import { matchesTariffTerm, normalizeTariffMatch } from "./tariff-matching";

describe("Supercharger tariff matching", () => {
  it("normalizes accents and matches a full place name", () => {
    expect(matchesTariffTerm("Tesla Supercharger Ål, Norway", "ål")).toBe(true);
    expect(
      matchesTariffTerm("Tesla Supercharger Ålesund Breivika, Norway", "Ålesund – Breivika"),
    ).toBe(true);
  });

  it("does not match short location names inside another place name", () => {
    expect(matchesTariffTerm("Tesla Supercharger Ålesund Breivika, Norway", "ål")).toBe(false);
    expect(matchesTariffTerm("Wavre, Belgium", "al")).toBe(false);
  });

  it("matches complete multi-word place names as a phrase", () => {
    expect(matchesTariffTerm("Tesla Supercharger Berlin Süd, Germany", "Berlin Süd")).toBe(true);
    expect(matchesTariffTerm("Tesla Supercharger Berlin Süd, Germany", "Berlin")).toBe(true);
  });

  it("keeps country matching normalization consistent", () => {
    expect(normalizeTariffMatch("Czech Republic")).toBe("czech republic");
    expect(normalizeTariffMatch("Ål")).toBe("al");
  });
});
