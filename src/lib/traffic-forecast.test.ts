import { describe, expect, it } from "vitest";
import type { Supercharger } from "./tesla-types";
import { createRegionalTrafficForecast, getTrafficForecastAt } from "./traffic-forecast";

describe("locatie- en vakantieprognose voor vrije Supercharger-laadplekken", () => {
  const network: Supercharger[] = [
    {
      id: "highway",
      name: "Autohof A7",
      city: "Autohof",
      country: "Germany",
      lat: 52.1,
      lng: 9.8,
      totalStalls: 16,
      status: "operational",
    },
    {
      id: "rural",
      name: "Regional Supercharger",
      city: "Kleindorp",
      country: "Germany",
      lat: 47.1,
      lng: 11.8,
      totalStalls: 32,
      status: "operational",
    },
  ];

  it("maakt verschillende verwachtingen voor verschillende locaties", () => {
    const highwayForecast = createRegionalTrafficForecast(network[0], network);
    const ruralForecast = createRegionalTrafficForecast(network[1], network);
    const arrival = new Date(2026, 6, 8, 13, 0);
    const highway = getTrafficForecastAt(highwayForecast, arrival);
    const rural = getTrafficForecastAt(ruralForecast, arrival);

    expect(highway).not.toBeNull();
    expect(rural).not.toBeNull();
    expect(highway!.level).toBeGreaterThan(rural!.level);
  });

  it("gebruikt het vakantieprofiel wanneer de vakantiemodus actief is", () => {
    const forecast = createRegionalTrafficForecast(network[0], network);
    const arrival = new Date(2026, 6, 8, 13, 0);
    const normal = getTrafficForecastAt(forecast, arrival);
    const holiday = getTrafficForecastAt(forecast, arrival, undefined, true);

    expect(holiday?.category).toBe("holiday");
    expect(holiday!.level).toBeGreaterThan(normal!.level);
  });
  it("weegt nabijgelegen alternatieve locaties mee op basis van hun laadcapaciteit", () => {
    const target: Supercharger = {
      id: "target", name: "Regional Supercharger", city: "Kleindorp",
      country: "Germany", lat: 50, lng: 10, totalStalls: 12, status: "operational",
    };
    const smallAlternative: Supercharger = {
      id: "small", name: "Regional Alternative", city: "Kleindorp",
      country: "Germany", lat: 50.08, lng: 10, totalStalls: 4, status: "operational",
    };
    const largeAlternative: Supercharger = { ...smallAlternative, id: "large", totalStalls: 40 };
    const arrival = new Date(2026, 6, 8, 13, 0);
    const withSmall = getTrafficForecastAt(createRegionalTrafficForecast(target, [target, smallAlternative]), arrival);
    const withLarge = getTrafficForecastAt(createRegionalTrafficForecast(target, [target, largeAlternative]), arrival);
    expect(withSmall).not.toBeNull();
    expect(withLarge).not.toBeNull();
    expect(withLarge!.level).toBeLessThan(withSmall!.level);
  });

});