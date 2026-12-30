import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type {
  ChargerConfig,
  ChargerLifecycleStatus,
  ClosureInfo,
  ConstructionInfo,
  OpeningHours,
  PlannedUpgrade,
  PriceBlock,
  ParkingFeeBlock,
  StallState,
  Supercharger,
  VotingInfo,
  WorksInfo,
  TrafficForecast,
} from "./tesla-types";
import tariffDataset from "@/data/supercharger-tariffs.json";
import {
  getMaxSpeedFromConfigs,
  getTotalStallsFromConfigs,
  getVersionsFromConfigs,
  normalizeChargerConfigs,
  normalizeOpeningHours,
  parseChargerConfigsFromLegacy,
} from "./tesla-utils";
import { createRegionalTrafficForecast } from "./traffic-forecast";

function normalizeStallData(totalStalls?: number | null, stallTypes?: string | null) {
  const rawParts = (stallTypes ?? "")
    .split(/[,+]/)
    .map((part) => part.trim())
    .filter(Boolean);
  const uniqueParts = rawParts.filter((part, index) => rawParts.indexOf(part) === index);
  const parsedTotal = uniqueParts.reduce((sum, part) => {
    const match = part.match(/^(\d+)\s*x/i);
    return sum + (match ? Number(match[1]) : 0);
  }, 0);

  return {
    totalStalls: parsedTotal > 0 ? parsedTotal : (totalStalls ?? undefined),
    stallTypes: uniqueParts.length > 0 ? uniqueParts.join(", ") : (stallTypes ?? undefined),
  };
}

const SELECT_COLS =
  "id,name,lat,lng,total_stalls,stall_types,occupied_stalls,country,province,city,max_speed_kw,versions,opening_time,closing_time,opening_hours,trailer_friendly,is_available,charger_configs,parking_fee,parking_fee_amount,parking_free_minutes,parking_per_minutes,parking_per_euro,parking_blocks,price_currency,price_per_kwh,price_per_kwh_peak,peak_hours,in_parking_garage,status,construction,works,closure,owner_id,owner_name,low_speed,published,notes,reopen_at,planned_upgrade,stall_states,permanently_closed_at,data_source,voting,hidden,photos,price_blocks,traffic_forecast";
const SELECT_COLS_WITHOUT_CURRENCY = SELECT_COLS.replace("price_currency,", "");
const SELECT_COLS_WITHOUT_TRAFFIC = SELECT_COLS.replace(",traffic_forecast", "");
const SELECT_COLS_WITHOUT_PARKING_BLOCKS = SELECT_COLS.replace("parking_blocks,", "");
const SELECT_COLS_WITHOUT_BOTH = SELECT_COLS_WITHOUT_PARKING_BLOCKS.replace("price_currency,", "");

type Row = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  total_stalls: number | null;
  stall_types: string | null;
  occupied_stalls: number | null;
  country: string | null;
  province: string | null;
  city: string | null;
  max_speed_kw: number | null;
  versions: string[] | null;
  opening_time: string | null;
  closing_time: string | null;
  opening_hours: OpeningHours | null;
  trailer_friendly: boolean | null;
  is_available: boolean | null;
  charger_configs: ChargerConfig[] | null;
  parking_fee: boolean | null;
  parking_fee_amount?: number | null;
  parking_free_minutes?: number | null;
  parking_per_minutes?: number | null;
  parking_per_euro?: number | null;
  parking_blocks?: ParkingFeeBlock[] | null;
  price_per_kwh?: number | null;
  price_currency?: string | null;
  price_per_kwh_peak?: number | null;
  peak_hours?: string | null;
  price_blocks?: PriceBlock[] | null;
  in_parking_garage: boolean | null;
  status: string | null;
  construction: ConstructionInfo | null;
  works: WorksInfo | null;
  closure: ClosureInfo | null;
  owner_id: string | null;
  owner_name: string | null;
  low_speed: boolean | null;
  published: boolean | null;
  notes: string | null;
  reopen_at: string | null;
  planned_upgrade: PlannedUpgrade | null;
  stall_states?: StallState[] | null;
  permanently_closed_at?: string | null;
  data_source?: string | null;
  voting?: VotingInfo | null;
  hidden?: boolean | null;
  photos?: string[] | null;
  traffic_forecast?: TrafficForecast | null;
};

const LIFECYCLE: ChargerLifecycleStatus[] = [
  "operational",
  "construction",
  "works",
  "works_closed",
  "temp_closed",
  "long_closed",
  "voting",
  "plan",
  "permit",
  "expanding",
  "permanent_closed",
  "unknown",
];

type OwnerRow = {
  name: string;
  logo_url: string | null;
  description: string | null;
  website: string | null;
  contact: string | null;
  notes: string | null;
};

type NetworkLocation = Pick<Supercharger, "id" | "lat" | "lng">;

