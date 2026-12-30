import { createServerFn } from "@tanstack/react-start";
import { trafficInput, tollInput } from "./traffic.server";
import { getCloudflareEnv } from "./d1.server";

export type TrafficSegment = {
  /** Index in de polyline waar het trage stuk begint. */
  startIndex: number;
  /** Index in de polyline waar het trage stuk eindigt. */
  endIndex: number;
  severity: "slow" | "jam";
  /** Geschatte extra reistijd voor dit afzonderlijke knelpunt. */
  delayMin: number;
};

export type TrafficRoute = {
  coordinates: [number, number][];
  totalDistanceKm: number;
  totalTimeMin: number;
  /** Vertraging in minuten door verkeer t.o.v. vrije doorstroming. */
  delayMin: number;
  /** Stukken van de route met file of traag verkeer. */
  slowSegments: TrafficSegment[];
};

function tomtomApiKey(): string | undefined {
  const workerSecret = getCloudflareEnv().TOMTOM_API_KEY;
  if (typeof workerSecret === "string" && workerSecret.trim()) return workerSecret.trim();
  const processSecret =
    typeof process !== "undefined" ? process.env?.["TOMTOM_API_KEY"] : undefined;
  return processSecret?.trim() || undefined;
}

function trafficDistanceKm(a: [number, number], b: [number, number]): number {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLng = toRad(b[0] - a[0]);
  const lat1 = toRad(a[1]);
  const lat2 = toRad(b[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

type TomTomFlowPoint = {
  flowSegmentData?: { currentSpeed?: number; freeFlowSpeed?: number; confidence?: number };
};
type SamplePoint = { coordinate: [number, number]; routeIndex: number; distanceKm: number };

function sampleRoute(coordinates: [number, number][]): SamplePoint[] {
  const cumulative = [0];
  for (let i = 1; i < coordinates.length; i++)
    cumulative.push(cumulative[i - 1] + trafficDistanceKm(coordinates[i - 1], coordinates[i]));
  const measuredDistance = cumulative[cumulative.length - 1];
  if (!Number.isFinite(measuredDistance) || measuredDistance <= 0) return [];
  const count = Math.max(2, Math.min(80, Math.ceil(measuredDistance / 8) + 1));
  const samples: SamplePoint[] = [];
  let segmentIndex = 1;
  for (let n = 0; n < count; n++) {
    const target = (measuredDistance * n) / (count - 1);
    while (segmentIndex < cumulative.length - 1 && cumulative[segmentIndex] < target)
      segmentIndex++;
    const before = Math.max(0, segmentIndex - 1);
    const span = cumulative[segmentIndex] - cumulative[before];
    const fraction = span > 0 ? (target - cumulative[before]) / span : 0;
    const a = coordinates[before];
    const b = coordinates[segmentIndex];
    const coordinate: [number, number] = [
      a[0] + (b[0] - a[0]) * fraction,
      a[1] + (b[1] - a[1]) * fraction,
    ];
    if (
      !samples.length ||
      trafficDistanceKm(samples[samples.length - 1].coordinate, coordinate) > 0.5
    ) {
      samples.push({
        coordinate,
        routeIndex: fraction > 0.5 ? segmentIndex : before,
        distanceKm: target,
      });
    }
  }
  return samples;
}

/** Controleert alleen snelheid op de bestaande route; wegafsluitingen en werkzaamheden worden genegeerd. */
export const fetchTrafficRoutes = createServerFn({ method: "POST" })
  .inputValidator((raw: unknown) => trafficInput.parse(raw))
  .handler(async ({ data }): Promise<TrafficRoute[] | null> => {
    const key = tomtomApiKey();
    if (!key)
      throw new Error(
        "TOMTOM_API_KEY ontbreekt als Cloudflare Worker-secret. Voeg de TomTom-sleutel toe onder Settings → Variables and Secrets.",
      );
    const coordinates = data.routeCoordinates;
    if (coordinates.length < 2)
      throw new Error("De bestaande route bevat onvoldoende routepunten om Files te controleren.");
    const distanceKm = data.baseDistanceKm;
    const baseTimeMin = data.baseTimeMin;
    if (
      !Number.isFinite(distanceKm) ||
      distanceKm <= 0 ||
      !Number.isFinite(baseTimeMin) ||
      baseTimeMin <= 0
    ) {
      throw new Error(
        "De bestaande route heeft geen geldige afstand of reistijd voor de verkeerscontrole.",
      );
    }
    const samples = sampleRoute(coordinates);
    if (!samples.length)
      throw new Error("Er konden geen controlepunten op de bestaande route worden bepaald.");
    const results: ({ sample: SamplePoint; ratio: number } | null)[] = new Array(
      samples.length,
    ).fill(null);
    let firstProviderError: string | null = null;

    for (let offset = 0; offset < samples.length; offset += 8) {
      const batch = samples.slice(offset, offset + 8);
      const batchResults = await Promise.all(
        batch.map(async (sample, batchIndex) => {
          const url = new URL(
            "https://api.tomtom.com/traffic/services/4/flowSegmentData/relative0/10/json",
          );
          url.searchParams.set("key", key);
          url.searchParams.set("point", sample.coordinate[1] + "," + sample.coordinate[0]);
          url.searchParams.set("unit", "kmph");
          try {
            const response = await fetch(url.toString(), { signal: AbortSignal.timeout(9000) });
            if (!response.ok) {
              const details = (await response.text().catch(() => ""))
                .replace(/\s+/g, " ")
                .slice(0, 240);
              if (response.status === 403 || response.status === 429) {
                throw new Error(
                  "TomTom Traffic API gaf HTTP " +
                    response.status +
                    "." +
                    (details ? " " + details : "") +
                    " Controleer of Traffic API bij deze sleutel is ingeschakeld en of de gratis maandlimiet niet is bereikt.",
                );
              }
              if (!firstProviderError)
                firstProviderError =
                  "TomTom Traffic API gaf HTTP " +
                  response.status +
                  "." +
                  (details ? " " + details : "");
              return { index: offset + batchIndex, value: null };
            }
            const json = (await response.json()) as TomTomFlowPoint;
            const flow = json.flowSegmentData;
            const current = Number(flow?.currentSpeed);
            const free = Number(flow?.freeFlowSpeed);
            const confidence = Number(flow?.confidence ?? 1);
            if (
              !Number.isFinite(current) ||
              !Number.isFinite(free) ||
              free <= 0 ||
              !Number.isFinite(confidence) ||
              confidence < 0.4
            ) {
              return { index: offset + batchIndex, value: null };
            }
            const ratio = current <= 0 ? 2.5 : Math.max(1, Math.min(2.5, free / current));
            return { index: offset + batchIndex, value: { sample, ratio } };
          } catch (error) {
            if (error instanceof Error && /HTTP (403|429)/.test(error.message)) throw error;
            if (!firstProviderError)
              firstProviderError =
                error instanceof Error ? error.message : "TomTom Traffic API is niet bereikbaar.";
            return { index: offset + batchIndex, value: null };
          }
        }),
      );
      for (const result of batchResults) results[result.index] = result.value;
    }

    const valid = results.filter((result): result is NonNullable<typeof result> => result !== null);
    if (!valid.length)
      throw new Error(
        firstProviderError ??
          "TomTom heeft geen bruikbare verkeerssnelheden voor deze route teruggegeven.",
      );
    const slowSegments: TrafficSegment[] = [];
    let weightedSlowFactor = 0;
    let weightedDistance = 0;
    for (let i = 0; i < valid.length; i++) {
      const current = valid[i];
      const previousDistance =
        i === 0 ? 0 : (valid[i - 1].sample.distanceKm + current.sample.distanceKm) / 2;
      const nextDistance =
        i === valid.length - 1
          ? distanceKm
          : (current.sample.distanceKm + valid[i + 1].sample.distanceKm) / 2;
      const weight = Math.max(0, nextDistance - previousDistance);
      weightedSlowFactor += current.ratio * weight;
      weightedDistance += weight;
      if (current.ratio >= 1.25) {
        const startIndex =
          i === 0
            ? 0
            : Math.floor((valid[i - 1].sample.routeIndex + current.sample.routeIndex) / 2);
        const endIndex =
          i === valid.length - 1
            ? coordinates.length - 1
            : Math.max(
                startIndex + 1,
                Math.ceil((current.sample.routeIndex + valid[i + 1].sample.routeIndex) / 2),
              );
        const boundedEnd = Math.min(coordinates.length - 1, endIndex);
        const segmentDistanceKm = trafficDistanceKm(
          coordinates[startIndex],
          coordinates[boundedEnd],
        );
        const segmentBaseTimeMin =
          distanceKm > 0 ? (segmentDistanceKm / distanceKm) * baseTimeMin : 0;
        const delayMin = Math.max(1, Math.round(segmentBaseTimeMin * (current.ratio - 1)));
        slowSegments.push({
          startIndex,
          endIndex: boundedEnd,
          severity: current.ratio >= 1.8 ? "jam" : "slow",
          delayMin,
        });
      }
    }
    const averageSlowFactor = weightedDistance > 0 ? weightedSlowFactor / weightedDistance : 1;
    const totalTimeMin = Math.max(1, Math.round(baseTimeMin * averageSlowFactor));
    const mergedSegments = slowSegments.reduce<TrafficSegment[]>((merged, segment) => {
      const previous = merged[merged.length - 1];
      if (
        previous &&
        segment.startIndex <= previous.endIndex + 2 &&
        previous.severity === segment.severity
      ) {
        previous.endIndex = Math.max(previous.endIndex, segment.endIndex);
        previous.delayMin += segment.delayMin;
      } else merged.push({ ...segment });
      return merged;
    }, []);
    return [
      {
        coordinates,
        totalDistanceKm: distanceKm,
        totalTimeMin,
        delayMin: Math.max(0, totalTimeMin - Math.round(baseTimeMin)),
        slowSegments: mergedSegments,
      },
    ];
  });

export type RouteIncident = {
  id: string;
  category: number;
  description: string;
  road: string;
  from: string;
  to: string;
  startTime: string | null;
  endTime: string | null;
  delayMin: number | null;
  lengthKm: number;
  timeValidity: "present" | "future";
  probability: string;
};

/** Haalt actuele én geplande TomTom-incidenten op die daadwerkelijk langs de route liggen. */
export const fetchRouteIncidents = createServerFn({ method: "POST" })
  .inputValidator((raw: unknown) => trafficInput.parse(raw))
  .handler(async ({ data }): Promise<RouteIncident[]> => {
    const key = tomtomApiKey();
    if (!key) throw new Error("TOMTOM_API_KEY ontbreekt voor verkeersincidenten.");
    const coordinates = data.routeCoordinates;
    const cumulative = [0];
    for (let i = 1; i < coordinates.length; i++) {
      cumulative.push(cumulative[i - 1] + trafficDistanceKm(coordinates[i - 1], coordinates[i]));
    }
    const totalKm = cumulative[cumulative.length - 1];
    if (!Number.isFinite(totalKm) || totalKm <= 0) return [];
    const boxCount = Math.max(1, Math.min(24, Math.ceil(totalKm / 140)));
    const boxes: string[] = [];
    for (let n = 0; n < boxCount; n++) {
      const fromKm = (totalKm * n) / boxCount;
      const toKm = (totalKm * (n + 1)) / boxCount;
      let first = cumulative.findIndex((value) => value >= fromKm);
      let last = cumulative.findIndex((value) => value >= toKm);
      if (first < 0) first = coordinates.length - 1;
      if (last < 0) last = coordinates.length - 1;
      const slice = coordinates.slice(
        Math.max(0, first - 1),
        Math.min(coordinates.length, last + 2),
      );
      if (!slice.length) continue;
      const lngs = slice.map((point) => point[0]);
      const lats = slice.map((point) => point[1]);
      const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
      const padLat = 0.1;
      const padLng = 0.1;
      const minLon = Math.min(...lngs) - padLng;
      const maxLon = Math.max(...lngs) + padLng;
      const minLat = Math.min(...lats) - padLat;
      const maxLat = Math.max(...lats) + padLat;
      const areaKm2 =
        (maxLon - minLon) *
        111.32 *
        Math.cos((midLat * Math.PI) / 180) *
        (maxLat - minLat) *
        111.32;
      if (areaKm2 <= 10000) boxes.push([minLon, minLat, maxLon, maxLat].join(","));
    }
    const uniqueBoxes = [...new Set(boxes)];
    const routeSamples = coordinates
      .map((point, index) => ({ point, routeKm: cumulative[index] }))
      .filter((_, index) => index % Math.max(1, Math.ceil(coordinates.length / 2500)) === 0);
    const nearestRouteProgress = (point: [number, number]) =>
      routeSamples.reduce(
        (best, sample) => {
          const distanceKm = trafficDistanceKm(point, sample.point);
          return distanceKm < best.distanceKm ? { distanceKm, routeKm: sample.routeKm } : best;
        },
        { distanceKm: Infinity, routeKm: 0 },
      );
    // Alleen incidenten op de route en maximaal één uur vooruit vanaf de actuele GPS-positie.
    const currentProgress = nearestRouteProgress([data.origin.lng, data.origin.lat]);
    const maxKmAhead = Math.max(1, (data.baseDistanceKm / data.baseTimeMin) * 60);
    type IncidentResponse = {
      incidents?: {
        geometry?: { type?: string; coordinates?: [number, number] | [number, number][] };
        properties?: {
          id?: string;
          iconCategory?: number;
          events?: { description?: string }[];
          startTime?: string | null;
          endTime?: string | null;
          from?: string;
          to?: string;
          length?: number;
          delay?: number | null;
          roadNumbers?: string[];
          timeValidity?: "present" | "future";
          probabilityOfOccurrence?: string;
        };
      }[];
    };
    const fields =
      "{incidents{type,geometry{type,coordinates},properties{id,iconCategory,events{description},startTime,endTime,from,to,length,delay,roadNumbers,timeValidity,probabilityOfOccurrence}}}";
    const found = new Map<string, RouteIncident>();
    for (let offset = 0; offset < uniqueBoxes.length; offset += 4) {
      const batch = uniqueBoxes.slice(offset, offset + 4);
      const responses = await Promise.all(
        batch.map(async (bbox) => {
          const url = new URL("https://api.tomtom.com/traffic/services/5/incidentDetails");
          url.searchParams.set("key", key);
          url.searchParams.set("bbox", bbox);
          url.searchParams.set("fields", fields);
          url.searchParams.set("language", "nl-NL");
          url.searchParams.set("categoryFilter", "Jam,RoadWorks,LaneClosed,RoadClosed,Accident");
          url.searchParams.set("timeValidityFilter", "present,future");
          const response = await fetch(url.toString(), { signal: AbortSignal.timeout(10000) });
          if (!response.ok) throw new Error(`TomTom Incident API gaf HTTP ${response.status}.`);
          return (await response.json()) as IncidentResponse;
        }),
      );
      for (const response of responses) {
        for (const incident of response.incidents ?? []) {
          const p = incident.properties;
          const raw = incident.geometry?.coordinates;
          if (!p?.id || !raw) continue;
          const points: [number, number][] = Array.isArray(raw[0])
            ? (raw as [number, number][])
            : [raw as [number, number]];
          const now = Date.now();
          const oneHourFromNow = now + 60 * 60 * 1000;
          if (p.endTime && Date.parse(p.endTime) < now) continue;
          if (p.timeValidity === "future" && p.startTime) {
            const startsAt = Date.parse(p.startTime);
            if (Number.isFinite(startsAt) && startsAt > oneHourFromNow) continue;
          }
          const onRouteAhead = points.some((point) => {
            const nearest = nearestRouteProgress(point);
            return (
              nearest.distanceKm <= 0.35 &&
              nearest.routeKm >= currentProgress.routeKm - 1 &&
              nearest.routeKm <= currentProgress.routeKm + maxKmAhead
            );
          });
          if (!onRouteAhead) continue;
          const category = Number(p.iconCategory ?? 0);
          if (![1, 6, 7, 8, 9].includes(category)) continue;
          found.set(p.id, {
            id: p.id,
            category,
            description:
              p.events
                ?.map((event) => event.description)
                .filter(Boolean)
                .join(" · ") ||
              (category === 9 ? "Wegwerkzaamheden" : category === 6 ? "File" : "Verkeersincident"),
            road: (p.roadNumbers ?? []).join(", "),
            from: p.from ?? "",
            to: p.to ?? "",
            startTime: p.startTime ?? null,
            endTime: p.endTime ?? null,
            delayMin: typeof p.delay === "number" ? Math.max(0, Math.round(p.delay / 60)) : null,
            lengthKm: Number.isFinite(p.length) ? Math.max(0, p.length! / 1000) : 0,
            timeValidity: p.timeValidity === "future" ? "future" : "present",
            probability: p.probabilityOfOccurrence ?? "unknown",
          });
        }
      }
    }
    return [...found.values()].sort((a, b) => {
      if (a.timeValidity !== b.timeValidity) return a.timeValidity === "future" ? -1 : 1;
      return (a.startTime ?? "").localeCompare(b.startTime ?? "");
    });
  });

export type RouteTollPoint = {
  name: string;
  road: string;
  country: string;
  lat: number;
  lng: number;
  amount: number | null;
  currency: string;
  paymentMethod: string;
  arrivalTime?: string;
};

export type RouteTollEstimate = {
  known: boolean;
  hasTolls: boolean;
  amounts: Record<string, number>;
  /** OpenVan range, also available when coverage is partial. */
  rangeEUR?: { min: number; max: number };
  partial?: boolean;
  tolls?: RouteTollPoint[];
  providerMessage?: string;
};

type TollSegmentEstimate = {
  known: boolean;
  hasTolls: boolean;
  amounts: Record<string, number>;
  providerMessage?: string;
};

/**
 * Schat tol voor een bestaande routegeometrie. Routepunten worden als via-punten
 * meegestuurd zodat Google zo dicht mogelijk bij het gekozen traject blijft.
 * Zonder beschikbare prijs blijft de uitkomst onbekend; nooit stilzwijgend nul.
 */
async function fetchTollWithTimeout(
  url: string | URL,
  timeoutMs: number,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers: { Accept: "application/json", ...extraHeaders },
      signal: controller.signal,
    });
  } finally {
    globalThis.clearTimeout(timer);
  }
}

