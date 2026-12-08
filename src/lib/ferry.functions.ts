import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const ferrySearchInput = z.object({
  from: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
  to: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
  arrivalAtPort: z.string().datetime(),
});

type FerrySailing = {
  id: string;
  departure: string;
  arrival: string;
  departurePort: string;
  arrivalPort: string;
  operator: string;
  vessel: string;
  priceFromEuro: number | null;
  hasVehicles: boolean;
};

type FerryhopperSearchResponse = {
  legs?: Array<{
    options?: Array<{
      id: string;
      segments?: Array<{
        departurePort?: { name?: string };
        arrivalPort?: { name?: string };
        departureDateTime?: string;
        arrivalDateTime?: string;
        ownerCompany?: { name?: string };
        vessel?: { name?: string };
        accommodations?: Array<{ expectedPrice?: { totalPriceInCents?: number } }>;
        hasVehicles?: boolean;
      }>;
    }>;
  }>;
};

async function reverseGeocodePort(lat: number, lon: number): Promise<string | null> {
  const url = new URL("https://nominatim.openstreetmap.org/reverse");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("lat", String(lat));
  url.searchParams.set("lon", String(lon));
  url.searchParams.set("zoom", "16");
  url.searchParams.set("addressdetails", "1");
  const response = await fetch(url, {
    headers: { "User-Agent": "TeslaNavigation/1.0 (teslanavigation.milantuin12.workers.dev)", "Accept-Language": "nl,en" },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return null;
  const data = await response.json() as {
    name?: string;
    display_name?: string;
    address?: Record<string, string | undefined>;
  };
  const address = data.address ?? {};
  const specific = address.port || address.harbour || address.terminal || address.marina || data.name;
  if (specific) return String(specific);
  return address.city || address.town || address.village || address.municipality || null;
}

async function callFerryhopper(arguments_: Record<string, unknown>) {
  const response = await fetch("https://mcp.ferryhopper.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "User-Agent": "teslanavigation/1.0",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "search_ferry_trips",
        arguments: arguments_,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": {
            name: "teslanavigation",
            title: "TeslaNavigation",
            version: "1.0.0",
          },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Ferryhopper reageerde met HTTP ${response.status}`);
  const raw = await response.text();
  let payload: any;
  try {
    payload = JSON.parse(raw);
  } catch {
    const dataLines = raw.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim());
    for (const line of dataLines.reverse()) {
      try { payload = JSON.parse(line); break; } catch { /* probeer volgende SSE-regel */ }
    }
  }
  if (!payload || payload.error || payload.result?.isError) throw new Error("Ferryhopper kon geen overtochten ophalen.");
  const result = payload.result ?? payload;
  if (result.structuredContent) return result.structuredContent;
  const textBlock = result.content?.find((item: { type?: string }) => item.type === "text")?.text;
  if (textBlock) {
    try { return JSON.parse(textBlock); } catch { /* geen JSON-tekst beschikbaar */ }
  }
  throw new Error("Ferryhopper gaf geen herkenbare dienstregeling terug.");
}

export const searchFerrySailings = createServerFn({ method: "POST" })
  .inputValidator((raw: unknown) => ferrySearchInput.parse(raw))
  .handler(async ({ data }): Promise<{ departurePort: string; arrivalPort: string; arrivalAtPort: string; sailings: FerrySailing[]; source: "Ferryhopper" } | null> => {
    try {
      // Nominatim vraagt maximaal één reverse-geocodeverzoek per seconde.
      const departurePort = await reverseGeocodePort(data.from.lat, data.from.lng);
      await new Promise((resolve) => setTimeout(resolve, 1100));
      const arrivalPort = await reverseGeocodePort(data.to.lat, data.to.lng);
      if (!departurePort || !arrivalPort) return null;
      const arrivalAtPort = new Date(data.arrivalAtPort);
      const departureDate = [
        arrivalAtPort.getFullYear(),
        String(arrivalAtPort.getMonth() + 1).padStart(2, "0"),
        String(arrivalAtPort.getDate()).padStart(2, "0"),
      ].join("-");
      const nextDate = new Date(arrivalAtPort);
      nextDate.setDate(nextDate.getDate() + 1);
      const nextDepartureDate = [nextDate.getFullYear(), String(nextDate.getMonth() + 1).padStart(2, "0"), String(nextDate.getDate()).padStart(2, "0")].join("-");
      const results = await Promise.all([departureDate, nextDepartureDate].map((date) =>
        callFerryhopper({ legs: [{ departureLocation: departurePort, arrivalLocation: arrivalPort, departureDate: date }] })
      )) as FerryhopperSearchResponse[];
      const options = results.flatMap((result) => result.legs?.[0]?.options ?? []);
      const sailings: FerrySailing[] = options.flatMap((option) => {
        const segment = option.segments?.[0];
        if (!segment?.departureDateTime || !segment.arrivalDateTime || segment.hasVehicles !== true) return [];
        const departureMs = new Date(segment.departureDateTime).getTime();
        if (!Number.isFinite(departureMs) || departureMs < arrivalAtPort.getTime()) return [];
        const cents = (segment.accommodations ?? [])
          .map((item) => Number(item.expectedPrice?.totalPriceInCents))
          .filter((value) => Number.isFinite(value) && value >= 0);
        const price = cents.length ? Math.min(...cents) / 100 : null;
        return [{
          id: option.id,
          departure: segment.departureDateTime,
          arrival: segment.arrivalDateTime,
          departurePort: segment.departurePort?.name ?? departurePort,
          arrivalPort: segment.arrivalPort?.name ?? arrivalPort,
          operator: segment.ownerCompany?.name ?? "Onbekende rederij",
          vessel: segment.vessel?.name ?? "Onbekend schip",
          priceFromEuro: price,
          hasVehicles: segment.hasVehicles === true,
        }];
      }).sort((a, b) => new Date(a.departure).getTime() - new Date(b.departure).getTime());
      return { departurePort, arrivalPort, arrivalAtPort: data.arrivalAtPort, sailings, source: "Ferryhopper" };
    } catch (error) {
      console.warn("[TeslaNavigation] Ferryhopper zoekfout:", error);
      return null;
    }
  });
