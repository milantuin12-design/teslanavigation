import { describe, expect, it } from "vitest";
import { passesCorridor } from "./tesla-utils";

// Route coordinates are [longitude, latitude].
const eastWestRoad: [number, number][] = [
  [4.0, 52.0],
  [4.5, 52.0],
  [5.0, 52.0],
];

describe("Langs punt-corridorcontrole", () => {
  it("accepteert een punt binnen de ingestelde afstand van de route", () => {
    expect(
      passesCorridor(eastWestRoad, {
        lat: 52.025,
        lng: 4.5,
        radiusKm: 3,
      }),
    ).toBe(true);
  });

  it("weigert een punt buiten de ingestelde afstand van de route", () => {
    expect(
      passesCorridor(eastWestRoad, {
        lat: 52.1,
        lng: 4.5,
        radiusKm: 5,
      }),
    ).toBe(false);
  });

  it("controleert de corridor tegen het volledige routeverloop, niet alleen het startpunt", () => {
    expect(
      passesCorridor(eastWestRoad, {
        lat: 52.025,
        lng: 4.95,
        radiusKm: 3,
      }),
    ).toBe(true);
  });

  it("weigert een lege of onbruikbare route", () => {
    expect(
      passesCorridor([], {
        lat: 52,
        lng: 4.5,
        radiusKm: 20,
      }),
    ).toBe(false);
  });
});
