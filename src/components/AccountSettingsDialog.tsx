import { useEffect, useState } from "react";
import { useCurrencyContext } from "@/lib/system-currency";
import { useServerFn } from "@tanstack/react-start";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  getMyAccountSettings,
  updateMyAccountSettings,
  listMyVehicles,
  listPublishedVehicleModels,
  saveMyVehicle,
  deleteMyVehicle,
  listMyRouteProfiles,
  saveMyRouteProfile,
  deleteMyRouteProfile,
  listMyChargingSessions,
  saveMyChargingSession,
  deleteMyChargingSession,
} from "@/lib/account.functions";
import { changePassword } from "@/lib/auth.functions";
import { toast } from "sonner";
import { getDefaultVehiclePhoto } from "@/lib/vehicle-images";
import { changeLanguage } from "@/components/LanguageProvider";
import { FALLBACK_LANGUAGES } from "@/lib/i18n";
import { getEnabledLanguages } from "@/lib/translate.functions";
import { adminSetSystemCurrency, getSystemCurrency } from "@/lib/admin.functions";
import { getRouteFeatureSettings, type RouteFeatureSettings } from "@/lib/tesla.functions";

type Gender = "male" | "female" | "other" | "unspecified";
type Preferences = {
  vehicle_model?: string | null;
  vehicle_year?: number | null;
  consumption_kwh100?: number | null;
  greeting?: string | null;
  profile_color?: string;
  profile_image_url?: string | null;
  language?: string;
  units?: "metric" | "imperial";
  display_density?: "compact" | "comfortable";
  font_scale?: number;
  theme?: "light" | "dark" | "system";
  map_type?: "road" | "satellite";
  map_zoom?: number;
  map_marker_size?: number;
  remembered_countries?: string[];
  map_filters?: Record<string, unknown>;
  status_colors?: Record<string, string>;
  route_preferences?: {
    priority?: "cheapest" | "fastest" | "fewest_stops";
    default_charge_pause_min?: number;
    max_detour_km?: number;
    max_distance_between_stops_km?: number;
    min_charger_kw?: number;
  };
  notifications: {
    favorite_status: boolean;
    price_changes: boolean;
    new_locations: boolean;
    closed_locations?: boolean;
    status_changes?: boolean;
    email_enabled?: boolean;
    push_enabled?: boolean;
  };
  map: { show_development_chargers: boolean; remember_filters: boolean };
};
type Settings = { email: string; display_name: string; gender: Gender; preferences: Preferences };
type Vehicle = {
  id: string;
  name: string;
  model_name: string;
  model_year?: number | null;
  image_url?: string | null;
  battery_kwh?: number | null;
  gross_battery_kwh?: number | null;
  usable_battery_kwh?: number | null;
  wltp_range_km?: number | null;
  summer_range_km?: number | null;
  winter_range_km?: number | null;
  connectors?: string[];
  summer_consumption_kwh100?: number | null;
  winter_consumption_kwh100?: number | null;
  max_charge_kw?: number | null;
  arrival_percent: number;
  trailer_enabled: boolean;
  trailer_consumption_increase_percent: number;
  is_default: boolean;
  battery_health_percent?: number | null;
  roof_or_rack_extra_percent: number;
  winter_tires_extra_percent: number;
};
type RouteProfile = { id: string; name: string; settings?: Record<string, unknown> };
type ChargingSession = {
  id: string;
  charger_name?: string | null;
  energy_kwh: number;
  cost_amount?: number | null;
  currency: string;
  started_at?: string | null;
  notes?: string | null;
};

const defaults: Settings = {
  email: "",
  display_name: "",
  gender: "unspecified",
  preferences: {
    vehicle_model: "",
    vehicle_year: null,
    consumption_kwh100: null,
    greeting: "",
    profile_color: "#e82127",
    language: "nl",
    units: "metric",
    display_density: "comfortable",
    font_scale: 1,
    theme: "dark",
    map_type: "satellite",
    map_zoom: 7,
    map_marker_size: 30,
    remembered_countries: [],
    notifications: {
      favorite_status: true,
      price_changes: true,
      new_locations: false,
      closed_locations: true,
      status_changes: true,
      email_enabled: false,
      push_enabled: false,
    },
    map: { show_development_chargers: false, remember_filters: true },
    route_preferences: {
      priority: "fastest",
      default_charge_pause_min: 15,
      max_detour_km: 30,
      max_distance_between_stops_km: 250,
      min_charger_kw: 0,
    },
    status_colors: {},
  },
};

const fieldClass =
  "w-full rounded-xl border border-white/10 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 shadow-inner shadow-black/10 outline-none transition placeholder:text-slate-500 focus:border-cyan-400/60 focus:ring-2 focus:ring-cyan-400/10";
const labelClass =
  "mb-1.5 block text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400";
const sectionClass =
  "scroll-mt-5 space-y-4 rounded-3xl border border-white/[0.08] bg-gradient-to-br from-slate-800/80 via-slate-900/80 to-slate-950/90 p-5 shadow-[0_18px_55px_-35px_rgba(0,0,0,0.9)] sm:p-6";
const colorDefaults: Record<string, string> = {
  "In bedrijf": "#22c55e",
  Beschikbaar: "#22c55e",
  "Tijdelijk gesloten": "#cbd5e1",
  "Permanent gesloten": "#0f172a",
  "In aanbouw": "#f59e0b",
  Plan: "#a855f7",
  "Vergunning aangevraagd": "#a855f7",
  Onbekend: "#64748b",
};

