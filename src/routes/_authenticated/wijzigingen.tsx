import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import {
  adminListChargerChanges,
  adminUpdateChargerChange,
  adminDeleteChargerChange,
} from "@/lib/admin.functions";
import { Button } from "@/components/ui/button";
import { lifecycleLabels } from "@/lib/tesla-utils";
import { toast } from "sonner";

export const Route = createFileRoute("/_authenticated/wijzigingen")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Supercharger-wijzigingen — TeslaNavigation" },
      {
        name: "description",
        content: "Bekijk de laatste wijzigingen aan Superchargers per aantal en periode.",
      },
    ],
  }),
  component: ChangesPage,
  errorComponent: ({ error }: { error: any }) => (
    <div className="min-h-screen bg-slate-900 text-white p-8">
      <h1 className="text-2xl font-bold">Er ging iets mis</h1>
      <p className="mt-2 text-slate-400">{error.message}</p>
      <Link to="/admin" className="text-red-400 mt-4 inline-block">
        ← Terug naar admin
      </Link>
    </div>
  ),
  notFoundComponent: () => (
    <div className="min-h-screen bg-slate-900 text-white p-8">
      <h1 className="text-2xl font-bold">Niet gevonden</h1>
      <Link to="/admin" className="text-red-400 mt-4 inline-block">
        ← Terug naar admin
      </Link>
    </div>
  ),
});

type ChangeRow = {
  id: string;
  charger_id: string | null;
  charger_name: string;
  action: string;
  changed_fields: Record<string, { from: unknown; to: unknown }> | null;
  created_at: string;
};

const LIMITS = [10, 20, 30] as const;
const PERIODS = [
  { key: "1", label: "Vandaag", days: 1 },
  { key: "7", label: "7 dagen", days: 7 },
  { key: "30", label: "30 dagen", days: 30 },
  { key: "all", label: "Alles", days: 0 },
] as const;

const actionLabels: Record<string, string> = {
  create: "Toegevoegd",
  update: "Gewijzigd",
  delete: "Verwijderd",
};

const STATUS_KEYS = Object.keys(lifecycleLabels) as (keyof typeof lifecycleLabels)[];
const FIELD_LABELS: Record<string, string> = {
  name: "Naam", status: "Status", is_available: "Beschikbaarheid",
  lat: "Breedtegraad", lng: "Lengtegraad", country: "Land", province: "Regio",
  city: "Plaats", total_stalls: "Aantal laadpunten", stall_types: "Laadpuntsoort",
  max_speed_kw: "Maximaal laadvermogen", charger_configs: "Laadpuntconfiguratie",
  versions: "Supercharger-versie", opening_hours: "Openingstijden",
  opening_time: "Openingstijd", closing_time: "Sluitingstijd",
  trailer_friendly: "Aanhangervriendelijk", parking_fee: "Parkeerkosten",
  parking_fee_amount: "Parkeertarief", parking_free_minutes: "Gratis parkeertijd",
  parking_per_minutes: "Parkeerinterval", parking_per_euro: "Kosten per interval",
  parking_blocks: "Parkeertarieven", price_currency: "Valuta",
  price_per_kwh: "Prijs per kWh", price_per_kwh_peak: "Piekprijs per kWh",
  peak_hours: "Piekuren", in_parking_garage: "Parkeergarage",
  construction: "Bouwstatus en extra gegevens", works: "Werkzaamheden",
  closure: "Sluitingsgegevens", planned_upgrade: "Geplande uitbreiding",
  owner_id: "Eigenaar", low_speed: "Lage laadsnelheid", published: "Gepubliceerd",
  reopen_at: "Heropeningsdatum", stall_states: "Status per laadpunt",
  hidden: "Verborgen", photos: "Foto's",
};

