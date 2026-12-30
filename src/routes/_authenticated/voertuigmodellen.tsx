import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { getCurrentUser } from "@/lib/auth.functions";
import {
  adminListVehicleModels,
  adminSaveVehicleModel,
  adminDeleteVehicleModel,
  adminSaveVehicleYearSpec,
  adminDeleteVehicleYearSpec,
  adminListVehicleModelPhotos,
  adminSaveVehicleModelPhoto,
} from "@/lib/admin.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { cleanVehicleName } from "@/lib/vehicle-types";
import { getDefaultVehiclePhoto } from "@/lib/vehicle-images";

export const Route = createFileRoute("/_authenticated/voertuigmodellen")({
  ssr: false,
  head: () => ({ meta: [{ title: "Voertuigdatabase beheren — TeslaNavigation" }] }),
  component: VehicleModelsAdmin,
});

type YearSpec = {
  id: string;
  vehicle_model_id: string;
  year: number;
  battery_kwh: number | null;
  usable_kwh: number | null;
  range_km: number | null;
  summer_range_km: number | null;
  winter_range_km: number | null;
  summer_consumption_kwh100: number | null;
  winter_consumption_kwh100: number | null;
  max_charge_kw: number | null;
  wheel_sizes: number[] | string | null;
  default_wheel_size: number | null;
  connectors: string[] | string;
};
type Model = {
  id: string;
  brand: string;
  model: string;
  trim: string | null;
  year_from: number;
  year_to: number | null;
  image_url: string | null;
  notes: string | null;
  published: number | boolean;
  year_specs: YearSpec[];
};
const blankModel = {
  brand: "Tesla",
  model: "",
  trim: "",
  year_from: "2025",
  year_to: "",
  image_url: "",
  notes: "",
  published: true,
};
const blankYear = {
  year: "2025",
  battery_kwh: "",
  usable_kwh: "",
  range_km: "",
  summer_range_km: "",
  winter_range_km: "",
  summer_consumption_kwh100: "",
  winter_consumption_kwh100: "",
  max_charge_kw: "",
  wheel_sizes: "",
  default_wheel_size: "",
  connectors: "Type 2, CCS",
};
const wheelSizeText = (value: number[] | string | null | undefined) => {
  if (Array.isArray(value)) return value.join(", ");
  try {
    const parsed = JSON.parse(String(value ?? "[]"));
    return Array.isArray(parsed) ? parsed.join(", ") : String(value ?? "");
  } catch {
    return String(value ?? "");
  }
};
const numberOrNull = (value: string) => {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const teslaTrimForAdmin = (model: string, trim: string | null) => {
  const raw = (trim ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ");
  if (model === "Model S" || model === "Model X") return raw.includes("plaid") ? "Plaid" : "AWD";
  if (raw.includes("4680")) return "AWD 4680";
  if (raw.includes("performance")) return "Performance";
  if (raw.includes("long range") && /(rwd|rear wheel)/.test(raw)) return "Long Range RWD";
  if (raw.includes("long range") || raw.includes("awd")) return "Long Range AWD";
  if (raw.includes("rwd") || raw.includes("rear wheel") || !raw.trim()) return "RWD";
  return null;
};
const adminTrimOptions = (model: string) =>
  model === "Model S" || model === "Model X"
    ? ["AWD", "Plaid"]
    : ["RWD", "Long Range RWD", "Long Range AWD", "Performance"];
function VehicleModelsAdmin() {
  const [admin, setAdmin] = useState<boolean | null>(null);
  const [rows, setRows] = useState<Model[]>([]);
  const [draft, setDraft] = useState(blankModel);
  const [yearDraft, setYearDraft] = useState(blankYear);
  const [editing, setEditing] = useState<string | null>(null);
  const [editingYear, setEditingYear] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [modelPhotos, setModelPhotos] = useState<Record<string, string>>({});
  const [photoDrafts, setPhotoDrafts] = useState<Record<string, string>>({});
  const listFn = useServerFn(adminListVehicleModels),
    saveFn = useServerFn(adminSaveVehicleModel),
    deleteFn = useServerFn(adminDeleteVehicleModel);
  const saveYearFn = useServerFn(adminSaveVehicleYearSpec),
    deleteYearFn = useServerFn(adminDeleteVehicleYearSpec);
  const listPhotosFn = useServerFn(adminListVehicleModelPhotos),
    savePhotoFn = useServerFn(adminSaveVehicleModelPhoto);
  const load = async () => {
    setLoading(true);
    try {
      const [result, photos] = await Promise.all([
        listFn() as Promise<Model[]>,
        listPhotosFn() as Promise<Array<{ model_name: string; image_url: string }>>,
      ]);
      setRows(result);
      const mapped = Object.fromEntries(photos.map((photo) => [photo.model_name, photo.image_url]));
      setModelPhotos(mapped);
      setPhotoDrafts(mapped);
      setSelectedId((current) =>
        current && result.some((r) => r.id === current) ? current : (result[0]?.id ?? null),
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Voertuigdatabase laden mislukt");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    let active = true;
    void getCurrentUser()
      .then((u) => {
        if (!active) return;
        setAdmin(!!u?.is_admin);
        if (u?.is_admin) void load();
      })
      .catch(() => {
        if (active) setAdmin(false);
      });
    return () => {
      active = false;
    };
  }, []);
  const reset = () => {
    setDraft(blankModel);
    setEditing(null);
  };
  const selected = rows.find((r) => r.id === selectedId) ?? null;
  const uploadModelPhoto = async (model: string, file: File) => {
    if (!file.type.startsWith("image/")) {
      toast.error("Kies een afbeeldingsbestand.");
      return;
    }
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 1200 / bitmap.width);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Afbeelding kon niet worden verwerkt.");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      let quality = 0.78,
        dataUrl = canvas.toDataURL("image/jpeg", quality);
      while (dataUrl.length > 480000 && quality > 0.42) {
        quality -= 0.08;
        dataUrl = canvas.toDataURL("image/jpeg", quality);
      }
      if (dataUrl.length > 480000)
        throw new Error("Deze foto is te groot. Kies een kleinere afbeelding.");
      await savePhotoFn({
        data: { model: model as "Model 3" | "Model S" | "Model X" | "Model Y", image_url: dataUrl },
      });
      setModelPhotos((current) => ({ ...current, [model]: dataUrl }));
      setPhotoDrafts((current) => ({ ...current, [model]: dataUrl }));
      toast.success("Foto voor " + model + " opgeslagen");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Foto opslaan mislukt");
    }
  };
  const saveModelPhoto = async (model: string) => {
    try {
      const image_url = photoDrafts[model]?.trim() || null;
      await savePhotoFn({
        data: { model: model as "Model 3" | "Model S" | "Model X" | "Model Y", image_url },
      });
      setModelPhotos((current) => ({ ...current, [model]: image_url ?? "" }));
      toast.success("Foto voor " + model + " opgeslagen");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Foto opslaan mislukt");
    }
  };
  const edit = (r: Model) => {
    setEditing(r.id);
    setDraft({
      brand: r.brand,
      model: r.model,
      trim: r.trim ?? "",
      year_from: String(r.year_from ?? 2025),
      year_to: r.year_to == null ? "" : String(r.year_to),
      image_url: r.image_url ?? "",
      notes: r.notes ?? "",
      published: !!r.published,
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const save = async () => {
    if (!draft.model.trim()) {
      toast.error("Vul een modelnaam in.");
      return;
    }
    try {
      const result = await saveFn({
        data: {
          ...(editing ? { id: editing } : {}),
          brand: draft.brand,
          model: cleanVehicleName(draft.model),
          trim: cleanVehicleName(draft.trim) || null,
          year_from: Number(draft.year_from),
          year_to: draft.year_to.trim() ? Number(draft.year_to) : null,
          notes: draft.notes || null,
          published: draft.published,
        },
      });
      toast.success("Voertuigmodel opgeslagen");
      setSelectedId(result.id);
      reset();
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Opslaan mislukt");
    }
  };
  const editYear = (s: YearSpec) => {
    setEditingYear(s.id);
    setYearDraft({
      year: String(s.year),
      battery_kwh: s.battery_kwh?.toString() ?? "",
      usable_kwh: s.usable_kwh?.toString() ?? "",
      range_km: s.range_km?.toString() ?? "",
      summer_range_km: s.summer_range_km?.toString() ?? "",
      winter_range_km: s.winter_range_km?.toString() ?? "",
      summer_consumption_kwh100: s.summer_consumption_kwh100?.toString() ?? "",
      winter_consumption_kwh100: s.winter_consumption_kwh100?.toString() ?? "",
      max_charge_kw: s.max_charge_kw?.toString() ?? "",
      wheel_sizes: wheelSizeText(s.wheel_sizes),
      default_wheel_size: s.default_wheel_size?.toString() ?? "",
      connectors: Array.isArray(s.connectors)
        ? s.connectors.join(", ")
        : String(s.connectors ?? "Type 2, CCS"),
    });
  };
  const resetYear = () => {
    setEditingYear(null);
    setYearDraft({
      ...blankYear,
      year: String(
        selected?.year_specs.at(-1)?.year
          ? selected.year_specs.at(-1)!.year + 1
          : new Date().getFullYear(),
      ),
    });
  };
  const saveYear = async () => {
    if (!selected) {
      toast.error("Selecteer eerst een voertuigmodel.");
      return;
    }
    const year = numberOrNull(yearDraft.year);
    if (year === null || !Number.isInteger(year) || year < 1990 || year > 2100) {
      toast.error("Vul een geldig bouwjaar in (1990–2100).");
      return;
    }
    try {
      await saveYearFn({
        data: {
          ...(editingYear ? { id: editingYear } : {}),
          vehicle_model_id: selected.id,
          year,
          battery_kwh: numberOrNull(yearDraft.battery_kwh),
          usable_kwh: numberOrNull(yearDraft.usable_kwh),
          range_km: numberOrNull(yearDraft.range_km),
          summer_range_km: numberOrNull(yearDraft.summer_range_km),
          winter_range_km: numberOrNull(yearDraft.winter_range_km),
          summer_consumption_kwh100: numberOrNull(yearDraft.summer_consumption_kwh100),
          winter_consumption_kwh100: numberOrNull(yearDraft.winter_consumption_kwh100),
          max_charge_kw: numberOrNull(yearDraft.max_charge_kw),
          wheel_sizes: yearDraft.wheel_sizes
            .split(",")
            .map((x) => Number(x.trim()))
            .filter((x) => Number.isInteger(x) && x >= 15 && x <= 24),
          default_wheel_size: numberOrNull(yearDraft.default_wheel_size),
          connectors: yearDraft.connectors
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
        },
      });
      toast.success("Specificaties voor " + yearDraft.year + " opgeslagen");
      resetYear();
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Specificaties opslaan mislukt");
    }
  };
  const remove = async (id: string) => {
    if (!window.confirm("Dit voertuigmodel en alle bijbehorende jaarspecificaties verwijderen?"))
      return;
    try {
      await deleteFn({ data: { id } });
      if (selectedId === id) setSelectedId(null);
      await load();
      toast.success("Voertuigmodel verwijderd");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Verwijderen mislukt");
    }
  };
  const removeYear = async (s: YearSpec) => {
    if (!window.confirm("Specificaties van " + s.year + " verwijderen?")) return;
    try {
      await deleteYearFn({ data: { id: s.id } });
      if (editingYear === s.id) resetYear();
      await load();
      toast.success("Jaarspecificaties verwijderd");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Verwijderen mislukt");
    }
  };
  if (admin === null)
    return <main className="min-h-screen bg-slate-950 p-8 text-white">Controleren…</main>;
  if (!admin)
    return (
      <main className="min-h-screen bg-slate-950 p-8 text-white">
        Alleen admins hebben toegang.{" "}
        <Link to="/" className="text-red-400">
          Terug
        </Link>
      </main>
    );
  const parentFields = [
    ["brand", "Merk"],
    ["model", "Model"],
    ["trim", "Uitvoering"],
    ["year_from", "Bouwjaar vanaf"],
    ["year_to", "Bouwjaar tot en met (leeg = nog in productie)"],
    ["notes", "Opmerkingen"],
  ] as const;
  const baseModels = ["Model 3", "Model S", "Model X", "Model Y"];
  const visibleRows = rows.filter(
    (r) =>
      r.brand === "Tesla" &&
      ["Model 3", "Model S", "Model X", "Model Y"].includes(r.model) &&
      teslaTrimForAdmin(r.model, r.trim) !== null,
  );
  const yearFields = [
    ["year", "Bouwjaar"],
    ["battery_kwh", "Accu bruto (kWh)"],
    ["usable_kwh", "Accu bruikbaar (kWh)"],
    ["range_km", "WLTP-bereik (km)"],
    ["summer_range_km", "Zomerbereik (km)"],
    ["winter_range_km", "Winterbereik (km)"],
    ["summer_consumption_kwh100", "Gemiddeld zomerverbruik (kWh/100 km)"],
    ["winter_consumption_kwh100", "Gemiddeld winterverbruik (kWh/100 km)"],
    ["max_charge_kw", "Maximaal laden (kW)"],
    ["wheel_sizes", "Beschikbare wielmaten (inch, komma-gescheiden)"],
    ["default_wheel_size", "Standaard wielmaat (inch)"],
    ["connectors", "Stekkers (komma-gescheiden)"],
  ] as const;
  return (
    <main className="min-h-screen bg-slate-950 p-4 md:p-8 text-white">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <Link to="/admin" className="text-sm text-slate-400">
              ← Terug naar admin
            </Link>
            <h1 className="mt-2 text-2xl font-bold">Voertuigdatabase</h1>
            <p className="text-sm text-slate-400">
              Eén voertuigmodel met daaronder aparte technische specificaties per bouwjaar.
            </p>
          </div>
          <Button
            variant="outline"
            onClick={() => {
              reset();
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          >
            Nieuw model
          </Button>
        </header>
        <section className="rounded-xl border border-slate-700 bg-slate-900 p-4 space-y-4">
          <div>
            <h2 className="font-semibold">Foto per Tesla-model</h2>
            <p className="text-xs text-slate-400">
              Elke foto wordt één keer opgeslagen op Model 3, S, X of Y en automatisch gebruikt bij
              alle uitvoeringen en bouwjaren.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {baseModels.map((model) => {
              const shown = modelPhotos[model] || getDefaultVehiclePhoto(model)?.url || "";
              return (
                <div
                  key={model}
                  className="rounded-xl border border-slate-700 bg-slate-800/70 p-3 space-y-3"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex h-24 w-36 items-center justify-center overflow-hidden rounded-lg bg-slate-950">
                      {shown ? (
                        <img src={shown} alt={model} className="h-full w-full object-contain" />
                      ) : (
                        <span className="text-xs text-slate-500">Geen foto</span>
                      )}
                    </div>
                    <div>
                      <h3 className="font-semibold">{model}</h3>
                      <p className="text-xs text-slate-400">
                        {modelPhotos[model]
                          ? "Eigen modelfoto opgeslagen"
                          : "Standaardfoto of nog geen foto"}
                      </p>
                    </div>
                  </div>
                  <label className="block text-xs text-slate-400">
                    Eigen foto uploaden
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void uploadModelPhoto(model, file);
                        e.target.value = "";
                      }}
                      className="mt-1 block w-full text-xs text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-slate-700 file:px-3 file:py-2 file:text-white"
                    />
                  </label>
                  <label className="block text-xs text-slate-400">
                    Of gebruik een foto-URL
                    <Input
                      value={photoDrafts[model] ?? ""}
                      placeholder="https://…"
                      onChange={(e) =>
                        setPhotoDrafts((current) => ({ ...current, [model]: e.target.value }))
                      }
                      className="mt-1 border-slate-700 bg-slate-900 text-white"
                    />
                  </label>
                  <Button
                    size="sm"
                    onClick={() => void saveModelPhoto(model)}
                    className="bg-red-600 hover:bg-red-700"
                  >
                    Foto voor {model} opslaan
                  </Button>
                </div>
              );
            })}
          </div>
        </section>
        <section className="rounded-xl border border-slate-700 bg-slate-900 p-4 space-y-3">
          <h2 className="font-semibold">
            {editing ? "Voertuiguitvoering aanpassen" : "Voertuiguitvoering toevoegen"}
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {parentFields.map(([key, label]) => (
              <label key={key} className="text-xs text-slate-400">
                {label}
                <Input
                  value={draft[key]}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      [key]:
                        key === "model" || key === "trim"
                          ? cleanVehicleName(e.target.value)
                          : e.target.value,
                    }))
                  }
                  className="mt-1 border-slate-700 bg-slate-800 text-white"
                />
              </label>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.published}
              onChange={(e) => setDraft((d) => ({ ...d, published: e.target.checked }))}
            />{" "}
            Beschikbaar voor gebruikers
          </label>
          <div className="flex gap-2">
            <Button onClick={() => void save()} className="bg-red-600 hover:bg-red-700">
              Uitvoering opslaan
            </Button>
            {editing && (
              <Button variant="outline" onClick={reset}>
                Annuleren
              </Button>
            )}
          </div>
        </section>
        <section className="rounded-xl border border-slate-700 bg-slate-900 p-4 space-y-3">
          <h2 className="font-semibold">Opgeslagen voertuigmodellen</h2>
          {loading ? (
            <p className="text-sm text-slate-400">Laden…</p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-slate-400">Nog geen modellen.</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {Array.from(
                new Map(
                  visibleRows.map((r) => [
                    `${r.brand} ${r.model}`,
                    { brand: r.brand, model: r.model },
                  ]),
                ).values(),
              ).map((group) => (
                <div key={`${group.brand}-${group.model}`} className="space-y-2">
                  <h3 className="border-b border-slate-700 pb-1 text-sm font-semibold text-slate-300">
                    {group.brand} {cleanVehicleName(group.model)}
                  </h3>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {visibleRows
                      .filter((r) => r.brand === group.brand && r.model === group.model)
                      .map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => {
                            setSelectedId(r.id);
                            resetYear();
                          }}
                          className={`flex items-center gap-3 rounded-lg border p-3 text-left ${selectedId === r.id ? "border-red-500 bg-red-500/10" : "border-slate-700 hover:bg-slate-800"}`}
                        >
                          {r.image_url && (
                            <img
                              src={r.image_url}
                              alt=""
                              className="h-12 w-16 rounded object-contain bg-slate-800"
                            />
                          )}
                          {r.image_url === getDefaultVehiclePhoto(r.model)?.url && (
                            <span className="max-w-20 text-[9px] leading-tight text-slate-500">
                              {getDefaultVehiclePhoto(r.model)?.credit} ·{" "}
                              {getDefaultVehiclePhoto(r.model)?.license}
                            </span>
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block font-medium">
                              {teslaTrimForAdmin(r.model, r.trim) || "RWD"}
                            </span>
                            <span className="block text-xs text-slate-400">
                              {r.year_specs.length
                                ? r.year_specs.map((y) => y.year).join(" · ")
                                : "Nog geen bouwjaren"}{" "}
                              · hoofdprofiel {r.year_from}–{r.year_to ?? "heden"} ·{" "}
                              {r.published ? "Gepubliceerd" : "Verborgen"}
                            </span>
                          </span>
                        </button>
                      ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
        {selected && (
          <section className="rounded-xl border border-slate-700 bg-slate-900 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-semibold">
                  {selected.brand} {selected.model} {selected.trim}
                </h2>
                <p className="text-xs text-slate-400">
                  Technische gegevens worden afzonderlijk per bouwjaar opgeslagen.
                </p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => edit(selected)}>
                  Model aanpassen
                </Button>
                <Button size="sm" variant="destructive" onClick={() => void remove(selected.id)}>
                  Model verwijderen
                </Button>
              </div>
            </div>
            <div className="space-y-2">
              {selected.year_specs.length === 0 ? (
                <p className="text-sm text-slate-400">Nog geen jaarspecificaties toegevoegd.</p>
              ) : (
                selected.year_specs.map((s) => (
                  <div
                    key={s.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-700 p-3"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{s.year}</p>
                      <p className="text-xs text-slate-400">
                        Accu {s.battery_kwh ?? "—"} kWh · bruikbaar {s.usable_kwh ?? "—"} kWh · WLTP{" "}
                        {s.range_km ?? "—"} km · zomer {s.summer_range_km ?? "—"} km · winter{" "}
                        {s.winter_range_km ?? "—"} km · zomerverbruik{" "}
                        {s.summer_consumption_kwh100 ?? "—"} kWh/100 km · winterverbruik{" "}
                        {s.winter_consumption_kwh100 ?? "—"} kWh/100 km · max. laden{" "}
                        {s.max_charge_kw ?? "—"} kW · wielmaten{" "}
                        {wheelSizeText(s.wheel_sizes) || "nog niet ingevuld"} inch · standaard{" "}
                        {s.default_wheel_size ?? "—"} inch
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => editYear(s)}>
                        Aanpassen
                      </Button>
                      <Button size="sm" variant="destructive" onClick={() => void removeYear(s)}>
                        Verwijderen
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
            <div className="rounded-lg border border-slate-700 bg-slate-800/60 p-3 space-y-3">
              <h3 className="font-medium">
                {editingYear
                  ? "Jaarspecificaties aanpassen"
                  : "Specificaties voor een bouwjaar toevoegen"}
              </h3>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {yearFields.map(([key, label]) => (
                  <label key={key} className="text-xs text-slate-400">
                    {label}
                    <Input
                      type={key === "connectors" ? "text" : "number"}
                      step={key === "year" ? "1" : "any"}
                      value={yearDraft[key]}
                      onChange={(e) => setYearDraft((d) => ({ ...d, [key]: e.target.value }))}
                      className="mt-1 border-slate-700 bg-slate-900 text-white"
                    />
                  </label>
                ))}
              </div>
              <div className="flex gap-2">
                <Button onClick={() => void saveYear()} className="bg-red-600 hover:bg-red-700">
                  Jaarspecificaties opslaan
                </Button>
                {editingYear && (
                  <Button variant="outline" onClick={resetYear}>
                    Annuleren
                  </Button>
                )}
              </div>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
