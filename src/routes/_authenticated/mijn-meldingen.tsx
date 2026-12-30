import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { listMyReports } from "@/lib/account.functions";
import { ReportChat } from "@/components/ReportChat";

export const Route = createFileRoute("/_authenticated/mijn-meldingen")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Chat met admin — TeslaNavigation" },
      { name: "description", content: "Chat rechtstreeks met het beheer van TeslaNavigation." },
    ],
  }),
  component: MyReportsPage,
  errorComponent: ({ error }: { error: any }) => (
    <div className="min-h-screen bg-slate-900 text-white p-8">
      <h1 className="text-2xl font-bold">Er ging iets mis</h1>
      <p className="mt-2 text-slate-400">{error.message}</p>
      <Link to="/" className="text-red-400 mt-4 inline-block">
        ← Terug naar de kaart
      </Link>
    </div>
  ),
  notFoundComponent: () => (
    <div className="min-h-screen bg-slate-900 text-white p-8">
      <h1 className="text-2xl font-bold">Niet gevonden</h1>
      <Link to="/" className="text-red-400 mt-4 inline-block">
        ← Terug naar de kaart
      </Link>
    </div>
  ),
});

type MyReport = {
  id: string;
  charger_name: string | null;
  category: string;
  message: string;
  status: string;
  admin_note: string | null;
  created_at: string;
};

const statusLabels: Record<string, string> = {
  new: "Nieuw",
  seen: "Gezien",
  in_progress: "In behandeling",
  resolved: "Opgelost",
};

function MyReportsPage() {
  const [reports, setReports] = useState<MyReport[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const data = await listMyReports();
      setReports(data as MyReport[]);
    } catch (error) {
      console.error("Meldingen laden mislukt:", error);
      setReports([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="min-h-screen bg-slate-900 text-white p-4 md:p-8">
      <div className="max-w-3xl mx-auto space-y-5">
        <div>
          <Link to="/" className="text-sm text-slate-400 hover:text-white">
            ← Terug naar kaart
          </Link>
          <h1 className="text-2xl md:text-3xl font-bold mt-1">Chat met admin</h1>
        </div>
        <section className="rounded-xl border border-slate-700 bg-slate-800/70 p-4">
          <h2 className="text-lg font-semibold">Gesprekken met het beheer</h2>
          <p className="mt-1 text-sm text-slate-400">
            Hier kun je berichten sturen en antwoorden van de admin lezen. Algemene
            Supercharger-status- en prijsupdates verschijnen hier niet.
          </p>
        </section>
        {loading ? (
          <div>Laden…</div>
        ) : reports.length === 0 ? (
          <p className="text-slate-400">
            Je hebt nog geen gesprek met het beheer. Meld een probleem bij een Supercharger om hier
            te kunnen chatten.
          </p>
        ) : (
          <div className="space-y-3">
            {reports.map((r) => (
              <div
                key={r.id}
                className="rounded-lg border border-slate-700 bg-slate-800 p-4 space-y-2"
              >
                <div className="flex justify-between gap-2 flex-wrap">
                  <div className="font-semibold">{r.charger_name || "Onbekende lader"}</div>
                  <span className="text-xs px-2 py-0.5 rounded bg-slate-700">
                    {statusLabels[r.status] || r.status}
                  </span>
                </div>
                <div className="text-xs text-slate-400">
                  {r.category} · {new Date(r.created_at).toLocaleString("nl-NL")}
                </div>
                <p className="text-sm text-slate-200">{r.message}</p>
                <ReportChat reportId={r.id} asAdmin={false} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