// Photon is a free OpenStreetMap reverse-geocoder. Its public demo asks users
// to keep request volume reasonable, so serialize requests with a 1.1s gap
// and cache rounded coordinates across estimates in this Worker isolate.
let photonRequestQueue: Promise<void> = Promise.resolve();
let nextPhotonRequestAt = 0;
let nominatimRequestQueue: Promise<void> = Promise.resolve();
let nextNominatimRequestAt = 0;
const photonPlaceCache = new Map<string, string | null | Promise<string | null>>();

// OpenVan currently documents a 10-requests-per-minute limit for
// GET /api/tolls/route. Keep requests below that limit across route options.
let openVanRequestQueue: Promise<void> = Promise.resolve();
let nextOpenVanRequestAt = 0;

function queueOpenVanRequest<T>(request: () => Promise<T>): Promise<T> {
  const queued = openVanRequestQueue.then(async () => {
    const waitMs = Math.max(0, nextOpenVanRequestAt - Date.now());
    if (waitMs > 0) {
      await new Promise<void>((resolve) => globalThis.setTimeout(resolve, waitMs));
    }
    nextOpenVanRequestAt = Date.now() + 6500;
    return request();
  });
  openVanRequestQueue = queued.then(
    () => undefined,
    () => undefined,
  );
  return queued;
}

