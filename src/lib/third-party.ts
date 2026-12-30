import type { Supercharger } from "./tesla-types";

const cache = new Map<string, Supercharger>();

/**
 * Zoekt de echte naam/exploitant van een (niet-Tesla) laadpaal op die plek via OpenStreetMap.
 * Faalt dit, dan krijg je een nette fallback met het adres van de tussenstop — nooit een crash.
 */
export async function lookupThirdPartyCharger(
  lat: number,
  lng: number,
  label: string,
): Promise<Supercharger> {
  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const fallback: Supercharger = {
    name: label ? label.split(",")[0] : "Laadpunt",
    city: label?.split(",")[1]?.trim(),
    lat,
    lng,
    maxSpeedKw: 50,
    status: "operational",
    ownerName: "Lader van derden",
  };
  try {
    const q = `[out:json][timeout:4];node(around:400,${lat},${lng})[amenity=charging_station];out 5;`;
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(
      `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(q)}`,
      { signal: controller.signal },
    );
    clearTimeout(t);
    if (!res.ok) return fallback;
    const data = await res.json();
    const nodes: { lat: number; lon: number; tags?: Record<string, string> }[] =
      data?.elements ?? [];
    if (nodes.length === 0) {
      cache.set(key, fallback);
      return fallback;
    }
    const n = nodes[0];
    const tags = n.tags ?? {};
    const kwMatch = Object.entries(tags)
      .find(([k]) => /output$/.test(k))?.[1]
      ?.match(/(\d+(?:\.\d+)?)\s*kW/i);
    const operator = tags.operator || tags.network || tags.brand;
    const charger: Supercharger = {
      name: tags.name || (operator ? `${operator} laadpunt` : fallback.name),
      city: tags["addr:city"] || fallback.city,
      lat: n.lat,
      lng: n.lon,
      maxSpeedKw: kwMatch ? Math.round(parseFloat(kwMatch[1])) : 50,
      totalStalls: tags.capacity ? parseInt(tags.capacity) || undefined : undefined,
      status: "operational",
      ownerName: operator ? `${operator} (lader van derden)` : "Lader van derden",
    };
    cache.set(key, charger);
    return charger;
  } catch {
    return fallback;
  }
}

const routeCache = new Map<string, Supercharger[]>();

/**
 * Finds public CCS charging locations along a road route using OpenStreetMap.
 * Sampling is deliberately bounded to keep long cross-border trips practical.
 */
export async function findThirdPartyCcsChargersAlongRoute(
  coordinates: [number, number][],
): Promise<Supercharger[]> {
  if (coordinates.length < 2) return [];
  const cacheKey = `${coordinates[0][0].toFixed(1)},${coordinates[0][1].toFixed(1)}:${coordinates[coordinates.length - 1][0].toFixed(1)},${coordinates[coordinates.length - 1][1].toFixed(1)}`;
  const cached = routeCache.get(cacheKey);
  if (cached) return cached;

  const haversine = (a: [number, number], b: [number, number]) => {
    const rad = Math.PI / 180;
    const dLat = (b[1] - a[1]) * rad;
    const dLng = (b[0] - a[0]) * rad;
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  };
  const samples: [number, number][] = [];
  let travelled = 0;
  let nextSample = 15;
  for (let i = 1; i < coordinates.length; i++) {
    const previous = coordinates[i - 1];
    const current = coordinates[i];
    travelled += haversine(previous, current);
    if (travelled >= nextSample) {
      samples.push(current);
      nextSample = travelled + 30;
    }
  }
  samples.push(coordinates[coordinates.length - 1]);
  const bounded = samples
    .filter((_, i) => i % Math.max(1, Math.ceil(samples.length / 45)) === 0)
    .slice(0, 45);

  // Lange Europese routes mogen niet afhangen van één zware Overpass-aanvraag.
  // Verdeel de route in kleine stukken en probeer bij een time-out een publieke mirror.
  const batches: [number, number][][] = [];
  for (let i = 0; i < bounded.length; i += 15) batches.push(bounded.slice(i, i + 15));
  const endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
  ];
  const fetchBatch = async (batch: [number, number][]) => {
    const clauses = batch
      .map(
        ([lng, lat]) =>
          `node(around:18000,${lat.toFixed(5)},${lng.toFixed(5)})[amenity=charging_station];`,
      )
      .join("");
    const query = `[out:json][timeout:10];(${clauses});out body;`;
    for (const endpoint of endpoints) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 11000);
      try {
        const response = await fetch(`${endpoint}?data=${encodeURIComponent(query)}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) continue;
        const data = await response.json();
        if (Array.isArray(data?.elements)) return data.elements;
      } catch {
        // Probeer de volgende openbare Overpass-mirror.
      } finally {
        clearTimeout(timeout);
      }
    }
    return null;
  };

  try {
    const batchResults = await Promise.all(batches.map(fetchBatch));
    const successfulBatches = batchResults.filter((items): items is any[] => items !== null);
    if (successfulBatches.length === 0) return [];
    const elements = successfulBatches.flat();
    const seen = new Set<string>();
    const chargers: Supercharger[] = elements.flatMap(
      (element: {
        type?: string;
        id?: number;
        lat?: number;
        lon?: number;
        tags?: Record<string, string>;
      }) => {
        if (typeof element.lat !== "number" || typeof element.lon !== "number") return [];
        const tags = element.tags ?? {};
        if (/private|customers|permit/i.test(tags.access ?? "")) return [];
        const connectorValues = Object.entries(tags)
          .filter(([key]) => /socket:.*:type|socket:ccs|charging_station:output/i.test(key))
          .map(([, value]) => value.toLowerCase());
        const ccs = connectorValues.some((value) => /ccs|combo|iec.?62196.?3/i.test(value));
        if (!ccs) return [];
        const identity = `${element.lat.toFixed(4)},${element.lon.toFixed(4)}`;
        if (seen.has(identity)) return [];
        seen.add(identity);
        const output =
          Object.entries(tags).find(([key]) =>
            /socket:.*:output|charging_station:output/i.test(key),
          )?.[1] ?? "";
        const powerMatch = output.match(/(\d+(?:\.\d+)?)\s*kW/i);
        const maxSpeedKw = powerMatch ? Math.round(Number(powerMatch[1])) : 50;
        const operator = tags.operator || tags.network || tags.brand || "Publieke aanbieder";
        return [
          {
            id: `osm-ccs-${element.id ?? identity.replace(",", "-")}`,
            name: tags.name || `${operator} CCS`,
            city: tags["addr:city"],
            lat: element.lat,
            lng: element.lon,
            maxSpeedKw: Math.max(50, maxSpeedKw),
            totalStalls: tags.capacity
              ? Number.parseInt(tags.capacity, 10) || undefined
              : undefined,
            connectors: ["CCS"],
            status: "operational" as const,
            ownerName: `${operator} (publieke CCS-lader)`,
            dataSource: "automatic" as const,
          },
        ];
      },
    );
    // Cache alleen een echte respons; een complete providerstoring mag een volgende
    // routepoging niet vastzetten op een lege laadpuntenlijst.
    routeCache.set(cacheKey, chargers);
    return chargers;
  } catch {
    return [];
  }
}
