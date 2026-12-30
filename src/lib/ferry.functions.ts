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

async function reverseGeocodePort(lat: number, lon: number): Promise<string[]> {
  const url = new URL("https://nominatim.openstreetmap.org/reverse");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("lat", String(lat));
  url.searchParams.set("lon", String(lon));
  url.searchParams.set("zoom", "18");
  url.searchParams.set("addressdetails", "1");
  const response = await fetch(url, {
    headers: {
      "User-Agent": "TeslaNavigation/1.0 (teslanavigation.milantuin12.workers.dev)",
      "Accept-Language": "nl,en",
    },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return [];
  const data = (await response.json()) as {
    name?: string;
    display_name?: string;
    address?: Record<string, string | undefined>;
  };
  const address = data.address ?? {};
  const specific =
    address.port || address.harbour || address.terminal || address.marina || data.name;
  const city =
    address.city || address.town || address.village || address.municipality || address.county;
  return [
    ...new Set(
      [specific, city]
        .filter((value): value is string => Boolean(value && value.trim()))
        .map((value) => value.trim()),
    ),
  ];
}

async function callFerryhopper(
  arguments_: Record<string, unknown>,
  toolName = "search_ferry_trips",
) {
  const response = await fetch("https://mcp.ferryhopper.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "User-Agent": "teslanavigation/1.0",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: toolName,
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
    const dataLines = raw
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim());
    for (const line of dataLines.reverse()) {
      try {
        payload = JSON.parse(line);
        break;
      } catch {
        /* probeer volgende SSE-regel */
      }
    }
  }
  if (!payload || payload.error || payload.result?.isError)
    throw new Error("Ferryhopper kon geen overtochten ophalen.");
  const result = payload.result ?? payload;
  if (result.structuredContent) return result.structuredContent;
  const textBlock = result.content?.find((item: { type?: string }) => item.type === "text")?.text;
  if (textBlock) {
    try {
      return JSON.parse(textBlock);
    } catch {
      /* geen JSON-tekst beschikbaar */
    }
  }
  throw new Error("Ferryhopper gaf geen herkenbare dienstregeling terug.");
}

export const searchFerrySailings = createServerFn({ method: "POST" })
  .inputValidator((raw: unknown) => ferrySearchInput.parse(raw))
  .handler(
    async ({
      data,
    }): Promise<{
      departurePort: string;
      arrivalPort: string;
      arrivalAtPort: string;
      sailings: FerrySailing[];
      source: "Ferryhopper";
    } | null> => {
      try {
        // Zoek de exacte haven én de bijbehorende plaatsnaam. De tweede zoekslag
        // voorkomt dat een reverse-geocode op een terminalnaam een route mist.
        const departureCandidates = await reverseGeocodePort(data.from.lat, data.from.lng);
        await new Promise((resolve) => setTimeout(resolve, 1100));
        const arrivalCandidates = await reverseGeocodePort(data.to.lat, data.to.lng);
        if (!departureCandidates.length || !arrivalCandidates.length) return null;

        const arrivalAtPort = new Date(data.arrivalAtPort);
        if (!Number.isFinite(arrivalAtPort.getTime())) return null;
        const dateForOffset = (offset: number) => {
          const date = new Date(arrivalAtPort);
          date.setUTCDate(date.getUTCDate() + offset);
          return date.toISOString().slice(0, 10);
        };

        // Eerst de beste haven/plaats-combinatie. Zoek meerdere opeenvolgende
        // dagen omdat een route soms pas na middernacht bij de haven aankomt.
        let discoveredArrivalPorts: string[] = [];
        try {
          const connections = (await callFerryhopper(
            { portLocation: departureCandidates[0] },
            "get_direct_connections_for_ports",
          )) as { connectedDestinations?: { ports?: Array<{ name?: string }> } };
          const targetNames = arrivalCandidates.map((name) => name.toLocaleLowerCase());
          discoveredArrivalPorts = (connections.connectedDestinations?.ports ?? [])
            .map((port) => port.name)
            .filter((name): name is string => Boolean(name))
            .filter((name) =>
              targetNames.some(
                (target) =>
                  name.toLocaleLowerCase().includes(target) ||
                  target.includes(name.toLocaleLowerCase()),
              ),
            );
        } catch (error) {
          console.warn(
            "[TeslaNavigation] Ferryhopper directe verbindingen niet beschikbaar:",
            error,
          );
        }

        const locationPairs: Array<[string, string]> = [
          [departureCandidates[0], discoveredArrivalPorts[0] ?? arrivalCandidates[0]],
          ...(departureCandidates[1] && arrivalCandidates[1]
            ? [[departureCandidates[1], arrivalCandidates[1]] as [string, string]]
            : []),
          ...(departureCandidates[1] && !arrivalCandidates[1]
            ? [[departureCandidates[1], arrivalCandidates[0]] as [string, string]]
            : []),
          ...(!departureCandidates[1] && arrivalCandidates[1]
            ? [[departureCandidates[0], arrivalCandidates[1]] as [string, string]]
            : []),
        ];
        const uniquePairs = [
          ...new Map(locationPairs.map((pair) => [pair.join("|").toLowerCase(), pair])).values(),
        ];
        const allOptions: Array<
          NonNullable<NonNullable<FerryhopperSearchResponse["legs"]>[number]["options"]>[number]
        > = [];

        // Ferryhopper adviseert circa 6 verzoeken per seconde. Werk daarom in
        // kleine batches en breid de datumzoektocht uit tot zeven kalenderdagen.
        for (const [departureLocation, arrivalLocation] of uniquePairs) {
          const dates = Array.from({ length: 7 }, (_, index) => dateForOffset(index));
          for (let offset = 0; offset < dates.length; offset += 4) {
            const batch = dates.slice(offset, offset + 4);
            const results = await Promise.all(
              batch.map(async (departureDate) => {
                try {
                  return (await callFerryhopper({
                    legs: [{ departureLocation, arrivalLocation, departureDate }],
                  })) as FerryhopperSearchResponse;
                } catch (error) {
                  console.warn(
                    "[TeslaNavigation] Ferryhopper datumzoekopdracht mislukt:",
                    departureDate,
                    error,
                  );
                  return null;
                }
              }),
            );
            for (const result of results) {
              allOptions.push(...(result?.legs?.[0]?.options ?? []));
            }
          }
          // Stop zodra er een passende voertuigafvaart is gevonden; de volgende
          // plaatsnaam is alleen een fallback voor een niet-herkende havennaam.
          const hasMatchingVehicleSailing = allOptions.some((option) => {
            const segment = option.segments?.[0];
            const departureMs = segment?.departureDateTime
              ? new Date(segment.departureDateTime).getTime()
              : NaN;
            return (
              segment?.hasVehicles === true &&
              Number.isFinite(departureMs) &&
              departureMs >= arrivalAtPort.getTime()
            );
          });
          if (hasMatchingVehicleSailing) break;
        }

        const sailings: FerrySailing[] = allOptions
          .flatMap((option) => {
            const segment = option.segments?.[0];
            if (
              !segment?.departureDateTime ||
              !segment.arrivalDateTime ||
              segment.hasVehicles !== true
            )
              return [];
            const departureMs = new Date(segment.departureDateTime).getTime();
            if (!Number.isFinite(departureMs) || departureMs < arrivalAtPort.getTime()) return [];
            const cents = (segment.accommodations ?? [])
              .map((item) => Number(item.expectedPrice?.totalPriceInCents))
              .filter((value) => Number.isFinite(value) && value >= 0);
            const price = cents.length ? Math.min(...cents) / 100 : null;
            return [
              {
                id: option.id,
                departure: segment.departureDateTime,
                arrival: segment.arrivalDateTime,
                departurePort: segment.departurePort?.name ?? departureCandidates[0],
                arrivalPort: segment.arrivalPort?.name ?? arrivalCandidates[0],
                operator: segment.ownerCompany?.name ?? "Onbekende rederij",
                vessel: segment.vessel?.name ?? "Onbekend schip",
                priceFromEuro: price,
                hasVehicles: true,
              },
            ];
          })
          .sort((a, b) => new Date(a.departure).getTime() - new Date(b.departure).getTime());

        return {
          departurePort: sailings[0]?.departurePort ?? departureCandidates[0],
          arrivalPort: sailings[0]?.arrivalPort ?? arrivalCandidates[0],
          arrivalAtPort: data.arrivalAtPort,
          sailings,
          source: "Ferryhopper",
        };
      } catch (error) {
        console.warn("[TeslaNavigation] Ferryhopper zoekfout:", error);
        return null;
      }
    },
  );