const canonicalTeslaTrim = (model: string, trim: string | null | undefined): string => {
  const value = (trim ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const isSOrX = /model [sx]/i.test(model);
  if (isSOrX) return /plaid/i.test(value) ? "Plaid" : "AWD";
  if (/performance/i.test(value)) return "Performance";
  if (/long range/.test(value) && /(rwd|rear wheel)/.test(value)) return "Long Range RWD";
  if (/long range/.test(value) && /(awd|all wheel)/.test(value)) return "Long Range AWD";
  if (/long range/.test(value)) return "Long Range AWD";
  return "RWD";
};

export function AccountSettingsDialog({
  open,
  onOpenChange,
  onSaved,
  isAdmin = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (displayName: string | null, gender: Gender) => void;
  isAdmin?: boolean;
}) {
  const {
    currency: defaultCurrency,
    format: formatSystemCurrency,
    convert: convertSystemCurrency,
  } = useCurrencyContext();
  const [settings, setSettings] = useState<Settings>(defaults);
  const [routeFeatures, setRouteFeatures] = useState<RouteFeatureSettings>({
    selfRouteEnabled: true,
    trafficFilesEnabled: true,
    cheapestRouteEnabled: false,
  });
  const [availableLanguages, setAvailableLanguages] = useState(FALLBACK_LANGUAGES);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [vehicleCatalogue, setVehicleCatalogue] = useState<
    Array<{
      id: string;
      vehicle_model_id: string;
      brand: string;
      model: string;
      trim: string | null;
      year: number;
      battery_kwh: number | null;
      usable_kwh: number | null;
      range_km: number | null;
      consumption_kwh100: number | null;
      winter_consumption_kwh100: number | null;
      max_charge_kw: number | null;
      image_url: string | null;
    }>
  >([]);
  const [selectedCatalogueId, setSelectedCatalogueId] = useState("");
  const [selectedVehicleModel, setSelectedVehicleModel] = useState("");
  const [selectedVehicleTrim, setSelectedVehicleTrim] = useState("");
  const [selectedSxGeneration, setSelectedSxGeneration] = useState<"pre2022" | "2023plus" | "">("");
  const [manualVehicle, setManualVehicle] = useState(false);
  const [vehicleDraft, setVehicleDraft] = useState({
    name: "",
    model_name: "",
    model_year: "2025",
    image_url: "",
    gross_battery_kwh: "78",
    usable_battery_kwh: "75",
    wltp_range_km: "",
    summer_range_km: "",
    winter_range_km: "",
    connectors: "CCS",
    battery_kwh: "75",
    summer_consumption_kwh100: "17",
    winter_consumption_kwh100: "22",
    max_charge_kw: "250",
    arrival_percent: "10",
    trailer_enabled: false,
    trailer_consumption_increase_percent: "20",
    battery_health_percent: "100",
    roof_or_rack_extra_percent: "0",
    winter_tires_extra_percent: "0",
    speed_50: "",
    speed_80: "",
    speed_100: "",
    speed_120: "",
    speed_130: "",
    speed_150: "",
    charge_10: "",
    charge_20: "",
    charge_30: "",
    charge_40: "",
    charge_50: "",
    charge_60: "",
    charge_70: "",
    charge_80: "",
    charge_90: "",
    is_default: true,
  });
  const [routeProfiles, setRouteProfiles] = useState<RouteProfile[]>([]);
  const [profileName, setProfileName] = useState("");
  const [chargingSessions, setChargingSessions] = useState<ChargingSession[]>([]);
  const [sessionDraft, setSessionDraft] = useState({
    charger_name: "",
    energy_kwh: "30",
    cost_amount: "",
    notes: "",
  });
  const [loading, setLoading] = useState(false);
  const [systemCurrency, setSystemCurrency] = useState(defaultCurrency);
  const [currencySaving, setCurrencySaving] = useState(false);
  const getSystemCurrencyFn = useServerFn(getSystemCurrency);
  const saveSystemCurrencyFn = useServerFn(adminSetSystemCurrency);
  const [saving, setSaving] = useState(false);
  const [vehicleSaving, setVehicleSaving] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const saveSettingsFn = useServerFn(updateMyAccountSettings);
  const listVehiclesFn = useServerFn(listMyVehicles);
  const saveVehicleFn = useServerFn(saveMyVehicle);
  const deleteVehicleFn = useServerFn(deleteMyVehicle);
  const listRouteProfilesFn = useServerFn(listMyRouteProfiles);
  const saveRouteProfileFn = useServerFn(saveMyRouteProfile);
  const deleteRouteProfileFn = useServerFn(deleteMyRouteProfile);
  const listSessionsFn = useServerFn(listMyChargingSessions);
  const saveSessionFn = useServerFn(saveMyChargingSession);
  const deleteSessionFn = useServerFn(deleteMyChargingSession);
  const changePasswordFn = useServerFn(changePassword);
  const getRouteFeaturesFn = useServerFn(getRouteFeatureSettings);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void getRouteFeaturesFn()
      .then((features) => {
        if (active) setRouteFeatures(features);
      })
      .catch(() => {
        if (active)
          setRouteFeatures({
            selfRouteEnabled: true,
            trafficFilesEnabled: true,
            cheapestRouteEnabled: false,
          });
      });
    setLoading(true);
    if (isAdmin)
      void getSystemCurrencyFn()
        .then((result) => setSystemCurrency(result.currency || "EUR"))
        .catch(() => toast.error("Valuta-instelling kon niet worden geladen."));
    void getEnabledLanguages()
      .then((items) => {
        if (items.length)
          setAvailableLanguages(
            items.map((l) => ({
              code: l.code,
              name: l.name,
              nativeName: l.native_name,
              enabled: l.enabled,
              isDefault: l.is_default,
              rtl: l.rtl,
              sortOrder: l.sort_order,
            })),
          );
      })
      .catch(() => {
        /* de ingebouwde talenlijst blijft beschikbaar */
      });
    void Promise.all([
      getMyAccountSettings(),
      listVehiclesFn(),
      listRouteProfilesFn(),
      listSessionsFn(),
      listPublishedVehicleModels().catch(() => []),
    ])
      .then(([data, list, profiles, sessions, catalogue]) => {
        if (!active) return;
        const p = data.preferences ?? {};
        setSettings({
          ...defaults,
          ...data,
          preferences: {
            ...defaults.preferences,
            ...p,
            notifications: { ...defaults.preferences.notifications, ...p.notifications },
            map: { ...defaults.preferences.map, ...p.map },
            route_preferences: {
              ...defaults.preferences.route_preferences,
              ...p.route_preferences,
            },
            status_colors: { ...defaults.preferences.status_colors, ...p.status_colors },
          } as Preferences,
        });
        setVehicles(list as Vehicle[]);
        setVehicleCatalogue(catalogue as typeof vehicleCatalogue);
        setRouteProfiles(profiles as RouteProfile[]);
        setChargingSessions(sessions as ChargingSession[]);
      })
      .catch((error) =>
        toast.error(error instanceof Error ? error.message : "Accountinstellingen laden mislukt"),
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, listVehiclesFn, isAdmin, getSystemCurrencyFn, getRouteFeaturesFn]);

  const setPref = <K extends keyof Preferences>(key: K, value: Preferences[K]) =>
    setSettings((old) => ({ ...old, preferences: { ...old.preferences, [key]: value } }));
  const handleLanguageChange = async (code: string) => {
    const nextPreferences = { ...settings.preferences, language: code };
    try {
      await saveSettingsFn({
        data: {
          display_name: settings.display_name.trim() || null,
          gender: settings.gender,
          preferences: nextPreferences,
        },
      });
      setSettings((old) => ({ ...old, preferences: nextPreferences }));
      window.dispatchEvent(new CustomEvent("tn-preferences-updated", { detail: nextPreferences }));
      // changeLanguage bewaart de keuze lokaal en herlaadt de app zodat alle
      // bestaande React-teksten opnieuw vanuit de gekozen taal vertaald worden.
      changeLanguage(code);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Taalinstelling opslaan mislukt");
    }
  };
  const setNested = (
    section: "notifications" | "map" | "route_preferences" | "status_colors",
    key: string,
    value: unknown,
  ) =>
    setSettings((old) => ({
      ...old,
      preferences: {
        ...old.preferences,
        [section]: { ...((old.preferences[section] ?? {}) as object), [key]: value },
      },
    }));
  const saveSystemCurrency = async () => {
    setCurrencySaving(true);
    try {
      const result = await saveSystemCurrencyFn({ data: { currency: systemCurrency } });
      window.dispatchEvent(
        new CustomEvent("tn-system-currency-updated", { detail: { currency: result.currency } }),
      );
      toast.success("Valuta voor de hele website opgeslagen.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Valuta opslaan mislukt.");
    } finally {
      setCurrencySaving(false);
    }
  };
  const save = async () => {
    setSaving(true);
    try {
      await saveSettingsFn({
        data: {
          display_name: settings.display_name.trim() || null,
          gender: settings.gender,
          preferences: {
            ...settings.preferences,
            vehicle_model: settings.preferences.vehicle_model?.trim() || null,
            vehicle_year: settings.preferences.vehicle_year ?? null,
            consumption_kwh100: settings.preferences.consumption_kwh100 ?? null,
          },
        },
      });
      onSaved(settings.display_name.trim() || null, settings.gender);
      window.dispatchEvent(
        new CustomEvent("tn-preferences-updated", { detail: settings.preferences }),
      );
      toast.success("Accountinstellingen opgeslagen");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Opslaan mislukt");
    } finally {
      setSaving(false);
    }
  };
  const addVehicle = async () => {
    if (!vehicleDraft.name.trim() || !vehicleDraft.model_name.trim()) {
      toast.error("Vul een voertuignaam en model in.");
      return;
    }
    setVehicleSaving(true);
    try {
      await saveVehicleFn({
        data: {
          name: vehicleDraft.name.trim(),
          model_name: vehicleDraft.model_name.trim(),
          model_year: Number(vehicleDraft.model_year),
          image_url: vehicleDraft.image_url.trim() || null,
          battery_kwh: Number(vehicleDraft.usable_battery_kwh || vehicleDraft.battery_kwh),
          gross_battery_kwh: Number(vehicleDraft.gross_battery_kwh) || null,
          usable_battery_kwh:
            Number(vehicleDraft.usable_battery_kwh || vehicleDraft.battery_kwh) || null,
          wltp_range_km: Number(vehicleDraft.wltp_range_km) || null,
          summer_range_km: Number(vehicleDraft.summer_range_km) || null,
          winter_range_km: Number(vehicleDraft.winter_range_km) || null,
          connectors: manualVehicle
            ? vehicleDraft.connectors
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean)
            : (selectedVehicleModel === "Model S" || selectedVehicleModel === "Model X") &&
                Number(vehicleDraft.model_year) <= 2022
              ? ["Type 2"]
              : ["CCS"],
          speed_consumption_json: Object.fromEntries(
            ([50, 80, 100, 120, 130, 150] as const)
              .map((k) => [
                String(k),
                Number(vehicleDraft[`speed_${k}` as keyof typeof vehicleDraft]),
              ])
              .filter(([, v]) => Number.isFinite(v) && v > 0),
          ),
          charging_curve_json: Object.fromEntries(
            ([10, 20, 30, 40, 50, 60, 70, 80, 90] as const)
              .map((k) => [
                String(k),
                Number(vehicleDraft[`charge_${k}` as keyof typeof vehicleDraft]),
              ])
              .filter(([, v]) => Number.isFinite(v) && v > 0),
          ),
          summer_consumption_kwh100: Number(vehicleDraft.summer_consumption_kwh100),
          winter_consumption_kwh100: Number(vehicleDraft.winter_consumption_kwh100),
          max_charge_kw: Number(vehicleDraft.max_charge_kw),
          arrival_percent: Number(vehicleDraft.arrival_percent),
          trailer_enabled: vehicleDraft.trailer_enabled,
          trailer_consumption_increase_percent: Number(
            vehicleDraft.trailer_consumption_increase_percent,
          ),
          battery_health_percent: Number(vehicleDraft.battery_health_percent),
          roof_or_rack_extra_percent: Number(vehicleDraft.roof_or_rack_extra_percent),
          winter_tires_extra_percent: Number(vehicleDraft.winter_tires_extra_percent),
          is_default: vehicleDraft.is_default,
        },
      });
      setVehicles(await listVehiclesFn());
      setVehicleDraft((v) => ({ ...v, name: "", model_name: "", is_default: false }));
      toast.success("Voertuig opgeslagen");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Voertuig opslaan mislukt");
    } finally {
      setVehicleSaving(false);
    }
  };
  const removeVehicle = async (id: string) => {
    if (!window.confirm("Weet je zeker dat je dit voertuig wilt verwijderen?")) return;
    try {
      await deleteVehicleFn({ data: { id } });
      setVehicles(await listVehiclesFn());
      toast.success("Voertuig verwijderd");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Verwijderen mislukt");
    }
  };
  const saveRouteProfile = async () => {
    if (!profileName.trim()) {
      toast.error("Geef het routeprofiel een naam.");
      return;
    }
    try {
      await saveRouteProfileFn({
        data: {
          name: profileName.trim(),
          settings: {
            route_preferences: settings.preferences.route_preferences,
            vehicle_model: settings.preferences.vehicle_model,
            vehicle_year: settings.preferences.vehicle_year,
            consumption_kwh100: settings.preferences.consumption_kwh100,
            map_type: settings.preferences.map_type,
          },
        },
      });
      setRouteProfiles(await listRouteProfilesFn());
      setProfileName("");
      toast.success("Routeprofiel opgeslagen");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Routeprofiel opslaan mislukt");
    }
  };
  const applyRouteProfile = (profile: RouteProfile) => {
    const saved = profile.settings ?? {};
    setSettings((old) => ({
      ...old,
      preferences: {
        ...old.preferences,
        vehicle_model:
          typeof saved.vehicle_model === "string"
            ? saved.vehicle_model
            : old.preferences.vehicle_model,
        vehicle_year:
          typeof saved.vehicle_year === "number"
            ? saved.vehicle_year
            : old.preferences.vehicle_year,
        consumption_kwh100:
          typeof saved.consumption_kwh100 === "number"
            ? saved.consumption_kwh100
            : old.preferences.consumption_kwh100,
        map_type:
          saved.map_type === "road" || saved.map_type === "satellite"
            ? saved.map_type
            : old.preferences.map_type,
        route_preferences: {
          ...old.preferences.route_preferences,
          ...((saved.route_preferences ?? {}) as Preferences["route_preferences"]),
        },
      },
    }));
    toast.success("Routeprofiel geladen. Sla de accountinstellingen op om het toe te passen.");
  };
  const removeRouteProfile = async (id: string) => {
    try {
      await deleteRouteProfileFn({ data: { id } });
      setRouteProfiles(await listRouteProfilesFn());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Routeprofiel verwijderen mislukt");
    }
  };
  const addChargingSession = async () => {
    const energy = Number(sessionDraft.energy_kwh);
    const cost = sessionDraft.cost_amount.trim() ? Number(sessionDraft.cost_amount) : null;
    if (
      !Number.isFinite(energy) ||
      energy <= 0 ||
      (cost !== null && (!Number.isFinite(cost) || cost < 0))
    ) {
      toast.error("Controleer de kWh- en prijswaarden.");
      return;
    }
    try {
      await saveSessionFn({
        data: {
          charger_name: sessionDraft.charger_name.trim() || null,
          started_at: new Date().toISOString(),
          energy_kwh: energy,
          cost_amount: cost,
          currency: defaultCurrency,
          notes: sessionDraft.notes.trim() || null,
        },
      });
      setChargingSessions(await listSessionsFn());
      setSessionDraft({ charger_name: "", energy_kwh: "30", cost_amount: "", notes: "" });
      toast.success("Laadsessie opgeslagen");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Laadsessie opslaan mislukt");
    }
  };
  const removeChargingSession = async (id: string) => {
    try {
      await deleteSessionFn({ data: { id } });
      setChargingSessions(await listSessionsFn());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Laadsessie verwijderen mislukt");
    }
  };

  const exportAccountData = () => {
    const payload = {
      version: 1,
      exported_at: new Date().toISOString(),
      settings: {
        display_name: settings.display_name,
        gender: settings.gender,
        preferences: settings.preferences,
      },
      vehicles,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "teslanavigation-instellingen.json";
    link.click();
    URL.revokeObjectURL(url);
    toast.success("Instellingenbestand aangemaakt");
  };
  const importAccountData = async (file?: File) => {
    if (!file) return;
    if (file.size > 1_000_000) {
      toast.error("Het bestand is te groot (maximaal 1 MB).");
      return;
    }
    try {
      const payload = JSON.parse(await file.text()) as {
        version?: number;
        settings?: {
          display_name?: string;
          gender?: Gender;
          preferences?: Record<string, unknown>;
        };
        vehicles?: Array<Record<string, unknown>>;
      };
      if (payload.version !== 1 || !payload.settings || typeof payload.settings !== "object")
        throw new Error("Dit is geen geldig TeslaNavigation-instellingenbestand.");
      const importedPreferences =
        payload.settings.preferences && typeof payload.settings.preferences === "object"
          ? payload.settings.preferences
          : {};
      const nextSettings = { ...defaults.preferences, ...importedPreferences } as Preferences;
      const nextName =
        typeof payload.settings.display_name === "string"
          ? payload.settings.display_name.slice(0, 80)
          : settings.display_name;
      const nextGender = ["male", "female", "other", "unspecified"].includes(
        payload.settings.gender ?? "",
      )
        ? (payload.settings.gender as Gender)
        : settings.gender;
      await saveSettingsFn({
        data: {
          display_name: nextName.trim() || null,
          gender: nextGender,
          preferences: nextSettings,
        },
      });
      setSettings((old) => ({
        ...old,
        display_name: nextName,
        gender: nextGender,
        preferences: nextSettings,
      }));
      for (const item of Array.isArray(payload.vehicles) ? payload.vehicles.slice(0, 20) : []) {
        if (typeof item.name !== "string" || typeof item.model_name !== "string") continue;
        const num = (key: string, fallback: number) =>
          typeof item[key] === "number" && Number.isFinite(item[key])
            ? (item[key] as number)
            : fallback;
        const image =
          typeof item.image_url === "string" && /^https?:\/\//i.test(item.image_url)
            ? item.image_url
            : null;
        await saveVehicleFn({
          data: {
            name: item.name.slice(0, 80),
            model_name: item.model_name.slice(0, 120),
            model_year: num("model_year", 2025),
            image_url: image,
            battery_kwh: num("battery_kwh", 75),
            summer_consumption_kwh100: num("summer_consumption_kwh100", 17),
            winter_consumption_kwh100: num("winter_consumption_kwh100", 22),
            max_charge_kw: num("max_charge_kw", 250),
            battery_health_percent: num("battery_health_percent", 100),
            roof_or_rack_extra_percent: num("roof_or_rack_extra_percent", 0),
            winter_tires_extra_percent: num("winter_tires_extra_percent", 0),
            arrival_percent: num("arrival_percent", 10),
            trailer_enabled: item.trailer_enabled === true,
            trailer_consumption_increase_percent: num("trailer_consumption_increase_percent", 0),
            is_default: item.is_default === true,
          },
        });
      }
      setVehicles(await listVehiclesFn());
      window.dispatchEvent(new CustomEvent("tn-preferences-updated", { detail: nextSettings }));
      toast.success(
        "Instellingen geïmporteerd. Bestaande voertuigen zijn behouden; voertuigen uit het bestand zijn toegevoegd.",
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Importeren mislukt");
    }
  };

  const savePassword = async () => {
    if (newPassword !== confirmPassword) {
      toast.error("De nieuwe wachtwoorden komen niet overeen.");
      return;
    }
    try {
      await changePasswordFn({ data: { currentPassword, newPassword } });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.success("Wachtwoord gewijzigd. Je huidige sessie blijft actief.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Wachtwoord wijzigen mislukt");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[94vh] max-w-6xl overflow-hidden border border-white/10 bg-[#080d18] p-0 text-white shadow-[0_35px_120px_-30px_rgba(0,0,0,0.95)]">
        <div className="relative overflow-hidden border-b border-white/[0.08] bg-[radial-gradient(ellipse_at_top_left,rgba(34,211,238,0.14),transparent_42%),linear-gradient(115deg,#101a2b,#0b1220_58%,#111827)] px-6 pb-6 pt-6 sm:px-8">
          <div className="pointer-events-none absolute -right-20 -top-32 h-72 w-72 rounded-full border border-cyan-300/10" />
          <div className="pointer-events-none absolute -right-8 -top-20 h-52 w-52 rounded-full border border-cyan-300/[0.07]" />
          <DialogHeader className="relative">
            <div className="mb-3 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.28em] text-cyan-300/80">
              <span className="h-1.5 w-1.5 rounded-full bg-cyan-300 shadow-[0_0_12px_rgba(103,232,249,0.9)]" />{" "}
              TeslaNavigation · Personal space
            </div>
            <DialogTitle className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
              Instellingen
            </DialogTitle>
            <p className="mt-1 max-w-xl text-sm text-slate-400">
              Jouw profiel, voertuigen en navigatie. Alles op één plek, precies zoals jij het wilt.
            </p>
          </DialogHeader>
          <div className="relative mt-5 flex items-center gap-3 rounded-2xl border border-white/10 bg-black/20 p-3 backdrop-blur-xl">
            {settings.preferences.profile_image_url ? (
              <img
                src={settings.preferences.profile_image_url}
                alt=""
                className="h-11 w-11 rounded-xl object-cover ring-1 ring-white/15"
              />
            ) : (
              <div
                className="flex h-11 w-11 items-center justify-center rounded-xl text-lg font-semibold text-white ring-1 ring-white/15"
                style={{ backgroundColor: settings.preferences.profile_color ?? "#e82127" }}
              >
                {(settings.display_name.trim()[0] ?? "T").toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-white">
                {settings.display_name.trim() || "Jouw profiel"}
              </p>
              <p className="text-xs text-slate-400">Persoonlijke instellingen en voorkeuren</p>
            </div>
            <span className="ml-auto rounded-full border border-cyan-300/20 bg-cyan-300/10 px-2.5 py-1 text-[10px] font-semibold tracking-wide text-cyan-200">
              ACCOUNT
            </span>
          </div>
        </div>
        {loading ? (
          <p className="py-12 text-center text-sm text-slate-400">Instellingen laden…</p>
        ) : (
          <div className="grid min-h-0 grid-cols-1 gap-0 md:grid-cols-[190px_minmax(0,1fr)]">
            <nav className="hidden border-r border-white/[0.07] bg-slate-950/50 p-4 md:block">
              <p className="mb-3 px-3 text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                Werkruimte
              </p>
              <div className="sticky top-0 space-y-1">
                {(
                  [
                    ["profile", "Profiel"],
                    ["vehicles", "Voertuigen"],
                    ["appearance", "Weergave"],
                    ["map", "Kaart"],
                    ["routes", "Routevoorkeuren"],
                    ["profiles", "Routeprofielen"],
                    ["sessions", "Laadgeschiedenis"],
                    ["notifications", "Chat met admin"],
                    ["backup", "Reservekopie"],
                    ["security", "Beveiliging"],
                  ] as const
                ).map(([id, label]) => (
                  <a
                    key={id}
                    href={`#tn-settings-${id}`}
                    className="flex items-center rounded-xl px-3 py-2.5 text-xs font-medium text-slate-400 transition hover:bg-white/[0.06] hover:text-white"
                  >
                    {label}
                  </a>
                ))}
              </div>
            </nav>
            <div className="max-h-[58vh] min-h-0 space-y-4 overflow-y-auto p-4 sm:p-6 md:max-h-[62vh] md:p-7">
              <nav
                aria-label="Instellingencategorieën"
                className="sticky top-0 z-20 -mx-4 -mt-4 mb-2 flex gap-1.5 overflow-x-auto border-b border-white/[0.08] bg-[#080d18]/95 px-4 py-3 backdrop-blur-xl md:hidden"
              >
                {(
                  [
                    ["profile", "Profiel"],
                    ["vehicles", "Voertuigen"],
                    ["appearance", "Weergave"],
                    ["map", "Kaart"],
                    ["routes", "Routes"],
                    ["profiles", "Profielen"],
                    ["sessions", "Laden"],
                    ["notifications", "Chat met admin"],
                    ["backup", "Back-up"],
                    ["security", "Beveiliging"],
                  ] as const
                ).map(([id, label], index) => (
                  <a
                    key={id}
                    href={`#tn-settings-${id}`}
                    className="shrink-0 rounded-full border border-white/10 bg-white/[0.04] px-3 py-2 text-[11px] font-medium text-slate-300 transition hover:border-cyan-300/40 hover:bg-cyan-300/10 hover:text-white"
                  >
                    <span className="mr-1.5 text-cyan-300/70">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    {label}
                  </a>
                ))}
              </nav>
              <section id="tn-settings-profile" className={sectionClass}>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300">
                    01 · Account
                  </p>
                  <h3 className="mt-1 text-base font-semibold tracking-tight">
                    Persoonlijk profiel
                  </h3>
                  <p className="mt-1 text-xs text-slate-400">
                    Hoe je zichtbaar bent in TeslaNavigation.
                  </p>
                </div>
                <div>
                  <label className={labelClass}>Weergavenaam</label>
                  <Input
                    value={settings.display_name}
                    maxLength={80}
                    onChange={(e) => setSettings((s) => ({ ...s, display_name: e.target.value }))}
                    className="bg-slate-800 border-slate-700"
                  />
                </div>
                <div>
                  <label className={labelClass}>Eigen begroeting</label>
                  <Input
                    value={settings.preferences.greeting ?? ""}
                    maxLength={120}
                    onChange={(e) => setPref("greeting", e.target.value)}
                    placeholder="Bijv. Welkom terug!"
                    className="bg-slate-800 border-slate-700"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={labelClass}>Profielkleur</label>
                    <Input
                      type="color"
                      value={settings.preferences.profile_color ?? "#e82127"}
                      onChange={(e) => setPref("profile_color", e.target.value)}
                      className="h-10 bg-slate-800 border-slate-700"
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Aanspreekvorm</label>
                    <select
                      className={fieldClass}
                      value={settings.gender}
                      onChange={(e) =>
                        setSettings((s) => ({ ...s, gender: e.target.value as Gender }))
                      }
                    >
                      <option value="unspecified">Niet instellen</option>
                      <option value="male">Man</option>
                      <option value="female">Vrouw</option>
                      <option value="other">Anders</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className={labelClass}>Profielfoto uploaden</label>
                  <div className="flex items-center gap-3">
                    {settings.preferences.profile_image_url && (
                      <img
                        src={settings.preferences.profile_image_url}
                        alt="Profielfoto"
                        className="h-14 w-14 rounded-full object-cover"
                      />
                    )}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        if (file.size > 350000) {
                          toast.error("Kies een afbeelding kleiner dan 350 KB.");
                          e.currentTarget.value = "";
                          return;
                        }
                        const reader = new FileReader();
                        reader.onload = () => {
                          if (typeof reader.result === "string")
                            setPref("profile_image_url", reader.result);
                        };
                        reader.onerror = () => toast.error("Afbeelding kon niet worden gelezen.");
                        reader.readAsDataURL(file);
                      }}
                      className="min-w-0 text-xs text-slate-300"
                    />
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    PNG, JPG of WebP · maximaal 350 KB. De foto wordt bij je account opgeslagen.
                  </p>
                </div>
              </section>

              <section id="tn-settings-vehicles" className={sectionClass}>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300">
                    02 · Garage
                  </p>
                  <h3 className="mt-1 text-base font-semibold">Voertuigen</h3>
                </div>
                {vehicles.map((v) => (
                  <div
                    key={v.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-slate-700 p-3"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {(v.image_url ?? getDefaultVehiclePhoto(v.model_name)?.url) && (
                        <img
                          src={v.image_url ?? getDefaultVehiclePhoto(v.model_name)?.url ?? ""}
                          alt=""
                          className="h-10 w-14 rounded object-cover"
                        />
                      )}
                      <div>
                        <p className="font-medium">
                          {v.name}
                          {v.is_default ? " · Standaard" : ""}
                        </p>
                        <p className="text-xs text-slate-400">
                          {v.model_name} · {v.model_year ?? "jaar onbekend"} · zomer{" "}
                          {v.summer_consumption_kwh100 ?? "—"} / winter{" "}
                          {v.winter_consumption_kwh100 ?? "—"} kWh/100 km
                        </p>
                        {!v.image_url && getDefaultVehiclePhoto(v.model_name) && (
                          <a
                            href={getDefaultVehiclePhoto(v.model_name)!.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[10px] text-slate-500 underline"
                          >
                            {getDefaultVehiclePhoto(v.model_name)!.credit} ·{" "}
                            {getDefaultVehiclePhoto(v.model_name)!.license}
                          </a>
                        )}
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="border-slate-600"
                      onClick={() => void removeVehicle(v.id)}
                    >
                      Verwijderen
                    </Button>
                  </div>
                ))}
                <div className="space-y-4 rounded-xl border border-slate-700 p-3">
                  <div>
                    <p className="mb-2 text-sm font-medium">1. Kies je Tesla-model</p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {["Model Y", "Model 3", "Model S", "Model X"].map((model) => (
                        <button
                          type="button"
                          key={model}
                          onClick={() => {
                            setSelectedVehicleModel(model);
                            setSelectedVehicleTrim("");
                            setSelectedSxGeneration("");
                            setManualVehicle(false);
                            setSelectedCatalogueId("");
                            setVehicleDraft((v) => ({
                              ...v,
                              model_name: "Tesla " + model,
                              image_url: getDefaultVehiclePhoto(model)?.url ?? "",
                            }));
                          }}
                          className={`rounded-lg border p-3 text-sm font-semibold ${selectedVehicleModel === model && !manualVehicle ? "border-red-500 bg-red-500/10 text-white" : "border-slate-700 bg-slate-800 text-slate-300"}`}
                        >
                          <img
                            src={getDefaultVehiclePhoto(model)?.url ?? ""}
                            alt=""
                            className="mb-2 h-16 w-full object-contain"
                          />
                          {model}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          setManualVehicle(true);
                          setSelectedVehicleModel("Handmatig");
                          setSelectedVehicleTrim("");
                          setSelectedSxGeneration("");
                          setSelectedCatalogueId("");
                          setVehicleDraft((v) => ({ ...v, model_name: "" }));
                        }}
                        className={`rounded-lg border p-3 text-sm font-semibold ${manualVehicle ? "border-red-500 bg-red-500/10 text-white" : "border-slate-700 bg-slate-800 text-slate-300"}`}
                      >
                        Handmatig
                      </button>
                    </div>
                  </div>
                  {!manualVehicle && selectedVehicleModel && (
                    <div className="space-y-2">
                      <p className="text-sm font-medium">2. Kies uitvoering</p>
                      {(selectedVehicleModel === "Model S" ||
                        selectedVehicleModel === "Model X") && (
                        <div>
                          <label className={labelClass}>Modelgeneratie</label>
                          <select
                            className={fieldClass}
                            value={selectedSxGeneration}
                            onChange={(e) => {
                              setSelectedSxGeneration(e.target.value as "pre2022" | "2023plus");
                              setSelectedVehicleTrim("");
                              setSelectedCatalogueId("");
                            }}
                          >
                            <option value="">Kies generatie…</option>
                            <option value="pre2022">2022 en eerder</option>
                            <option value="2023plus">Vanaf 2023</option>
                          </select>
                        </div>
                      )}
                      <div>
                        <label className={labelClass}>Uitvoering</label>
                        <select
                          className={fieldClass}
                          value={selectedVehicleTrim}
                          disabled={
                            (selectedVehicleModel === "Model S" ||
                              selectedVehicleModel === "Model X") &&
                            !selectedSxGeneration
                          }
                          onChange={(e) => {
                            const trim = e.target.value;
                            setSelectedVehicleTrim(trim);
                            setSelectedCatalogueId("");
                            setVehicleDraft((v) => ({
                              ...v,
                              model_name: "Tesla " + selectedVehicleModel + " " + trim,
                            }));
                            const m = vehicleCatalogue.find(
                              (x) =>
                                x.model.toLowerCase() === selectedVehicleModel.toLowerCase() &&
                                canonicalTeslaTrim(selectedVehicleModel, x.trim) === trim &&
                                Number(x.year) === Number(vehicleDraft.model_year),
                            );
                            if (m) {
                              setSelectedCatalogueId(m.id);
                              setVehicleDraft((v) => ({
                                ...v,
                                model_name: [m.brand, m.model, trim].filter(Boolean).join(" "),
                                gross_battery_kwh: m.battery_kwh?.toString() ?? v.gross_battery_kwh,
                                usable_battery_kwh:
                                  m.usable_kwh?.toString() ?? v.usable_battery_kwh,
                                battery_kwh: m.usable_kwh?.toString() ?? v.battery_kwh,
                                wltp_range_km: m.range_km?.toString() ?? v.wltp_range_km,
                                summer_consumption_kwh100:
                                  m.consumption_kwh100?.toString() ?? v.summer_consumption_kwh100,
                                winter_consumption_kwh100:
                                  m.winter_consumption_kwh100?.toString() ??
                                  v.winter_consumption_kwh100,
                                max_charge_kw: m.max_charge_kw?.toString() ?? v.max_charge_kw,
                                image_url: m.image_url ?? v.image_url,
                              }));
                            }
                          }}
                        >
                          <option value="">Kies uitvoering…</option>
                          {(selectedVehicleModel === "Model 3" || selectedVehicleModel === "Model Y"
                            ? ["RWD", "Long Range RWD", "Long Range AWD", "Performance"]
                            : ["AWD", "Plaid"]
                          ).map((trim) => (
                            <option key={trim} value={trim}>
                              {trim}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className={labelClass}>Bouwjaar</label>
                      <Input
                        type="number"
                        value={vehicleDraft.model_year}
                        onChange={(e) => {
                          const year = e.target.value;
                          setVehicleDraft((v) => ({ ...v, model_year: year }));
                          setSelectedCatalogueId("");
                          if (!manualVehicle && selectedVehicleModel && selectedVehicleTrim) {
                            const isSx =
                              selectedVehicleModel === "Model S" ||
                              selectedVehicleModel === "Model X";
                            const generationMatches =
                              !isSx ||
                              (selectedSxGeneration === "pre2022"
                                ? Number(year) <= 2022
                                : selectedSxGeneration === "2023plus"
                                  ? Number(year) >= 2023
                                  : false);
                            const m = generationMatches
                              ? vehicleCatalogue.find(
                                  (x) =>
                                    x.model.toLowerCase() === selectedVehicleModel.toLowerCase() &&
                                    canonicalTeslaTrim(selectedVehicleModel, x.trim) ===
                                      selectedVehicleTrim &&
                                    Number(x.year) === Number(year),
                                )
                              : undefined;
                            if (m) {
                              setSelectedCatalogueId(m.id);
                              setVehicleDraft((v) => ({
                                ...v,
                                model_year: year,
                                model_name: [m.brand, m.model, selectedVehicleTrim]
                                  .filter(Boolean)
                                  .join(" "),
                                gross_battery_kwh: m.battery_kwh?.toString() ?? v.gross_battery_kwh,
                                usable_battery_kwh:
                                  m.usable_kwh?.toString() ?? v.usable_battery_kwh,
                                battery_kwh: m.usable_kwh?.toString() ?? v.battery_kwh,
                                wltp_range_km: m.range_km?.toString() ?? v.wltp_range_km,
                                summer_consumption_kwh100:
                                  m.consumption_kwh100?.toString() ?? v.summer_consumption_kwh100,
                                winter_consumption_kwh100:
                                  m.winter_consumption_kwh100?.toString() ??
                                  v.winter_consumption_kwh100,
                                max_charge_kw: m.max_charge_kw?.toString() ?? v.max_charge_kw,
                                image_url: m.image_url ?? v.image_url,
                              }));
                            }
                          }
                        }}
                        className="bg-slate-800 border-slate-700"
                      />
                    </div>
                    {manualVehicle && (
                      <div className="col-span-2">
                        <label className={labelClass}>Connectoren</label>
                        <Input
                          value={vehicleDraft.connectors}
                          onChange={(e) =>
                            setVehicleDraft((v) => ({ ...v, connectors: e.target.value }))
                          }
                          placeholder="CCS, Type 2"
                          className="bg-slate-800 border-slate-700"
                        />
                      </div>
                    )}
                  </div>
                  {!manualVehicle &&
                    selectedVehicleModel &&
                    selectedVehicleTrim &&
                    !selectedCatalogueId && (
                      <p className="text-xs text-amber-300">
                        {(selectedVehicleModel === "Model S" ||
                          selectedVehicleModel === "Model X") &&
                        ((selectedSxGeneration === "pre2022" &&
                          Number(vehicleDraft.model_year) > 2022) ||
                          (selectedSxGeneration === "2023plus" &&
                            Number(vehicleDraft.model_year) < 2023))
                          ? "De gekozen generatie past niet bij het ingevulde bouwjaar."
                          : `Voor ${selectedVehicleTrim} uit ${vehicleDraft.model_year} staan nog geen jaarspecificaties in de catalogus. Kies een ander bouwjaar of vul de gegevens handmatig in.`}
                      </p>
                    )}
                  {manualVehicle && (
                    <div className="space-y-3">
                      <p className="text-sm font-medium">2. Vul je voertuiggegevens zelf in</p>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="col-span-2">
                          <label className={labelClass}>Model en uitvoering</label>
                          <Input
                            value={vehicleDraft.model_name}
                            onChange={(e) =>
                              setVehicleDraft((v) => ({ ...v, model_name: e.target.value }))
                            }
                            placeholder="Bijv. Tesla Model Y Long Range AWD"
                            className="bg-slate-800 border-slate-700"
                          />
                        </div>
                        <div>
                          <label className={labelClass}>Connectoren</label>
                          <Input
                            value={vehicleDraft.connectors}
                            onChange={(e) =>
                              setVehicleDraft((v) => ({ ...v, connectors: e.target.value }))
                            }
                            placeholder="CCS, Type 2"
                            className="bg-slate-800 border-slate-700"
                          />
                        </div>
                        {(
                          [
                            ["gross_battery_kwh", "Accu bruto (kWh)"],
                            ["usable_battery_kwh", "Accu bruikbaar/netto (kWh)"],
                            ["wltp_range_km", "WLTP-bereik (km)"],
                            ["summer_range_km", "Zomerbereik (km)"],
                            ["winter_range_km", "Winterbereik (km)"],
                            ["summer_consumption_kwh100", "Gemiddeld zomerverbruik (kWh/100 km)"],
                            ["winter_consumption_kwh100", "Gemiddeld winterverbruik (kWh/100 km)"],
                            ["max_charge_kw", "Maximale laadsnelheid (kW)"],
                          ] as const
                        ).map(([key, label]) => (
                          <div key={key}>
                            <label className={labelClass}>{label}</label>
                            <Input
                              type="number"
                              value={vehicleDraft[key]}
                              onChange={(e) =>
                                setVehicleDraft((v) => ({
                                  ...v,
                                  [key]: e.target.value,
                                  ...(key === "usable_battery_kwh"
                                    ? { battery_kwh: e.target.value }
                                    : {}),
                                }))
                              }
                              className="bg-slate-800 border-slate-700"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className={labelClass}>Naam voertuig</label>
                      <Input
                        value={vehicleDraft.name}
                        onChange={(e) => setVehicleDraft((v) => ({ ...v, name: e.target.value }))}
                        placeholder="Mijn Tesla"
                        className="bg-slate-800 border-slate-700"
                      />
                    </div>
                    <div>
                      <label className={labelClass}>Aankomstpercentage (%)</label>
                      <Input
                        type="number"
                        value={vehicleDraft.arrival_percent}
                        onChange={(e) =>
                          setVehicleDraft((v) => ({ ...v, arrival_percent: e.target.value }))
                        }
                        className="bg-slate-800 border-slate-700"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className={labelClass}>Afbeeldings-URL (optioneel)</label>
                      <Input
                        value={vehicleDraft.image_url}
                        onChange={(e) =>
                          setVehicleDraft((v) => ({ ...v, image_url: e.target.value }))
                        }
                        placeholder="https://…"
                        className="bg-slate-800 border-slate-700"
                      />
                    </div>
                  </div>
                  <details className="rounded-lg border border-slate-700 p-3" open={manualVehicle}>
                    <summary className="cursor-pointer text-sm font-medium">
                      Geavanceerde instellingen voor verbruik en laden
                    </summary>
                    <div className="mt-3 space-y-3">
                      <div>
                        <p className="mb-2 text-xs font-medium text-slate-300">
                          Verbruik per snelheid (kWh/100 km)
                        </p>
                        <div className="grid grid-cols-3 gap-2">
                          {([50, 80, 100, 120, 130, 150] as const).map((k) => (
                            <div key={k}>
                              <label className={labelClass}>{k} km/u</label>
                              <Input
                                type="number"
                                value={vehicleDraft[`speed_${k}`]}
                                onChange={(e) =>
                                  setVehicleDraft((v) => ({ ...v, [`speed_${k}`]: e.target.value }))
                                }
                                className="bg-slate-800 border-slate-700"
                              />
                            </div>
                          ))}
                        </div>
                      </div>
                      <div>
                        <p className="mb-2 text-xs font-medium text-slate-300">
                          Laadcurve per accupercentage (kW)
                        </p>
                        <div className="grid grid-cols-3 gap-2">
                          {([10, 20, 30, 40, 50, 60, 70, 80, 90] as const).map((k) => (
                            <div key={k}>
                              <label className={labelClass}>{k}% accu</label>
                              <Input
                                type="number"
                                value={vehicleDraft[`charge_${k}`]}
                                onChange={(e) =>
                                  setVehicleDraft((v) => ({
                                    ...v,
                                    [`charge_${k}`]: e.target.value,
                                  }))
                                }
                                className="bg-slate-800 border-slate-700"
                              />
                            </div>
                          ))}
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className={labelClass}>Accugezondheid (%)</label>
                          <Input
                            type="number"
                            value={vehicleDraft.battery_health_percent}
                            onChange={(e) =>
                              setVehicleDraft((v) => ({
                                ...v,
                                battery_health_percent: e.target.value,
                              }))
                            }
                            className="bg-slate-800 border-slate-700"
                          />
                        </div>
                        <div>
                          <label className={labelClass}>Extra verbruik aanhanger (%)</label>
                          <Input
                            type="number"
                            value={vehicleDraft.trailer_consumption_increase_percent}
                            onChange={(e) =>
                              setVehicleDraft((v) => ({
                                ...v,
                                trailer_consumption_increase_percent: e.target.value,
                              }))
                            }
                            className="bg-slate-800 border-slate-700"
                          />
                        </div>
                        <div>
                          <label className={labelClass}>Dakdrager extra verbruik (%)</label>
                          <Input
                            type="number"
                            value={vehicleDraft.roof_or_rack_extra_percent}
                            onChange={(e) =>
                              setVehicleDraft((v) => ({
                                ...v,
                                roof_or_rack_extra_percent: e.target.value,
                              }))
                            }
                            className="bg-slate-800 border-slate-700"
                          />
                        </div>
                        <div>
                          <label className={labelClass}>Winterbanden extra verbruik (%)</label>
                          <Input
                            type="number"
                            value={vehicleDraft.winter_tires_extra_percent}
                            onChange={(e) =>
                              setVehicleDraft((v) => ({
                                ...v,
                                winter_tires_extra_percent: e.target.value,
                              }))
                            }
                            className="bg-slate-800 border-slate-700"
                          />
                        </div>
                      </div>
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={vehicleDraft.trailer_enabled}
                          onChange={(e) =>
                            setVehicleDraft((v) => ({ ...v, trailer_enabled: e.target.checked }))
                          }
                        />{" "}
                        Aanhangermodus standaard aan
                      </label>
                    </div>
                  </details>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={vehicleDraft.is_default}
                      onChange={(e) =>
                        setVehicleDraft((v) => ({ ...v, is_default: e.target.checked }))
                      }
                    />{" "}
                    Instellen als standaardvoertuig
                  </label>
                  <Button
                    disabled={
                      vehicleSaving ||
                      (!manualVehicle && (!selectedCatalogueId || !selectedVehicleTrim))
                    }
                    onClick={() => void addVehicle()}
                    className="bg-red-600 hover:bg-red-700"
                  >
                    {vehicleSaving ? "Opslaan…" : "Voertuig toevoegen"}
                  </Button>
                </div>
              </section>

              {isAdmin && (
                <section id="tn-settings-currency" className={sectionClass}>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300">
                      03 · Valuta
                    </p>
                    <h3 className="mt-1 text-base font-semibold">Valuta voor de hele website</h3>
                    <p className="mt-1 text-xs text-slate-400">
                      Bepaalt in welke valuta alle laadprijzen, parkeerkosten, routekosten, tol,
                      vignetten en veerbootkosten worden getoond.
                    </p>
                  </div>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                    <div className="flex-1">
                      <label className={labelClass}>Standaardvaluta</label>
                      <select
                        value={systemCurrency}
                        disabled={currencySaving}
                        onChange={(e) => setSystemCurrency(e.target.value)}
                        className={fieldClass}
                      >
                        {[
                          ["EUR", "Euro"],
                          ["USD", "Amerikaanse dollar"],
                          ["GBP", "Britse pond"],
                          ["NOK", "Noorse kroon"],
                          ["SEK", "Zweedse kroon"],
                          ["DKK", "Deense kroon"],
                          ["CHF", "Zwitserse frank"],
                          ["PLN", "Poolse złoty"],
                          ["CZK", "Tsjechische kroon"],
                          ["HUF", "Hongaarse forint"],
                          ["ISK", "IJslandse kroon"],
                          ["CAD", "Canadese dollar"],
                          ["AUD", "Australische dollar"],
                          ["JPY", "Japanse yen"],
                          ["CNY", "Chinese yuan"],
                          ["TRY", "Turkse lira"],
                          ["RON", "Roemeense leu"],
                          ["BGN", "Bulgaarse lev"],
                          ["HRK", "Kroatische kuna"],
                          ["AED", "VAE-dirham"],
                          ["ZAR", "Zuid-Afrikaanse rand"],
                        ].map(([code, name]) => (
                          <option key={code} value={code}>
                            {code} — {name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <Button
                      onClick={() => void saveSystemCurrency()}
                      disabled={currencySaving}
                      className="bg-red-600 hover:bg-red-700"
                    >
                      {currencySaving ? "Opslaan…" : "Valuta opslaan"}
                    </Button>
                  </div>
                </section>
              )}

              <section id="tn-settings-appearance" className={sectionClass}>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300">
                    03 · Interface
                  </p>
                  <h3 className="mt-1 text-base font-semibold">Weergave en taal</h3>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={labelClass}>Taal</label>
                    <select
                      className={fieldClass}
                      value={settings.preferences.language ?? "nl"}
                      onChange={(e) => void handleLanguageChange(e.target.value)}
                    >
                      {availableLanguages
                        .filter((l) => l.enabled)
                        .sort((a, b) => a.sortOrder - b.sortOrder)
                        .map((l) => (
                          <option key={l.code} value={l.code}>
                            {l.nativeName}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelClass}>Eenheden</label>
                    <select
                      className={fieldClass}
                      value={settings.preferences.units ?? "metric"}
                      onChange={(e) => setPref("units", e.target.value as "metric" | "imperial")}
                    >
                      <option value="metric">Metrisch (km, kWh)</option>
                      <option value="imperial">Imperial (miles)</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelClass}>Thema</label>
                    <select
                      className={fieldClass}
                      value={settings.preferences.theme ?? "dark"}
                      onChange={(e) =>
                        setPref("theme", e.target.value as "light" | "dark" | "system")
                      }
                    >
                      <option value="dark">Donker</option>
                      <option value="light">Licht</option>
                      <option value="system">Systeem</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelClass}>Weergave</label>
                    <select
                      className={fieldClass}
                      value={settings.preferences.display_density ?? "comfortable"}
                      onChange={(e) =>
                        setPref("display_density", e.target.value as "compact" | "comfortable")
                      }
                    >
                      <option value="comfortable">Uitgebreid</option>
                      <option value="compact">Compact</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelClass}>Tekstgrootte</label>
                    <select
                      className={fieldClass}
                      value={String(settings.preferences.font_scale ?? 1)}
                      onChange={(e) => setPref("font_scale", Number(e.target.value))}
                    >
                      <option value="0.85">Klein</option>
                      <option value="1">Normaal</option>
                      <option value="1.15">Groot</option>
                      <option value="1.3">Extra groot</option>
                    </select>
                  </div>
                </div>
              </section>

              <section id="tn-settings-map" className={sectionClass}>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300">
                    04 · Kaart
                  </p>
                  <h3 className="mt-1 text-base font-semibold">Kaartinstellingen</h3>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={labelClass}>Kaarttype</label>
                    <select
                      className={fieldClass}
                      value={settings.preferences.map_type ?? "road"}
                      onChange={(e) => setPref("map_type", e.target.value as "road" | "satellite")}
                    >
                      <option value="road">Normaal</option>
                      <option value="satellite">Satelliet</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelClass}>Standaard zoom (3–18)</label>
                    <Input
                      type="number"
                      min="3"
                      max="18"
                      value={settings.preferences.map_zoom ?? 7}
                      onChange={(e) =>
                        setPref("map_zoom", Math.max(3, Math.min(18, Number(e.target.value) || 7)))
                      }
                      className="bg-slate-800 border-slate-700"
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Grootte kaartpunten (20–48)</label>
                    <Input
                      type="number"
                      min="20"
                      max="48"
                      value={settings.preferences.map_marker_size ?? 30}
                      onChange={(e) =>
                        setPref(
                          "map_marker_size",
                          Math.max(20, Math.min(48, Number(e.target.value) || 30)),
                        )
                      }
                      className="bg-slate-800 border-slate-700"
                    />
                  </div>
                </div>
                {(["show_development_chargers", "remember_filters"] as const).map((k) => (
                  <label key={k} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={settings.preferences.map[k]}
                      onChange={(e) => setNested("map", k, e.target.checked)}
                    />
                    {k === "show_development_chargers"
                      ? "Toon plannen en bouwlocaties standaard"
                      : "Kaartfilters onthouden"}
                  </label>
                ))}
                <div>
                  <label className={labelClass}>
                    Landen onthouden (komma-gescheiden landcodes, bijv. NL,BE,DE)
                  </label>
                  <Input
                    value={(settings.preferences.remembered_countries ?? []).join(",")}
                    onChange={(e) =>
                      setPref(
                        "remembered_countries",
                        e.target.value
                          .split(",")
                          .map((x) => x.trim().toUpperCase())
                          .filter(Boolean)
                          .slice(0, 100),
                      )
                    }
                    className="bg-slate-800 border-slate-700"
                  />
                </div>
                <h4 className="pt-2 text-sm font-medium">Eigen statuskleuren</h4>
                <div className="grid grid-cols-2 gap-3">
                  {Object.entries(colorDefaults).map(([status, fallback]) => (
                    <div key={status} className="flex items-center justify-between gap-2">
                      <label className="text-xs text-slate-400">{status}</label>
                      <Input
                        type="color"
                        value={settings.preferences.status_colors?.[status] ?? fallback}
                        onChange={(e) => setNested("status_colors", status, e.target.value)}
                        className="h-8 w-14 bg-slate-800 border-slate-700 p-1"
                      />
                    </div>
                  ))}
                </div>
              </section>

              <section id="tn-settings-routes" className={sectionClass}>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300">
                    05 · Navigatie
                  </p>
                  <h3 className="mt-1 text-base font-semibold">Routevoorkeuren</h3>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={labelClass}>Standaardroute</label>
                    <select
                      className={fieldClass}
                      value={settings.preferences.route_preferences?.priority ?? "fastest"}
                      onChange={(e) => setNested("route_preferences", "priority", e.target.value)}
                    >
                      <option value="fastest">Snelste</option>
                      <option value="cheapest" disabled={!routeFeatures.cheapestRouteEnabled}>
                        Goedkoopste
                        {routeFeatures.cheapestRouteEnabled ? "" : " · Functie Niet Beschikbaar"}
                      </option>
                      <option value="fewest_stops">Minste laadstops</option>
                    </select>
                  </div>
                  {(
                    [
                      "default_charge_pause_min",
                      "max_detour_km",
                      "max_distance_between_stops_km",
                      "min_charger_kw",
                    ] as const
                  ).map((k) => (
                    <div key={k}>
                      <label className={labelClass}>
                        {
                          {
                            default_charge_pause_min: "Standaard laadpauze (min)",
                            max_detour_km: "Max. omrijden (km)",
                            max_distance_between_stops_km: "Max. afstand tussen stops (km)",
                            min_charger_kw: "Min. laadvermogen (kW)",
                          }[k]
                        }
                      </label>
                      <Input
                        type="number"
                        value={settings.preferences.route_preferences?.[k] ?? 0}
                        onChange={(e) => setNested("route_preferences", k, Number(e.target.value))}
                        className="bg-slate-800 border-slate-700"
                      />
                    </div>
                  ))}
                </div>
              </section>

              <section id="tn-settings-profiles" className={sectionClass}>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300">
                    06 · Profielen
                  </p>
                  <h3 className="mt-1 text-base font-semibold">Opgeslagen routeprofielen</h3>
                </div>
                <div className="flex gap-2">
                  <Input
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                    placeholder="Bijv. Vakantie met aanhanger"
                    className="bg-slate-800 border-slate-700"
                  />
                  <Button
                    onClick={() => void saveRouteProfile()}
                    disabled={!profileName.trim()}
                    className="bg-red-600 hover:bg-red-700"
                  >
                    Opslaan
                  </Button>
                </div>
                {routeProfiles.length === 0 ? (
                  <p className="text-xs text-slate-500">Nog geen routeprofielen opgeslagen.</p>
                ) : (
                  routeProfiles.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 rounded border border-slate-700 p-2 text-sm"
                    >
                      <span>{p.name}</span>
                      <div className="flex gap-1">
                        <Button
                          size="sm"
                          variant="outline"
                          className="border-slate-600"
                          onClick={() => applyRouteProfile(p)}
                        >
                          Gebruiken
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void removeRouteProfile(p.id)}
                        >
                          Verwijderen
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </section>

              <section id="tn-settings-sessions" className={sectionClass}>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300">
                    07 · Laden
                  </p>
                  <h3 className="mt-1 text-base font-semibold">Laadgeschiedenis</h3>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    value={sessionDraft.charger_name}
                    onChange={(e) =>
                      setSessionDraft((v) => ({ ...v, charger_name: e.target.value }))
                    }
                    placeholder="Supercharger / locatie"
                    className="bg-slate-800 border-slate-700"
                  />
                  <Input
                    type="number"
                    value={sessionDraft.energy_kwh}
                    onChange={(e) => setSessionDraft((v) => ({ ...v, energy_kwh: e.target.value }))}
                    placeholder="kWh geladen"
                    className="bg-slate-800 border-slate-700"
                  />
                  <Input
                    type="number"
                    value={sessionDraft.cost_amount}
                    onChange={(e) =>
                      setSessionDraft((v) => ({ ...v, cost_amount: e.target.value }))
                    }
                    placeholder={`Kosten in ${defaultCurrency} (optioneel)`}
                    className="bg-slate-800 border-slate-700"
                  />
                  <Input
                    value={sessionDraft.notes}
                    onChange={(e) => setSessionDraft((v) => ({ ...v, notes: e.target.value }))}
                    placeholder="Notitie (optioneel)"
                    className="bg-slate-800 border-slate-700"
                  />
                </div>
                <div className="rounded border border-slate-700 bg-slate-800/60 p-2 text-xs text-slate-300">
                  Totaal geregistreerd:{" "}
                  {chargingSessions
                    .reduce((sum, item) => sum + Number(item.energy_kwh || 0), 0)
                    .toFixed(1)}{" "}
                  kWh ·{" "}
                  {(() => {
                    const converted = chargingSessions
                      .filter((item) => item.cost_amount != null)
                      .map((item) =>
                        convertSystemCurrency(Number(item.cost_amount || 0), item.currency),
                      );
                    return converted.some((value) => value === null)
                      ? "Informatie is niet beschikbaar"
                      : (formatSystemCurrency(
                          converted.reduce<number>((sum, value) => sum + (value ?? 0), 0),
                          defaultCurrency,
                        ) ?? "Informatie is niet beschikbaar");
                  })()}
                </div>
                <Button
                  onClick={() => void addChargingSession()}
                  className="bg-red-600 hover:bg-red-700"
                >
                  Laadsessie toevoegen
                </Button>
                {chargingSessions.slice(0, 8).map((session) => (
                  <div
                    key={session.id}
                    className="flex items-center justify-between gap-2 rounded border border-slate-700 p-2 text-xs"
                  >
                    <span>
                      {session.charger_name || "Locatie onbekend"} · {session.energy_kwh} kWh
                      {session.cost_amount != null
                        ? " · " +
                          (formatSystemCurrency(Number(session.cost_amount), session.currency) ??
                            "Informatie is niet beschikbaar")
                        : ""}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void removeChargingSession(session.id)}
                    >
                      Verwijderen
                    </Button>
                  </div>
                ))}
              </section>

              <section id="tn-settings-notifications" className={sectionClass}>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300">
                    08 · Contact
                  </p>
                  <h3 className="mt-1 text-base font-semibold">Chat met admin</h3>
                  <p className="mt-1 text-sm text-slate-400">
                    Gebruik deze plek uitsluitend om rechtstreeks met het beheer van TeslaNavigation
                    te chatten. Prijswijzigingen, nieuwe locaties en statusupdates horen hier niet
                    thuis.
                  </p>
                </div>
                <Button
                  onClick={() => window.location.assign("/mijn-meldingen")}
                  className="w-full bg-cyan-500 text-slate-950 hover:bg-cyan-400 sm:w-auto"
                >
                  Open chat met admin
                </Button>
              </section>
              <section id="tn-settings-backup" className={sectionClass}>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300">
                    09 · Gegevens
                  </p>
                  <h3 className="mt-1 text-base font-semibold">Reservekopie</h3>
                </div>
                <p className="text-xs text-slate-400">
                  Maak een reservekopie van je voorkeuren en voertuigen. Importeren voegt voertuigen
                  toe en verwijdert geen bestaande gegevens.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    className="border-slate-600"
                    onClick={exportAccountData}
                  >
                    Exporteren als JSON
                  </Button>
                  <label className="inline-flex cursor-pointer items-center rounded-md border border-slate-600 px-3 py-2 text-sm hover:bg-slate-800">
                    JSON importeren
                    <input
                      type="file"
                      accept="application/json,.json"
                      className="sr-only"
                      onChange={(e) => {
                        void importAccountData(e.target.files?.[0]);
                        e.currentTarget.value = "";
                      }}
                    />
                  </label>
                </div>
              </section>

              <section id="tn-settings-security" className={sectionClass}>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cyan-300">
                    10 · Beveiliging
                  </p>
                  <h3 className="mt-1 text-base font-semibold">Wachtwoord wijzigen</h3>
                </div>
                <Input
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Huidig wachtwoord"
                  className="bg-slate-800 border-slate-700"
                />
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Nieuw wachtwoord (minimaal 10 tekens)"
                  className="bg-slate-800 border-slate-700"
                />
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Herhaal nieuw wachtwoord"
                  className="bg-slate-800 border-slate-700"
                />
                <Button
                  variant="outline"
                  className="border-slate-600"
                  disabled={!currentPassword || newPassword.length < 10 || !confirmPassword}
                  onClick={() => void savePassword()}
                >
                  Wachtwoord wijzigen
                </Button>
              </section>
            </div>
          </div>
        )}
        <DialogFooter className="sticky bottom-0 flex-row items-center justify-between border-t border-white/[0.08] bg-[#080d18]/95 px-5 py-4 backdrop-blur-xl sm:px-8">
          <p className="hidden text-[11px] text-slate-500 sm:block">
            Wijzigingen worden pas actief nadat je ze opslaat.
          </p>
          <div className="ml-auto flex gap-2">
            <Button
              variant="ghost"
              className="rounded-xl text-slate-300 hover:bg-white/[0.06] hover:text-white"
              onClick={() => onOpenChange(false)}
            >
              Sluiten
            </Button>
            <Button
              disabled={loading || saving}
              className="rounded-xl border border-cyan-300/20 bg-cyan-400 px-5 font-semibold text-slate-950 shadow-[0_8px_24px_-8px_rgba(34,211,238,0.65)] hover:bg-cyan-300"
              onClick={() => void save()}
            >
              {saving ? "Opslaan…" : "Instellingen opslaan"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
