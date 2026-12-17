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
 * Schat tol voor een bestaande routegeometrie. We sturen de volledige route
 * als latitude,longitude-punten naar TollGuru. Dat voorkomt encoder-/precisie-
 * verschillen en laat TollGuru de exacte gekozen route beoordelen.
 * Zonder beschikbare prijs blijft de uitkomst onbekend; nooit stilzwijgend nul.
 */
export const fetchRouteTollEstimate = createServerFn({ method: "POST" })
  .inputValidator((raw: unknown) => tollInput.parse(raw))
  .handler(async ({ data }): Promise<RouteTollEstimate> => {
    const tollGuruKey = tollGuruApiKey();
    if (!tollGuruKey) {
      return {
        known: false,
        hasTolls: false,
        amounts: {},
        providerMessage: "Tolraming niet beschikbaar: TOLLGURU_API_KEY ontbreekt als Cloudflare Worker-secret. Google Routes levert voor veel Europese landen geen volledige tolprijzen.",
      };
    }

    const totals: Record<string, number> = {};
    let known = true;
    let hasTolls = false;

    const estimateSegment = async (coordinates: [number, number][]): Promise<TollSegmentEstimate> => {
      try {
        // TollGuru's documented path format is latitude,longitude|latitude,longitude.
        // Our internal coordinates are [longitude, latitude].
        const path = coordinates
          .map(([longitude, latitude]) => `${latitude.toFixed(6)},${longitude.toFixed(6)}`)
          .join("|");
        const response = await fetch("https://apis.tollguru.com/toll/v2/complete-polyline-from-mapping-service", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-api-key": tollGuruKey },
          body: JSON.stringify({
            mapProvider: "osm",
            path,
            vehicle: { type: "2AxlesAuto" },
          }),
          signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) {
          const details = (await response.text().catch(() => "")).replace(/\\s+/g, " ").slice(0, 500);
          console.error("[TeslaNavigation] TollGuru-aanvraag mislukt:", response.status, details);
          return {
            known: false,
            hasTolls: false,
            amounts: {},
            providerMessage: `TollGuru gaf HTTP ${response.status} terug.${details ? ` Melding: ${details}` : ""} Controleer TOLLGURU_API_KEY en het TollGuru-account.`,
          };
        }
        const json = await response.json() as {
          status?: string;
          summary?: { currency?: string };
          route?: {
            hasTolls?: boolean;
            costs?: { cash?: number | null | false; minimumTollCost?: number | null | false };
          };
          message?: string;
          error?: string;
        };
        if (String(json.status ?? "").toUpperCase() !== "OK" || !json.route || typeof json.route.hasTolls !== "boolean") {
          const reason = json.message || json.error || "Onvolledige of ongeldige API-respons.";
          console.error("[TeslaNavigation] Ongeldige TollGuru-respons:", JSON.stringify(json).slice(0, 1200));
          return { known: false, hasTolls: false, amounts: {}, providerMessage: `TollGuru kon de route niet berekenen: ${reason}` };
        }
        if (!json.route.hasTolls) {
          return { known: true, hasTolls: false, amounts: {} };
        }
        const currency = String(json.summary?.currency ?? "").toUpperCase();
        const amount = typeof json.route.costs?.cash === "number"
          ? json.route.costs.cash
          : typeof json.route.costs?.minimumTollCost === "number"
            ? json.route.costs.minimumTollCost
            : null;
        if (!/^[A-Z]{3}$/.test(currency) || amount === null || !Number.isFinite(amount) || amount < 0) {
          return {
            known: false,
            hasTolls: true,
            amounts: {},
            providerMessage: "TollGuru heeft tolwegen gevonden, maar geen bruikbaar totaalbedrag of valuta teruggegeven.",
          };
        }
        return { known: true, hasTolls: true, amounts: { [currency]: amount } };
      } catch (error) {
        console.error("[TeslaNavigation] TollGuru niet bereikbaar:", error);
        return {
          known: false,
          hasTolls: false,
          amounts: {},
          providerMessage: error instanceof Error ? `TollGuru-aanvraag mislukt: ${error.message}` : "TollGuru is niet bereikbaar.",
        };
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
    return {
      known,
      hasTolls,
      amounts: totals,
      providerMessage: results.find((result) => result.providerMessage)?.providerMessage,
    };
  });