function rowToCharger(
  row: Row,
  owners?: Map<string, OwnerRow>,
  network: NetworkLocation[] = [],
): Supercharger {
  const normalized = normalizeStallData(row.total_stalls, row.stall_types);
  const chargerConfigs =
    normalizeChargerConfigs(row.charger_configs).length > 0
      ? normalizeChargerConfigs(row.charger_configs)
      : parseChargerConfigsFromLegacy(
          row.stall_types,
          row.total_stalls,
          row.max_speed_kw,
          row.versions,
        );
  let status = (LIFECYCLE as string[]).includes(row.status ?? "")
    ? (row.status as ChargerLifecycleStatus)
    : "operational";
  // Tijdelijke admin-statussen lopen automatisch af op het ingestelde moment.
  const temporaryStatus =
    status === "temp_closed" ||
    status === "long_closed" ||
    status === "works_closed" ||
    status === "unknown";
  const autoReopened =
    temporaryStatus && !!row.reopen_at && new Date(row.reopen_at).getTime() <= Date.now();
  if (autoReopened) status = "operational";
  const owner = row.owner_id ? owners?.get(row.owner_id) : undefined;
  return {
    id: row.id,
    name: row.name,
    lat: row.lat,
    lng: row.lng,
    totalStalls: getTotalStallsFromConfigs(chargerConfigs) ?? normalized.totalStalls,
    occupiedStalls: row.occupied_stalls ?? undefined,
    stallTypes: normalized.stallTypes,
    country: row.country ?? undefined,
    province: row.province ?? undefined,
    city: row.city ?? undefined,
    // max_speed_kw is an effective site limit and may deliberately be lower
    // than the hardware rating in charger_configs.
    maxSpeedKw: row.max_speed_kw ?? getMaxSpeedFromConfigs(chargerConfigs) ?? undefined,
    versions:
      getVersionsFromConfigs(chargerConfigs).length > 0
        ? getVersionsFromConfigs(chargerConfigs)
        : (row.versions ?? []),
    chargerConfigs,
    openingHours: normalizeOpeningHours(row.opening_hours, row.opening_time, row.closing_time),
    openingTime: row.opening_time,
    closingTime: row.closing_time,
    trailerFriendly: !!row.trailer_friendly,
    trailerFriendlyStalls:
      row.construction?.trailerFriendlyStalls != null
        ? Math.max(0, Math.floor(Number(row.construction.trailerFriendlyStalls) || 0))
        : row.trailer_friendly
          ? 1
          : 0,
    isAvailable: autoReopened ? true : row.is_available !== false,
    parkingFee: !!row.parking_fee,
    parkingFeeAmount: row.parking_fee_amount ?? null,
    parkingFreeMinutes: row.parking_free_minutes ?? null,
    parkingPerMinutes: row.parking_per_minutes ?? null,
    parkingPerEuro: row.parking_per_euro ?? null,
    parkingBlocks: Array.isArray(row.parking_blocks) ? row.parking_blocks : null,
    priceCurrency: row.price_currency ?? "EUR",
    pricePerKwh: row.price_per_kwh ?? null,
    pricePerKwhPeak: row.price_per_kwh_peak ?? null,
    peakHours: row.peak_hours ?? null,
    priceBlocks: Array.isArray(row.price_blocks) ? (row.price_blocks as PriceBlock[]) : null,
    inParkingGarage: !!row.in_parking_garage,
    status,
    construction: row.construction ?? {},
    trafficForecast: (() => {
      const generated = createRegionalTrafficForecast(
        {
          id: row.id,
          name: row.name,
          city: row.city ?? undefined,
          province: row.province ?? undefined,
          country: row.country ?? undefined,
          totalStalls: getTotalStallsFromConfigs(chargerConfigs) ?? normalized.totalStalls,
          lat: row.lat,
          lng: row.lng,
        },
        network,
      );
      const stored = row.construction?.trafficForecast ?? row.traffic_forecast;
      // Automatisch gegenereerde profielen worden steeds vernieuwd met de nieuwste
      // stationspecifieke meetgegevens; handmatig door de beheerder ingestelde profielen blijven intact.
      const forecast = stored?.source === "admin" ? stored : generated;
      return forecast?.source === "regional-estimate"
        ? { ...forecast, holidayPeriods: [] }
        : forecast;
    })(),
    siteAmenities: Array.isArray(row.construction?.siteAmenities)
      ? row.construction.siteAmenities.filter(
          (item: unknown): item is string => typeof item === "string",
        )
      : [],
    works: row.works ?? {},
    closure: row.closure ?? {},
    ownerId: row.owner_id,
    ownerName: row.owner_name ?? owner?.name ?? null,
    ownerLogoUrl: owner?.logo_url ?? null,
    ownerDescription: owner?.description ?? null,
    ownerWebsite: owner?.website ?? null,
    ownerContact: owner?.contact ?? null,
    ownerNotes: owner?.notes ?? null,
    lowSpeed: !!row.low_speed,
    published: row.published !== false,
    notes: row.notes,
    reopenAt: row.reopen_at,
    plannedUpgrade: row.planned_upgrade ?? {},
    stallStates: Array.isArray(row.stall_states) ? row.stall_states : [],
    permanentlyClosedAt: row.permanently_closed_at ?? null,
    dataSource: row.data_source === "automatic" ? "automatic" : "manual",
    voting: row.voting ?? {},
    hidden: !!row.hidden,
    photos: row.photos ?? [],
  };
}

type TariffOverride = {
  country: string;
  countryAliases?: string[];
  match: string[];
  pricePerKwh?: number;
  currency?: string;
  priceBlocks?: { from: string; to: string; pricePerKwh: number }[];
};

