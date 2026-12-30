import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { ChargerOwner, SiteUpdate } from "./tesla-types";
import { getDefaultVehiclePhoto } from "./vehicle-images";

/** Normalize Cloudflare D1/TanStack response envelopes without treating a missing result as an empty list. */
function requireD1Rows<T>(response: unknown, label: string): T[] {
  const visit = (value: unknown, depth = 0, seen = new Set<unknown>()): T[] | null => {
    if (Array.isArray(value)) return value as T[];
    if (!value || typeof value !== "object" || depth >= 6 || seen.has(value)) return null;
    seen.add(value);
    const record = value as Record<string, unknown>;
    for (const key of ["results", "rows", "data", "result", "value", "response", "body"]) {
      if (!(key in record)) continue;
      const found = visit(record[key], depth + 1, seen);
      if (found) return found;
    }
    return null;
  };
  const rows = visit(response);
  if (!rows) throw new Error(`Cloudflare D1 gaf geen geldige lijst terug voor ${label}.`);
  return rows;
}

/* Reverse-geocode coordinates entered in Admin so new chargers get a complete location. */
export const reverseGeocodeCharger = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const { getCurrentD1User } = await import("./auth-d1.server");
    const user = await getCurrentD1User();
    if (!user?.is_admin) throw new Error("Alleen een beheerder kan locaties opzoeken.");
    const url = new URL("https://nominatim.openstreetmap.org/reverse");
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("lat", String(data.lat));
    url.searchParams.set("lon", String(data.lng));
    url.searchParams.set("zoom", "10");
    url.searchParams.set("addressdetails", "1");
    const response = await fetch(url, {
      headers: {
        "User-Agent": "TeslaNavigation/1.0 (https://teslanavigation.milantuin12.workers.dev)",
      },
    });
    if (!response.ok) throw new Error("Locatie opzoeken is tijdelijk niet beschikbaar.");
    const result = (await response.json()) as { address?: Record<string, string> };
    const address = result.address ?? {};
    const city =
      address.city ??
      address.town ??
      address.village ??
      address.municipality ??
      address.hamlet ??
      address.suburb ??
      "";
    const province = address.state ?? address.province ?? address.region ?? address.county ?? "";
    const country = address.country ?? "";
    if (!city && !province && !country)
      throw new Error("Geen plaatsgegevens gevonden voor deze coördinaten.");
    return { city, province, country };
  });

/* Public map feed: the map must read the same D1 records that the admin edits. */
export const listPublishedSuperchargers = createServerFn({ method: "GET" }).handler(async () => {
  // Seed refresh is best-effort: a sync failure must never block the existing
  // live D1 records from reaching the public map.
  try {
    const { ensureBundledD1Seed } = await import("./d1-seed.server");
    await ensureBundledD1Seed();
  } catch (error) {
    console.error(
      "[TeslaNavigation] Bundled D1 seed failed; continuing with existing cloud data:",
      error,
    );
  }
  const { getD1 } = await import("./d1.server");
  const db = getD1();
  const [chargerRows, ownerRows] = await Promise.all([
    db
      .prepare(
        "SELECT * FROM superchargers WHERE COALESCE(hidden,0) = 0 ORDER BY name COLLATE NOCASE",
      )
      .all<Record<string, unknown>>(),
    db
      .prepare(
        "SELECT id,name,logo_url,description,website,contact,notes FROM charger_owners ORDER BY name COLLATE NOCASE",
      )
      .all<OwnerRow>(),
  ]);
  const jsonColumns = [
    "opening_hours",
    "charger_configs",
    "parking_blocks",
    "price_blocks",
    "construction",
    "works",
    "closure",
    "traffic_forecast",
    "planned_upgrade",
    "stall_states",
    "voting",
    "photos",
  ];
  const boolColumns = [
    "trailer_friendly",
    "is_available",
    "parking_fee",
    "in_parking_garage",
    "low_speed",
    "published",
    "hidden",
  ];
  const chargers = (chargerRows.results ?? []).map((row) => {
    const decoded: Record<string, unknown> = { ...row };
    for (const key of jsonColumns) {
      if (typeof decoded[key] === "string") {
        try {
          decoded[key] = JSON.parse(decoded[key] as string);
        } catch {
          /* keep malformed legacy values intact */
        }
      }
    }
    for (const key of boolColumns) {
      if (decoded[key] !== undefined && decoded[key] !== null)
        decoded[key] = Number(decoded[key]) === 1;
    }
    return decoded;
  });
  return { chargers, owners: ownerRows.results ?? [] };
});

/* ---------------- Owners ---------------- */

type OwnerRow = {
  id: string;
  name: string;
  logo_url: string | null;
  description: string | null;
  website: string | null;
  contact: string | null;
  notes: string | null;
};

export const listOwners = createServerFn({ method: "GET" }).handler(
  async (): Promise<ChargerOwner[]> => {
    const { getD1 } = await import("./d1.server");
    const rows = await getD1()
      .prepare(
        "SELECT id,name,logo_url,description,website,contact,notes FROM charger_owners ORDER BY name COLLATE NOCASE",
      )
      .all<OwnerRow>();
    return (rows.results ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      logoUrl: row.logo_url,
      description: row.description,
      website: row.website,
      contact: row.contact,
      notes: row.notes,
    }));
  },
);

const ownerInput = z.object({
  id: z.string().max(120).optional(),
  name: z.string().trim().min(1).max(120),
  logoUrl: z.string().max(500).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
  website: z.string().max(300).nullable().optional(),
  contact: z.string().max(300).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

export const upsertOwner = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => ownerInput.parse(input))
  .handler(async ({ data }) => {
    const { getD1 } = await import("./d1.server");
    const { getCurrentD1User } = await import("./auth-d1.server");
    const user = await getCurrentD1User();
    if (!user?.is_admin) throw new Error("Alleen een beheerder kan eigenaren aanpassen.");
    const id = data.id ?? crypto.randomUUID();
    await getD1()
      .prepare(
        `INSERT INTO charger_owners (id,name,logo_url,description,website,contact,notes,updated_at)
      VALUES (?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,logo_url=excluded.logo_url,description=excluded.description,website=excluded.website,contact=excluded.contact,notes=excluded.notes,updated_at=CURRENT_TIMESTAMP`,
      )
      .bind(
        id,
        data.name,
        data.logoUrl ?? null,
        data.description ?? null,
        data.website ?? null,
        data.contact ?? null,
        data.notes ?? null,
      )
      .run();
    return { id };
  });

export const deleteOwner = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.object({ id: z.string().min(1).max(120) }).parse(input))
  .handler(async ({ data }) => {
    const { getD1 } = await import("./d1.server");
    const { getCurrentD1User } = await import("./auth-d1.server");
    const user = await getCurrentD1User();
    if (!user?.is_admin) throw new Error("Alleen een beheerder kan eigenaren verwijderen.");
    await getD1().prepare("DELETE FROM charger_owners WHERE id=?").bind(data.id).run();
    return { ok: true };
  });

