import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { listPublicChargerHistory } from "@/lib/admin.functions";
import { ArrowLeft, CalendarDays, CirclePlus, History, RefreshCw, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/recente-wijzigingen")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Recente Superchargerwijzigingen | TeslaNavigation" },
      {
        name: "description",
        content: "Bekijk recente wijzigingen aan gepubliceerde Superchargers op TeslaNavigation.",
      },
      { property: "og:title", content: "Recente Superchargerwijzigingen | TeslaNavigation" },
      {
        property: "og:description",
        content: "Bekijk recente wijzigingen aan gepubliceerde Superchargers op TeslaNavigation.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: RecentChanges,
});

type Change = {
  id: string;
  charger_id: string | null;
  charger_name: string;
  action: string;
  changed_fields: Record<string, unknown> | null;
  created_at: string;
};

const fields: Record<string, string> = {
  status: "status",
  is_available: "beschikbaarheid",
  occupied_stalls: "vrije laadplekken",
  total_stalls: "aantal laadplekken",
  charger_configs: "laadpunten",
  max_speed_kw: "laadsnelheid",
  opening_hours: "openingstijden",
  opening_time: "openingstijden",
  closing_time: "openingstijden",
  works: "werkzaamheden",
  construction: "bouwstatus",
  closure: "sluiting",
  planned_upgrade: "geplande uitbreiding",
  trailer_friendly: "aanhangervriendelijkheid",
  parking_fee: "parkeerkosten",
  in_parking_garage: "parkeergarage",
  name: "naam",
  lat: "locatie",
  lng: "locatie",
  city: "plaats",
  country: "land",
  province: "regio",
  lat: "locatie",
  lng: "locatie",
  stall_types: "laadpuntsoort",
  opening_time: "openingstijden",
  closing_time: "openingstijden",
  trailer_friendly: "aanhangervriendelijkheid",
  parking_fee: "parkeerkosten",
  parking_fee_amount: "parkeertarief",
  parking_free_minutes: "gratis parkeertijd",
  parking_blocks: "parkeertarieven",
  price_blocks: "laadtarieven",
  price_currency: "valuta",
  price_per_kwh: "kWh-prijs",
  price_per_kwh_peak: "piekprijs",
  in_parking_garage: "parkeergarage",
  owner_id: "eigenaar",
  low_speed: "laadsnelheid",
  published: "publicatiestatus",
  reopen_at: "heropeningsdatum",
  hidden: "zichtbaarheid",
  photos: "foto's",
};

function description(change: Change) {
  if (change.action === "create") return "Nieuwe Supercharger toegevoegd";
  if (change.action === "delete") return "Supercharger verwijderd";
  const labels = [
    ...new Set(
      Object.keys(change.changed_fields ?? {})
        .map((key) => fields[key])
        .filter(Boolean),
    ),
  ];
  return labels.length ? `${labels.slice(0, 3).join(", ")} bijgewerkt` : "Gegevens bijgewerkt";
}

function displayValue(value: unknown) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Ja" : "Nee";
  if (typeof value === "object") {
    const serialized = JSON.stringify(value);
    return serialized.length > 220 ? serialized.slice(0, 217) + "…" : serialized;
  }
  return String(value);
}

function RecentChanges() {
  const [changes, setChanges] = useState<Change[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const fetchHistory = useServerFn(listPublicChargerHistory);
  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const rows = await fetchHistory({ data: { limit: 100 } });
      setChanges(
        (rows ?? []).map((row: any) => ({
          id: String(row.id),
          charger_id: row.chargerId == null ? null : String(row.chargerId),
          charger_name: String(row.chargerName ?? "Onbekende locatie"),
          action: String(row.action ?? "update"),
          changed_fields:
            row.changedFields && typeof row.changedFields === "object" ? row.changedFields : {},
          created_at: String(row.createdAt ?? ""),
        })),
      );
    } catch (error) {
      console.error("[TeslaNavigation] Wijzigingsgeschiedenis laden mislukt:", error);
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [fetchHistory]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <main className="min-h-screen bg-background text-foreground px-4 py-6 sm:px-8 sm:py-10">
      <div className="mx-auto max-w-3xl">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> Terug naar de kaart
        </Link>
        <div className="mt-8 flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <History className="size-4" /> Superchargers
            </div>
            <h1 className="mt-2 text-2xl font-semibold sm:text-3xl">Recente wijzigingen</h1>
          </div>
          <Button
            variant="outline"
            size="icon"
            aria-label="Vernieuw wijzigingen"
            title="Vernieuw wijzigingen"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className="size-4" />
          </Button>
        </div>
        {loading ? (
          <p className="mt-10 text-muted-foreground" role="status">
            Wijzigingen laden…
          </p>
        ) : error ? (
          <div className="mt-10 text-muted-foreground" role="alert">
            De wijzigingen konden niet geladen worden. Probeer het opnieuw.
          </div>
        ) : changes.length === 0 ? (
          <p className="mt-10 text-muted-foreground">
            Er zijn nog geen recente wijzigingen aan gepubliceerde Superchargers.
          </p>
        ) : (
          <ol className="mt-8 divide-y divide-border border-y border-border">
            {changes.map((change) => {
              const Icon = change.action === "create" ? CirclePlus : Wrench;
              return (
                <li key={change.id} className="flex gap-4 py-5">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-secondary text-secondary-foreground">
                    <Icon className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold break-words">{change.charger_name}</p>
                    <p className="mt-1 text-sm text-muted-foreground">{description(change)}</p>
                    {Object.keys(change.changed_fields ?? {}).length > 0 && (
                      <details className="mt-3 rounded-xl border border-border/70 bg-card/60 px-3 py-2">
                        <summary className="cursor-pointer select-none text-xs font-medium text-cyan-300">
                          Bekijk {Object.keys(change.changed_fields ?? {}).length} gewijzigde velden
                        </summary>
                        <ul className="mt-3 space-y-2">
                          {Object.entries(change.changed_fields ?? {}).map(([key, raw]) => {
                            const values = raw && typeof raw === "object" ? raw as { from?: unknown; to?: unknown } : {};
                            return (
                              <li key={key} className="grid gap-1 border-t border-border/60 pt-2 text-xs sm:grid-cols-[minmax(120px,0.7fr)_1fr]">
                                <span className="font-medium text-foreground">{fields[key] || key}</span>
                                <span className="min-w-0 break-words text-muted-foreground">
                                  {displayValue(values.from)} <span className="px-1 text-cyan-400">→</span> {displayValue(values.to)}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      </details>
                    )}
                    <time
                      dateTime={change.created_at}
                      className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground"
                    >
                      <CalendarDays className="size-3.5" aria-hidden="true" />{" "}
                      {new Date(change.created_at).toLocaleString("nl-NL", {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </time>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </main>
  );
}
