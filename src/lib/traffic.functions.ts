import { createServerFn } from "@tanstack/react-start";
import { decodeTrafficPolyline, trafficInput, tollInput } from "./traffic.server";
import { getCloudflareEnv } from "./d1.server";

export type TrafficSegment = {
  /** Index in de polyline waar het trage stuk begint. */
  startIndex: number;
  /** Index in de polyline waar het trage stuk eindigt. */
  endIndex: number;
  severity: "slow" | "jam";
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
  // Cloudflare Worker secrets are request bindings, not guaranteed to be
  // exposed through process.env. Read the active request's secret first.
  const workerSecret = getCloudflareEnv().GOOGLE_MAPS_API_KEY;
  if (typeof workerSecret === "string" && workerSecret.trim()) return workerSecret.trim();
  const processSecret = typeof process !== "undefined" ? process.env?.["GOOGLE_MAPS_API_KEY"] : undefined;
  if (processSecret?.trim()) return processSecret.trim();
  // Never send a browser/referrer-restricted key from a server-side Worker.
  // Such keys are rejected by Google with PERMISSION_DENIED / ACCESS_DENIED.
  return undefined;
}

/**
 * Europese live verkeersroutes. Alleen files worden als verkeerssegment teruggegeven.
 * Geeft null terug als de verkeersbron niet beschikbaar is.
 */
export const fetchTrafficRoutes = createServerFn({ method: "POST" })
  .inputValidator((raw: unknown) => trafficInput.parse(raw))
  .handler(async ({ data }): Promise<TrafficRoute[] | null> => {
    const key = trafficApiKey();
    if (!key) {
      throw new Error("GOOGLE_MAPS_API_KEY ontbreekt als Cloudflare Worker-secret. De Files-functie kan Google Routes daardoor niet aanroepen.");
    }

    const body = {
      origin: { location: { latLng: { latitude: data.origin.lat, longitude: data.origin.lng } } },
      destination: { location: { latLng: { latitude: data.destination.lat, longitude: data.destination.lng } } },
      intermediates: data.waypoints.map((w) => ({
        location: { latLng: { latitude: w.lat, longitude: w.lng } },
      })),
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_AWARE",
      extraComputations: ["TRAFFIC_ON_POLYLINE"],
      computeAlternativeRoutes: data.alternatives && data.waypoints.length === 0,
      routeModifiers: { avoidHighways: data.avoidHighways, avoidTolls: false, avoidFerries: false },
      languageCode: "nl-NL",
      units: "METRIC",
    };

    try {
      const res = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": key,
          "X-Goog-FieldMask":
            "routes.duration,routes.staticDuration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.travelAdvisory.speedReadingIntervals",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) {
        console.error("[TeslaNavigation] Live verkeersinformatie geweigerd door Google Routes:", res.status, await res.text().catch(() => ""));
        throw new Error(`Google Routes weigerde de Files-aanvraag (HTTP ${res.status}). Controleer Routes API, facturering en API-sleutelbeperkingen.`);
      }
      const json = (await res.json()) as {
        routes?: {
          duration?: string;
          staticDuration?: string;
          distanceMeters?: number;
          polyline?: { encodedPolyline?: string };
          travelAdvisory?: {
            speedReadingIntervals?: {
              startPolylinePointIndex?: number;
              endPolylinePointIndex?: number;
              speed?: "NORMAL" | "SLOW" | "TRAFFIC_JAM";
            }[];
          };
        }[];
      };
      const routes = json.routes ?? [];
      if (routes.length === 0) throw new Error("Google Routes gaf geen verkeersroute terug voor deze route.");

      return routes
        .map((r) => {
          const secs = Number((r.duration ?? "0s").replace("s", "")) || 0;
          const staticSecs = Number((r.staticDuration ?? r.duration ?? "0s").replace("s", "")) || secs;
          const encoded = r.polyline?.encodedPolyline;
          if (!encoded) return null;
          const coordinates = decodeTrafficPolyline(encoded);
          const distanceKm = Math.round(((r.distanceMeters ?? 0) / 1000) * 10) / 10;
          if (!Number.isFinite(distanceKm) || distanceKm <= 0 || distanceKm > 50000 ||
              !Number.isFinite(secs) || secs <= 0 || secs > 30 * 24 * 60 * 60 ||
              coordinates.length < 2) return null;
          const slowSegments: TrafficSegment[] = (r.travelAdvisory?.speedReadingIntervals ?? [])
            .filter((i) => i.speed === "SLOW" || i.speed === "TRAFFIC_JAM")
            .map((i) => ({
              startIndex: Math.max(0, i.startPolylinePointIndex ?? 0),
              endIndex: Math.min(coordinates.length - 1, (i.endPolylinePointIndex ?? coordinates.length) - 1),
              severity: (i.speed === "TRAFFIC_JAM" ? "jam" : "slow") as "slow" | "jam",
            }))
            .filter((s) => s.endIndex > s.startIndex);
          return {
            coordinates,
            totalDistanceKm: distanceKm,
            totalTimeMin: Math.round(secs / 60),
            delayMin: Math.max(0, Math.round((secs - staticSecs) / 60)),
            slowSegments,
          } satisfies TrafficRoute;
        })
        .filter((r): r is TrafficRoute => r !== null);
    } catch (error) {
      console.error("[TeslaNavigation] Live verkeersinformatie niet opgehaald:", error);
      throw error instanceof Error ? error : new Error("Onbekende fout bij het ophalen van live verkeersinformatie.");
    }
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
