import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeft, Settings2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  getSiteFeatureSettings,
  setSiteFeatureSetting,
  SITE_FEATURES,
  type SiteFeatureId,
  type SiteFeatureSettings,
} from "@/lib/tesla.functions";

export const Route = createFileRoute("/_authenticated/functies")({
  ssr: false,
  head: () => ({ meta: [{ title: "Functies beheren — TeslaNavigation" }] }),
  component: FeatureManagementPage,
});

function FeatureManagementPage() {
  const getSettings = useServerFn(getSiteFeatureSettings);
  const saveSetting = useServerFn(setSiteFeatureSetting);
  const [settings, setSettings] = useState<SiteFeatureSettings | null>(null);
  const [draft, setDraft] = useState<SiteFeatureSettings | null>(null);
  const [saving, setSaving] = useState<SiteFeatureId | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void fetch("/api/auth/me", { credentials: "same-origin", cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Alleen beheerders kunnen deze pagina openen.");
        const user = (await response.json()) as { is_admin?: boolean };
        if (!user.is_admin) throw new Error("Alleen beheerders kunnen deze pagina openen.");
        return getSettings();
      })
      .then((value) => {
        if (active) {
          setSettings(value);
          setDraft(value);
        }
      })
      .catch((error) =>
        toast.error(error instanceof Error ? error.message : "Functie-instellingen laden mislukt."),
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [getSettings]);

  const groups = useMemo(() => Array.from(new Set(SITE_FEATURES.map((item) => item.category))), []);
  const change = (id: SiteFeatureId, patch: Partial<SiteFeatureSettings[SiteFeatureId]>) =>
    setDraft((old) => (old ? { ...old, [id]: { ...old[id], ...patch } } : old));
  const save = async (id: SiteFeatureId) => {
    const value = draft?.[id];
    if (!value) return;
    setSaving(id);
    try {
      const result = await saveSetting({
        data: { feature: id, enabled: value.enabled, reason: value.reason },
      });
      const next = {
        ...(settings ?? draft),
        [id]: { enabled: result.enabled, reason: result.reason },
      } as SiteFeatureSettings;
      setSettings(next);
      setDraft(next);
      toast.success("Functie-instelling opgeslagen.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Opslaan mislukt.");
    } finally {
      setSaving(null);
    }
  };

  return (
    <main className="min-h-screen bg-slate-950 text-white p-4 md:p-8">
      <div className="mx-auto max-w-5xl">
        <Link
          to="/admin"
          className="mb-5 inline-flex items-center gap-2 text-sm text-slate-300 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Terug naar Admin
        </Link>
        <div className="mb-7 flex items-start gap-3">
          <div className="rounded-xl bg-violet-500/15 p-3">
            <Settings2 className="h-6 w-6 text-violet-300" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">Functies beheren</h1>
            <p className="mt-1 text-sm text-slate-400">
              Schakel onderdelen voor alle gebruikers in of uit. Bij een uitgeschakelde functie
              blijft de naam zichtbaar en wordt de opgegeven reden getoond.
            </p>
          </div>
        </div>
        {loading ? (
          <p className="text-sm text-slate-400">Instellingen laden…</p>
        ) : !draft ? (
          <p className="rounded-lg border border-red-500/30 p-4 text-red-300">
            De instellingen konden niet worden geladen.
          </p>
        ) : (
          groups.map((category) => (
            <section
              key={category}
              className="mb-6 overflow-hidden rounded-xl border border-slate-700 bg-slate-900/70"
            >
              <h2 className="border-b border-slate-700 px-4 py-3 text-base font-semibold">
                {category}
              </h2>
              <div className="divide-y divide-slate-800">
                {SITE_FEATURES.filter((item) => item.category === category).map((feature) => {
                  const value = draft[feature.id];
                  const original = settings?.[feature.id];
                  const dirty =
                    !original ||
                    original.enabled !== value.enabled ||
                    original.reason !== value.reason;
                  return (
                    <div key={feature.id} className="grid gap-3 p-4 md:grid-cols-[1fr_auto]">
                      <div className="min-w-0">
                        <div className="font-medium">{feature.name}</div>
                        <p className="mt-1 text-xs text-slate-400">{feature.description}</p>
                        {!value.enabled && (
                          <div className="mt-3 grid gap-1">
                            <label className="text-xs font-medium text-amber-200">
                              Reden voor gebruikers
                            </label>
                            <Input
                              value={value.reason}
                              maxLength={500}
                              onChange={(event) =>
                                change(feature.id, { reason: event.target.value })
                              }
                              placeholder="Bijv. tijdelijk buiten gebruik wegens onderhoud"
                              className="border-slate-600 bg-slate-950 text-white placeholder:text-slate-500"
                            />
                          </div>
                        )}
                      </div>
                      <div className="flex items-start gap-3 md:items-center">
                        <label className="flex min-w-16 items-center gap-2 text-sm">
                          <Checkbox
                            checked={value.enabled}
                            onCheckedChange={(checked) =>
                              change(feature.id, { enabled: checked === true })
                            }
                          />
                          {value.enabled ? "Aan" : "Uit"}
                        </label>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!dirty || saving === feature.id}
                          onClick={() => void save(feature.id)}
                        >
                          <Save className="mr-1 h-3.5 w-3.5" />
                          {saving === feature.id ? "Opslaan…" : "Opslaan"}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))
        )}
        <p className="mt-6 text-xs text-slate-500">
          De adminomgeving en authenticatie blijven altijd beschikbaar. Een instelling wordt pas
          actief nadat je op Opslaan klikt.
        </p>
      </div>
    </main>
  );
}