function queuePhotonRequest<T>(request: () => Promise<T>): Promise<T> {
  const queued = photonRequestQueue.then(async () => {
    const waitMs = Math.max(0, nextPhotonRequestAt - Date.now());
    if (waitMs > 0) await new Promise<void>((resolve) => globalThis.setTimeout(resolve, waitMs));
    nextPhotonRequestAt = Date.now() + 1100;
    return request();
  });
  photonRequestQueue = queued.then(
    () => undefined,
    () => undefined,
  );
  return queued;
}

function queueNominatimRequest<T>(request: () => Promise<T>): Promise<T> {
  const queued = nominatimRequestQueue.then(async () => {
    const waitMs = Math.max(0, nextNominatimRequestAt - Date.now());
    if (waitMs > 0) await new Promise<void>((resolve) => globalThis.setTimeout(resolve, waitMs));
    // Nominatim's public service policy allows at most one request per second.
    nextNominatimRequestAt = Date.now() + 1100;
    return request();
  });
  nominatimRequestQueue = queued.then(
    () => undefined,
    () => undefined,
  );
  return queued;
}

async function reverseGeocodeTollPoint(point: [number, number]): Promise<string | null> {
  const cacheKey = `${point[0].toFixed(3)},${point[1].toFixed(3)}`;
  const cached = photonPlaceCache.get(cacheKey);
  if (cached !== undefined) return await cached;

  const pending = (async (): Promise<string | null> => {
    // Primary: Photon. Its reverse lookup is fast, but sometimes returns only
    // a road/region for motorway coordinates instead of a usable town name.
    const photonPlace = await queuePhotonRequest(async () => {
      const url = new URL("https://photon.komoot.io/reverse");
      url.searchParams.set("lon", String(point[0]));
      url.searchParams.set("lat", String(point[1]));
      url.searchParams.set("lang", "en");
      url.searchParams.set("limit", "1");
      try {
        const response = await fetchTollWithTimeout(url, 7000, {
          "User-Agent": "TeslaNavigation/1.0 (+https://teslanavigation.milantuin12.workers.dev)",
        });
        if (!response.ok) return null;
        const data = (await response.json()) as {
          features?: {
            properties?: {
              city?: string;
              town?: string;
              village?: string;
              municipality?: string;
              county?: string;
              state?: string;
              country?: string;
              name?: string;
            };
          }[];
        };
        const p = data.features?.[0]?.properties;
        if (!p) return null;
        const locality = p.city || p.town || p.village || p.municipality || p.district;
        return locality && p.country ? `${locality}, ${p.country}` : null;
      } catch {
        return null;
      }
    });
    if (photonPlace) return photonPlace;

    // Fallback: Nominatim often resolves a nearby town where Photon only
    // returns a highway or a country. Never use a country-only result: that
    // would silently route the toll estimate through a country's capital.
    return await queueNominatimRequest(async () => {
      const url = new URL("https://nominatim.openstreetmap.org/reverse");
      url.searchParams.set("format", "jsonv2");
      url.searchParams.set("lat", String(point[1]));
      url.searchParams.set("lon", String(point[0]));
      url.searchParams.set("zoom", "14");
      url.searchParams.set("addressdetails", "1");
      try {
        const response = await fetchTollWithTimeout(url, 9000, {
          "User-Agent": "TeslaNavigation/1.0 (+https://teslanavigation.milantuin12.workers.dev)",
        });
        if (!response.ok) return null;
        const data = (await response.json()) as {
          address?: {
            city?: string;
            town?: string;
            village?: string;
            municipality?: string;
            county?: string;
            state?: string;
            country?: string;
          };
        };
        const a = data.address;
        if (!a?.country) return null;
        const locality = a.city || a.town || a.village || a.municipality || a.hamlet || a.suburb;
        return locality ? `${locality}, ${a.country}` : null;
      } catch {
        return null;
      }
    });
  })();

  photonPlaceCache.set(cacheKey, pending);
  const place = await pending;
  photonPlaceCache.set(cacheKey, place);
  if (photonPlaceCache.size > 500) {
    const oldest = photonPlaceCache.keys().next().value;
    if (oldest && oldest !== cacheKey) photonPlaceCache.delete(oldest);
  }
  return place;
}