/* ---------------- Site updates ---------------- */

type UpdateRow = {
  id: string;
  title: string;
  body: string | null;
  image_url: string | null;
  importance: string;
  published_at: string;
  visible: boolean;
};

export const listSiteUpdates = createServerFn({ method: "GET" }).handler(
  async (): Promise<SiteUpdate[]> => {
    const { getD1 } = await import("./d1.server");
    const { results } = await getD1()
      .prepare(
        "SELECT id,title,body,image_url,importance,published_at,visible FROM site_updates WHERE visible=1 ORDER BY published_at DESC LIMIT 50",
      )
      .all<UpdateRow>();
    return (results ?? []).map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      imageUrl: row.image_url,
      importance: row.importance,
      publishedAt: row.published_at,
      visible: Boolean(row.visible),
    }));
  },
);

const updateInput = z.object({
  id: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(200),
  body: z.string().max(4000).nullable().optional(),
  imageUrl: z.string().max(500).nullable().optional(),
  importance: z.enum(["low", "normal", "high", "critical"]).default("normal"),
  publishedAt: z.string().optional(),
  visible: z.boolean().default(true),
});

export const upsertSiteUpdate = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => updateInput.parse(input))
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    const id = data.id ?? crypto.randomUUID();
    await getD1()
      .prepare(
        `INSERT INTO site_updates (id,title,body,image_url,importance,published_at,visible,updated_at)
      VALUES (?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title,body=excluded.body,image_url=excluded.image_url,importance=excluded.importance,published_at=excluded.published_at,visible=excluded.visible,updated_at=CURRENT_TIMESTAMP`,
      )
      .bind(
        id,
        data.title,
        data.body ?? null,
        data.imageUrl ?? null,
        data.importance,
        data.publishedAt ?? new Date().toISOString(),
        data.visible ? 1 : 0,
      )
      .run();
    await d1Audit(user.id, "site_update_save", 1, { id, title: data.title });
    return { id };
  });

export const deleteSiteUpdate = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.object({ id: z.string().min(1).max(120) }).parse(input))
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    await getD1().prepare("DELETE FROM site_updates WHERE id=?").bind(data.id).run();
    await d1Audit(user.id, "site_update_delete", 1, { id: data.id });
    return { ok: true };
  });

/* ---------------- Bulk edit (Cloudflare D1) ---------------- */

const bulkInput = z.object({
  ids: z.array(z.string().min(1).max(120)).min(1).max(5000),
  changes: z.object({
    trailerFriendly: z.boolean().optional(),
    wheelchairAccessible: z.boolean().optional(),
    isAvailable: z.boolean().optional(),
    parkingFee: z.boolean().optional(),
    inParkingGarage: z.boolean().optional(),
    lowSpeed: z.boolean().optional(),
    published: z.boolean().optional(),
    ownerId: z.string().min(1).max(120).nullable().optional(),
    status: z
      .enum([
        "operational",
        "construction",
        "works",
        "works_closed",
        "temp_closed",
        "long_closed",
        "permit",
        "expanding",
        "permanent_closed",
        "unknown",
      ])
      .optional(),
    country: z.string().max(100).optional(),
    province: z.string().max(100).optional(),
    maxSpeedKw: z.number().int().min(0).max(1000).optional(),
    versions: z.array(z.string().max(10)).optional(),
    notes: z.string().max(1000).optional(),
    reopenAt: z.string().nullable().optional(),
    expectedOpenMonth: z.string().max(60).optional(),
    plannedUpgradeLabel: z.string().max(120).optional(),
    priceBlocks: z
      .array(
        z.object({
          days: z.string().max(40).optional(),
          from: z.string().max(5).optional(),
          to: z.string().max(5).optional(),
          pricePerKwh: z.number().min(0).max(10),
        }),
      )
      .max(12)
      .nullable()
      .optional(),
    parkingFeeAmount: z.number().min(0).max(1000).nullable().optional(),
    parkingFreeMinutes: z.number().int().min(0).max(1440).nullable().optional(),
    parkingPerMinutes: z.number().int().min(1).max(1440).nullable().optional(),
    parkingPerEuro: z.number().min(0).max(1000).nullable().optional(),
  }),
});

export const bulkUpdateSuperchargers = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => bulkInput.parse(input))
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    const c = data.changes;
    const payload: Record<string, unknown> = {};
    if (c.trailerFriendly !== undefined) payload.trailer_friendly = c.trailerFriendly ? 1 : 0;
    if (c.isAvailable !== undefined) payload.is_available = c.isAvailable ? 1 : 0;
    if (c.parkingFee !== undefined) payload.parking_fee = c.parkingFee ? 1 : 0;
    if (c.inParkingGarage !== undefined) payload.in_parking_garage = c.inParkingGarage ? 1 : 0;
    if (c.lowSpeed !== undefined) payload.low_speed = c.lowSpeed ? 1 : 0;
    if (c.published !== undefined) payload.published = c.published ? 1 : 0;
    if (c.ownerId !== undefined) payload.owner_id = c.ownerId;
    if (c.status !== undefined) payload.status = c.status;
    if (c.country !== undefined) payload.country = c.country;
    if (c.province !== undefined) payload.province = c.province;
    if (c.maxSpeedKw !== undefined) payload.max_speed_kw = c.maxSpeedKw;
    if (c.versions !== undefined) payload.versions = JSON.stringify(c.versions);
    if (c.notes !== undefined) payload.notes = c.notes;
    if (c.reopenAt !== undefined) payload.reopen_at = c.reopenAt || null;
    if (c.priceBlocks !== undefined)
      payload.price_blocks = c.priceBlocks === null ? null : JSON.stringify(c.priceBlocks);
    if (c.parkingFeeAmount !== undefined) payload.parking_fee_amount = c.parkingFeeAmount;
    if (c.parkingFreeMinutes !== undefined) payload.parking_free_minutes = c.parkingFreeMinutes;
    if (c.parkingPerMinutes !== undefined) payload.parking_per_minutes = c.parkingPerMinutes;
    if (c.parkingPerEuro !== undefined) payload.parking_per_euro = c.parkingPerEuro;

    if (
      Object.keys(payload).length === 0 &&
      !c.expectedOpenMonth &&
      !c.plannedUpgradeLabel &&
      c.wheelchairAccessible === undefined
    )
      return { updated: 0 };
    const db = getD1();
    const ids = data.ids;
    for (let offset = 0; offset < ids.length; offset += 300) {
      const chunk = ids.slice(offset, offset + 300);
      const placeholders = chunk.map(() => "?").join(",");
      if (Object.keys(payload).length > 0) {
        const columns = Object.keys(payload);
        const assignments = columns.map((column) => column + "=?").join(",");
        await db
          .prepare(
            "UPDATE superchargers SET " +
              assignments +
              ",data_source='manual',updated_at=CURRENT_TIMESTAMP WHERE id IN (" +
              placeholders +
              ")",
          )
          .bind(...Object.values(payload), ...chunk)
          .run();
      }
      if (c.expectedOpenMonth || c.plannedUpgradeLabel || c.wheelchairAccessible !== undefined) {
        const rows = await db
          .prepare(
            "SELECT id,construction,planned_upgrade FROM superchargers WHERE id IN (" +
              placeholders +
              ")",
          )
          .bind(...chunk)
          .all<Record<string, unknown>>();
        for (const row of rows.results ?? []) {
          const parseObject = (value: unknown): Record<string, unknown> => {
            if (typeof value !== "string")
              return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
            try {
              const parsed = JSON.parse(value);
              return parsed && typeof parsed === "object"
                ? (parsed as Record<string, unknown>)
                : {};
            } catch {
              return {};
            }
          };
          const construction = parseObject(row.construction);
          const plannedUpgrade = parseObject(row.planned_upgrade);
          if (c.expectedOpenMonth) construction.expectedOpenMonth = c.expectedOpenMonth;
          if (c.plannedUpgradeLabel) plannedUpgrade.label = c.plannedUpgradeLabel;
          if (c.wheelchairAccessible !== undefined)
            construction.wheelchairAccessible = c.wheelchairAccessible;
          await db
            .prepare(
              "UPDATE superchargers SET construction=?,planned_upgrade=?,data_source='manual',updated_at=CURRENT_TIMESTAMP WHERE id=?",
            )
            .bind(JSON.stringify(construction), JSON.stringify(plannedUpgrade), String(row.id))
            .run();
        }
      }
    }
    await d1Audit(user.id, "bulk_update", ids.length, c as Record<string, unknown>);
    return { updated: ids.length };
  });

