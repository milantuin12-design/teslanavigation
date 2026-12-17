import { describe, expect, it } from "vitest";
import { formatNavigationDistance, speedConsumptionFactor } from "./navigation-utils";

describe("formatNavigationDistance", () => {
  it.each([
    [61_200, "61 km"],
    [10_000, "10 km"],
    [9_990, "9,9 km"],
    [9_800, "9,8 km"],
    [1_000, "1,0 km"],
    [999, "900 m"],
    [850, "750 m"],
    [700, "625 m"],
    [480, "450 m"],
    [340, "300 m"],
    [180, "150 m"],
    [90, "75 m"],
    [40, "25 m"],
    [15, "NU"],
  ])("formats %i meters", (meters, expected) => {
    expect(formatNavigationDistance(meters)).toBe(expected);
  });
});

describe("speedConsumptionFactor", () => {
  it("uses the planned consumption at the reference speed", () => {
    expect(speedConsumptionFactor(90, 90)).toBeCloseTo(1);
  });
  it("increases energy use when driving faster than planned", () => {
    expect(speedConsumptionFactor(120, 90)).toBeGreaterThan(1);
  });
  it("does not change the range estimate while stationary", () => {
    expect(speedConsumptionFactor(0, 90)).toBe(1);
    expect(speedConsumptionFactor(2, 90)).toBe(1);
  });
  it("increases consumption when driving 130 km/h on a 100 km/h reference route", () => {
    expect(speedConsumptionFactor(130, 100)).toBeGreaterThan(1.25);
  });
});