// A second pass is important when Photon returns the same large municipality
// for every motorway sample. Nominatim can resolve a smaller nearby town at
// zoom 14, giving OpenVan distinct intermediate places along the same route.
async function reverseGeocodeTollPointNominatim(point: [number, number]): Promise<string | null> {
  return await queueNominatimRequest(async () => {
    const url = new URL("https://nominatim.openstreetmap.org/reverse");
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("lat", String(point[1]));
    url.searchParams.set("lon", String(point[0]));
    url.searchParams.set("zoom", "14");
    url.searchParams.set("addressdetails", "1");
    try {
      const response = await fetchTollWithTimeout(url, 5000, {
        "User-Agent": "TeslaNavigation/1.0 (+https://teslanavigation.milantuin12.workers.dev)",
      });
      if (!response.ok) return null;
      const data = (await response.json()) as {
        address?: {
          city?: string;
          town?: string;
          village?: string;
          municipality?: string;
          hamlet?: string;
          suburb?: string;
          country?: string;
        };
      };
      const a = data.address;
      if (!a?.country) return null;
      const locality = a.city || a.town || a.village || a.municipality || a.hamlet || a.suburb;
      return locality ? `${locality}, ${a.country}` : null;
    } catch {
      return null;
    }
  });
}

export const fetchRouteTollEstimate = createServerFn({ method: "POST" })
  .inputValidator((raw: unknown) => tollInput.parse(raw))
  .handler(async ({ data }): Promise<RouteTollEstimate> => {
    // Houd autoritten aan weerszijden van een veerboot gescheiden. Het
    // samenvoegen van de punten zou een fictieve tolroute over zee opleveren.
    const roadSegments = data.segments.filter(
      (segment) => Array.isArray(segment) && segment.length >= 2,
    );
    if (!roadSegments.length) {
      return {
        known: false,
        hasTolls: false,
        amounts: {},
        providerMessage: "Onvoldoende routepunten voor de tolschatting.",
      };
    }

    const estimateRoadSegment = async (
      coordinates: [number, number][],
    ): Promise<RouteTollEstimate> => {
      const cumulative = [0];
      for (let i = 1; i < coordinates.length; i++) {
        cumulative.push(cumulative[i - 1] + trafficDistanceKm(coordinates[i - 1], coordinates[i]));
      }
      const totalKm = cumulative[cumulative.length - 1];
      if (!Number.isFinite(totalKm) || totalKm <= 0) {
        return {
          known: false,
          hasTolls: false,
          amounts: {},
          providerMessage: "Dit wegdeel heeft geen geldige afstand.",
        };
      }

      // OpenVan accepteert 2–10 plaatsnamen. Neem op lange trajecten vaker
      // een punt zodat we tussenliggende steden vinden i.p.v. alleen snelweg-
      // coördinaten bij begin/einde die soms geen plaatsnaam opleveren.
      const sampleCount = Math.max(2, Math.min(10, Math.ceil(totalKm / 100) + 1));
      const selected: [number, number][] = [];
      for (let n = 0; n < sampleCount; n++) {
        const target = (totalKm * n) / (sampleCount - 1);
        let index = cumulative.findIndex((value) => value >= target);
        if (index < 1) index = 1;
        if (index < 0) index = cumulative.length - 1;
        const before = cumulative[index - 1];
        const span = cumulative[index] - before;
        const fraction = span > 0 ? (target - before) / span : 0;
        const a = coordinates[index - 1];
        const b = coordinates[index];
        const point: [number, number] = [
          a[0] + (b[0] - a[0]) * fraction,
          a[1] + (b[1] - a[1]) * fraction,
        ];
        if (!selected.length || trafficDistanceKm(selected[selected.length - 1], point) > 25)
          selected.push(point);
      }

      // OpenVan's free toll endpoint expects place names, not coordinates.
      // Reverse-geocode through Photon and respect its public-demo fair-use limit.
      const places = (await Promise.all(selected.map(reverseGeocodeTollPoint))).filter(
        (place): place is string => !!place,
      );
      let waypoints = places.filter((place, index) => places.indexOf(place) === index).slice(0, 10);
      // If Photon collapses all motorway samples into one city/county, retry
      // the complete sample set with Nominatim to find distinct nearby towns.
      if (waypoints.length < 2) {
        const alternatePlaces = (
          await Promise.all(selected.map(reverseGeocodeTollPointNominatim))
        ).filter((place): place is string => !!place);
        waypoints = alternatePlaces
          .filter((place, index) => alternatePlaces.indexOf(place) === index)
          .slice(0, 10);
      }
      if (waypoints.length < 2) {
        return {
          known: false,
          hasTolls: false,
          amounts: {},
          providerMessage:
            "OpenVan kon onvoldoende routeplaatsen herkennen om de tolprijs betrouwbaar te ramen.",
        };
      }

      const url = new URL("https://openvan.camp/api/tolls/route");
      url.searchParams.set("waypoints", waypoints.join("|"));
      url.searchParams.set("vehicle_class", "car");
      url.searchParams.set("locale", "en");
      url.searchParams.set("source", "teslanavigation.milantuin12.workers.dev");
      try {
        let response = await queueOpenVanRequest(() => fetchTollWithTimeout(url, 18000));
        if (response.status === 429) {
          // Respect the provider's Retry-After header instead of immediately
          // failing a route just because another tab/worker used the public limit.
          const retryAfter = Number(response.headers.get("retry-after"));
          const retryMs =
            Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(60_000, Math.max(6500, retryAfter * 1000))
              : 6500;
          await new Promise<void>((resolve) => globalThis.setTimeout(resolve, retryMs));
          response = await queueOpenVanRequest(() => fetchTollWithTimeout(url, 18000));
        }
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          return {
            known: false,
            hasTolls: false,
            amounts: {},
            providerMessage:
              response.status === 429
                ? `OpenVan.camp heeft de openbare aanvraaglimiet bereikt (HTTP 429). Probeer de tolraming straks opnieuw.${detail ? " " + detail.slice(0, 180) : ""}`
                : `OpenVan.camp gaf HTTP ${response.status} terug.${detail ? " " + detail.slice(0, 180) : ""}`,
          };
        }

        const result = (await response.json()) as {
          total_eur?: number | null;
          range_eur?: { min?: number | null; max?: number | null } | null;
          partial?: boolean;
          unknown_countries?: string[];
          unchecked_countries?: string[];
          items?: { amount_eur?: number | null; type?: string }[];
        };
        const min = typeof result.range_eur?.min === "number" ? result.range_eur.min : NaN;
        const max = typeof result.range_eur?.max === "number" ? result.range_eur.max : NaN;
        const total = typeof result.total_eur === "number" ? result.total_eur : NaN;
        const hasRange = Number.isFinite(min) && Number.isFinite(max) && min >= 0 && max >= min;
        const partial =
          result.partial === true ||
          (result.unknown_countries?.length ?? 0) > 0 ||
          (result.unchecked_countries?.length ?? 0) > 0;
        // Een bandbreedte is geen exact totaal: gebruik nooit het
        // midden van de range alsof dat de werkelijk berekende tolprijs is.
        const amount = !partial && Number.isFinite(total) && total >= 0 ? total : null;

        const hasTolls = (amount ?? (hasRange ? max : 0)) > 0 || (result.items?.length ?? 0) > 0;
        const coverageText = partial
          ? `Niet alle landen/trajecten zijn gedekt: ${[...(result.unknown_countries ?? []), ...(result.unchecked_countries ?? [])].join(", ") || "gedeeltelijke dekking"}.`
          : "";
        if (amount === null && !hasRange) {
          return {
            known: false,
            hasTolls,
            partial,
            amounts: {},
            providerMessage: partial
              ? `OpenVan heeft alleen gedeeltelijke tolgegevens teruggegeven. ${coverageText}`
              : "OpenVan.camp heeft voor dit wegdeel geen bruikbare tolraming teruggegeven.",
          };
        }
        return {
          known: !partial && amount !== null,
          hasTolls,
          partial,
          ...(hasRange ? { rangeEUR: { min, max } } : {}),
          amounts: amount === null ? {} : { EUR: amount },
          providerMessage: `OpenVan-raming voor dit wegdeel.${coverageText} ${amount === null && hasRange ? "De bron geeft alleen een bandbreedte; er wordt geen gemiddelde als exacte prijs gebruikt. " : ""}Dit is een routecorridor-schatting op basis van herkende plaatsnamen, geen exacte tolpoortberekening voor de gekozen weg.`,
        };
      } catch (error) {
        return {
          known: false,
          hasTolls: false,
          amounts: {},
          providerMessage:
            error instanceof Error ? error.message : "OpenVan.camp is tijdelijk niet bereikbaar.",
        };
      }
    };

    // Elk afzonderlijk autoritdeel krijgt een eigen OpenVan-aanvraag.
    const estimates = await Promise.all(roadSegments.map(estimateRoadSegment));
    const complete = estimates.every((estimate) => estimate.known && !estimate.partial);
    const partial = estimates.some((estimate) => estimate.partial || !estimate.known);
    const hasTolls = estimates.some((estimate) => estimate.hasTolls);
    const amounts = complete
      ? { EUR: estimates.reduce((sum, estimate) => sum + (estimate.amounts.EUR ?? 0), 0) }
      : {};

    // Tel de onder- en bovengrenzen van de afzonderlijke wegdelen op. Als één
    // wegdeel geen prijs heeft, blijft de zichtbare range uitdrukkelijk partieel.
    const availableRanges = estimates
      .map(
        (estimate) =>
          estimate.rangeEUR ??
          (estimate.known && typeof estimate.amounts.EUR === "number"
            ? { min: estimate.amounts.EUR, max: estimate.amounts.EUR }
            : null),
      )
      .filter((range): range is { min: number; max: number } => range !== null);
    const rangeEUR = availableRanges.length
      ? {
          min: availableRanges.reduce((sum, range) => sum + range.min, 0),
          max: availableRanges.reduce((sum, range) => sum + range.max, 0),
        }
      : undefined;

    return {
      known: complete,
      hasTolls,
      partial,
      amounts,
      ...(rangeEUR ? { rangeEUR } : {}),
      providerMessage: estimates
        .map(
          (estimate, index) =>
            `Wegdeel ${index + 1}: ${estimate.providerMessage ?? "geen prijsinformatie"}`,
        )
        .join(" "),
    };
  });