export const setOwnerGroupOperator = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        ownerId: z.string().min(1).max(120),
        operatorName: z.string().trim().min(1).max(120),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    const db = getD1();
    const rows = await db
      .prepare("SELECT id,construction FROM superchargers WHERE owner_id=?")
      .bind(data.ownerId)
      .all<{ id: string; construction: string | null }>();
    const statements = (rows.results ?? []).map((row) => {
      let construction: Record<string, unknown> = {};
      try {
        const parsed =
          typeof row.construction === "string" ? JSON.parse(row.construction) : row.construction;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
          construction = parsed as Record<string, unknown>;
      } catch {
        /* repair malformed legacy JSON while applying the explicit admin change */
      }
      construction = { ...construction, ownerIsOperator: false, operatorName: data.operatorName };
      return db
        .prepare(
          "UPDATE superchargers SET construction=?,data_source='manual',updated_at=CURRENT_TIMESTAMP WHERE id=?",
        )
        .bind(JSON.stringify(construction), row.id);
    });
    for (let offset = 0; offset < statements.length; offset += 100) {
      await db.batch(statements.slice(offset, offset + 100));
    }
    await d1Audit(user.id, "owner_group_operator_update", statements.length, {
      ownerId: data.ownerId,
      operatorName: data.operatorName,
    });
    return { updated: statements.length, operatorName: data.operatorName };
  });

export const publishDrafts = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z.object({ ids: z.array(z.string().min(1).max(120)).optional() }).parse(input ?? {}),
  )
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    let changed = 0;
    if (data.ids?.length) {
      for (let offset = 0; offset < data.ids.length; offset += 300) {
        const chunk = data.ids.slice(offset, offset + 300);
        const result = await getD1()
          .prepare(
            "UPDATE superchargers SET published=1,updated_at=CURRENT_TIMESTAMP WHERE id IN (" +
              chunk.map(() => "?").join(",") +
              ")",
          )
          .bind(...chunk)
          .run();
        changed += Number(result.meta?.changes ?? 0);
      }
    } else {
      const result = await getD1()
        .prepare(
          "UPDATE superchargers SET published=1,updated_at=CURRENT_TIMESTAMP WHERE published=0",
        )
        .run();
      changed = Number(result.meta?.changes ?? 0);
    }
    await d1Audit(user.id, "publish_drafts", changed, { ids: data.ids ?? null });
    return { ok: true };
  });

/* ---------------- Reports ---------------- */

export type ReportRow = {
  id: string;
  charger_id: string | null;
  charger_name: string | null;
  user_id: string | null;
  contact_email: string | null;
  category: string;
  message: string;
  status: string;
  admin_note: string | null;
  photos: string[] | null;
  lat: number | null;
  lng: number | null;
  created_at: string;
};

export const listReports = createServerFn({ method: "GET" }).handler(
  async (): Promise<ReportRow[]> => {
    await requireD1Admin();
    const rows = await getD1()
      .prepare(
        "SELECT id,charger_id,charger_name,user_id,contact_email,category,message,status,admin_note,photos,lat,lng,created_at FROM charger_reports ORDER BY created_at DESC LIMIT 300",
      )
      .all<Record<string, unknown>>();
    return (rows.results ?? []).map(
      (row) =>
        ({
          ...row,
          photos:
            typeof row.photos === "string"
              ? (() => {
                  try {
                    return JSON.parse(row.photos as string);
                  } catch {
                    return [];
                  }
                })()
              : row.photos,
        }) as ReportRow,
    );
  },
);

export const updateReportStatus = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        id: z.string().min(1).max(120),
        status: z.enum(["new", "seen", "in_progress", "resolved"]),
        adminNote: z.string().max(2000).nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    const result = await getD1()
      .prepare(
        "UPDATE charger_reports SET status=?,admin_note=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
      )
      .bind(data.status, data.adminNote ?? null, data.id)
      .run();
    if (!result.meta?.changes) throw new Error("Melding niet gevonden.");
    await d1Audit(user.id, "report_status_update", 1, { id: data.id, status: data.status });
    return { ok: true };
  });

/* ---------------- Cloudflare D1 admin API ---------------- */

import { getD1 } from "./d1.server";
import { getCurrentD1User } from "./auth-d1.server";