function normalizeTariffMatch(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function applyTariffOverride(row: Row): Row {
  // An explicitly saved admin tariff takes precedence over the bundled import.
  // The bundled file is only a fallback for stations without a cloud tariff.
  // Only saved time blocks count as a complete tariff.
  // Legacy price_per_kwh values are hidden in admin and must be upgraded
  // from the published time-block dataset whenever a matching station exists.
  const hasSavedTariff = Array.isArray(row.price_blocks) && row.price_blocks.length > 0;
  if (hasSavedTariff || row.status !== "operational") return row;
  const tariffs = (tariffDataset as unknown as { tariffs: TariffOverride[] }).tariffs;
  const country = normalizeTariffMatch(row.country ?? "");
  const name = normalizeTariffMatch([row.name, row.city, row.province].filter(Boolean).join(" "));
  const match = tariffs.find((tariff) => {
    const countries = [tariff.country, ...(tariff.countryAliases ?? [])];
    if (!countries.some((value) => normalizeTariffMatch(value) === country)) return false;
    return tariff.match.some((term) => {
      const normalizedTerm = normalizeTariffMatch(term);
      return name === normalizedTerm || name.includes(normalizedTerm);
    });
  });
  if (!match) return row;
  return {
    ...row,
    price_currency: match.currency ?? "EUR",
    price_per_kwh: null,
    price_per_kwh_peak: null,
    peak_hours: null,
    price_blocks: match.priceBlocks?.length
      ? match.priceBlocks
      : typeof match.pricePerKwh === "number"
        ? [{ from: "00:00", to: "24:00", pricePerKwh: match.pricePerKwh }]
        : null,
  };
}

/**
 * Local-first: de meegeleverde dataset (src/data/superchargers.json) is de basis.
 * Lukt het ophalen van de cloud-overlay niet, dan blijft de app gewoon werken met
 * de lokale data — een mislukte update verwijdert dus nooit Superchargers.
 */
export const listSuperchargers = createServerFn({ method: "GET" }).handler(
  async (): Promise<Supercharger[]> => {
    const { localChargerDataset } = await import("./local-chargers.server");
    const localRows = localChargerDataset.chargers as unknown as Row[];
    // Refresh missing D1 time-block prices from the latest checked-in tariff file.
    // This does not overwrite any manually saved price_blocks.
    try {
      const { ensureBundledD1Seed } = await import("./d1-seed.server");
      await ensureBundledD1Seed();
    } catch (error) {
      console.warn("[TeslaNavigation] D1 baseline/tariff refresh skipped:", error);
    }
    const owners = new Map<string, OwnerRow>();
    for (const o of localChargerDataset.owners ?? []) owners.set(o.id, o);

    // Zonder legacy cloud-credentials mag de publieke kaart niet wachten op of
    // afhankelijk zijn van Lovable/Supabase. De volledige basisdataset en
    // tijdsgebonden tarieven zitten al in de repository.
    // Haal de actuele beheerdersdata uit Cloudflare D1 op; bij een lege of
    // nog niet aangemaakte database valt de kaart veilig terug op de ingebouwde dataset.

    // Haal de actuele clouddata volledig op. Een korte timeout kan in Preview
    // onterecht oude ingebouwde data tonen terwijl de database wel bereikbaar is.
    // Cloudflare D1 is the single source of truth for live Supercharger data.
    // The admin panel writes to D1, so the public map must read from that same
    // database; never fall back to the retired Supabase project.
    const cloud = async () => {
      const { getD1 } = await import("./d1.server");
      const db = getD1();
      const pageSize = 1000;
      const rows: Row[] = [];
      const jsonFields = new Set([
        "versions",
        "opening_hours",
        "charger_configs",
        "construction",
        "works",
        "closure",
        "planned_upgrade",
        "stall_states",
        "traffic_forecast",
        "photos",
        "price_blocks",
        "parking_blocks",
        "voting",
      ]);
      const booleanFields = new Set([
        "trailer_friendly",
        "is_available",
        "parking_fee",
        "in_parking_garage",
        "low_speed",
        "published",
        "hidden",
      ]);
      for (let from = 0; ; from += pageSize) {
        const page = await db
          .prepare(
            "SELECT * FROM superchargers WHERE COALESCE(published, 1) != 0 AND COALESCE(hidden, 0) = 0 ORDER BY name COLLATE NOCASE LIMIT ? OFFSET ?",
          )
          .bind(pageSize, from)
          .all<Record<string, unknown>>();
        if (!Array.isArray(page?.results))
          throw new Error(
            "Cloudflare D1 gaf geen geldige resultaten terug voor de Supercharger-lijst.",
          );
        const decoded = page.results.map((source) => {
          const row: Record<string, unknown> = { ...source };
          for (const field of jsonFields) {
            if (typeof row[field] === "string") {
              try {
                row[field] = JSON.parse(row[field] as string);
              } catch {
                /* keep malformed data visible for repair */
              }
            }
          }
          for (const field of booleanFields) {
            if (row[field] !== null && row[field] !== undefined)
              row[field] = Number(row[field]) === 1;
          }
          return row as unknown as Row;
        });
        rows.push(...decoded);
        if (decoded.length < pageSize) break;
      }
      const ownerResult = await db
        .prepare(
          "SELECT id,name,logo_url,description,website,contact,notes FROM charger_owners ORDER BY name COLLATE NOCASE",
        )
        .all<OwnerRow & { id: string }>();
      const winterSportsMode = await getD1AdminSetting("winter_sports_mode");
      const holidayPeriodMode = await getD1AdminSetting("holiday_period_mode");
      if (!Array.isArray(ownerResult?.results))
        throw new Error("Cloudflare D1 gaf geen geldige resultaten terug voor de eigenaarslijst.");
      return {
        rows,
        ownerRows: ownerResult.results,
        winterSportsMode,
        holidayPeriodMode,
      };
    };
    try {
      const result = await cloud();
      for (const o of result.ownerRows) owners.set(o.id, o);
      // De cloud blijft leidend voor actuele admin-gegevens.
      // Voor tarieven is de GitHub-dataset leidend zodra daarin een tarief staat:
      // zo worden oude cloudtarieven vervangen door de nieuwste Find Us-tarieven.
      const localById = new Map(localRows.map((row) => [row.id, row]));
      const network: NetworkLocation[] = result.rows.map((row) => ({
        id: row.id,
        lat: row.lat,
        lng: row.lng,
      }));
      return result.rows.map((row) => {
        const local = localById.get(row.id);
        const merged: Row = !local
          ? row
          : (() => {
              const cloudHasTariff =
                (Array.isArray(row.price_blocks) && row.price_blocks.length > 0) ||
                typeof row.price_per_kwh === "number";
              const localHasTariff =
                (Array.isArray(local.price_blocks) && local.price_blocks.length > 0) ||
                typeof local.price_per_kwh === "number";
              const useLocalTariff = !cloudHasTariff && localHasTariff;
              return {
                ...row,
                // Cloud admin-data may contain an empty photos array while the bundled
                // dataset still has the original location photos. Never erase those photos.
                photos:
                  Array.isArray(row.photos) && row.photos.length > 0
                    ? row.photos
                    : Array.isArray(local.photos)
                      ? local.photos
                      : [],
                price_per_kwh: useLocalTariff
                  ? (local.price_per_kwh ?? null)
                  : (row.price_per_kwh ?? null),
                price_per_kwh_peak: useLocalTariff
                  ? (local.price_per_kwh_peak ?? null)
                  : (row.price_per_kwh_peak ?? null),
                peak_hours: useLocalTariff ? (local.peak_hours ?? null) : (row.peak_hours ?? null),
                price_blocks: useLocalTariff
                  ? Array.isArray(local.price_blocks)
                    ? (local.price_blocks as PriceBlock[])
                    : null
                  : Array.isArray(row.price_blocks) && row.price_blocks.length > 0
                    ? row.price_blocks
                    : Array.isArray(local.price_blocks)
                      ? (local.price_blocks as PriceBlock[])
                      : null,
              };
            })();
        return {
          ...rowToCharger(applyTariffOverride(merged), owners, network),
          winterSportsMode: result.winterSportsMode,
          holidayPeriodMode: result.holidayPeriodMode,
        };
      });
    } catch (error) {
      // De kaart blijft bruikbaar als Supabase tijdelijk onbereikbaar is.
      // De lokale dataset bevat de volledige meegeleverde Superchargerbasis.
      console.error(
        "[TeslaNavigation] Cloudflare D1-data ophalen mislukt; toon lokale Superchargerdataset:",
        error,
      );
      if (!localRows.length) {
        throw new Error("Supabase is niet bereikbaar en de lokale Superchargerdataset is leeg.");
      }
      const network: NetworkLocation[] = localRows.map((row) => ({
        id: row.id,
        lat: row.lat,
        lng: row.lng,
      }));
      return localRows.map((row) => rowToCharger(applyTariffOverride(row), owners, network));
    }
  },
);

/** Additieve D1-import: werkt bestaande Superchargers bij en verwijdert nooit gegevens. */
export const importSuperchargers = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z.object({ chargers: z.array(z.record(z.unknown())).min(1).max(20000) }).parse(input),
  )
  .handler(async ({ data }) => {
    const user = await (await import("./auth-d1.server")).getCurrentD1User();
    if (!user?.is_admin)
      throw new Error("Alleen een ingelogde beheerder mag Superchargers importeren.");
    const { getD1 } = await import("./d1.server");
    const allowed = new Set(
      SELECT_COLS.split(",").concat([
        "notes",
        "hidden",
        "photos",
        "price_blocks",
        "parking_blocks",
        "occupied_stalls",
        "last_updated",
        "updated_at",
        "voting",
      ]),
    );
    const jsonColumns = new Set([
      "versions",
      "opening_hours",
      "charger_configs",
      "construction",
      "works",
      "closure",
      "planned_upgrade",
      "stall_states",
      "traffic_forecast",
      "photos",
      "price_blocks",
      "parking_blocks",
      "voting",
    ]);
    const db = getD1();
    let imported = 0;
    for (let i = 0; i < data.chargers.length; i += 100) {
      const statements = data.chargers
        .slice(i, i + 100)
        .map((raw) => {
          const row: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(raw))
            if (allowed.has(key) && value !== undefined) {
              row[key] =
                jsonColumns.has(key) && value !== null && typeof value !== "string"
                  ? JSON.stringify(value)
                  : typeof value === "boolean"
                    ? value
                      ? 1
                      : 0
                    : value;
            }
          if (!row.id) row.id = crypto.randomUUID();
          if (!row.data_source) row.data_source = "manual";
          if (
            typeof row.name !== "string" ||
            typeof row.lat !== "number" ||
            typeof row.lng !== "number" ||
            typeof row.country !== "string"
          )
            return null;
          const entries = Object.entries(row);
          const columns = entries.map(([k]) => k);
          const updates = columns
            .filter((k) => k !== "id")
            .map((k) => `${k}=excluded.${k}`)
            .join(",");
          return db
            .prepare(
              `INSERT INTO superchargers (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")}) ON CONFLICT(id) DO UPDATE SET ${updates || "id=excluded.id"}`,
            )
            .bind(...entries.map(([k, v]) => v));
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      if (statements.length) {
        await db.batch(statements);
        imported += statements.length;
      }
    }
    await db
      .prepare(
        "INSERT INTO admin_audit_log (id,user_id,action,target_count,details) VALUES (?,?,?,?,?)",
      )
      .bind(
        crypto.randomUUID(),
        user.id,
        "supercharger_import",
        imported,
        JSON.stringify({ source: "admin-import" }),
      )
      .run();
    return { imported };
  });

const chargerInput = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1).max(200),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  country: z.string().max(100),
  totalStalls: z.number().int().min(0).max(500).optional(),
  stallTypes: z.string().max(500).optional(),
  maxSpeedKw: z.number().int().min(0).max(1000).optional(),
  versions: z.array(z.string()).default([]),
  chargerConfigs: z
    .array(
      z.object({
        count: z.number().int().min(1).max(500),
        version: z.string().min(1).max(10),
        speedKw: z.number().int().min(1).max(1000),
      }),
    )
    .default([]),
  openingTime: z.string().nullable().optional(),
  closingTime: z.string().nullable().optional(),
  openingHours: z
    .object({
      mode: z.enum(["24_7", "weekly"]),
      days: z.record(
        z.object({
          closed: z.boolean().optional(),
          open: z.string(),
          close: z.string(),
        }),
      ),
    })
    .optional(),
  trailerFriendly: z.boolean().default(false),
  isAvailable: z.boolean().default(true),
  parkingFee: z.boolean().default(false),
  parkingFeeAmount: z.number().min(0).max(1000).nullable().optional(),
  parkingFreeMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  parkingPerMinutes: z.number().int().min(1).max(1440).nullable().optional(),
  parkingPerEuro: z.number().min(0).max(1000).nullable().optional(),
  parkingBlocks: z
    .array(
      z.object({
        label: z.string().max(80).optional(),
        afterMinutes: z.number().int().min(0).max(100000),
        durationMinutes: z.number().int().min(0).max(100000),
        amount: z.number().min(0).max(100000),
        currency: z.string().regex(/^[A-Z]{3}$/),
        repeat: z.boolean().optional(),
      }),
    )
    .max(20)
    .nullable()
    .optional(),
  pricePerKwh: z.number().min(0).max(10).nullable().optional(),
  pricePerKwhPeak: z.number().min(0).max(10).nullable().optional(),
  peakHours: z.string().max(120).nullable().optional(),
  priceBlocks: z
    .array(
      z
        .object({
          type: z.enum(["kwh", "power"]).optional(),
          days: z.string().max(40).optional(),
          from: z.string().max(5).optional(),
          to: z.string().max(5).optional(),
          pricePerKwh: z.number().min(0).max(10).optional(),
          minKw: z.number().min(0).max(1000).optional(),
          maxKw: z.number().min(0).max(1000).nullable().optional(),
          pricePerMinute: z.number().min(0).max(100).optional(),
        })
        .refine(
          (block) =>
            block.type === "power"
              ? typeof block.pricePerMinute === "number"
              : typeof block.pricePerKwh === "number",
          {
            message: "Een kWh-blok vereist pricePerKwh; een vermogensblok vereist pricePerMinute.",
          },
        ),
    )
    .max(24)
    .nullable()
    .optional(),
  inParkingGarage: z.boolean().default(false),
  province: z.string().max(100).optional(),
  city: z.string().max(100).optional(),
  status: z
    .enum([
      "operational",
      "construction",
      "works",
      "works_closed",
      "temp_closed",
      "long_closed",
      "voting",
      "plan",
      "permit",
      "expanding",
      "permanent_closed",
      "unknown",
    ])
    .default("operational"),
  stallStates: z
    .array(
      z.object({
        stall: z.number().int().min(1).max(500),
        condition: z.enum(["available", "defect", "blocked", "maintenance", "other"]),
        note: z.string().max(300).optional(),
        until: z.string().max(40).nullable().optional(),
      }),
    )
    .max(500)
    .optional(),
  dataSource: z.enum(["manual", "automatic"]).optional(),
  hidden: z.boolean().optional(),
  photos: z.array(z.string().url().max(1000)).max(20).optional(),
  voting: z
    .object({
      votes: z.number().int().min(0).optional(),
      rank: z.number().int().min(0).optional(),
      url: z.string().max(500).optional(),
    })
    .optional(),
  construction: z
    .object({
      plannedStalls: z.number().int().min(0).max(500).optional(),
      version: z.string().max(10).optional(),
      speedKw: z.number().int().min(0).max(1000).optional(),
      expectedOpen: z.string().max(40).optional(),
      expectedOpenMonth: z.string().max(60).optional(),
      progress: z
        .enum(["planned", "permit", "groundwork", "cabling", "installing", "testing"])
        .optional(),
      steps: z.array(z.string().max(40)).optional(),
      configs: z
        .array(
          z.object({
            count: z.number().int().min(1).max(500),
            version: z.string().min(1).max(10),
            speedKw: z.number().int().min(1).max(1000),
          }),
        )
        .optional(),
      notes: z.string().max(500).optional(),
      trailerFriendlyStalls: z.number().int().min(0).max(100).optional(),
      trailerStallsPerSpace: z.number().int().min(1).max(8).optional(),
    })
    .default({}),
  works: z
    .object({
      closedStalls: z.number().int().min(0).max(500).optional(),
      reason: z.string().max(300).optional(),
      expectedEnd: z.string().max(40).optional(),
      notes: z.string().max(500).optional(),
      closedConfigs: z
        .array(
          z.object({
            count: z.number().int().min(1).max(500),
            version: z.string().min(1).max(10),
            speedKw: z.number().int().min(1).max(1000),
          }),
        )
        .optional(),
      openConfigs: z
        .array(
          z.object({
            count: z.number().int().min(1).max(500),
            version: z.string().min(1).max(10),
            speedKw: z.number().int().min(1).max(1000),
          }),
        )
        .optional(),
    })
    .default({}),
  closure: z
    .object({
      reason: z.string().max(300).optional(),
      from: z.string().max(40).optional(),
      until: z.string().max(40).optional(),
      notes: z.string().max(500).optional(),
    })
    .default({}),
  ownerId: z.string().uuid().nullable().optional(),
  lowSpeed: z.boolean().default(false),
  published: z.boolean().default(true),
  notes: z.string().max(1000).nullable().optional(),
  reopenAt: z.string().nullable().optional(),
  plannedUpgrade: z
    .object({
      label: z.string().max(120).optional(),
      fromConfigs: z
        .array(
          z.object({
            count: z.number().int().min(1).max(500),
            version: z.string().min(1).max(10),
            speedKw: z.number().int().min(1).max(1000),
          }),
        )
        .optional(),
      toConfigs: z
        .array(
          z.object({
            count: z.number().int().min(1).max(500),
            version: z.string().min(1).max(10),
            speedKw: z.number().int().min(1).max(1000),
          }),
        )
        .optional(),
      expected: z.string().max(60).optional(),
    })
    .default({}),
});

