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

function tollGuruApiKey(): string | undefined {
  const workerSecret = getCloudflareEnv().TOLLGURU_API_KEY;
  if (typeof workerSecret === "string" && workerSecret.trim()) return workerSecret.trim();
  const processSecret = typeof process !== "undefined" ? process.env?.["TOLLGURU_API_KEY"] : undefined;
  return processSecret?.trim() || undefined;
}

/** Encodeer [longitude, latitude]-punten volgens Google's polylineformaat. */
function encodeTollPolyline(coordinates: [number, number][]): string {
  let previousLat = 0;
  let previousLng = 0;
  let encoded = "";
  const encodeValue = (value: number) => {
    let current = value < 0 ? ~(value << 1) : value << 1;
    let output = "";
    while (current >= 0x20) {
      output += String.fromCharCode((0x20 | (current & 0x1f)) + 63);
      current >>= 5;
    }
    return output + String.fromCharCode(current + 63);
  };
  for (const [longitude, latitude] of coordinates) {
    const lat = Math.round(latitude * 1e5);
    const lng = Math.round(longitude * 1e5);
    encoded += encodeValue(lat - previousLat);
    encoded += encodeValue(lng - previousLng);
    previousLat = lat;
    previousLng = lng;
  }
  return encoded;
}

function trafficApiKey(): string | undefined {
  const workerSecret = getCloudflareEnv().GOOGLE_MAPS_API_KEY;
  if (typeof workerSecret === "string" && workerSecret.trim()) return workerSecret.trim();
  const processSecret = typeof process !== "undefined" ? process.env?.["GOOGLE_MAPS_API_KEY"] : undefined;
  return processSecret?.trim() || undefined;
}

function tomtomApiKey(): string | undefined {
  const workerSecret = getCloudflareEnv().TOMTOM_API_KEY;
  if (typeof workerSecret === "string" && workerSecret.trim()) return workerSecret.trim();
  const processSecret = typeof process !== "undefined" ? process.env?.["TOMTOM_API_KEY"] : undefined;
  return processSecret?.trim() || undefined;
}

function trafficDistanceKm(a: [number, number], b: [number, number]): number {
  const toRad = (value: number) => value * Math.PI / 180;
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
  for (let i = 1; i < coordinates.length; i++) cumulative.push(cumulative[i - 1] + trafficDistanceKm(coordinates[i - 1], coordinates[i]));
  const measuredDistance = cumulative[cumulative.length - 1];
  if (!Number.isFinite(measuredDistance) || measuredDistance <= 0) return [];
  const count = Math.max(2, Math.min(80, Math.ceil(measuredDistance / 8) + 1));
  const samples: SamplePoint[] = [];
  let segmentIndex = 1;
  for (let n = 0; n < count; n++) {
    const target = measuredDistance * n / (count - 1);
    while (segmentIndex < cumulative.length - 1 && cumulative[segmentIndex] < target) segmentIndex++;
    const before = Math.max(0, segmentIndex - 1);
    const span = cumulative[segmentIndex] - cumulative[before];
    const fraction = span > 0 ? (target - cumulative[before]) / span : 0;
    const a = coordinates[before];
    const b = coordinates[segmentIndex];
    const coordinate: [number, number] = [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction];
    if (!samples.length || trafficDistanceKm(samples[samples.length - 1].coordinate, coordinate) > 0.5) {
      samples.push({ coordinate, routeIndex: fraction > 0.5 ? segmentIndex : before, distanceKm: target });
    }
  }
  return samples;
}