async function requireD1Admin() {
  const user = await getCurrentD1User();
  if (!user) throw new Error("Je bent niet ingelogd. Log opnieuw in.");
  if (!user.is_admin) throw new Error("Je account heeft geen beheerdersrechten.");
  return user;
}
const d1JsonColumns = new Set([
  "versions",
  "opening_hours",
  "charger_configs",
  "parking_blocks",
  "construction",
  "planned_upgrade",
  "stall_states",
  "traffic_forecast",
  "works",
  "closure",
  "photos",
  "price_blocks",
  "voting",
]);
function d1DecodeCharger(row: Record<string, unknown>) {
  const result = { ...row };
  for (const key of d1JsonColumns) {
    const value = result[key];
    if (typeof value === "string") {
      try {
        result[key] = JSON.parse(value);
      } catch {
        /* preserve malformed legacy value for admin repair */
      }
    }
  }
  for (const key of [
    "trailer_friendly",
    "is_available",
    "parking_fee",
    "in_parking_garage",
    "low_speed",
    "published",
    "hidden",
  ]) {
    if (result[key] !== undefined) result[key] = Number(result[key]) === 1;
  }
  return result;
}
async function d1Audit(
  userId: string,
  action: string,
  targetCount: number,
  details: Record<string, unknown>,
) {
  const db = getD1();
  await db
    .prepare(
      "INSERT INTO admin_audit_log (id,user_id,action,target_count,details) VALUES (?,?,?,?,?)",
    )
    .bind(crypto.randomUUID(), userId, action, targetCount, JSON.stringify(details))
    .run();
}
const adminRawColumns = new Set([
  "id",
  "name",
  "lat",
  "lng",
  "country",
  "province",
  "city",
  "total_stalls",
  "occupied_stalls",
  "stall_types",
  "max_speed_kw",
  "versions",
  "opening_time",
  "closing_time",
  "opening_hours",
  "trailer_friendly",
  "is_available",
  "charger_configs",
  "parking_fee",
  "parking_fee_amount",
  "parking_free_minutes",
  "parking_per_minutes",
  "parking_per_euro",
  "parking_blocks",
  "price_currency",
  "price_per_kwh",
  "price_per_kwh_peak",
  "peak_hours",
  "in_parking_garage",
  "status",
  "construction",
  "traffic_forecast",
  "works",
  "closure",
  "owner_id",
  "owner_name",
  "low_speed",
  "published",
  "notes",
  "reopen_at",
  "planned_upgrade",
  "stall_states",
  "data_source",
  "hidden",
  "photos",
  "permanently_closed_at",
  "price_blocks",
  "occupied_stalls",
  "last_updated",
  "updated_at",
  "voting",
]);
function d1Value(key: string, value: unknown) {
  if (d1JsonColumns.has(key) && value !== null && value !== undefined)
    return typeof value === "string" ? value : JSON.stringify(value);
  if (typeof value === "boolean") return value ? 1 : 0;
  return value;
}

export const adminListSuperchargers = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.object({}).parse(input ?? {}))
  .handler(async () => {
    await requireD1Admin();
    const db = getD1();
    try {
      const { ensureBundledD1Seed } = await import("./d1-seed.server");
      await ensureBundledD1Seed();
    } catch (error) {
      console.error(
        "[TeslaNavigation] Bundled D1 seed failed; reading existing D1 rows anyway:",
        error,
      );
    }
    const response = await db
      .prepare("SELECT * FROM superchargers ORDER BY name COLLATE NOCASE LIMIT 5000")
      .all<Record<string, unknown>>();
    const rows = requireD1Rows<Record<string, unknown>>(response, "Supercharger-lijst");
    return { chargers: rows.map(d1DecodeCharger) };
  });

const chargerHistoryTrackedFields = [
  "name",
  "status",
  "is_available",
  "lat",
  "lng",
  "country",
  "province",
  "city",
  "total_stalls",
  "stall_types",
  "max_speed_kw",
  "charger_configs",
  "versions",
  "opening_hours",
  "opening_time",
  "closing_time",
  "trailer_friendly",
  "parking_fee",
  "parking_fee_amount",
  "parking_free_minutes",
  "parking_per_minutes",
  "parking_per_euro",
  "parking_blocks",
  "price_currency",
  "price_per_kwh",
  "price_per_kwh_peak",
  "peak_hours",
  "in_parking_garage",
  "construction",
  "works",
  "closure",
  "planned_upgrade",
  "owner_id",
  "low_speed",
  "published",
  "reopen_at",
  "stall_states",
  "hidden",
  "photos",
] as const;
function historyComparable(value: unknown): string {
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value));
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value ?? null);
  } catch {
    return String(value);
  }
}
async function recordChargerHistory(
  db: ReturnType<typeof getD1>,
  input: {
    id: string;
    name: string;
    action: "create" | "update" | "delete";
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
  },
) {
  const changed: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of chargerHistoryTrackedFields) {
    const beforeValue = input.before?.[field] ?? null;
    const afterValue = input.after?.[field] ?? null;
    const differs =
      input.action === "create"
        ? afterValue !== null
        : input.action === "delete"
          ? beforeValue !== null
          : historyComparable(beforeValue) !== historyComparable(afterValue);
    if (differs) changed[field] = { from: beforeValue, to: afterValue };
  }
  if (input.action === "update" && Object.keys(changed).length === 0) return;
  await db
    .prepare(
      "INSERT INTO charger_changes (id,charger_id,charger_name,action,changed_fields,created_at) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP)",
    )
    .bind(crypto.randomUUID(), input.id, input.name, input.action, JSON.stringify(changed))
    .run();
}
export const adminRawUpsertCharger = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.record(z.unknown()).parse(input))
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    const row = Object.fromEntries(
      Object.entries(data).filter(
        ([key, value]) => adminRawColumns.has(key) && value !== undefined,
      ),
    );
    if (!row.name || !row.country || typeof row.lat !== "number" || typeof row.lng !== "number")
      throw new Error("Naam, land, breedtegraad en lengtegraad zijn verplicht.");
    if (!row.id) row.id = crypto.randomUUID();
    row.data_source = "manual";
    const entries = Object.entries(row);
    const columns = entries.map(([key]) => key);
    const values = entries.map(([key, value]) => d1Value(key, value));
    const updates = columns
      .filter((key) => key !== "id" && key !== "data_source" && key !== "updated_at")
      .map((key) => `${key}=excluded.${key}`)
      .concat(["data_source='manual'", "updated_at=CURRENT_TIMESTAMP"])
      .join(",");
    const db = getD1();
    const before = await db
      .prepare(
        "SELECT * FROM superchargers WHERE id=?",
      )
      .bind(String(row.id))
      .first<Record<string, unknown>>();
    await db
      .prepare(
        `INSERT INTO superchargers (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")}) ON CONFLICT(id) DO UPDATE SET ${updates || "id=excluded.id"}`,
      )
      .bind(...values)
      .run();
    const after = { ...before, ...row } as Record<string, unknown>;
    await recordChargerHistory(db, {
      id: String(row.id),
      name: String(row.name),
      action: before ? "update" : "create",
      before: before ?? null,
      after,
    });
    await d1Audit(user.id, "supercharger_upsert", 1, { id: row.id, name: row.name });
    return { id: row.id };
  });

export const adminDeleteCharger = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.object({ id: z.string().min(1).max(120) }).parse(input))
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    const db = getD1();
    const before = await db
      .prepare(
        "SELECT id,name,status,total_stalls,max_speed_kw,charger_configs,versions FROM superchargers WHERE id=?",
      )
      .bind(data.id)
      .first<Record<string, unknown>>();
    const result = await db.prepare("DELETE FROM superchargers WHERE id = ?").bind(data.id).run();
    if (!result.meta?.changes) throw new Error("Supercharger niet gevonden.");
    if (before)
      await recordChargerHistory(db, {
        id: data.id,
        name: String(before.name ?? "Onbekende locatie"),
        action: "delete",
        before,
        after: null,
      });
    await d1Audit(user.id, "supercharger_delete", 1, { id: data.id });
    return { ok: true };
  });