async function getD1AdminSetting(action: string): Promise<boolean> {
  const { getD1 } = await import("./d1.server");
  const row = await getD1()
    .prepare("SELECT details FROM admin_audit_log WHERE action=? ORDER BY created_at DESC LIMIT 1")
    .bind(action)
    .first<{ details: string }>();
  if (!row?.details) return false;
  try {
    return JSON.parse(row.details).enabled === true;
  } catch {
    return false;
  }
}
async function setD1AdminSetting(action: string, enabled: boolean) {
  const { getCurrentD1User } = await import("./auth-d1.server");
  const user = await getCurrentD1User();
  if (!user) throw new Error("Je bent niet ingelogd.");
  if (!user.is_admin) throw new Error("Alleen een beheerder kan deze instelling wijzigen.");
  const { getD1 } = await import("./d1.server");
  await getD1()
    .prepare(
      "INSERT INTO admin_audit_log (id,user_id,action,target_count,details) VALUES (?,?,?,?,?)",
    )
    .bind(crypto.randomUUID(), user.id, action, 0, JSON.stringify({ enabled }))
    .run();
  return { enabled };
}

export const getWinterSportsMode = createServerFn({ method: "GET" }).handler(async () =>
  getD1AdminSetting("winter_sports_mode"),
);
export const setWinterSportsMode = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.object({ enabled: z.boolean() }).parse(input))
  .handler(async ({ data }) => setD1AdminSetting("winter_sports_mode", data.enabled));

