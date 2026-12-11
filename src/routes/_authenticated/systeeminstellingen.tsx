import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import SystemCurrencySettings from "@/components/SystemCurrencySettings";

export const Route = createFileRoute("/_authenticated/systeeminstellingen")({
  ssr: false,
  head: () => ({ meta: [{ title: "Systeeminstellingen — TeslaNavigation" }] }),
  component: SystemSettingsPage,
});

function SystemSettingsPage() {
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/auth/me", { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } })
      .then(async (response) => response.ok ? await response.json() as { is_admin?: boolean } : null)
      .then((user) => { if (active) setIsAdmin(user?.is_admin === true); })
      .catch(() => { if (active) setIsAdmin(false); });
    return () => { active = false; };
  }, []);

  if (isAdmin === null) return <main className="min-h-screen bg-slate-950 p-8 text-white">Systeeminstellingen laden…</main>;
  if (!isAdmin) return (
    <main className="min-h-screen bg-slate-950 p-8 text-white">
      <h1 className="text-xl font-semibold">Geen toegang</h1>
      <p className="mt-2 text-sm text-slate-400">Alleen beheerders kunnen systeeminstellingen aanpassen.</p>
      <Link to="/" className="mt-4 inline-block text-sm text-cyan-300">Terug naar TeslaNavigation</Link>
    </main>
  );

  return (
    <main className="min-h-screen bg-slate-950 p-6 text-white">
      <div className="mx-auto max-w-2xl">
        <Link to="/admin" className="text-sm text-slate-400 hover:text-white">← Terug naar admin</Link>
        <h1 className="mt-4 text-2xl font-bold">Systeeminstellingen</h1>
        <p className="mt-2 text-sm text-slate-400">Centrale instellingen voor alle gebruikers en alle onderdelen van TeslaNavigation.</p>
        <section className="mt-6 rounded-2xl border border-slate-700 bg-slate-900 p-5">
          <h2 className="text-lg font-semibold">Standaardvaluta</h2>
          <p className="mt-1 text-sm text-slate-400">Kies de valuta waarin alle prijzen en berekende kosten worden weergegeven.</p>
          <SystemCurrencySettings open={true} onOpenChange={(open) => { if (!open) window.location.assign("/admin"); }} />
        </section>
      </div>
    </main>
  );
}