export const adminBulkRawUpdate = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        ids: z.array(z.string().min(1).max(120)).min(1).max(5000),
        changes: z.record(z.unknown()),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    const changes = Object.fromEntries(
      Object.entries(data.changes).filter(
        ([key, value]) => adminRawColumns.has(key) && key !== "id" && value !== undefined,
      ),
    );
    const keys = Object.keys(changes);
    if (!keys.length) return { updated: 0 };
    const db = getD1();
    const beforeRows: Record<string, unknown>[] = [];
    for (let i = 0; i < data.ids.length; i += 300) {
      const ids = data.ids.slice(i, i + 300);
      const rows = await db
        .prepare(
          "SELECT * FROM superchargers WHERE id IN (" +
            ids.map(() => "?").join(",") +
            ")",
        )
        .bind(...ids)
        .all<Record<string, unknown>>();
      beforeRows.push(...(rows.results ?? []));
    }
    const statements = [];
    for (let i = 0; i < data.ids.length; i += 100) {
      const ids = data.ids.slice(i, i + 100);
      const set = keys.map((key) => `${key}=?`).join(",");
      const binds = [...keys.map((key) => d1Value(key, changes[key])), ...ids];
      statements.push(
        db
          .prepare(
            `UPDATE superchargers SET ${set}, data_source='manual', updated_at=CURRENT_TIMESTAMP WHERE id IN (${ids.map(() => "?").join(",")})`,
          )
          .bind(...binds),
      );
    }
    await db.batch(statements);
    const trackedKeys = keys.filter((key) =>
      (chargerHistoryTrackedFields as readonly string[]).includes(key),
    );
    if (trackedKeys.length) {
      for (const before of beforeRows) {
        const after = {
          ...before,
          ...Object.fromEntries(trackedKeys.map((key) => [key, changes[key]])),
        };
        await recordChargerHistory(db, {
          id: String(before.id),
          name: String(after.name ?? before.name ?? "Onbekende locatie"),
          action: "update",
          before,
          after,
        });
      }
    }
    await d1Audit(user.id, "supercharger_bulk_update", data.ids.length, { fields: keys });
    return { updated: data.ids.length };
  });

export const adminListOwners = createServerFn({ method: "GET" }).handler(async () => {
  await requireD1Admin();
  const response = await getD1()
    .prepare("SELECT id,name FROM charger_owners ORDER BY name COLLATE NOCASE")
    .all();
  const owners = requireD1Rows<{ id: string; name: string }>(response, "eigenaarslijst");
  return { owners };
});
export const adminCreateOwner = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z.object({ name: z.string().trim().min(1).max(120) }).parse(input),
  )
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    const id = crypto.randomUUID();
    await getD1()
      .prepare("INSERT INTO charger_owners (id,name) VALUES (?,?) ON CONFLICT(name) DO NOTHING")
      .bind(id, data.name)
      .run();
    const row = await getD1()
      .prepare("SELECT id,name FROM charger_owners WHERE name=?")
      .bind(data.name)
      .first();
    if (!row) throw new Error("Eigenaar opslaan mislukt.");
    await d1Audit(user.id, "owner_create", 1, { name: data.name });
    return row;
  });

export const adminListUsers = createServerFn({ method: "POST" }).handler(async () => {
  await requireD1Admin();
  const db = getD1();
  const users = await db
    .prepare(
      "SELECT id,email,display_name,blocked,last_active_at,route_count,created_at FROM users ORDER BY created_at DESC",
    )
    .all();
  const roles = await db.prepare("SELECT user_id,role FROM user_roles").all();
  return { users: users.results ?? [], roles: roles.results ?? [] };
});
export const adminSetUserBlocked = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z.object({ id: z.string().min(1).max(120), blocked: z.boolean() }).parse(input),
  )
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    if (data.id === user.id && data.blocked)
      throw new Error("Je kunt je eigen account niet blokkeren.");
    const result = await getD1()
      .prepare("UPDATE users SET blocked=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .bind(data.blocked ? 1 : 0, data.id)
      .run();
    if (!result.meta?.changes) throw new Error("Gebruiker niet gevonden.");
    await d1Audit(user.id, "user_block", 1, { id: data.id, blocked: data.blocked });
    return { ok: true };
  });