function fmt(value: unknown, key?: string) {
  if (value === null || value === undefined) return "—";
  if (key === "status" && typeof value === "string" && value in lifecycleLabels)
    return lifecycleLabels[value as keyof typeof lifecycleLabels];
  if (key === "charger_configs" && Array.isArray(value)) {
    const parts = value.map((item: any) => {
      if (!item || typeof item !== "object") return String(item);
      const count = Number(item.count ?? 0);
      const version = String(item.version ?? "");
      const speed = Number(item.speedKw ?? item.speed_kw ?? 0);
      return [count > 0 ? count : "", version, speed > 0 ? `${speed} kW` : ""].filter(Boolean).join(" ");
    }).filter(Boolean);
    return parts.length ? parts.join(" + ") : "Geen laadpunten";
  }
  if (typeof value === "object") {
    const serialized = JSON.stringify(value);
    return serialized.length > 140 ? serialized.slice(0, 137) + "…" : serialized;
  }
  return String(value);
}

function ChangesPage() {
  const [limit, setLimit] = useState<number>(10);
  const [period, setPeriod] = useState<string>("7");
  const [from, setFrom] = useState<string>("");
  const [to, setTo] = useState<string>("");
  const [rows, setRows] = useState<ChangeRow[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const preset = PERIODS.find((p) => p.key === period);
    const since =
      !from && !to && preset && preset.days > 0
        ? new Date(Date.now() - preset.days * 86400000).toISOString()
        : undefined;
    try {
      const data = await adminListChargerChanges({
        data: {
          limit,
          from: from ? new Date(`${from}T00:00:00`).toISOString() : since,
          to: to ? new Date(`${to}T23:59:59`).toISOString() : undefined,
        },
      });
      setRows(data as ChangeRow[]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Wijzigingen laden mislukt");
    } finally {
      setLoading(false);
    }
  }, [limit, period, from, to]);
  useEffect(() => {
    load();
  }, [load]);

  const [editId, setEditId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ name: string; from: string; to: string }>({
    name: "",
    from: "",
    to: "",
  });
  const saveEdit = async (row: ChangeRow) => {
    const changed = {
      ...(row.changed_fields || {}),
      status: { from: draft.from || null, to: draft.to || null },
    };
    try {
      await adminUpdateChargerChange({
        data: { id: row.id, charger_name: draft.name, changed_fields: changed },
      });
    } catch {
      toast.error("Opslaan mislukt (alleen admins)");
      return;
    }
    toast.success("Wijziging aangepast");
    setEditId(null);
    load();
  };
  const removeRow = async (id: string) => {
    if (!confirm("Deze wijziging verwijderen?")) return;
    try {
      await adminDeleteChargerChange({ data: { id } });
    } catch {
      toast.error("Verwijderen mislukt (alleen admins)");
      return;
    }
    load();
  };

  return (
    <div className="min-h-screen bg-slate-900 text-white p-4 md:p-8">
      <div className="max-w-4xl mx-auto space-y-5">
        <div>
          <Link to="/admin" className="text-sm text-slate-400 hover:text-white">
            ← Terug naar admin
          </Link>
          <h1 className="text-2xl md:text-3xl font-bold mt-1">Laatste Supercharger-wijzigingen</h1>
        </div>

        <div className="flex flex-wrap gap-2 items-center">
          {LIMITS.map((n) => (
            <button
              key={n}
              onClick={() => setLimit(n)}
              className={`text-sm px-3 py-1.5 rounded-full border ${
                limit === n
                  ? "bg-blue-600 border-blue-600"
                  : "bg-slate-800 border-slate-700 text-slate-300"
              }`}
            >
              {n}
            </button>
          ))}
          <span className="w-px h-6 bg-slate-700 mx-1" />
          {PERIODS.map((p) => (
            <button
              key={p.key}
              onClick={() => {
                setPeriod(p.key);
                setFrom("");
                setTo("");
              }}
              className={`text-sm px-3 py-1.5 rounded-full border ${
                period === p.key && !from && !to
                  ? "bg-blue-600 border-blue-600"
                  : "bg-slate-800 border-slate-700 text-slate-300"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2 items-center text-sm">
          <label className="text-slate-400">Van</label>
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="bg-slate-800 border border-slate-700 rounded px-2 py-1"
          />
          <label className="text-slate-400">tot</label>
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="bg-slate-800 border border-slate-700 rounded px-2 py-1"
          />
          <Button
            size="sm"
            variant="outline"
            className="border-slate-700"
            onClick={() => {
              setFrom("");
              setTo("");
            }}
          >
            Wissen
          </Button>
        </div>

        {loading ? (
          <div>Laden…</div>
        ) : rows.length === 0 ? (
          <p className="text-slate-400">Geen wijzigingen in deze periode.</p>
        ) : (
          <div className="space-y-3">
            {rows.map((row) => {
              const fields = Object.entries(row.changed_fields || {});
              if (editId === row.id) {
                return (
                  <div
                    key={row.id}
                    className="rounded-lg border border-blue-600 bg-slate-800 p-4 space-y-2 text-sm"
                  >
                    <input
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1"
                    />
                    <div className="flex flex-wrap gap-2 items-center">
                      <select
                        value={draft.from}
                        onChange={(e) => setDraft({ ...draft, from: e.target.value })}
                        className="bg-slate-900 border border-slate-700 rounded px-2 py-1"
                      >
                        <option value="">—</option>
                        {STATUS_KEYS.map((k) => (
                          <option key={k} value={k}>
                            {lifecycleLabels[k]}
                          </option>
                        ))}
                      </select>
                      <span>→</span>
                      <select
                        value={draft.to}
                        onChange={(e) => setDraft({ ...draft, to: e.target.value })}
                        className="bg-slate-900 border border-slate-700 rounded px-2 py-1"
                      >
                        <option value="">—</option>
                        {STATUS_KEYS.map((k) => (
                          <option key={k} value={k}>
                            {lifecycleLabels[k]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => saveEdit(row)}>
                        Opslaan
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-slate-700"
                        onClick={() => setEditId(null)}
                      >
                        Annuleren
                      </Button>
                    </div>
                  </div>
                );
              }
              return (
                <div key={row.id} className="rounded-lg border border-slate-700 bg-slate-800 p-4">
                  <div className="flex justify-between gap-3 flex-wrap">
                    <div className="font-semibold">{row.charger_name || "Onbekende lader"}</div>
                    <div className="text-xs text-slate-400">
                      {new Date(row.created_at).toLocaleString("nl-NL")}
                    </div>
                  </div>
                  <div className="flex items-center justify-between mt-0.5">
                    <div className="text-xs text-slate-400">
                      {actionLabels[row.action] || row.action}
                    </div>
                    <div className="flex gap-2 text-xs">
                      {row.changed_fields?.status && <button
                        className="text-blue-300 hover:underline"
                        onClick={() => {
                          setEditId(row.id);
                          setDraft({
                            name: row.charger_name,
                            from: String(row.changed_fields?.status?.from ?? ""),
                            to: String(row.changed_fields?.status?.to ?? ""),
                          });
                        }}
                      >
                        Aanpassen
                      </button>}
                      <button
                        className="text-red-400 hover:underline"
                        onClick={() => removeRow(row.id)}
                      >
                        Verwijderen
                      </button>
                    </div>
                  </div>
                  {fields.length > 0 && (
                    <ul className="mt-2 space-y-1 text-sm">
                      {fields.map(([key, rawChange]) => {
                        const change = rawChange as { from?: unknown; to?: unknown };
                        return (
                          <li key={key} className="rounded-md border border-slate-700/70 bg-slate-900/60 p-2 text-slate-300">
                            <span className="font-medium text-cyan-200">{FIELD_LABELS[key] || key}</span>
                            <div className="mt-1 grid grid-cols-[1fr_auto_1fr] items-start gap-2 text-xs">
                              <span className="break-all text-slate-400">{fmt(change?.from)}</span>
                              <span className="text-cyan-400">→</span>
                              <span className="break-all text-white">{fmt(change?.to)}</span>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