export const getHolidayPeriodMode = createServerFn({ method: "GET" }).handler(async () =>
  getD1AdminSetting("holiday_period_mode"),
);
export const setHolidayPeriodMode = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.object({ enabled: z.boolean() }).parse(input))
  .handler(async ({ data }) => setD1AdminSetting("holiday_period_mode", data.enabled));

export type RouteFeatureSettings = {
  selfRouteEnabled: boolean;
  trafficFilesEnabled: boolean;
  cheapestRouteEnabled: boolean;
};

const routeFeatureActions = {
  selfRouteEnabled: "route_feature_self_route",
  trafficFilesEnabled: "route_feature_traffic_files",
  cheapestRouteEnabled: "route_feature_cheapest_route",
} as const;

export const getRouteFeatureSettings = createServerFn({ method: "GET" }).handler(
  async (): Promise<RouteFeatureSettings> => {
    const { getD1 } = await import("./d1.server");
    const rows = await getD1()
      .prepare(
        "SELECT action,details FROM admin_audit_log WHERE action IN (?,?,?) ORDER BY created_at DESC, rowid DESC",
      )
      .bind(...Object.values(routeFeatureActions))
      .all<{ action: string; details: string }>();
    const result: RouteFeatureSettings = {
      selfRouteEnabled: true,
      trafficFilesEnabled: true,
      cheapestRouteEnabled: false,
    };
    const seen = new Set<string>();
    for (const row of rows.results ?? []) {
      if (seen.has(row.action)) continue;
      seen.add(row.action);
      try {
        const enabled = JSON.parse(row.details ?? "{}").enabled === true;
        if (row.action === routeFeatureActions.selfRouteEnabled) result.selfRouteEnabled = enabled;
        if (row.action === routeFeatureActions.trafficFilesEnabled)
          result.trafficFilesEnabled = enabled;
        if (row.action === routeFeatureActions.cheapestRouteEnabled)
          result.cheapestRouteEnabled = enabled;
      } catch {
        /* keep safe default */
      }
    }
    return result;
  },
);