/** Controleert alleen snelheid op de bestaande route; wegafsluitingen en werkzaamheden worden genegeerd. */
export const fetchTrafficRoutes = createServerFn({ method: "POST" })
  .inputValidator((raw: unknown) => trafficInput.parse(raw))
  .handler(async ({ data }): Promise<TrafficRoute[] | null> => {
    const key = tomtomApiKey();
    if (!key) throw new Error("TOMTOM_API_KEY ontbreekt als Cloudflare Worker-secret. Voeg de TomTom-sleutel toe onder Settings → Variables and Secrets.");
    const coordinates = data.routeCoordinates;
    if (coordinates.length < 2) throw new Error("De bestaande route bevat onvoldoende routepunten om Files te controleren.");
    const distanceKm = data.baseDistanceKm;
    const baseTimeMin = data.baseTimeMin;
    if (!Number.isFinite(distanceKm) || distanceKm <= 0 || !Number.isFinite(baseTimeMin) || baseTimeMin <= 0) {
      throw new Error("De bestaande route heeft geen geldige afstand of reistijd voor de verkeerscontrole.");
    }
    const samples = sampleRoute(coordinates);
    if (!samples.length) throw new Error("Er konden geen controlepunten op de bestaande route worden bepaald.");
    const results: ({ sample: SamplePoint; ratio: number } | null)[] = new Array(samples.length).fill(null);
    let firstProviderError: string | null = null;

    for (let offset = 0; offset < samples.length; offset += 8) {
      const batch = samples.slice(offset, offset + 8);
      const batchResults = await Promise.all(batch.map(async (sample, batchIndex) => {
        const url = new URL("https://api.tomtom.com/traffic/services/4/flowSegmentData/relative0/10/json");
        url.searchParams.set("key", key);
        url.searchParams.set("point", sample.coordinate[1] + "," + sample.coordinate[0]);
        url.searchParams.set("unit", "kmph");
        try {
          const response = await fetch(url.toString(), { signal: AbortSignal.timeout(9000) });
          if (!response.ok) {
            const details = (await response.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 240);
            if (response.status === 403 || response.status === 429) {
              throw new Error("TomTom Traffic API gaf HTTP " + response.status + "." + (details ? " " + details : "") + " Controleer of Traffic API bij deze sleutel is ingeschakeld en of de gratis maandlimiet niet is bereikt.");
            }
            if (!firstProviderError) firstProviderError = "TomTom Traffic API gaf HTTP " + response.status + "." + (details ? " " + details : "");
            return { index: offset + batchIndex, value: null };
          }
          const json = await response.json() as TomTomFlowPoint;
          const flow = json.flowSegmentData;
          const current = Number(flow?.currentSpeed);
          const free = Number(flow?.freeFlowSpeed);
          const confidence = Number(flow?.confidence ?? 1);
          if (!Number.isFinite(current) || !Number.isFinite(free) || free <= 0 || !Number.isFinite(confidence) || confidence < 0.4) {
            return { index: offset + batchIndex, value: null };
          }
          const ratio = current <= 0 ? 2.5 : Math.max(1, Math.min(2.5, free / current));
          return { index: offset + batchIndex, value: { sample, ratio } };
        } catch (error) {
          if (error instanceof Error && /HTTP (403|429)/.test(error.message)) throw error;
          if (!firstProviderError) firstProviderError = error instanceof Error ? error.message : "TomTom Traffic API is niet bereikbaar.";
          return { index: offset + batchIndex, value: null };
        }
      }));
      for (const result of batchResults) results[result.index] = result.value;
    }

    const valid = results.filter((result): result is NonNullable<typeof result> => result !== null);
    if (!valid.length) throw new Error(firstProviderError ?? "TomTom heeft geen bruikbare verkeerssnelheden voor deze route teruggegeven.");
    const slowSegments: TrafficSegment[] = [];
    let weightedSlowFactor = 0;
    let weightedDistance = 0;
    for (let i = 0; i < valid.length; i++) {
      const current = valid[i];
      const previousDistance = i === 0 ? 0 : (valid[i - 1].sample.distanceKm + current.sample.distanceKm) / 2;
      const nextDistance = i === valid.length - 1 ? distanceKm : (current.sample.distanceKm + valid[i + 1].sample.distanceKm) / 2;
      const weight = Math.max(0, nextDistance - previousDistance);
      weightedSlowFactor += current.ratio * weight;
      weightedDistance += weight;
      if (current.ratio >= 1.25) {
        const startIndex = i === 0 ? 0 : Math.floor((valid[i - 1].sample.routeIndex + current.sample.routeIndex) / 2);
        const endIndex = i === valid.length - 1 ? coordinates.length - 1 : Math.max(startIndex + 1, Math.ceil((current.sample.routeIndex + valid[i + 1].sample.routeIndex) / 2));
        const boundedEnd = Math.min(coordinates.length - 1, endIndex);
        const segmentDistanceKm = trafficDistanceKm(coordinates[startIndex], coordinates[boundedEnd]);
        const segmentBaseTimeMin = distanceKm > 0 ? (segmentDistanceKm / distanceKm) * baseTimeMin : 0;
        const delayMin = Math.max(1, Math.round(segmentBaseTimeMin * (current.ratio - 1)));
        slowSegments.push({ startIndex, endIndex: boundedEnd, severity: current.ratio >= 1.8 ? "jam" : "slow", delayMin });
      }
    }
    const averageSlowFactor = weightedDistance > 0 ? weightedSlowFactor / weightedDistance : 1;
    const totalTimeMin = Math.max(1, Math.round(baseTimeMin * averageSlowFactor));
    const mergedSegments = slowSegments.reduce<TrafficSegment[]>((merged, segment) => {
      const previous = merged[merged.length - 1];
      if (previous && segment.startIndex <= previous.endIndex + 2 && previous.severity === segment.severity) {
        previous.endIndex = Math.max(previous.endIndex, segment.endIndex);
        previous.delayMin += segment.delayMin;
      } else merged.push({ ...segment });
      return merged;
    }, []);
    return [{
      coordinates,
      totalDistanceKm: distanceKm,
      totalTimeMin,
      delayMin: Math.max(0, totalTimeMin - Math.round(baseTimeMin)),
      slowSegments: mergedSegments,
    }];
  });