/* Vehicle catalogue: one parent variant with independently stored year specifications. */
const decodeConnectors = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String) : ["Type 2", "CCS"];
    } catch {
      return ["Type 2", "CCS"];
    }
  }
  return ["Type 2", "CCS"];
};
const decodeWheelSizes = (value: unknown): number[] => {
  if (Array.isArray(value))
    return value.map(Number).filter((n) => Number.isInteger(n) && n >= 15 && n <= 24);
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.map(Number).filter((n) => Number.isInteger(n) && n >= 15 && n <= 24)
      : [];
  } catch {
    return [];
  }
};
export const listPublishedVehicleModels = createServerFn({ method: "GET" }).handler(async () => {
  const db = getD1();
  const [parents, specs, photoRows] = await Promise.all([
    db
      .prepare("SELECT * FROM vehicle_models WHERE published=1 ORDER BY brand,model,trim")
      .all<Record<string, unknown>>(),
    db
      .prepare(
        "SELECT s.* FROM vehicle_year_specs s INNER JOIN vehicle_models m ON m.id=s.vehicle_model_id WHERE m.published=1 ORDER BY s.year",
      )
      .all<Record<string, unknown>>(),
    db
      .prepare("SELECT model_name,image_url FROM vehicle_model_photos")
      .all<{ model_name: string; image_url: string }>(),
  ]);
  const modelPhotos = new Map(
    (photoRows.results ?? []).map((row) => [row.model_name, row.image_url]),
  );
  const byParent = new Map<string, Record<string, unknown>[]>();
  for (const spec of specs.results ?? []) {
    const key = String(spec.vehicle_model_id);
    byParent.set(key, [...(byParent.get(key) ?? []), spec]);
  }
  return (parents.results ?? []).flatMap((parent) => {
    const parentId = String(parent.id),
      saved = byParent.get(parentId) ?? [];
    // Bewaar ook een oud profiel dat nog op de hoofdregel staat wanneer er
    // inmiddels aparte jaarspecificaties bestaan. Anders verdwijnt het
    // oorspronkelijke profiel zodra de eerste child-year row wordt toegevoegd.
    const legacyParentSpec =
      parent.year_from != null
        ? {
            year: parent.year_from,
            battery_kwh: parent.battery_kwh,
            usable_kwh: parent.usable_kwh,
            range_km: parent.range_km,
            summer_range_km: parent.summer_range_km,
            winter_range_km: parent.winter_range_km,
            summer_consumption_kwh100: parent.consumption_kwh100,
            winter_consumption_kwh100: parent.winter_consumption_kwh100,
            max_charge_kw: parent.max_charge_kw,
            connectors: parent.connectors,
          }
        : null;
    const hasLegacyParentSpec =
      !!legacyParentSpec &&
      [
        legacyParentSpec.battery_kwh,
        legacyParentSpec.usable_kwh,
        legacyParentSpec.range_km,
        legacyParentSpec.summer_range_km,
        legacyParentSpec.winter_range_km,
        legacyParentSpec.summer_consumption_kwh100,
        legacyParentSpec.winter_consumption_kwh100,
        legacyParentSpec.max_charge_kw,
      ].some((value) => value != null && Number(value) > 0);
    const years = saved.length
      ? [
          ...saved,
          ...(hasLegacyParentSpec &&
          !saved.some((spec) => Number(spec.year) === Number(parent.year_from))
            ? [legacyParentSpec!]
            : []),
        ]
      : legacyParentSpec
        ? [legacyParentSpec]
        : [];
    return years.map((spec) => {
      // Older catalogue entries stored the first-year seasonal range on the
      // parent row. If a year-spec row already existed with empty range fields,
      // preserve that legacy profile for the parent's first model year only.
      const isParentStartYear = Number(spec.year) === Number(parent.year_from);
      const legacyValue = (child: unknown, parentValue: unknown) =>
        child ?? (isParentStartYear ? parentValue : null);
      const battery = legacyValue(spec.battery_kwh, parent.battery_kwh);
      const usable = legacyValue(spec.usable_kwh, parent.usable_kwh);
      const wltpRange = legacyValue(spec.range_km, parent.range_km);
      const summerRange = legacyValue(spec.summer_range_km, parent.summer_range_km);
      const winterRange = legacyValue(spec.winter_range_km, parent.winter_range_km);
      const maxCharge = legacyValue(spec.max_charge_kw, parent.max_charge_kw);
      const childWheelSizes = decodeWheelSizes(spec.wheel_sizes);
      const connectors = (() => {
        const child = decodeConnectors(spec.connectors);
        return child.length || !isParentStartYear ? child : decodeConnectors(parent.connectors);
      })();
      // Legacy parent-level consumption belongs only to its own start year.
      // Reusing it for every child year silently overrides year-specific data.
      const summerConsumption = legacyValue(
        spec.summer_consumption_kwh100,
        parent.consumption_kwh100,
      );
      const winterConsumption = legacyValue(
        spec.winter_consumption_kwh100,
        parent.winter_consumption_kwh100,
      );
      return {
        id: parentId,
        brand: String(parent.brand ?? "Tesla"),
        model: String(parent.model),
        trim: parent.trim == null ? null : String(parent.trim),
        batteryKWh: battery == null ? null : Number(battery),
        usableKWh: usable == null ? null : Number(usable),
        rangeKm: wltpRange == null ? null : Number(wltpRange),
        summerRangeKm: summerRange == null ? null : Number(summerRange),
        winterRangeKm: winterRange == null ? null : Number(winterRange),
        summerConsumptionKWh100: summerConsumption == null ? null : Number(summerConsumption),
        consumptionKWh100: summerConsumption == null ? null : Number(summerConsumption),
        winterConsumptionKWh100: winterConsumption == null ? null : Number(winterConsumption),
        yearFrom: Number(spec.year),
        yearTo: Number(spec.year),
        productionYearFrom: parent.year_from == null ? null : Number(parent.year_from),
        productionYearTo: parent.year_to == null ? null : Number(parent.year_to),
        maxChargeKw: maxCharge == null ? null : Number(maxCharge),
        // Wheel options are year-spec data and must be returned to the route planner.
        wheelSizes: childWheelSizes,
        defaultWheelSize: spec.default_wheel_size == null ? null : Number(spec.default_wheel_size),
        connectors,
        imageUrl:
          modelPhotos.get(String(parent.model)) ??
          getDefaultVehiclePhoto(String(parent.model))?.url ??
          null,
        notes: parent.notes == null ? null : String(parent.notes),
        published: true,
      };
    });
  });
});
export const adminListVehicleModelPhotos = createServerFn({ method: "GET" }).handler(async () => {
  await requireD1Admin();
  const rows = await getD1()
    .prepare("SELECT model_name,image_url FROM vehicle_model_photos ORDER BY model_name")
    .all<{ model_name: string; image_url: string }>();
  return rows.results ?? [];
});
export const adminSaveVehicleModelPhoto = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        model: z.enum(["Model 3", "Model S", "Model X", "Model Y"]),
        image_url: z
          .string()
          .max(500000)
          .nullable()
          .refine(
            (value) =>
              !value ||
              value.startsWith("https://") ||
              value.startsWith("http://") ||
              value.startsWith("data:image/jpeg;base64,") ||
              value.startsWith("data:image/png;base64,") ||
              value.startsWith("data:image/webp;base64,"),
            { message: "Gebruik een http(s)-afbeeldingslink of een geüploade afbeelding." },
          ),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    if (data.image_url === null) {
      await getD1()
        .prepare("DELETE FROM vehicle_model_photos WHERE model_name=?")
        .bind(data.model)
        .run();
    } else {
      await getD1()
        .prepare(
          `INSERT INTO vehicle_model_photos (model_name,image_url,updated_at) VALUES (?,?,CURRENT_TIMESTAMP)
        ON CONFLICT(model_name) DO UPDATE SET image_url=excluded.image_url,updated_at=CURRENT_TIMESTAMP`,
        )
        .bind(data.model, data.image_url)
        .run();
    }
    await d1Audit(user.id, "vehicle_model_photo_save", 1, {
      model: data.model,
      hasPhoto: data.image_url !== null,
    });
    return { ok: true };
  });
export const adminListVehicleModels = createServerFn({ method: "GET" }).handler(async () => {
  await requireD1Admin();
  const db = getD1();
  const [parents, specs, photoRows] = await Promise.all([
    db
      .prepare("SELECT * FROM vehicle_models ORDER BY brand,model,trim")
      .all<Record<string, unknown>>(),
    db.prepare("SELECT * FROM vehicle_year_specs ORDER BY year").all<Record<string, unknown>>(),
    db
      .prepare("SELECT model_name,image_url FROM vehicle_model_photos")
      .all<{ model_name: string; image_url: string }>(),
  ]);
  const modelPhotos = new Map(
    (photoRows.results ?? []).map((row) => [row.model_name, row.image_url]),
  );
  const byParent = new Map<string, Record<string, unknown>[]>();
  for (const spec of specs.results ?? []) {
    const key = String(spec.vehicle_model_id);
    byParent.set(key, [...(byParent.get(key) ?? []), spec]);
  }
  return (parents.results ?? []).map((parent) => ({
    ...parent,
    image_url:
      modelPhotos.get(String(parent.model)) ??
      getDefaultVehiclePhoto(String(parent.model))?.url ??
      null,
    year_specs: byParent.get(String(parent.id)) ?? [],
  }));
});
export const adminSaveVehicleModel = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        id: z.string().optional(),
        brand: z.string().trim().min(1).max(80),
        model: z.string().trim().min(1).max(120),
        trim: z.string().max(120).nullable().optional(),
        year_from: z.number().int().min(1990).max(2100),
        year_to: z.number().int().min(1990).max(2100).nullable().optional(),
        notes: z.string().max(2000).nullable().optional(),
        published: z.boolean().default(true),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const user = await requireD1Admin(),
      id = data.id ?? crypto.randomUUID();
    await getD1()
      .prepare(
        `INSERT INTO vehicle_models (id,brand,model,trim,year_from,year_to,image_url,notes,published,updated_at)
      VALUES (?,?,?,?,?,?,NULL,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(id) DO UPDATE SET brand=excluded.brand,model=excluded.model,trim=excluded.trim,year_from=excluded.year_from,year_to=excluded.year_to,notes=excluded.notes,published=excluded.published,updated_at=CURRENT_TIMESTAMP`,
      )
      .bind(
        id,
        data.brand,
        data.model,
        data.trim ?? null,
        data.year_from,
        data.year_to ?? null,
        data.notes ?? null,
        data.published ? 1 : 0,
      )
      .run();
    await d1Audit(user.id, "vehicle_model_save", 1, { id, brand: data.brand, model: data.model });
    return { id };
  });