export const setRouteFeatureSetting = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        feature: z.enum(["selfRouteEnabled", "trafficFilesEnabled", "cheapestRouteEnabled"]),
        enabled: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const { getCurrentD1User } = await import("./auth-d1.server");
    const user = await getCurrentD1User();
    if (!user?.is_admin) throw new Error("Alleen een beheerder kan routefuncties wijzigen.");
    const { getD1 } = await import("./d1.server");
    const action = routeFeatureActions[data.feature];
    await getD1()
      .prepare(
        "INSERT INTO admin_audit_log (id,user_id,action,target_count,details) VALUES (?,?,?,?,?)",
      )
      .bind(crypto.randomUUID(), user.id, action, 0, JSON.stringify({ enabled: data.enabled }))
      .run();
    return { feature: data.feature, enabled: data.enabled };
  });

const chargerHistoryFields = [
  "name", "status", "is_available", "lat", "lng", "country", "province", "city",
  "total_stalls", "occupied_stalls", "stall_types", "max_speed_kw", "charger_configs", "versions",
  "opening_hours", "opening_time", "closing_time", "trailer_friendly", "parking_fee",
  "parking_fee_amount", "parking_free_minutes", "parking_per_minutes", "parking_per_euro",
  "parking_blocks", "price_currency", "price_per_kwh", "price_per_kwh_peak", "peak_hours",
  "in_parking_garage", "construction", "works", "closure", "planned_upgrade", "owner_id",
  "low_speed", "published", "reopen_at", "stall_states", "hidden", "photos",
] as const;

function historyValue(value: unknown): string {
  if (typeof value === "string") {
    try { return JSON.stringify(JSON.parse(value)); } catch { return value; }
  }
  try { return JSON.stringify(value ?? null); } catch { return String(value); }
}

async function recordTeslaChargerHistory(
  db: ReturnType<typeof import("./d1.server").getD1>,
  input: { id: string; name: string; action: "create" | "update" | "delete"; before?: Record<string, unknown> | null; after?: Record<string, unknown> | null },
) {
  const changed: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of chargerHistoryFields) {
    const from = input.before?.[field] ?? null;
    const to = input.after?.[field] ?? null;
    const differs = input.action === "create" ? to !== null
      : input.action === "delete" ? from !== null
      : historyValue(from) !== historyValue(to);
    if (differs) changed[field] = { from, to };
  }
  if (input.action === "update" && Object.keys(changed).length === 0) return;
  await db.prepare(
    "INSERT INTO charger_changes (id,charger_id,charger_name,action,changed_fields,created_at) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP)",
  ).bind(crypto.randomUUID(), input.id, input.name, input.action, JSON.stringify(changed)).run();
}