export type RouteTollEstimate = {
  known: boolean;
  hasTolls: boolean;
  amounts: Record<string, number>;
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
export const fetchRouteTollEstimate = createServerFn({ method: "POST" })
  .inputValidator((raw: unknown) => tollInput.parse(raw))
  .handler(async ({ data }): Promise<RouteTollEstimate> => {
    const tollGuruKey = tollGuruApiKey();
    const key = trafficApiKey();
    if (!tollGuruKey && !key) return { known: false, hasTolls: false, amounts: {}, providerMessage: "GOOGLE_MAPS_API_KEY en TOLLGURU_API_KEY ontbreken als Worker-secrets." };

    const totals: Record<string, number> = {};
    let known = true;
    let hasTolls = false;

    const estimateSegment = async (coordinates: [number, number][]): Promise<TollSegmentEstimate> => {
      // Google Routes levert tolprijzen maar in geselecteerde regio's. Voor
      // Europese routes gebruiken we TollGuru TollTally wanneer de beheerder
      // een TOLLGURU_API_KEY heeft ingesteld.
      if (tollGuruKey) {
        try {
          const response = await fetch("https://apis.tollguru.com/toll/v2/complete-polyline-from-mapping-service", {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-api-key": tollGuruKey },
            body: JSON.stringify({ mapProvider: "osm", polyline: encodeTollPolyline(coordinates), vehicle: { type: "2AxlesEV" } }),
            signal: AbortSignal.timeout(15000),
          });
          if (!response.ok) {
            const details = await response.text().catch(() => "");
            console.error("[TeslaNavigation] TollGuru-aanvraag mislukt:", response.status, details);
            return { known: false, hasTolls: false, amounts: {} as Record<string, number>, providerMessage: `TollGuru gaf HTTP ${response.status} terug. Controleer TOLLGURU_API_KEY.` };
          }
          const json = await response.json() as {
            status?: string;
            summary?: { currency?: string };
            route?: {
              hasTolls?: boolean;
              costs?: { cash?: number | false; minimumTollCost?: number | false };
            };
          };
          if (String(json.status ?? "").toUpperCase() !== "OK" || !json.route || typeof json.route.hasTolls !== "boolean") {
            return { known: false, hasTolls: false, amounts: {} as Record<string, number>, providerMessage: "TollGuru stuurde geen geldige tolrespons terug. Controleer de API-sleutel en het account." };
          }
          if (!json.route.hasTolls) {
            return { known: true, hasTolls: false, amounts: {} as Record<string, number> };
          }
          const currency = String(json.summary?.currency ?? "").toUpperCase();
          const amount = typeof json.route.costs?.cash === "number"
            ? json.route.costs.cash
            : typeof json.route.costs?.minimumTollCost === "number"
              ? json.route.costs.minimumTollCost
              : null;
          if (!/^[A-Z]{3}$/.test(currency) || amount === null || !Number.isFinite(amount) || amount < 0) {
            return { known: false, hasTolls: true, amounts: {} as Record<string, number> };
          }
          return { known: true, hasTolls: true, amounts: { [currency]: amount } };
        } catch (error) {
          console.error("[TeslaNavigation] TollGuru niet bereikbaar:", error);
          return { known: false, hasTolls: false, amounts: {} as Record<string, number> };
        }
      }

      const maxIntermediates = 8;
      const via = Array.from({ length: Math.min(maxIntermediates, Math.max(0, coordinates.length - 2)) }, (_, index) => {
        const fraction = (index + 1) / (Math.min(maxIntermediates, coordinates.length - 2) + 1);
        return coordinates[Math.round(fraction * (coordinates.length - 1))];
      });
      const waypoint = (point: [number, number], viaPoint = false) => ({
        location: { latLng: { latitude: point[1], longitude: point[0] } },
        ...(viaPoint ? { via: true } : {}),
      });
      const body = {
        origin: waypoint(coordinates[0]),
        destination: waypoint(coordinates[coordinates.length - 1]),
        intermediates: via.map((point) => waypoint(point, true)),
        travelMode: "DRIVE",
        extraComputations: ["TOLLS"],
        routeModifiers: {
          vehicleInfo: { emissionType: "ELECTRIC" },
          avoidFerries: true,
          avoidTolls: false,
        },
        languageCode: "nl-NL",
        units: "METRIC",
      };
      try {
        const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": key,
            "X-Goog-FieldMask": "routes.travelAdvisory.tollInfo,routes.distanceMeters",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(9000),
        });
        if (!response.ok) {
          const rawDetails = await response.text().catch(() => "");
          console.error("[TeslaNavigation] Google toll request failed:", response.status, rawDetails);
          let googleReason = "";
          try {
            const parsed = JSON.parse(rawDetails) as { error?: { message?: string; status?: string; details?: { reason?: string; metadata?: { service?: string } }[] } };
            const message = parsed.error?.message?.trim();
            const status = parsed.error?.status?.trim();
            const reason = parsed.error?.details?.map((item) => item.reason).filter(Boolean).join(", ");
            googleReason = [status, reason, message].filter(Boolean).join(" — ");
          } catch {
            googleReason = rawDetails.replace(/\s+/g, " ").slice(0, 280);
          }
          const accessHint = response.status === 403
            ? "Controleer of de Google Routes API voor deze sleutel is ingeschakeld, facturering actief is en de API-sleutel server-side gebruik toestaat (geen HTTP-referrerbeperking)."
            : "Controleer de Google Routes API-instellingen en API-sleutel.";
          return {
            known: false,
            hasTolls: false,
            amounts: {} as Record<string, number>,
            providerMessage: `Google Routes gaf HTTP ${response.status} terug bij de tolberekening.${googleReason ? ` Google-melding: ${googleReason}` : ""} ${accessHint}`,
          };
        }
        const json = await response.json() as {
          routes?: { travelAdvisory?: { tollInfo?: { estimatedPrice?: {currencyCode?:string;units?:string;nanos?:number}[] } } }[];
        };
        const route = json.routes?.[0];
        if (!route) return { known: false, hasTolls: false, amounts: {} as Record<string,number> };
        const toll = route.travelAdvisory?.tollInfo;
        // De Routes API levert tolgegevens slechts in geselecteerde gebieden.
        // Geen tollInfo is daarom geen bewijs dat een traject tolvrij is.
        if (!toll) return { known: false, hasTolls: false, amounts: {} as Record<string,number>, providerMessage: "Google heeft voor deze route geen tolgegevens geleverd. Voor Europese dekking is TOLLGURU_API_KEY nodig." };
        const estimated = toll.estimatedPrice ?? [];
        if (!estimated.length) return { known: false, hasTolls: true, amounts: {} as Record<string,number> };
        const amounts: Record<string,number> = {};
        for (const item of estimated) {
          const currency = String(item.currencyCode ?? "").toUpperCase();
          const amount = Number(item.units ?? 0) + Number(item.nanos ?? 0) / 1e9;
          if (!/^[A-Z]{3}$/.test(currency) || !Number.isFinite(amount) || amount < 0) {
            return { known: false, hasTolls: true, amounts: {} as Record<string,number> };
          }
          amounts[currency] = (amounts[currency] ?? 0) + amount;
        }
        return { known: true, hasTolls: true, amounts };
      } catch {
        return { known: false, hasTolls: false, amounts: {} as Record<string,number> };
      }
    };

    const results = await Promise.all(data.segments.map(estimateSegment));
    for (const result of results) {
      if (!result.known) known = false;
      if (result.hasTolls) hasTolls = true;
      for (const [currency, amount] of Object.entries(result.amounts)) {
        totals[currency] = (totals[currency] ?? 0) + amount;
      }
    }
    return { known, hasTolls, amounts: totals, providerMessage: results.find((result) => result.providerMessage)?.providerMessage };
  });