export const adminSaveVehicleYearSpec = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        id: z.string().optional(),
        vehicle_model_id: z.string().min(1).max(120),
        year: z.number().int().min(1990).max(2100),
        battery_kwh: z.preprocess(
          (value) =>
            value === "" || (typeof value === "number" && !Number.isFinite(value)) ? null : value,
          z.number().positive().max(300).nullable().optional(),
        ),
        usable_kwh: z.preprocess(
          (value) =>
            value === "" || (typeof value === "number" && !Number.isFinite(value)) ? null : value,
          z.number().positive().max(300).nullable().optional(),
        ),
        range_km: z.preprocess(
          (value) =>
            value === "" || (typeof value === "number" && !Number.isFinite(value)) ? null : value,
          z.number().int().positive().max(1500).nullable().optional(),
        ),
        summer_range_km: z.preprocess(
          (value) =>
            value === "" || (typeof value === "number" && !Number.isFinite(value)) ? null : value,
          z.number().int().positive().max(1500).nullable().optional(),
        ),
        winter_range_km: z.preprocess(
          (value) =>
            value === "" || (typeof value === "number" && !Number.isFinite(value)) ? null : value,
          z.number().int().positive().max(1500).nullable().optional(),
        ),
        summer_consumption_kwh100: z.preprocess(
          (value) =>
            value === "" || (typeof value === "number" && !Number.isFinite(value)) ? null : value,
          z.number().positive().max(120).nullable().optional(),
        ),
        winter_consumption_kwh100: z.preprocess(
          (value) =>
            value === "" || (typeof value === "number" && !Number.isFinite(value)) ? null : value,
          z.number().positive().max(120).nullable().optional(),
        ),
        max_charge_kw: z.preprocess(
          (value) =>
            value === "" || (typeof value === "number" && !Number.isFinite(value)) ? null : value,
          z.number().int().positive().max(1000).nullable().optional(),
        ),
        wheel_sizes: z.array(z.number().int().min(15).max(24)).max(8).default([]),
        default_wheel_size: z.number().int().min(15).max(24).nullable().optional(),
        connectors: z.array(z.string().max(30)).max(10).default(["Type 2", "CCS"]),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const user = await requireD1Admin(),
      db = getD1();
    const values = [
      data.battery_kwh ?? null,
      data.usable_kwh ?? null,
      data.range_km ?? null,
      data.summer_range_km ?? null,
      data.winter_range_km ?? null,
      data.summer_consumption_kwh100 ?? null,
      data.winter_consumption_kwh100 ?? null,
      data.max_charge_kw ?? null,
      JSON.stringify(data.connectors),
      JSON.stringify(data.wheel_sizes),
      data.default_wheel_size ?? null,
    ];
    // Bij bewerken blijft de bestaande rij-identiteit leidend, ook als het
    // bouwjaar zelf wordt gewijzigd. Anders bleef de oude jaarrij bestaan en
    // werd er ongemerkt een tweede profiel aangemaakt.
    const existingById = data.id
      ? await db
          .prepare("SELECT id FROM vehicle_year_specs WHERE id=? AND vehicle_model_id=?")
          .bind(data.id, data.vehicle_model_id)
          .first<{ id: string }>()
      : null;
    const existingByYear = await db
      .prepare("SELECT id FROM vehicle_year_specs WHERE vehicle_model_id=? AND year=?")
      .bind(data.vehicle_model_id, data.year)
      .first<{ id: string }>();
    const updateSpec = async (id: string) => {
      await db
        .prepare(
          "UPDATE vehicle_year_specs SET year=?,battery_kwh=?,usable_kwh=?,range_km=?,summer_range_km=?,winter_range_km=?,summer_consumption_kwh100=?,winter_consumption_kwh100=?,max_charge_kw=?,connectors=?,wheel_sizes=?,default_wheel_size=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        )
        .bind(data.year, ...values, id)
        .run();
    };
    if (existingById && existingByYear && existingByYear.id !== existingById.id) {
      // Als het nieuwe jaar al bestaat, bewaar de bewerkte invoer op die rij
      // en verwijder de oude rij zodat er nooit dubbele/verouderde profielen zijn.
      await updateSpec(existingByYear.id);
      await db.prepare("DELETE FROM vehicle_year_specs WHERE id=?").bind(existingById.id).run();
    } else if (existingById) {
      await updateSpec(existingById.id);
    } else if (existingByYear) {
      await updateSpec(existingByYear.id);
    } else {
      await db
        .prepare(
          "INSERT INTO vehicle_year_specs (id,vehicle_model_id,year,battery_kwh,usable_kwh,range_km,summer_range_km,winter_range_km,summer_consumption_kwh100,winter_consumption_kwh100,max_charge_kw,connectors,wheel_sizes,default_wheel_size,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)",
        )
        .bind(crypto.randomUUID(), data.vehicle_model_id, data.year, ...values)
        .run();
    }
    await d1Audit(user.id, "vehicle_year_spec_save", 1, {
      vehicle_model_id: data.vehicle_model_id,
      year: data.year,
    });
    return { ok: true };
  });
export const adminDeleteVehicleYearSpec = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.object({ id: z.string().min(1).max(120) }).parse(input))
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    await getD1().prepare("DELETE FROM vehicle_year_specs WHERE id=?").bind(data.id).run();
    await d1Audit(user.id, "vehicle_year_spec_delete", 1, { id: data.id });
    return { ok: true };
  });
export const adminDeleteVehicleModel = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.object({ id: z.string().min(1).max(120) }).parse(input))
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    await getD1().prepare("DELETE FROM vehicle_models WHERE id=?").bind(data.id).run();
    await d1Audit(user.id, "vehicle_model_delete", 1, { id: data.id });
    return { ok: true };
  });

