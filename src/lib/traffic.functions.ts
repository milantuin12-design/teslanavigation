import { createServerFn } from "@tanstack/react-start";
import { decodeTrafficPolyline, trafficInput } from "./traffic.server";



export type TrafficIncident = {
  id: string;
  kind: "jam" | "works" | "closure" | "incident";
  title: string;
  description: string;
  coordinates: [number, number][];
};

let ndwIncidentCache: { expiresAt: number; incidents: TrafficIncident[] } | null = null;

function decodeXmlText(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)));
}

function xmlValue(record: string, tag: string): string {
  const pattern = "<(?:[\\w.-]+:)?" + tag + "\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?" + tag + ">";
  const match = record.match(new RegExp(pattern, "i"));
  if (!match) return "";
  const value = match[1].match(/<(?:[\w.-]+:)?value\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?value>/i)?.[1] ?? match[1].replace(/<[^>]+>/g, " ");
  return decodeXmlText(value).replace(/\s+/g, " ").trim();
}

/** Live files, incidenten, afsluitingen en werkzaamheden uit de gratis NDW-open-datafeed. */
export const fetchTrafficIncidents = createServerFn({ method: "GET" }).handler(async (): Promise<TrafficIncident[]> => {
  if (ndwIncidentCache && ndwIncidentCache.expiresAt > Date.now()) return ndwIncidentCache.incidents;
  const response = await fetch("https://opendata.ndw.nu/actueel_beeld.xml.gz", {
    headers: { Accept: "application/xml, text/xml, */*" },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("NDW-verkeersfeed niet bereikbaar (HTTP " + response.status + ")");
  // NDW serves this .gz file as application/xml without Content-Encoding.
  // Therefore fetch() does not transparently decompress it; unzip the bytes explicitly.
  const payload = await response.arrayBuffer();
  const bytes = new Uint8Array(payload);
  let xml: string;
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const decompressed = new Blob([payload]).stream().pipeThrough(new DecompressionStream("gzip"));
    xml = await new Response(decompressed).text();
  } else {
    // Also accept a transparently decompressed response from an intermediary.
    xml = new TextDecoder("utf-8").decode(bytes);
  }
  if (!xml.includes("<") || xml.includes("\\u0000")) {
    throw new Error("NDW-feed kon niet als XML worden gelezen");
  }
  const incidents: TrafficIncident[] = [];
  const recordPattern = new RegExp("<(?:[\\w.-]+:)?situationRecord\\b([^>]*)>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?situationRecord>", "gi");
  for (const match of xml.matchAll(recordPattern)) {
    if (incidents.length >= 1800) break;
    const attrs = match[1] ?? "";
    const record = match[2] ?? "";
    const type = (attrs + " " + (record.match(/xsi:type=["']([^"']+)["']/i)?.[1] ?? "")).toLowerCase();
    const isJam = /abnormaltraffic/.test(type);
    const isWorks = /roadorcarriagewayorlane|roadworks?|roadwork|maintenanceworks|construction/.test(type);
    const isClosure = /closure|closed|stoppage/.test(type) || (isWorks && /closed|closure|afsluit/i.test(record));
    if (!isJam && !isWorks && !isClosure) continue;

    const positionPattern = new RegExp("<(?:[\\w.-]+:)?posList\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?posList>", "i");
    const singlePositionPattern = new RegExp("<(?:[\\w.-]+:)?pos\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?pos>", "i");
    const posList = record.match(positionPattern)?.[1] ?? record.match(singlePositionPattern)?.[1] ?? "";
    const numbers = (posList.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number).filter(Number.isFinite);
    const coordinates: [number, number][] = [];
    for (let i = 0; i + 1 < numbers.length; i += 2) {
      const lat = numbers[i], lng = numbers[i + 1];
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) coordinates.push([lat, lng]);
    }
    if (!coordinates.length) continue;

    const id = attrs.match(/\bid=["']([^"']+)["']/i)?.[1] ?? "ndw-" + incidents.length;
    const reason = xmlValue(record, "causeDescription") || xmlValue(record, "generalPublicComment") || xmlValue(record, "comment");
    const road = xmlValue(record, "roadName") || xmlValue(record, "roadNumber") || xmlValue(record, "locationName");
    const kind: TrafficIncident["kind"] = isJam ? "jam" : isClosure ? "closure" : isWorks ? "works" : "incident";
    const title = kind === "jam" ? "File" : kind === "closure" ? "Wegafsluiting" : "Wegwerkzaamheden";
    incidents.push({ id, kind, title: road ? title + " · " + road : title, description: reason || (road ? "Melding op " + road : "Actuele verkeersmelding van NDW"), coordinates });
  }
  ndwIncidentCache = { expiresAt: Date.now() + 3 * 60 * 1000, incidents };
  return incidents;
});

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

function trafficApiKey(): string | undefined {
  return (
    process.env["GOOGLE_MAPS_API_KEY"] ||
    (import.meta.env["VITE_LOVABLE_CONNECTOR_GOOGLE_MAPS_BROWSER_KEY"] as string | undefined) ||
    undefined
  );
}

/**
 * Live routes met files en wegwerkzaamheden. Geeft null terug als er geen
 * verkeersbron beschikbaar is, zodat de client op de offline berekening terugvalt.
 */
export const fetchTrafficRoutes = createServerFn({ method: "POST" })
  .inputValidator((raw: unknown) => trafficInput.parse(raw))
  .handler(async ({ data }): Promise<TrafficRoute[] | null> => {
    const key = trafficApiKey();
    if (!key) return null;

    const body = {
      origin: { location: { latLng: { latitude: data.origin.lat, longitude: data.origin.lng } } },
      destination: { location: { latLng: { latitude: data.destination.lat, longitude: data.destination.lng } } },
      intermediates: data.waypoints.map((w) => ({
        location: { latLng: { latitude: w.lat, longitude: w.lng } },
      })),
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_AWARE_OPTIMAL",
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
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return null;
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
      if (routes.length === 0) return null;

      return routes
        .map((r) => {
          const secs = Number((r.duration ?? "0s").replace("s", "")) || 0;
          const staticSecs = Number((r.staticDuration ?? r.duration ?? "0s").replace("s", "")) || secs;
          const encoded = r.polyline?.encodedPolyline;
          if (!encoded) return null;
          const coordinates = decodeTrafficPolyline(encoded);
          const slowSegments: TrafficSegment[] = (r.travelAdvisory?.speedReadingIntervals ?? [])
            .filter((i) => i.speed === "SLOW" || i.speed === "TRAFFIC_JAM")
            .map((i) => ({
              startIndex: Math.max(0, i.startPolylinePointIndex ?? 0),
              endIndex: Math.min(coordinates.length - 1, i.endPolylinePointIndex ?? coordinates.length - 1),
              severity: (i.speed === "TRAFFIC_JAM" ? "jam" : "slow") as "slow" | "jam",
            }))
            .filter((s) => s.endIndex > s.startIndex);
          return {
            coordinates,
            totalDistanceKm: Math.round(((r.distanceMeters ?? 0) / 1000) * 10) / 10,
            totalTimeMin: Math.round(secs / 60),
            delayMin: Math.max(0, Math.round((secs - staticSecs) / 60)),
            slowSegments,
          } satisfies TrafficRoute;
        })
        .filter((r): r is TrafficRoute => r !== null);
    } catch {
      return null;
    }
  });