export const upsertSupercharger = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => chargerInput.parse(input))
  .handler(async ({ data }) => {
    const { getCurrentD1User } = await import("./auth-d1.server");
    const user = await getCurrentD1User();
    if (!user?.is_admin) throw new Error("Alleen een beheerder kan Superchargers aanpassen.");
    const { getD1 } = await import("./d1.server");
    const configs = normalizeChargerConfigs(data.chargerConfigs);
    const id = data.id ?? crypto.randomUUID();
    const db = getD1();
    const before = await db.prepare("SELECT * FROM superchargers WHERE id=?")
      .bind(id).first<Record<string, unknown>>();
    const payload: Record<string, unknown> = {
      id,
      name: data.name,
      lat: data.lat,
      lng: data.lng,
      country: data.country,
      total_stalls: getTotalStallsFromConfigs(configs) ?? data.totalStalls ?? null,
      stall_types:
        configs
          .map((config) => config.count + "x" + config.version + " " + config.speedKw + "kW")
          .join(" - ") ||
        data.stallTypes ||
        null,
      max_speed_kw: getMaxSpeedFromConfigs(configs) ?? data.maxSpeedKw ?? null,
      versions: JSON.stringify(
        getVersionsFromConfigs(configs).length > 0
          ? getVersionsFromConfigs(configs)
          : data.versions,
      ),
      charger_configs: JSON.stringify(configs),
      opening_hours: JSON.stringify(
        normalizeOpeningHours(data.openingHours, data.openingTime, data.closingTime),
      ),
      opening_time: data.openingTime || null,
      closing_time: data.closingTime || null,
      trailer_friendly: data.trailerFriendly ? 1 : 0,
      is_available: data.isAvailable ? 1 : 0,
      parking_fee: data.parkingFee ? 1 : 0,
      parking_fee_amount: data.parkingFeeAmount ?? null,
      parking_free_minutes: data.parkingFreeMinutes ?? null,
      parking_per_minutes: data.parkingPerMinutes ?? null,
      parking_per_euro: data.parkingPerEuro ?? null,
      parking_blocks: JSON.stringify(data.parkingBlocks ?? []),
      price_blocks: data.priceBlocks == null ? null : JSON.stringify(data.priceBlocks),
      in_parking_garage: data.inParkingGarage ? 1 : 0,
      province: data.province || null,
      city: data.city || null,
      status: data.status,
      construction: JSON.stringify(data.construction),
      works: JSON.stringify(data.works),
      closure: JSON.stringify(data.closure),
      owner_id: data.ownerId ?? null,
      low_speed: data.lowSpeed ? 1 : 0,
      published: data.published === false ? 0 : 1,
      notes: data.notes ?? null,
      reopen_at: data.reopenAt || null,
      planned_upgrade: JSON.stringify(data.plannedUpgrade),
      data_source: data.dataSource ?? "manual",
      updated_at: new Date().toISOString(),
      ...(data.stallStates ? { stall_states: JSON.stringify(data.stallStates) } : {}),
      ...(data.hidden !== undefined ? { hidden: data.hidden ? 1 : 0 } : {}),
      ...(data.photos ? { photos: JSON.stringify(data.photos) } : {}),
      ...(data.voting ? { voting: JSON.stringify(data.voting) } : {}),
    };
    const columns = Object.keys(payload);
    const updates = columns
      .filter((key) => key !== "id")
      .map((key) => key + "=excluded." + key)
      .join(",");
    await db
      .prepare(
        "INSERT INTO superchargers (" +
          columns.join(",") +
          ") VALUES (" +
          columns.map(() => "?").join(",") +
          ") ON CONFLICT(id) DO UPDATE SET " +
          updates,
      )
      .bind(...Object.values(payload))
      .run();
    await recordTeslaChargerHistory(db, {
      id,
      name: data.name,
      action: before ? "update" : "create",
      before: before ?? null,
      after: { ...before, ...payload },
    });
    await db
      .prepare(
        "INSERT INTO admin_audit_log (id,user_id,action,target_count,details) VALUES (?,?,?,?,?)",
      )
      .bind(
        crypto.randomUUID(),
        user.id,
        "supercharger_upsert",
        1,
        JSON.stringify({ id, name: data.name }),
      )
      .run();
    return { id };
  });

export const deleteSupercharger = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.object({ id: z.string().min(1).max(120) }).parse(input))
  .handler(async ({ data }) => {
    const { getCurrentD1User } = await import("./auth-d1.server");
    const user = await getCurrentD1User();
    if (!user?.is_admin) throw new Error("Alleen een beheerder kan Superchargers verwijderen.");
    const { getD1 } = await import("./d1.server");
    const db = getD1();
    const before = await db.prepare("SELECT * FROM superchargers WHERE id=?")
      .bind(data.id).first<Record<string, unknown>>();
    const result = await db
      .prepare("DELETE FROM superchargers WHERE id=?")
      .bind(data.id)
      .run();
    if (!result.meta?.changes) throw new Error("Supercharger niet gevonden.");
    if (before) await recordTeslaChargerHistory(db, {
      id: data.id,
      name: String(before.name ?? "Onbekende locatie"),
      action: "delete",
      before,
      after: null,
    });
    await db
      .prepare(
        "INSERT INTO admin_audit_log (id,user_id,action,target_count,details) VALUES (?,?,?,?,?)",
      )
      .bind(crypto.randomUUID(), user.id, "supercharger_delete", 1, JSON.stringify({ id: data.id }))
      .run();
    return { ok: true };
  });

export const refreshAvailability = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({})
      .optional()
      .parse(input ?? {}),
  )
  .handler(async () => {
    return {
      updated: 0,
      failed: 0,
      noGoogleData: 0,
      total: 0,
      timestamp: new Date().toISOString(),
      googleMaps: false,
    };
  });