export const adminListLanguages = createServerFn({ method: "GET" }).handler(async () => {
  await requireD1Admin();
  const rows = await getD1()
    .prepare(
      "SELECT code,name,native_name,enabled,is_default,rtl,sort_order FROM languages ORDER BY sort_order,name",
    )
    .all<Record<string, unknown>>();
  return (rows.results ?? []).map((r) => ({
    ...r,
    enabled: Number(r.enabled) === 1,
    is_default: Number(r.is_default) === 1,
    rtl: Number(r.rtl) === 1,
  }));
});
export const adminListTranslations = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => z.object({ code: z.string().min(2).max(5) }).parse(input))
  .handler(async ({ data }) => {
    await requireD1Admin();
    const rows = await getD1()
      .prepare("SELECT id,lang_code,key,value FROM translations WHERE lang_code=? ORDER BY key")
      .bind(data.code)
      .all();
    return rows.results ?? [];
  });
export const adminToggleLanguage = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z.object({ code: z.string().min(2).max(5), enabled: z.boolean() }).parse(input),
  )
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    const result = await getD1()
      .prepare("UPDATE languages SET enabled=?,updated_at=CURRENT_TIMESTAMP WHERE code=?")
      .bind(data.enabled ? 1 : 0, data.code)
      .run();
    if (!result.meta?.changes) throw new Error("Taal niet gevonden.");
    await d1Audit(user.id, "language_toggle", 1, { code: data.code, enabled: data.enabled });
    return { ok: true };
  });
export const adminSaveTranslation = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        id: z.string().optional(),
        lang_code: z.string().min(2).max(5),
        key: z.string().min(1).max(300),
        value: z.string().max(2000),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    const id = data.id ?? crypto.randomUUID();
    await getD1()
      .prepare(
        "INSERT INTO translations (id,lang_code,key,value,updated_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(id) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP",
      )
      .bind(id, data.lang_code, data.key, data.value)
      .run();
    await d1Audit(user.id, "translation_save", 1, { id, lang_code: data.lang_code, key: data.key });
    return { id };
  });

export const adminListChargerChanges = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) =>
    z
      .object({
        limit: z.number().int().min(1).max(300),
        from: z.string().optional(),
        to: z.string().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    await requireD1Admin();
    const where: string[] = [];
    const values: unknown[] = [];
    if (data.from) {
      where.push("created_at>=?");
      values.push(data.from);
    }
    if (data.to) {
      where.push("created_at<=?");
      values.push(data.to);
    }
    const sql =
      "SELECT id,charger_id,charger_name,action,changed_fields,created_at FROM charger_changes " +
      (where.length ? "WHERE " + where.join(" AND ") : "") +
      " ORDER BY created_at DESC LIMIT ?";
    const rows = await getD1()
      .prepare(sql)
      .bind(...values, data.limit * 3)
      .all<Record<string, unknown>>();
    return (rows.results ?? [])
      .map((r) => ({
        ...r,
        changed_fields:
          typeof r.changed_fields === "string"
            ? (() => {
                try {
                  return JSON.parse(r.changed_fields as string);
                } catch {
                  return {};
                }
              })()
            : r.changed_fields,
      }))
      .filter((r) => {
        if (r.action !== "update") return true;
        const fields = r.changed_fields;
        return !!fields && typeof fields === "object" && Object.keys(fields).length > 0;
      })
      .slice(0, data.limit);
  });
export const adminUpdateChargerChange = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        id: z.string().min(1).max(120),
        charger_name: z.string().max(200),
        changed_fields: z.record(z.unknown()),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    const result = await getD1()
      .prepare("UPDATE charger_changes SET charger_name=?,changed_fields=? WHERE id=?")
      .bind(data.charger_name, JSON.stringify(data.changed_fields), data.id)
      .run();
    if (!result.meta?.changes) throw new Error("Wijziging niet gevonden.");
    await d1Audit(user.id, "charger_change_edit", 1, { id: data.id });
    return { ok: true };
  });
export const adminDeleteChargerChange = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.object({ id: z.string().min(1).max(120) }).parse(input))
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    await getD1().prepare("DELETE FROM charger_changes WHERE id=?").bind(data.id).run();
    await d1Audit(user.id, "charger_change_delete", 1, { id: data.id });
    return { ok: true };
  });

/** Public, read-only status history for the Supercharger discovery timeline. */
export const listPublicChargerHistory = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) =>
    z.object({ limit: z.number().int().min(1).max(100).default(60) }).parse(input),
  )
  .handler(async ({ data }) => {
    // De ontdekpagina gebruikt dezelfde Cloudflare D1-database als de kaart.
    // Verberg wijzigingen van verborgen locaties; gebruik geen oude Supabase-tabellen.
    const rows = await getD1()
      .prepare(
        `
      SELECT h.id, h.charger_id, h.charger_name, h.action, h.changed_fields, h.created_at
      FROM charger_changes h
      LEFT JOIN superchargers s ON s.id = h.charger_id
      WHERE (
        (s.id IS NULL AND h.action = 'delete')
        OR (s.id IS NOT NULL AND COALESCE(s.hidden, 0) = 0)
      )
      AND (
        h.action IN ('create','delete')
        OR (h.action='update' AND COALESCE(h.changed_fields, '{}') NOT IN ('{}','null',''))
      )
      ORDER BY h.created_at DESC LIMIT ?
    `,
      )
      .bind(data.limit)
      .all<Record<string, unknown>>();
    return (rows.results ?? []).map((row) => {
      let fields: Record<string, unknown> = {};
      try {
        fields =
          typeof row.changed_fields === "string"
            ? JSON.parse(row.changed_fields)
            : ((row.changed_fields as Record<string, unknown>) ?? {});
      } catch {
        fields = {};
      }
      return {
        id: String(row.id),
        chargerId: row.charger_id == null ? null : String(row.charger_id),
        chargerName: String(row.charger_name ?? "Onbekende locatie"),
        action: String(row.action ?? "update"),
        changedFields: fields,
        createdAt: String(row.created_at ?? ""),
      };
    });
  });

export const getSystemCurrency = createServerFn({ method: "GET" }).handler(async () => {
  const db = getD1();
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS system_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    )
    .run();
  const row = await db
    .prepare("SELECT setting_value FROM system_settings WHERE setting_key='default_currency'")
    .first<{ setting_value: string }>();
  return { currency: (row?.setting_value || "EUR").toUpperCase() };
});

export const adminSetSystemCurrency = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        currency: z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^[A-Z]{3}$/),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const user = await requireD1Admin();
    const db = getD1();
    await db
      .prepare(
        "CREATE TABLE IF NOT EXISTS system_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO system_settings (setting_key,setting_value,updated_at) VALUES ('default_currency',?,CURRENT_TIMESTAMP) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=CURRENT_TIMESTAMP",
      )
      .bind(data.currency)
      .run();
    await d1Audit(user.id, "system_currency_update", 1, { currency: data.currency });
    return { currency: data.currency };
  });