export const SITE_FEATURES = [
  {
    id: "map",
    category: "Kaart",
    name: "Superchargerkaart",
    description: "De interactieve kaart met laadlocaties.",
  },
  {
    id: "map_filters",
    category: "Kaart",
    name: "Kaartfilters",
    description: "Filteren op locatie, vermogen, voorzieningen en beschikbaarheid.",
  },
  {
    id: "charger_details",
    category: "Kaart",
    name: "Supercharger-details",
    description: "Locatiegegevens, tarieven en laadstatus bekijken.",
  },
  {
    id: "favorites",
    category: "Kaart",
    name: "Favoriete Superchargers",
    description: "Locaties als favoriet opslaan.",
  },
  {
    id: "route_calculation",
    category: "Routes",
    name: "Routeberekening",
    description: "Routes berekenen naar een bestemming.",
  },
  {
    id: "self_route",
    category: "Routes",
    name: "Zelf route maken",
    description: "Zelf laadstops en routepunten samenstellen.",
  },
  {
    id: "traffic_files",
    category: "Routes",
    name: "Files meenemen in routeberekening",
    description: "Verkeersvertraging op de route meenemen.",
  },
  {
    id: "toll",
    category: "Routes",
    name: "Tolgeld berekenen",
    description: "Tolramingen meenemen in routekosten.",
  },
  {
    id: "cheapest_route",
    category: "Routes",
    name: "Goedkoopste route",
    description: "Routes vergelijken op totale kosten.",
  },
  {
    id: "saved_routes",
    category: "Routes",
    name: "Routes opslaan",
    description: "Eigen routes bewaren en opnieuw openen.",
  },
  {
    id: "route_sharing",
    category: "Routes",
    name: "Routes delen",
    description: "Routes delen of naar een Tesla sturen.",
  },
  {
    id: "ferries",
    category: "Routes",
    name: "Veerboten",
    description: "Veerbootverbindingen in routes verwerken.",
  },
  {
    id: "charging_stops",
    category: "Laden",
    name: "Laadstops en laadplanning",
    description: "Laadstops en laadduur berekenen.",
  },
  {
    id: "live_availability",
    category: "Laden",
    name: "Beschikbaarheid laadplekken",
    description: "Beschikbare en bezette laadplekken tonen.",
  },
  {
    id: "charging_prices",
    category: "Laden",
    name: "Laadprijzen",
    description: "kWh- en minuutprijzen tonen.",
  },
  {
    id: "price_comparison",
    category: "Laden",
    name: "Prijsvergelijking",
    description: "Laadtarieven vergelijken.",
  },
  {
    id: "parking_costs",
    category: "Laden",
    name: "Parkeerkosten",
    description: "Parkeertarieven berekenen.",
  },
  {
    id: "vehicle_selection",
    category: "Voertuigen",
    name: "Voertuigselectie",
    description: "Tesla-model, uitvoering en bouwjaar kiezen.",
  },
  {
    id: "vehicle_specs",
    category: "Voertuigen",
    name: "Voertuigspecificaties",
    description: "Accu-, verbruiks- en bereikgegevens tonen.",
  },
  {
    id: "multiple_vehicles",
    category: "Voertuigen",
    name: "Meerdere voertuigen",
    description: "Meerdere auto's beheren.",
  },
  {
    id: "discover",
    category: "Ontdekken",
    name: "Ontdekken",
    description: "Ontdekpagina en bijbehorende functies.",
  },
  {
    id: "charger_compare",
    category: "Ontdekken",
    name: "Superchargers vergelijken",
    description: "Laadlocaties naast elkaar vergelijken.",
  },
  {
    id: "charger_reports",
    category: "Overige functies",
    name: "Fout melden",
    description: "Fouten en wijzigingen melden.",
  },
  {
    id: "notifications",
    category: "Meldingen",
    name: "Meldingen",
    description: "Meldingen en waarschuwingen ontvangen.",
  },
  {
    id: "admin_chat",
    category: "Meldingen",
    name: "Chat met admin",
    description: "Berichten met de beheerder uitwisselen.",
  },
  {
    id: "account_profile",
    category: "Gebruikers",
    name: "Profielinstellingen",
    description: "Naam, profielfoto en persoonlijke voorkeuren.",
  },
  {
    id: "account_settings",
    category: "Gebruikers",
    name: "Accountinstellingen",
    description: "Persoonlijke accountinstellingen beheren.",
  },
  {
    id: "language",
    category: "Gebruikers",
    name: "Taalkeuze",
    description: "De taal van de applicatie wijzigen.",
  },
  {
    id: "map_theme",
    category: "Gebruikers",
    name: "Kaartthema",
    description: "Licht en donker kaartthema kiezen.",
  },
] as const;

export type SiteFeatureId = (typeof SITE_FEATURES)[number]["id"];
export type SiteFeatureState = { enabled: boolean; reason: string };
export type SiteFeatureSettings = Record<SiteFeatureId, SiteFeatureState>;

const siteFeatureAction = (id: SiteFeatureId) => "site_feature_" + id;

export const getSiteFeatureSettings = createServerFn({ method: "GET" }).handler(
  async (): Promise<SiteFeatureSettings> => {
    const { getD1 } = await import("./d1.server");
    const ids = SITE_FEATURES.map((feature) => feature.id);
    const rows = await getD1()
      .prepare(
        "SELECT action,details FROM admin_audit_log WHERE action IN (" +
          ids.map(() => "?").join(",") +
          ") ORDER BY created_at DESC,rowid DESC",
      )
      .bind(...ids.map(siteFeatureAction))
      .all<{ action: string; details: string }>();
    const result = Object.fromEntries(
      SITE_FEATURES.map((feature) => [
        feature.id,
        { enabled: feature.id !== "cheapest_route", reason: "" },
      ]),
    ) as SiteFeatureSettings;
    const seen = new Set<string>();
    for (const row of rows.results ?? []) {
      if (seen.has(row.action)) continue;
      seen.add(row.action);
      const id = ids.find((candidate) => siteFeatureAction(candidate) === row.action);
      if (!id) continue;
      try {
        const details = JSON.parse(row.details ?? "{}");
        result[id] = {
          enabled: details.enabled !== false,
          reason: typeof details.reason === "string" ? details.reason : "",
        };
      } catch {
        /* retain defaults */
      }
    }
    return result;
  },
);

export const setSiteFeatureSetting = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        feature: z.enum(
          SITE_FEATURES.map((feature) => feature.id) as [SiteFeatureId, ...SiteFeatureId[]],
        ),
        enabled: z.boolean(),
        reason: z.string().max(500).default(""),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const { getCurrentD1User } = await import("./auth-d1.server");
    const user = await getCurrentD1User();
    if (!user?.is_admin) throw new Error("Alleen een beheerder kan functies wijzigen.");
    const { getD1 } = await import("./d1.server");
    const details = JSON.stringify({ enabled: data.enabled, reason: data.reason.trim() });
    await getD1()
      .prepare(
        "INSERT INTO admin_audit_log (id,user_id,action,target_count,details) VALUES (?,?,?,?,?)",
      )
      .bind(crypto.randomUUID(), user.id, siteFeatureAction(data.feature), 0, details)
      .run();
    const legacyAction: Partial<Record<SiteFeatureId, string>> = {
      self_route: "route_feature_self_route",
      traffic_files: "route_feature_traffic_files",
      cheapest_route: "route_feature_cheapest_route",
    };
    const legacy = legacyAction[data.feature];
    if (legacy)
      await getD1()
        .prepare(
          "INSERT INTO admin_audit_log (id,user_id,action,target_count,details) VALUES (?,?,?,?,?)",
        )
        .bind(crypto.randomUUID(), user.id, legacy, 0, details)
        .run();
    return { feature: data.feature, enabled: data.enabled, reason: data.reason.trim() };
  });
