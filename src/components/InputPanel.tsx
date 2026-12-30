import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  hasAnyVehicleProfile,
  selectVehicleYearSpec,
  vehicleKey,
  type VehicleModel,
} from "@/lib/vehicle-types";
import {
  MapPin,
  Battery,
  Zap,
  Car,
  Truck,
  Navigation,
  ChevronDown,
  ChevronUp,
  Plus,
  X,
  Locate,
  Compass,
  CloudSnow,
  Sun,
  Moon,
  Gauge,
  LoaderCircle,
  Lock,
} from "lucide-react";
import { teslaModels, WeatherMode, TimeMode, teslaMaxChargeKw } from "@/lib/tesla-types";
import type { Supercharger } from "@/lib/tesla-types";
import type { RouteWeather } from "@/lib/energy";

const normalizeTeslaModelName = (value: string) =>
  value
    .replace(/^\s*Tesla\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();

/** Laadwens bij een tussenstop: niet laden, planner beslist, alleen als het nodig is, of altijd laden. */
export type WaypointChargeMode = "none" | "auto" | "needed" | "forced";

interface Waypoint {
  id: string;
  input: string;
  coord: { lat: number; lng: number } | null;
  error: string;
  /** Corridor = je hoeft er niet heen, maar de route moet er binnen X km langs. */
  corridor: boolean;
  radiusKm: number;
  charge: boolean;
  chargeTo: number;
  chargeMinutes: number;
  chargePlanMode: "percent" | "minutes";
  chargeMode: WaypointChargeMode;
  /** Zelf gekozen Supercharger bij deze tussenstop. */
  chargerId: string | null;
  /** Gekozen Supercharger mag niet automatisch vervangen worden. */
  locked: boolean;
  /** Rusttijd: hoelang je op deze plek blijft (minuten). */
  restMin: number;
  /** Optionele vaste lokale vertrektijd vanaf deze tussenstop. */
  departAt: string;
}

export interface PlannedWaypoint {
  lat: number;
  lng: number;
  label: string;
  corridor: boolean;
  radiusKm: number;
  charge: boolean;
  chargeTo: number;
  chargeMinutes?: number;
  chargeMode: WaypointChargeMode;
  chargerId?: string | null;
  locked?: boolean;
  restMin?: number;
  departAt?: string;
}

interface InputPanelProps {
  onStartChange: (coord: { lat: number; lng: number } | null) => void;
  onDestChange: (coord: { lat: number; lng: number } | null) => void;
  onDestLabelChange: (label: string) => void;
  onWaypointsChange: (waypoints: PlannedWaypoint[]) => void;
  superchargers: Supercharger[];
  vehicleModels: VehicleModel[];
  onModelChange: (model: string) => void;
  onBatteryChange: (pct: number) => void;
  onArrivalTargetChange: (pct: number) => void;
  onChargeTargetChange: (pct: number) => void;
  onChargerArrivalTargetChange: (pct: number) => void;
  onTrailerChange: (enabled: boolean, reductionPercent: number) => void;
  onPreferTrailerFriendlyChange: (value: boolean) => void;
  onWeatherModeChange: (mode: WeatherMode) => void;
  onTimeModeChange: (mode: TimeMode) => void;
  onMinChargerSpeedChange: (kw: number) => void;
  onAvoidLowSpeedChange: (value: boolean) => void;
  onAvoidParkingFeeChange: (value: boolean) => void;
  onRequireAccessibleStallsChange: (value: boolean) => void;
  onAvoidNonTeslaOperatorsChange: (value: boolean) => void;
  onOnlineTrafficChange: (value: boolean) => void;
  trafficFilesEnabled: boolean;
  trafficFilesReason?: string;
  trafficFilesStatus?: string | null;
  tollFeatureEnabled?: boolean;
  tollFeatureReason?: string;
  calculateTolls: boolean;
  onCalculateTollsChange: (value: boolean) => void;
  onManualRangeChange?: (km: number) => void;
  onManualSpeedChange?: (kw: number) => void;
  onCalculate: () => void;
  onStartNavigation: () => void;
  selectedModel: string;
  batteryPercent: number;
  arrivalTarget: number;
  chargeTarget: number;
  chargerArrivalTarget: number;
  trailerEnabled: boolean;
  trailerReductionPercent: number;
  preferTrailerFriendly: boolean;
  weatherMode: WeatherMode;
  timeMode: TimeMode;
  minChargerSpeedKw: number;
  avoidLowSpeed: boolean;
  avoidParkingFee: boolean;
  requireAccessibleStalls: boolean;
  avoidNonTeslaOperators: boolean;
  onlineTraffic: boolean;
  manualRangeKm?: number;
  manualSpeedKw?: number;
  isCalculating: boolean;
  calculationProgress: number;
  totalDistanceKm: number | null;
  totalTimeMin: number | null;
  chargingStopsCount: number;
  availableRange: number;
  practicalRangeKm: number;
  practicalConsumptionKWh100: number;
  superchargersCount: number;
  isLoadingChargers: boolean;
  hasRoute: boolean;
  isNavigating: boolean;
  lastAvailabilityUpdate: string | null;
  arrivalPercent: number | null;
  consumptionMode: "auto" | "manual";
  onConsumptionModeChange: (mode: "auto" | "manual") => void;
  manualConsumptionKWh100: number;
  onManualConsumptionChange: (kwh: number) => void;
  autoConsumptionKWh100: number | null;
  routeWeather: RouteWeather | null;
  energySummary: { usedKWh: number; chargedKWh: number; kWh100: number } | null;
  routeAdvice: string[];
  onApplyRouteAdvice: (index: number) => void;
  modelYear: number;
  wheelSize: number | null;
  onWheelSizeChange: (size: number) => void;
  tripDate: string;
  onTripDateChange: (value: string) => void;
  departTime: string;
  onDepartTimeChange: (value: string) => void;
  manualWeather: { tempC?: number; windMs?: number; precipitationMm?: number };
  onManualWeatherChange: (value: {
    tempC?: number;
    windMs?: number;
    precipitationMm?: number;
  }) => void;
  onModelYearChange: (year: number) => void;
  hasCcsAdapter: boolean;
  onCcsAdapterChange: (value: boolean) => void;
  ccsBlocked: boolean;
  prefill?: { start: string; dest: string; key: number } | null;
  onSelfRouteSubmit: (start: Suggestion, dest: Suggestion, stops: SelfRouteDraftStop[]) => void;
  selfRouteOpen: boolean;
}

/** Laagst mogelijke bouwjaar per model. */
export function minYearForModel(model: string): number {
  if (/model\s*3/i.test(model)) return 2017;
  if (/model\s*y/i.test(model)) return 2020;
  if (/model\s*x/i.test(model)) return 2015;
  if (/model\s*s/i.test(model)) return 2012;
  return 2010;
}

/** Extra verbruik door aanhanger/caravan, als % bereikverlies (rol- + luchtweerstand bij ~85 km/u). */
export function trailerRangeLossPercent(
  kind: "trailer" | "caravan",
  weightKg: number,
  widthM: number,
  heightM: number,
): number {
  const v = 85 / 3.6;
  const rolling = 0.012 * Math.max(0, weightKg) * 9.81; // N
  const frontal = kind === "caravan" ? Math.max(0.5, widthM * heightM - 1.6) : 0.4; // deel dat boven/naast de auto uitsteekt
  const cd = kind === "caravan" ? 0.35 : 0.3;
  const aero = 0.5 * 1.2 * cd * frontal * v * v; // N
  const extraKWh100 = ((rolling + aero) * 100000) / 3.6e6 / 0.9;
  const base = 17;
  return Math.round(Math.max(5, Math.min(70, (extraKWh100 / (base + extraKWh100)) * 100)));
}

const coordRegex = /^\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$/;

async function geocodeAddress(query: string): Promise<{ lat: number; lng: number } | null> {
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=1`;
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.length > 0) {
        return {
          lat: parseFloat(data[0].lat),
          lng: parseFloat(data[0].lon),
        };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function parseCoordinateInput(input: string): { lat: number; lng: number } | null {
  const trimmed = input.trim();
  if (!coordRegex.test(trimmed)) return null;
  const parts = trimmed.split(",");
  const lat = parseFloat(parts[0].trim());
  const lng = parseFloat(parts[1].trim());
  if (isNaN(lat) || isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

interface Suggestion {
  label: string;
  lat: number;
  lng: number;
}

async function searchPlaces(query: string, signal?: AbortSignal): Promise<Suggestion[]> {
  if (query.trim().length < 3) return [];
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=6&q=${encodeURIComponent(query)}`;
    const requestSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(9000)])
      : AbortSignal.timeout(9000);
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: requestSignal,
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data as { display_name: string; lat: string; lon: string }[]).map((item) => ({
      label: item.display_name,
      lat: parseFloat(item.lat),
      lng: parseFloat(item.lon),
    }));
  } catch {
    return [];
  }
}

/** Adresveld met suggesties (adressen, winkels, campings, POI's). */
function PlaceField({
  value,
  onChange,
  onPick,
  placeholder,
  accent,
  disabled,
  onFieldBlur,
}: {
  value: string;
  onChange: (v: string) => void;
  onPick: (s: Suggestion) => void;
  placeholder: string;
  accent: string;
  disabled?: boolean;
  onFieldBlur?: () => void;
}) {
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    if (parseCoordinateInput(value)) {
      setSuggestions([]);
      return;
    }
    const controller = new AbortController();
    const requestId = ++requestIdRef.current;
    const id = window.setTimeout(() => {
      searchPlaces(value, controller.signal).then((results) => {
        if (!controller.signal.aborted && requestId === requestIdRef.current)
          setSuggestions(results);
      });
    }, 500);
    return () => {
      window.clearTimeout(id);
      controller.abort();
    };
  }, [value, open]);

  return (
    <div className="relative">
      <input
        type="text"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          onFieldBlur?.();
          setTimeout(() => setOpen(false), 180);
        }}
        placeholder={placeholder}
        disabled={disabled}
        className={`w-full rounded-lg border border-slate-600/50 bg-slate-800/70 px-3 py-2 text-sm text-white placeholder-slate-500 transition-all focus:border-${accent}-500/50 focus:outline-none focus:ring-2 focus:ring-${accent}-500/40`}
      />
      {open && suggestions.length > 0 && (
        <ul className="absolute z-30 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-slate-700 bg-slate-900/95 shadow-2xl backdrop-blur">
          {suggestions.map((s, i) => (
            <li key={`${s.lat}-${s.lng}-${i}`}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onPick(s);
                  setOpen(false);
                  setSuggestions([]);
                }}
                className="block w-full px-3 py-2 text-left text-xs text-slate-200 transition-colors hover:bg-white/10"
              >
                {s.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface SelfRouteDraftStop {
  charger: Supercharger;
  chargeMode: "percent" | "minutes";
  chargeTo: number;
  chargeMinutes: number;
}

function SelfRouteBuilder({
  superchargers,
  onSubmit,
  isCalculating,
  batteryPercent,
  onBatteryChange,
  arrivalTarget,
  onArrivalTargetChange,
  consumptionMode,
  onConsumptionModeChange,
  manualConsumptionKWh100,
  onManualConsumptionChange,
  selectedModel,
  onModelChange,
  vehicleModels,
  modelYear,
  onModelYearChange,
  wheelSize,
  onWheelSizeChange,
  trailerEnabled,
  trailerReductionPercent,
  onTrailerChange,
  preferTrailerFriendly,
  onPreferTrailerFriendlyChange,
  manualRangeKm,
  manualSpeedKw,
  onManualRangeChange,
  onManualSpeedChange,
  hasCcsAdapter,
  onCcsAdapterChange,
}: {
  superchargers: Supercharger[];
  onSubmit: (start: Suggestion, dest: Suggestion, stops: SelfRouteDraftStop[]) => void;
  isCalculating: boolean;
  batteryPercent: number;
  onBatteryChange: (value: number) => void;
  arrivalTarget: number;
  onArrivalTargetChange: (value: number) => void;
  consumptionMode: "auto" | "manual";
  onConsumptionModeChange: (value: "auto" | "manual") => void;
  manualConsumptionKWh100: number;
  onManualConsumptionChange: (value: number) => void;
  selectedModel: string;
  onModelChange: (model: string) => void;
  vehicleModels: VehicleModel[];
  modelYear: number;
  onModelYearChange: (year: number) => void;
  wheelSize: number | null;
  onWheelSizeChange: (size: number) => void;
  trailerEnabled: boolean;
  trailerReductionPercent: number;
  onTrailerChange: (enabled: boolean, reduction: number) => void;
  preferTrailerFriendly: boolean;
  onPreferTrailerFriendlyChange: (value: boolean) => void;
  manualRangeKm: number;
  manualSpeedKw: number;
  onManualRangeChange?: (km: number) => void;
  onManualSpeedChange?: (kw: number) => void;
  hasCcsAdapter: boolean;
  onCcsAdapterChange: (value: boolean) => void;
}) {
  const vehicleBaseModels = ["Model Y", "Model 3", "Model S", "Model X"];
  const baseModelForSelfRoute = (key: string) => {
    const normalized = normalizeTeslaModelName(key);
    return (
      vehicleBaseModels.find((base) => normalized === base || normalized.startsWith(base + " ")) ??
      ""
    );
  };
  const canonicalSelfRouteTrim = (key: string, base: string) => {
    const raw = normalizeTeslaModelName(key)
      .slice(base.length)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ");
    if (base === "Model S" || base === "Model X") return raw.includes("plaid") ? "Plaid" : "AWD";
    if (raw.includes("4680")) return "AWD 4680";
    if (raw.includes("performance")) return "Performance";
    if (raw.includes("long range") && /(rwd|rear wheel)/.test(raw)) return "Long Range RWD";
    if (
      raw.includes("long range") ||
      (raw.includes("premium") && /\bawd\b/.test(raw)) ||
      /\bawd\b/.test(raw)
    )
      return "Long Range AWD";
    return "RWD";
  };
  // Year rows can belong to separate historical/generation records (e.g. Highland).
  // Merge only the same compact picker trim, then select the exact requested year.
  const selectedBaseForSelfRoute = baseModelForSelfRoute(selectedModel);
  const selectedTrimForSelfRoute = canonicalSelfRouteTrim(selectedModel, selectedBaseForSelfRoute);
  const matchingYearModels = vehicleModels.filter(
    (vehicle) =>
      vehicle.brand.toLowerCase() === "tesla" &&
      baseModelForSelfRoute(vehicleKey(vehicle)) === selectedBaseForSelfRoute &&
      canonicalSelfRouteTrim(vehicleKey(vehicle), selectedBaseForSelfRoute) ===
        selectedTrimForSelfRoute,
  );
  const profileYears = Array.from(
    new Set(
      matchingYearModels
        .filter((vehicle) => hasAnyVehicleProfile(vehicle))
        .map((vehicle) => vehicle.yearFrom)
        .filter((year): year is number => typeof year === "number" && Number.isFinite(year)),
    ),
  ).sort((a, b) => a - b);
  // Alle ingevulde profielwaarden bepalen welke bouwjaren beschikbaar zijn.
  const validProfileYears = profileYears;
  const minVehicleYear = validProfileYears[0] ?? minYearForModel(selectedModel);
  const maxVehicleYear = new Date().getFullYear();
  const nearestProfileYear = (year: number) =>
    validProfileYears.length
      ? validProfileYears.reduce(
          (best, candidate) =>
            Math.abs(candidate - year) < Math.abs(best - year) ? candidate : best,
          validProfileYears[0],
        )
      : Math.max(minVehicleYear, Math.min(maxVehicleYear, year));
  useEffect(() => {
    if (validProfileYears.length && !validProfileYears.includes(modelYear))
      onModelYearChange(nearestProfileYear(modelYear));
  }, [selectedModel, modelYear, validProfileYears.join(","), onModelYearChange]);
  const selectedYearVariant = selectVehicleYearSpec(matchingYearModels, modelYear) ?? undefined;
  const wheelOptions = selectedYearVariant?.wheelSizes ?? [];
  const selfWheelSizesKey = wheelOptions.join(",");
  useEffect(() => {
    if (wheelOptions.length === 0) return;
    const preferred = selectedYearVariant?.defaultWheelSize;
    onWheelSizeChange(
      preferred != null && wheelOptions.includes(preferred) ? preferred : wheelOptions[0],
    );
  }, [
    selectedModel,
    modelYear,
    selectedYearVariant?.id,
    selectedYearVariant?.defaultWheelSize,
    selfWheelSizesKey,
    onWheelSizeChange,
  ]);
  const fixedSelfRouteTrims = (base: string) =>
    base === "Model S" || base === "Model X"
      ? ["AWD", "Plaid"]
      : ["RWD", "Long Range RWD", "Long Range AWD", "Performance"];
  // Toon altijd de vaste uitvoeringsnamen; database-aliases mogen de
  // gekozen uitvoering niet veranderen of een verkeerde variantnaam tonen.
  const variantsForBase = (base: string) =>
    fixedSelfRouteTrims(base).map((trim) => `${base} ${trim}`);
  const [vehicleBaseSelection, setVehicleBaseSelection] = useState<string | null>(
    () =>
      vehicleBaseModels.find(
        (base) =>
          normalizeTeslaModelName(selectedModel) === base ||
          normalizeTeslaModelName(selectedModel).startsWith(base + " "),
      ) ?? null,
  );
  useEffect(() => {
    setVehicleBaseSelection(
      vehicleBaseModels.find(
        (base) =>
          normalizeTeslaModelName(selectedModel) === base ||
          normalizeTeslaModelName(selectedModel).startsWith(base + " "),
      ) ?? null,
    );
  }, [selectedModel]);
  const [expanded, setExpanded] = useState(true);
  const [savedDraft] = useState(() => {
    try {
      const raw = localStorage.getItem("teslanavigation:self-route-draft");
      return raw
        ? (JSON.parse(raw) as {
            startText?: string;
            destText?: string;
            start?: Suggestion | null;
            dest?: Suggestion | null;
            stops?: SelfRouteDraftStop[];
          })
        : null;
    } catch {
      return null;
    }
  });
  const [startText, setStartText] = useState(savedDraft?.startText ?? "");
  const [destText, setDestText] = useState(savedDraft?.destText ?? "");
  const [start, setStart] = useState<Suggestion | null>(savedDraft?.start ?? null);
  const [dest, setDest] = useState<Suggestion | null>(savedDraft?.dest ?? null);
  const [search, setSearch] = useState("");
  const [stops, setStops] = useState<SelfRouteDraftStop[]>(
    Array.isArray(savedDraft?.stops) ? savedDraft.stops : [],
  );
  const [startSuggestions, setStartSuggestions] = useState<Suggestion[]>([]);
  const [destSuggestions, setDestSuggestions] = useState<Suggestion[]>([]);
  const [chargerSearch, setChargerSearch] = useState("");
  const [error, setError] = useState("");
  const [chargerResultsOpen, setChargerResultsOpen] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem(
        "teslanavigation:self-route-draft",
        JSON.stringify({ startText, destText, start, dest, stops }),
      );
    } catch {
      /* Draft persistence is best-effort; route calculation remains available. */
    }
  }, [startText, destText, start, dest, stops]);
  const findPlaces = async (q: string, signal?: AbortSignal) => {
    if (q.trim().length < 3) return [];
    try {
      const response = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(q)}`,
        { headers: { Accept: "application/json" }, signal: signal ?? AbortSignal.timeout(9000) },
      );
      if (!response.ok) return [];
      const data = (await response.json()) as { display_name: string; lat: string; lon: string }[];
      return data.map((item) => ({
        label: item.display_name,
        lat: Number(item.lat),
        lng: Number(item.lon),
      }));
    } catch {
      return [];
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      findPlaces(startText, controller.signal).then((items) => {
        if (!controller.signal.aborted) setStartSuggestions(items);
      });
    }, 500);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [startText]);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      findPlaces(destText, controller.signal).then((items) => {
        if (!controller.signal.aborted) setDestSuggestions(items);
      });
    }, 500);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [destText]);
  const filteredChargers = useMemo(() => {
    const q = chargerSearch.trim().toLocaleLowerCase();
    if (!q) return [];
    return superchargers
      .filter((charger) =>
        [charger.name, charger.city, charger.province, charger.country]
          .filter(Boolean)
          .join(" ")
          .toLocaleLowerCase()
          .includes(q),
      )
      .filter(
        (charger) =>
          !stops.some((stop) =>
            stop.charger.id ? stop.charger.id === charger.id : stop.charger.name === charger.name,
          ),
      )
      .slice(0, 8);
  }, [chargerSearch, superchargers, stops]);
  const choosePlace = (which: "start" | "dest", place: Suggestion) => {
    if (which === "start") {
      setStart(place);
      setStartText(place.label);
      setStartSuggestions([]);
    } else {
      setDest(place);
      setDestText(place.label);
      setDestSuggestions([]);
    }
  };
  const addCharger = (charger: Supercharger) => {
    setStops((prev) => [
      ...prev,
      { charger, chargeMode: "percent", chargeTo: 80, chargeMinutes: 30 },
    ]);
    setChargerSearch("");
    setChargerResultsOpen(false);
  };
  const updateStop = (index: number, patch: Partial<SelfRouteDraftStop>) =>
    setStops((prev) => prev.map((stop, i) => (i === index ? { ...stop, ...patch } : stop)));
  const moveStop = (index: number, direction: -1 | 1) =>
    setStops((prev) => {
      const next = [...prev];
      const target = index + direction;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  const submit = () => {
    if (!start || !dest) {
      setError("Kies een startpunt en bestemming uit de zoekresultaten.");
      return;
    }
    if (start.lat === dest.lat && start.lng === dest.lng) {
      setError("Startpunt en bestemming mogen niet hetzelfde zijn.");
      return;
    }
    setError("");
    onSubmit(start, dest, stops);
  };
  const placeField = (which: "start" | "dest") => {
    const value = which === "start" ? startText : destText;
    const suggestions = which === "start" ? startSuggestions : destSuggestions;
    return (
      <div className="relative">
        <input
          value={value}
          onChange={(e) => {
            if (which === "start") {
              setStartText(e.target.value);
              setStart(null);
            } else {
              setDestText(e.target.value);
              setDest(null);
            }
          }}
          placeholder={which === "start" ? "Zoek vertrekplaats…" : "Zoek bestemming…"}
          className="w-full rounded-lg border border-slate-600 bg-slate-950/70 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
        />
        {suggestions.length > 0 && (
          <div className="absolute z-40 mt-1 max-h-48 w-full overflow-auto rounded-lg border border-slate-700 bg-slate-900 shadow-xl">
            {suggestions.map((place, i) => (
              <button
                type="button"
                key={place.lat + ":" + place.lng + ":" + i}
                onClick={() => choosePlace(which, place)}
                className="block w-full px-3 py-2 text-left text-xs text-slate-200 hover:bg-white/10"
              >
                {place.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };
  return (
    <section className="rounded-2xl border border-cyan-400/40 bg-gradient-to-br from-slate-800 to-slate-900 p-4 shadow-lg space-y-3">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between text-left"
      >
        <span className="flex items-center gap-2 text-base font-bold text-white">
          <Navigation size={19} className="text-cyan-300" /> Zelf route maken
        </span>
        {expanded ? (
          <ChevronUp size={18} className="text-slate-300" />
        ) : (
          <ChevronDown size={18} className="text-slate-300" />
        )}
      </button>
      {expanded && (
        <>
          <p className="text-xs text-slate-400">
            Stel een eigen rit samen. Zoek laadlocaties, zet ze in de juiste volgorde en bepaal per
            stop hoe je laadt.
          </p>
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-300">
              1. Vertrek en bestemming
            </label>
            {placeField("start")}
            {placeField("dest")}
          </div>
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-300">
              2. Voeg Tesla Superchargers toe
            </label>
            <div className="relative">
              <div className="flex items-center gap-2 rounded-lg border border-slate-600 bg-slate-950/70 px-3">
                <MapPin size={16} className="shrink-0 text-cyan-300" />
                <input
                  value={chargerSearch}
                  onFocus={() => setChargerResultsOpen(true)}
                  onChange={(e) => {
                    setChargerSearch(e.target.value);
                    setChargerResultsOpen(true);
                  }}
                  placeholder="Zoek op naam, plaats of land…"
                  className="w-full bg-transparent py-2.5 text-sm text-white outline-none placeholder-slate-500"
                />
              </div>
              {chargerResultsOpen && filteredChargers.length > 0 && (
                <div className="absolute z-40 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-slate-700 bg-slate-900 shadow-xl">
                  {filteredChargers.map((charger) => (
                    <button
                      type="button"
                      key={charger.id ?? charger.name}
                      onClick={() => addCharger(charger)}
                      className="flex w-full items-start justify-between gap-2 px-3 py-2 text-left hover:bg-white/10"
                    >
                      <span className="min-w-0">
                        <span
                          data-no-translate
                          className="block truncate text-xs font-semibold text-white"
                        >
                          {charger.name}
                        </span>
                        <span className="block text-[10px] text-slate-400">
                          {[charger.city, charger.province, charger.country]
                            .filter(Boolean)
                            .join(", ")}
                        </span>
                      </span>
                      <Plus size={15} className="mt-1 shrink-0 text-cyan-300" />
                    </button>
                  ))}
                </div>
              )}
            </div>
            {chargerSearch.trim().length > 0 && filteredChargers.length === 0 && (
              <p className="text-[11px] text-slate-500">Geen extra Superchargers gevonden.</p>
            )}
            {stops.map((stop, index) => (
              <div
                key={stop.charger.id ?? stop.charger.name}
                className="space-y-2 rounded-xl border border-slate-700 bg-slate-950/50 p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white">
                      <span data-no-translate>{stop.charger.name}</span>
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {[stop.charger.city, stop.charger.country].filter(Boolean).join(", ")}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      disabled={index === 0}
                      onClick={() => moveStop(index, -1)}
                      className="rounded p-1 text-slate-400 hover:bg-white/10 disabled:opacity-30"
                      title="Omhoog"
                    >
                      <ChevronUp size={15} />
                    </button>
                    <button
                      type="button"
                      disabled={index === stops.length - 1}
                      onClick={() => moveStop(index, 1)}
                      className="rounded p-1 text-slate-400 hover:bg-white/10 disabled:opacity-30"
                      title="Omlaag"
                    >
                      <ChevronDown size={15} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setStops((prev) => prev.filter((_, i) => i !== index))}
                      className="rounded p-1 text-red-300 hover:bg-red-500/10"
                      title="Verwijderen"
                    >
                      <X size={15} />
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[11px] text-slate-400">
                    Laadinstelling
                    <select
                      value={stop.chargeMode}
                      onChange={(e) =>
                        updateStop(index, { chargeMode: e.target.value as "percent" | "minutes" })
                      }
                      className="mt-1 w-full rounded border border-slate-600 bg-slate-800 px-2 py-1.5 text-xs text-white"
                    >
                      <option value="percent">Tot percentage</option>
                      <option value="minutes">Vaste laadtijd</option>
                    </select>
                  </label>
                  <label className="text-[11px] text-slate-400">
                    {stop.chargeMode === "percent" ? "Laden tot (%)" : "Laadtijd (min)"}
                    <input
                      type="number"
                      min={stop.chargeMode === "percent" ? 10 : 1}
                      max={stop.chargeMode === "percent" ? 100 : 240}
                      value={stop.chargeMode === "percent" ? stop.chargeTo : stop.chargeMinutes}
                      onChange={(e) =>
                        updateStop(
                          index,
                          stop.chargeMode === "percent"
                            ? {
                                chargeTo: Math.max(10, Math.min(100, Number(e.target.value) || 10)),
                              }
                            : {
                                chargeMinutes: Math.max(
                                  1,
                                  Math.min(240, Number(e.target.value) || 1),
                                ),
                              },
                        )
                      }
                      className="mt-1 w-full rounded border border-slate-600 bg-slate-800 px-2 py-1.5 text-xs text-white"
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-300">
              Auto en aanhangermodus
            </label>
            <div className="space-y-2">
              <label className="block text-[11px] font-semibold text-slate-300">
                Voertuig · kies eerst het model
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {vehicleBaseModels.map((base) => {
                  const photo = vehicleModels.find(
                    (vehicle) =>
                      vehicle.brand.toLowerCase() === "tesla" &&
                      baseModelForSelfRoute(vehicleKey(vehicle)) === base,
                  )?.imageUrl;
                  return (
                    <button
                      type="button"
                      key={base}
                      onClick={() => setVehicleBaseSelection(base)}
                      className={`rounded-lg border p-2 text-left ${vehicleBaseSelection === base ? "border-cyan-400 bg-cyan-500/10" : "border-slate-700 bg-slate-800"}`}
                    >
                      <span className="flex h-12 items-center justify-center">
                        {photo ? (
                          <img
                            src={photo}
                            alt={base}
                            className="h-full max-w-full object-contain"
                          />
                        ) : (
                          <Car size={22} className="text-slate-500" />
                        )}
                      </span>
                      <span className="mt-1 block text-xs font-semibold text-white">{base}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    onModelChange("Handmatig");
                    setVehicleBaseSelection(null);
                  }}
                  className={`col-span-2 flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left ${selectedModel === "Handmatig" ? "border-cyan-400 bg-cyan-500/10" : "border-slate-700 bg-slate-800"}`}
                >
                  <Car size={22} className="shrink-0 text-slate-400" />
                  <span className="text-sm font-semibold text-white">Handmatig</span>
                  <span className="ml-auto text-xs text-slate-400">Eigen voertuiggegevens</span>
                </button>
              </div>
              {vehicleBaseSelection && (
                <div className="space-y-1.5">
                  <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Kies de uitvoering
                  </label>
                  {variantsForBase(vehicleBaseSelection).map((variant) => {
                    const item = vehicleModels
                      .filter(
                        (vehicle) =>
                          vehicle.brand.toLowerCase() === "tesla" &&
                          baseModelForSelfRoute(vehicleKey(vehicle)) === vehicleBaseSelection &&
                          canonicalSelfRouteTrim(vehicleKey(vehicle), vehicleBaseSelection) ===
                            canonicalSelfRouteTrim(variant, vehicleBaseSelection) &&
                          hasAnyVehicleProfile(vehicle),
                      )
                      .sort((a, b) => (a.yearFrom ?? 2100) - (b.yearFrom ?? 2100))[0];
                    return (
                      <button
                        type="button"
                        key={variant}
                        onClick={() => onModelChange(variant)}
                        className={`w-full rounded-lg border px-3 py-2 text-left text-xs ${selectedModel === variant ? "border-cyan-400 bg-cyan-500/10 text-white" : "border-slate-700 bg-slate-800 text-slate-300"}`}
                      >
                        <span className="font-semibold">
                          {variant.replace(vehicleBaseSelection, "").trim() || vehicleBaseSelection}
                        </span>
                        {item?.yearFrom != null && (
                          <span className="mt-0.5 block text-[10px] text-slate-500">
                            Profiel vanaf {item.yearFrom}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            {selectedModel !== "Handmatig" && (
              <label className="block text-[11px] text-slate-400">
                Bouwjaar
                <input
                  type="number"
                  min={minVehicleYear}
                  max={maxVehicleYear}
                  value={modelYear}
                  onChange={(e) => onModelYearChange(Number(e.target.value) || minVehicleYear)}
                  onBlur={(e) =>
                    onModelYearChange(
                      nearestProfileYear(
                        Math.max(
                          minVehicleYear,
                          Math.min(maxVehicleYear, Number(e.target.value) || minVehicleYear),
                        ),
                      ),
                    )
                  }
                  className="mt-1 w-full rounded border border-slate-600 bg-slate-800 px-3 py-2 text-sm text-white"
                />
              </label>
            )}
            {wheelOptions.length > 0 && (
              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-slate-400">
                  Wielmaat
                </label>
                <div
                  className={
                    wheelOptions.length === 1 ? "grid grid-cols-1" : "grid grid-cols-2 gap-1.5"
                  }
                >
                  {wheelOptions.map((size) => {
                    const activeSize =
                      wheelSize != null && wheelOptions.includes(wheelSize)
                        ? wheelSize
                        : (selectedYearVariant?.defaultWheelSize ?? wheelOptions[0]);
                    const chosen = activeSize === size;
                    return (
                      <button
                        key={size}
                        type="button"
                        onClick={() => onWheelSizeChange(size)}
                        className={`rounded-lg border px-3 py-2 text-left text-xs transition-all ${chosen ? "border-red-400 bg-red-500/10 text-white ring-1 ring-red-500/20" : "border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-500"}`}
                      >
                        <span className="font-semibold">{size} inch</span>
                        {size === selectedYearVariant?.defaultWheelSize && (
                          <span className="ml-1 text-[10px] text-slate-400">Standaard</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {selectedModel === "Handmatig" && (
              <div className="grid grid-cols-1 gap-2">
                <label className="text-[11px] text-slate-400">
                  Praktijkbereik (km)
                  <input
                    type="number"
                    min="50"
                    max="1500"
                    value={manualRangeKm}
                    onChange={(e) =>
                      onManualRangeChange?.(
                        Math.max(50, Math.min(1500, Number(e.target.value) || 400)),
                      )
                    }
                    className="mt-1 w-full rounded border border-slate-600 bg-slate-800 px-2 py-1.5 text-sm text-white"
                  />
                </label>
                <label className="text-[11px] text-slate-400">
                  Max. laadsnelheid (kW)
                  <input
                    type="number"
                    min="11"
                    max="500"
                    value={manualSpeedKw}
                    onChange={(e) =>
                      onManualSpeedChange?.(
                        Math.max(11, Math.min(500, Number(e.target.value) || 250)),
                      )
                    }
                    className="mt-1 w-full rounded border border-slate-600 bg-slate-800 px-2 py-1.5 text-sm text-white"
                  />
                </label>
              </div>
            )}
            {new RegExp("model\\s*(s|x)", "i").test(selectedModel) && modelYear <= 2022 && (
              <div className="space-y-2 rounded-lg border border-slate-700/60 bg-slate-800/40 p-2.5">
                <p className="text-xs font-semibold text-white">Heb je een CCS-adapter?</p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => onCcsAdapterChange(true)}
                    className={`rounded-lg border px-3 py-2 text-xs font-semibold ${hasCcsAdapter ? "border-green-500 bg-green-500/10 text-green-300" : "border-slate-600 bg-slate-800 text-slate-300"}`}
                  >
                    Ja
                  </button>
                  <button
                    type="button"
                    onClick={() => onCcsAdapterChange(false)}
                    className={`rounded-lg border px-3 py-2 text-xs font-semibold ${!hasCcsAdapter ? "border-amber-500 bg-amber-500/10 text-amber-300" : "border-slate-600 bg-slate-800 text-slate-300"}`}
                  >
                    Nee
                  </button>
                </div>
                <p className="text-[10px] text-slate-400">
                  {hasCcsAdapter
                    ? "Je kunt ook laden bij CCS-Superchargers."
                    : "Alleen Type 2 (V2)-Superchargers worden gebruikt."}
                </p>
              </div>
            )}
            <label className="flex items-center gap-2 text-xs text-slate-200">
              <input
                type="checkbox"
                checked={trailerEnabled}
                onChange={(e) => onTrailerChange(e.target.checked, trailerReductionPercent || 40)}
                className="accent-cyan-400"
              />{" "}
              Aanhangermodus inschakelen
            </label>
            {trailerEnabled && (
              <label className="block text-[11px] text-slate-400">
                Extra verbruik / bereikverlies: {trailerReductionPercent}%
                <input
                  type="range"
                  min="5"
                  max="70"
                  value={trailerReductionPercent}
                  onChange={(e) => onTrailerChange(true, Number(e.target.value))}
                  className="mt-2 w-full accent-cyan-400"
                />
              </label>
            )}
            <label className="flex items-center gap-2 text-xs text-slate-200">
              <input
                type="checkbox"
                checked={preferTrailerFriendly}
                onChange={(e) => onPreferTrailerFriendlyChange(e.target.checked)}
                className="accent-cyan-400"
              />{" "}
              Geef voorkeur aan Superchargers met aanhangerplekken
            </label>
          </div>
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-300">
              4. Accu en verbruik
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-slate-400">
                Accu bij vertrek (%)
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={batteryPercent}
                  onChange={(e) =>
                    onBatteryChange(Math.max(1, Math.min(100, Number(e.target.value) || 1)))
                  }
                  className="mt-1 w-full rounded border border-slate-600 bg-slate-800 px-2 py-1.5 text-sm text-white"
                />
              </label>
              <label className="text-[11px] text-slate-400">
                Accu bij aankomst (%)
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={arrivalTarget}
                  onChange={(e) =>
                    onArrivalTargetChange(Math.max(0, Math.min(100, Number(e.target.value) || 0)))
                  }
                  className="mt-1 w-full rounded border border-slate-600 bg-slate-800 px-2 py-1.5 text-sm text-white"
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300">
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  checked={consumptionMode === "auto"}
                  onChange={() => onConsumptionModeChange("auto")}
                />
                Automatisch verbruik
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  checked={consumptionMode === "manual"}
                  onChange={() => onConsumptionModeChange("manual")}
                />
                Zelf instellen
              </label>
            </div>
            {consumptionMode === "manual" && (
              <label className="block text-[11px] text-slate-400">
                Verbruik (kWh/100 km)
                <input
                  type="number"
                  min="5"
                  max="60"
                  step="0.5"
                  value={manualConsumptionKWh100}
                  onChange={(e) =>
                    onManualConsumptionChange(
                      Math.max(5, Math.min(60, Number(e.target.value) || 5)),
                    )
                  }
                  className="mt-1 w-full rounded border border-slate-600 bg-slate-800 px-2 py-1.5 text-sm text-white"
                />
              </label>
            )}
          </div>
          {error && <p className="text-xs text-red-300">{error}</p>}
          <button
            type="button"
            disabled={isCalculating || !start || !dest}
            onClick={submit}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-500 px-4 py-3 text-sm font-bold text-slate-950 transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Zap size={16} />
            {isCalculating ? "Route controleren…" : "Controleer mijn route"}
          </button>
          <p className="text-[10px] text-slate-500">
            TeslaNavigation controleert of elk rijtraject haalbaar is met de gekozen laadstops en
            accupercentages.
          </p>
        </>
      )}
    </section>
  );
}

const MIN_SPEEDS = [0, 100, 125, 150, 200, 250];

export default function InputPanel({
  onStartChange,
  onDestChange,
  onDestLabelChange,
  onWaypointsChange,
  superchargers,
  vehicleModels,
  onModelChange,
  onBatteryChange,
  onArrivalTargetChange,
  onChargeTargetChange,
  onTrailerChange,
  onWeatherModeChange,
  onTimeModeChange,
  onMinChargerSpeedChange,
  onAvoidLowSpeedChange,
  onAvoidParkingFeeChange,
  onRequireAccessibleStallsChange,
  onAvoidNonTeslaOperatorsChange,
  onOnlineTrafficChange,
  onManualRangeChange,
  onManualSpeedChange,
  onCalculate,
  onStartNavigation,
  selectedModel,
  batteryPercent,
  arrivalTarget,
  chargeTarget,
  chargerArrivalTarget,
  onChargerArrivalTargetChange,
  preferTrailerFriendly,
  onPreferTrailerFriendlyChange,
  trailerEnabled,
  trailerReductionPercent,

  weatherMode,
  timeMode,
  minChargerSpeedKw,
  avoidLowSpeed,
  avoidParkingFee,
  requireAccessibleStalls,
  avoidNonTeslaOperators,
  onlineTraffic,
  trafficFilesEnabled,
  trafficFilesReason,
  trafficFilesStatus,
  tollFeatureEnabled,
  tollFeatureReason,
  calculateTolls,
  onCalculateTollsChange,
  manualRangeKm = 400,
  manualSpeedKw = 250,

  isCalculating,
  calculationProgress,
  totalDistanceKm,
  totalTimeMin,
  chargingStopsCount,
  availableRange,
  practicalRangeKm,
  practicalConsumptionKWh100,
  superchargersCount,
  isLoadingChargers,
  hasRoute,
  isNavigating,
  lastAvailabilityUpdate,
  arrivalPercent,
  consumptionMode,
  onConsumptionModeChange,
  manualConsumptionKWh100,
  onManualConsumptionChange,
  autoConsumptionKWh100,
  routeWeather,
  energySummary,
  routeAdvice,
  onApplyRouteAdvice,
  modelYear,
  wheelSize,
  onWheelSizeChange,
  tripDate,
  onTripDateChange,
  departTime,
  onDepartTimeChange,
  manualWeather,
  onManualWeatherChange,
  onModelYearChange,
  hasCcsAdapter,
  onCcsAdapterChange,
  ccsBlocked,
  prefill,
  onSelfRouteSubmit,
  selfRouteOpen,
}: InputPanelProps) {
  const [startInput, setStartInput] = useState("");
  const [destInput, setDestInput] = useState("");
  const [startError, setStartError] = useState("");
  const [destError, setDestError] = useState("");
  const [waypoints, setWaypoints] = useState<Waypoint[]>([]);
  const [mobileExpanded, setMobileExpanded] = useState(true);
  const [vehiclePickerExpanded, setVehiclePickerExpanded] = useState(false);
  const [vehicleBaseSelection, setVehicleBaseSelection] = useState("");
  const [manualSummerConsumption, setManualSummerConsumption] = useState(17);
  const [manualWinterConsumption, setManualWinterConsumption] = useState(22);
  const [isGeocoding, setIsGeocoding] = useState(false);
  const [trailerKind, setTrailerKind] = useState<"trailer" | "caravan">("trailer");
  const [trailerWeight, setTrailerWeight] = useState(750);
  const [caravanWidth, setCaravanWidth] = useState(2.3);
  const [caravanHeight, setCaravanHeight] = useState(2.6);
  const trailerLoss = trailerRangeLossPercent(
    trailerKind,
    trailerWeight,
    caravanWidth,
    caravanHeight,
  );
  useEffect(() => {
    if (trailerEnabled && trailerLoss !== trailerReductionPercent)
      onTrailerChange(true, trailerLoss);
  }, [trailerEnabled, trailerLoss, trailerReductionPercent, onTrailerChange]);
  useEffect(() => {
    if (!prefill) return;
    setStartInput(prefill.start);
    setDestInput(prefill.dest);
    onDestLabelChange(prefill.dest);
  }, [prefill, onDestLabelChange]);
  // Het bouwjaar hoort bij de compacte uitvoering, niet bij één historische
  // catalogusnaam. Zo vallen bijvoorbeeld Highland-jaarregels onder dezelfde
  // zichtbare uitvoering zonder dat er extra uitvoeringen in de keuzelijst komen.
  const currentYear = new Date().getFullYear();
  const availableVehicleKeys = Array.from(
    new Set([
      ...Object.keys(teslaModels),
      ...vehicleModels
        .filter((vehicle) => vehicle.brand.toLowerCase() === "tesla")
        .map((vehicle) => vehicleKey(vehicle)),
    ]),
  );
  const teslaBaseModels = ["Model Y", "Model 3", "Model S", "Model X"];
  const baseModelForKey = (key: string) => {
    const normalized = normalizeTeslaModelName(key);
    return (
      teslaBaseModels.find((base) => normalized === base || normalized.startsWith(base + " ")) ?? ""
    );
  };
  const canonicalTrimForBase = (key: string, base: string) => {
    const raw = normalizeTeslaModelName(key)
      .slice(base.length)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ");
    if (base === "Model S" || base === "Model X") return raw.includes("plaid") ? "Plaid" : "AWD";
    if (raw.includes("4680")) return "AWD 4680";
    if (raw.includes("performance")) return "Performance";
    if (raw.includes("long range") && /(rwd|rear wheel)/.test(raw)) return "Long Range RWD";
    if (
      raw.includes("long range") ||
      (raw.includes("premium") && /\bawd\b/.test(raw)) ||
      /\bawd\b/.test(raw)
    )
      return "Long Range AWD";
    return "RWD";
  };
  const fixedTrimsForBase = (base: string) =>
    base === "Model S" || base === "Model X"
      ? ["AWD", "Plaid"]
      : ["RWD", "Long Range RWD", "Long Range AWD", "Performance"];
  const selectedBase = baseModelForKey(selectedModel);
  const selectedCanonicalTrim = canonicalTrimForBase(selectedModel, selectedBase);
  const matchingModels = vehicleModels.filter(
    (vehicle) =>
      vehicle.brand.toLowerCase() === "tesla" &&
      baseModelForKey(vehicleKey(vehicle)) === selectedBase &&
      canonicalTrimForBase(vehicleKey(vehicle), selectedBase) === selectedCanonicalTrim,
  );
  // Alle jaren met ten minste één ingevulde adminprofielwaarde tellen mee.
  // Ook profielen met alleen accu-, verbruiks- of laadgegevens tellen mee.
  const profileYears = Array.from(
    new Set(
      matchingModels
        .filter((vehicle) => hasAnyVehicleProfile(vehicle))
        .map((vehicle) => vehicle.yearFrom)
        .filter((year): year is number => typeof year === "number" && Number.isFinite(year)),
    ),
  ).sort((a, b) => a - b);
  // Lege jaarspecificaties zijn geen profieljaren en mogen de profielstart niet vervroegen.
  const minYear = profileYears[0] ?? minYearForModel(selectedModel);
  const validProfileYears = profileYears;
  const nearestProfileYear = (year: number) =>
    validProfileYears.length
      ? validProfileYears.reduce(
          (best, candidate) =>
            Math.abs(candidate - year) < Math.abs(best - year) ? candidate : best,
          validProfileYears[0],
        )
      : Math.max(minYear, Math.min(currentYear, year));
  useEffect(() => {
    if (validProfileYears.length && !validProfileYears.includes(modelYear)) {
      onModelYearChange(nearestProfileYear(modelYear));
    }
  }, [selectedModel, modelYear, validProfileYears.join(","), onModelYearChange]);
  const selectedVariant = selectVehicleYearSpec(matchingModels, modelYear);
  const selectedWheelSizesKey = selectedVariant?.wheelSizes?.join(",") ?? "";
  useEffect(() => {
    const sizes = selectedVariant?.wheelSizes ?? [];
    if (sizes.length === 0) return;
    const preferred = selectedVariant?.defaultWheelSize;
    onWheelSizeChange(preferred != null && sizes.includes(preferred) ? preferred : sizes[0]);
  }, [
    selectedModel,
    modelYear,
    selectedVariant?.id,
    selectedVariant?.defaultWheelSize,
    selectedWheelSizesKey,
    onWheelSizeChange,
  ]);
  // De keuzelijst gebruikt vaste uitvoeringsnamen; database-aliases en
  // jaartal-suffixen mogen niet bepalen welke uitvoering de gebruiker kiest.
  const variantsForBase = vehicleBaseSelection
    ? fixedTrimsForBase(vehicleBaseSelection).map((trim) => `${vehicleBaseSelection} ${trim}`)
    : [];
  const maxYear = currentYear;
  const parseOrGeocode = useCallback(
    async (
      input: string,
      setCoord: (c: { lat: number; lng: number } | null) => void,
      setError: (e: string) => void,
    ) => {
      if (!input.trim()) {
        setError("");
        setCoord(null);
        return;
      }

      const coord = parseCoordinateInput(input);
      if (coord) {
        setError("");
        setCoord(coord);
        return;
      }

      setIsGeocoding(true);
      const geoResult = await geocodeAddress(input);
      setIsGeocoding(false);

      if (geoResult) {
        setError("");
        setCoord(geoResult);
      } else {
        setError("Locatie niet gevonden");
        setCoord(null);
      }
    },
    [],
  );

  const handleStartBlur = useCallback(() => {
    parseOrGeocode(startInput, onStartChange, setStartError);
  }, [startInput, onStartChange, parseOrGeocode]);

  const handleDestBlur = useCallback(() => {
    parseOrGeocode(destInput, onDestChange, setDestError);
  }, [destInput, onDestChange, parseOrGeocode]);

  const addWaypoint = useCallback((corridor: boolean, isChargingStop = false) => {
    setWaypoints((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        input: "",
        coord: null,
        error: "",
        corridor,
        radiusKm: 20,
        charge: isChargingStop,
        chargeTo: 80,
        chargeMinutes: 30,
        chargePlanMode: "percent" as "percent" | "minutes",
        chargeMode: (isChargingStop ? "forced" : "none") as WaypointChargeMode,
        chargerId: null,
        locked: false,
        restMin: 0,
        departAt: "",
      },
    ]);
  }, []);

  const sortedChargers = useMemo(
    () => [...superchargers].sort((a, b) => a.name.localeCompare(b.name)),
    [superchargers],
  );

  const removeWaypoint = useCallback((id: string) => {
    setWaypoints((prev) => prev.filter((w) => w.id !== id));
  }, []);

  const updateWaypoint = useCallback((id: string, patch: Partial<Waypoint>) => {
    setWaypoints((prev) => prev.map((w) => (w.id === id ? { ...w, ...patch } : w)));
  }, []);

  const handleWaypointBlur = useCallback(
    (id: string) => {
      const wp = waypoints.find((w) => w.id === id);
      if (!wp) return;

      const updateCoord = (coord: { lat: number; lng: number } | null) => {
        setWaypoints((prev) => prev.map((w) => (w.id === id ? { ...w, coord, error: "" } : w)));
      };
      const setError = (error: string) => {
        setWaypoints((prev) => prev.map((w) => (w.id === id ? { ...w, error } : w)));
      };

      parseOrGeocode(wp.input, updateCoord, setError);
    },
    [waypoints, parseOrGeocode],
  );

  const handleUseCurrentLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setStartError("GPS niet beschikbaar");
      return;
    }
    setIsGeocoding(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coord = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setStartInput(`${coord.lat.toFixed(6)}, ${coord.lng.toFixed(6)}`);
        setStartError("");
        onStartChange(coord);
        setIsGeocoding(false);
      },
      () => {
        setStartError("Kan locatie niet ophalen");
        setIsGeocoding(false);
      },
      { enableHighAccuracy: true },
    );
  }, [onStartChange]);

  useEffect(() => {
    onWaypointsChange(
      waypoints
        .filter((w) => w.coord)
        .map((w) => ({
          lat: w.coord!.lat,
          lng: w.coord!.lng,
          label: w.input,
          corridor: w.corridor,
          radiusKm: w.radiusKm,
          charge: w.chargeMode === "forced" || w.charge,
          chargeTo: w.chargeTo,
          chargeMinutes: w.chargePlanMode === "minutes" ? w.chargeMinutes : undefined,
          chargeMode: w.chargeMode,
          chargerId: w.chargerId,
          locked: !!w.chargerId || w.locked,
          restMin: w.corridor ? 0 : w.restMin || 0,
          departAt: w.corridor ? undefined : w.departAt || undefined,
        })),
    );
  }, [waypoints, onWaypointsChange]);

  const formatTime = (min: number) => {
    const h = Math.floor(min / 60);
    const m = Math.round(min % 60);
    return h > 0 ? `${h}u ${m}m` : `${m}m`;
  };

  return (
    <div className="flex flex-col h-full">
      <button
        onClick={() => setMobileExpanded(!mobileExpanded)}
        className="lg:hidden flex items-center justify-between w-full px-4 py-3 bg-slate-800 text-white font-semibold text-sm border-b border-slate-700"
      >
        <span>Routeplanner</span>
        {mobileExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
      </button>

      <div
        className={`flex-1 overflow-y-auto overscroll-contain ${mobileExpanded ? "block" : "hidden"} lg:block`}
        style={{ WebkitOverflowScrolling: "touch", touchAction: "pan-y" }}
      >
        <div className="p-5 space-y-4">
          {selfRouteOpen && (
            <SelfRouteBuilder
              superchargers={superchargers}
              onSubmit={onSelfRouteSubmit}
              isCalculating={isCalculating}
              batteryPercent={batteryPercent}
              onBatteryChange={onBatteryChange}
              arrivalTarget={arrivalTarget}
              onArrivalTargetChange={onArrivalTargetChange}
              consumptionMode={consumptionMode}
              onConsumptionModeChange={onConsumptionModeChange}
              manualConsumptionKWh100={manualConsumptionKWh100}
              onManualConsumptionChange={onManualConsumptionChange}
              selectedModel={selectedModel}
              onModelChange={onModelChange}
              vehicleModels={vehicleModels}
              modelYear={modelYear}
              onModelYearChange={onModelYearChange}
              wheelSize={wheelSize}
              onWheelSizeChange={onWheelSizeChange}
              trailerEnabled={trailerEnabled}
              trailerReductionPercent={trailerReductionPercent}
              onTrailerChange={onTrailerChange}
              preferTrailerFriendly={preferTrailerFriendly}
              onPreferTrailerFriendlyChange={onPreferTrailerFriendlyChange}
              manualRangeKm={manualRangeKm}
              manualSpeedKw={manualSpeedKw}
              onManualRangeChange={onManualRangeChange}
              onManualSpeedChange={onManualSpeedChange}
              hasCcsAdapter={hasCcsAdapter}
              onCcsAdapterChange={onCcsAdapterChange}
            />
          )}

          {!selfRouteOpen ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2 mb-1">
                <Zap size={22} className="text-blue-400" />
                <h1 className="text-lg font-bold text-white tracking-tight">Tesla Routeplanner</h1>
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-400 mb-1.5">
                  <MapPin size={13} className="text-blue-400" />
                  Start
                </label>
                <div className="flex gap-2">
                  <div className="flex-1">
                    <PlaceField
                      value={startInput}
                      onChange={(value) => {
                        setStartInput(value);
                        const coord = parseCoordinateInput(value);
                        if (coord) {
                          setStartError("");
                          onStartChange(coord);
                        }
                      }}
                      onPick={(s) => {
                        setStartInput(s.label);
                        setStartError("");
                        onStartChange({ lat: s.lat, lng: s.lng });
                      }}
                      placeholder="Amsterdam, camping of 52.3676, 4.9041"
                      accent="blue"
                      disabled={isGeocoding}
                      onFieldBlur={handleStartBlur}
                    />
                  </div>
                  <button
                    onClick={handleUseCurrentLocation}
                    className="px-3 py-2 bg-slate-700 hover:bg-slate-600 rounded-lg transition-colors"
                    title="Gebruik huidige locatie"
                  >
                    <Locate size={16} className="text-blue-400" />
                  </button>
                </div>
                {startError && <p className="text-red-400 text-xs mt-1">{startError}</p>}
              </div>

              {waypoints.map((wp, idx) => (
                <div
                  key={wp.id}
                  className="rounded-lg border border-slate-700/60 bg-slate-800/40 p-2.5 space-y-2"
                >
                  <label className="flex items-center justify-between text-xs font-medium text-slate-400">
                    <span className="flex items-center gap-1.5">
                      <MapPin size={13} className="text-amber-400" />
                      {wp.corridor ? `Langs punt #${idx + 1}` : `Via #${idx + 1}`}
                    </span>
                    <button
                      onClick={() => removeWaypoint(wp.id)}
                      className="text-slate-500 hover:text-red-400 transition-colors"
                    >
                      <X size={14} />
                    </button>
                  </label>
                  <PlaceField
                    value={wp.input}
                    onChange={(value) => {
                      const coord = parseCoordinateInput(value);
                      updateWaypoint(wp.id, {
                        input: value,
                        ...(coord ? { coord, error: "" } : {}),
                      });
                    }}
                    onPick={(s) =>
                      updateWaypoint(wp.id, {
                        input: s.label,
                        coord: { lat: s.lat, lng: s.lng },
                        error: "",
                      })
                    }
                    placeholder="Antwerpen of 51.2194, 4.4011"
                    accent="amber"
                    disabled={isGeocoding}
                    onFieldBlur={() => handleWaypointBlur(wp.id)}
                  />
                  {wp.error && <p className="text-red-400 text-xs">{wp.error}</p>}

                  {wp.corridor ? (
                    <label className="flex items-center gap-2 text-xs text-slate-300">
                      Binnen
                      <input
                        type="number"
                        min={1}
                        max={200}
                        value={wp.radiusKm}
                        onChange={(e) =>
                          updateWaypoint(wp.id, {
                            radiusKm: Math.min(200, Math.max(1, Number(e.target.value) || 20)),
                          })
                        }
                        className="w-16 bg-slate-700 border border-slate-600 rounded px-2 py-1 text-xs text-white"
                      />
                      km van de route
                    </label>
                  ) : (
                    <div className="space-y-2">
                      <div className="space-y-2 rounded-lg border border-slate-700/60 bg-slate-900/40 p-2">
                        <div className="text-xs font-semibold text-slate-300">
                          Verblijfsduur op deze plek
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                          <label className="flex items-center gap-1">
                            Dagen
                            <input
                              type="number"
                              min={0}
                              max={7}
                              value={Math.floor((wp.restMin || 0) / 1440)}
                              onChange={(e) =>
                                updateWaypoint(wp.id, {
                                  restMin: Math.max(
                                    0,
                                    Math.min(
                                      10080,
                                      (Number(e.target.value) || 0) * 1440 +
                                        ((wp.restMin || 0) % 1440),
                                    ),
                                  ),
                                })
                              }
                              className="w-14 rounded border border-slate-600 bg-slate-700 px-2 py-1 text-xs text-white"
                            />
                          </label>
                          <label className="flex items-center gap-1">
                            Uren
                            <input
                              type="number"
                              min={0}
                              max={23}
                              value={Math.floor(((wp.restMin || 0) % 1440) / 60)}
                              onChange={(e) =>
                                updateWaypoint(wp.id, {
                                  restMin: Math.max(
                                    0,
                                    Math.min(
                                      10080,
                                      Math.floor((wp.restMin || 0) / 1440) * 1440 +
                                        (Number(e.target.value) || 0) * 60 +
                                        ((wp.restMin || 0) % 60),
                                    ),
                                  ),
                                })
                              }
                              className="w-14 rounded border border-slate-600 bg-slate-700 px-2 py-1 text-xs text-white"
                            />
                          </label>
                          <label className="flex items-center gap-1">
                            Min.
                            <input
                              type="number"
                              min={0}
                              max={59}
                              step={5}
                              value={(wp.restMin || 0) % 60}
                              onChange={(e) =>
                                updateWaypoint(wp.id, {
                                  restMin: Math.max(
                                    0,
                                    Math.min(
                                      10080,
                                      Math.floor((wp.restMin || 0) / 60) * 60 +
                                        (Number(e.target.value) || 0),
                                    ),
                                  ),
                                })
                              }
                              className="w-14 rounded border border-slate-600 bg-slate-700 px-2 py-1 text-xs text-white"
                            />
                          </label>
                        </div>
                        <label className="block text-xs text-slate-300">
                          Of vertrek op een vast moment vanaf deze plek
                          <input
                            type="datetime-local"
                            value={wp.departAt || ""}
                            onChange={(e) =>
                              updateWaypoint(wp.id, {
                                departAt: e.target.value,
                                ...(e.target.value ? { restMin: 0 } : {}),
                              })
                            }
                            className="mt-1 w-full rounded border border-slate-600 bg-slate-700 px-2 py-1.5 text-xs text-white"
                          />
                        </label>
                        {wp.departAt && (
                          <button
                            type="button"
                            onClick={() => updateWaypoint(wp.id, { departAt: "" })}
                            className="text-[11px] text-slate-400 underline"
                          >
                            Vaste vertrektijd wissen
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <select
                          value={wp.chargeMode}
                          onChange={(e) => {
                            const mode = e.target.value as WaypointChargeMode;
                            updateWaypoint(wp.id, { chargeMode: mode, charge: mode === "forced" });
                          }}
                          className="bg-slate-700 border border-slate-600 rounded px-2 py-1 text-xs text-white"
                        >
                          <option value="none">Niet laden</option>
                          <option value="auto">Automatisch bepalen</option>
                          <option value="needed">Indien nodig laden</option>
                          <option value="forced">Verplicht laden</option>
                        </select>
                        {wp.chargeMode === "forced" && (
                          <div className="w-full space-y-2 rounded-md border border-blue-500/20 bg-blue-500/5 p-2">
                            <label className="block text-[11px] text-slate-300">
                              Welke Supercharger?
                              <select
                                value={wp.chargerId ?? ""}
                                onChange={(e) =>
                                  updateWaypoint(wp.id, {
                                    chargerId: e.target.value || null,
                                    locked: !!e.target.value,
                                  })
                                }
                                className="mt-1 w-full rounded border border-slate-600 bg-slate-700 px-2 py-1.5 text-xs text-white"
                              >
                                <option value="">Automatisch dichtstbijzijnde bij dit punt</option>
                                {sortedChargers.map((charger) => (
                                  <option
                                    data-no-translate
                                    key={charger.id ?? charger.name}
                                    value={charger.id ?? ""}
                                  >
                                    {charger.name}
                                    {charger.city ? ` · ${charger.city}` : ""}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="block text-[11px] text-slate-300">
                              Laadinstelling
                              <select
                                value={wp.chargePlanMode}
                                onChange={(e) =>
                                  updateWaypoint(wp.id, {
                                    chargePlanMode: e.target.value as "percent" | "minutes",
                                  })
                                }
                                className="mt-1 w-full rounded border border-slate-600 bg-slate-700 px-2 py-1.5 text-xs text-white"
                              >
                                <option value="percent">Laden tot een batterijpercentage</option>
                                <option value="minutes">Laden gedurende een aantal minuten</option>
                              </select>
                            </label>
                            {wp.chargePlanMode === "percent" ? (
                              <label className="flex items-center gap-1.5 text-xs text-slate-300">
                                Laden tot
                                <input
                                  type="number"
                                  min={10}
                                  max={100}
                                  value={wp.chargeTo}
                                  onChange={(e) =>
                                    updateWaypoint(wp.id, {
                                      chargeTo: Math.min(
                                        100,
                                        Math.max(10, Number(e.target.value) || 80),
                                      ),
                                    })
                                  }
                                  className="w-16 rounded border border-slate-600 bg-slate-700 px-2 py-1 text-xs text-white"
                                />
                                %
                              </label>
                            ) : (
                              <label className="flex items-center gap-1.5 text-xs text-slate-300">
                                Laadduur
                                <input
                                  type="number"
                                  min={1}
                                  max={240}
                                  value={wp.chargeMinutes}
                                  onChange={(e) =>
                                    updateWaypoint(wp.id, {
                                      chargeMinutes: Math.max(
                                        1,
                                        Math.min(240, Number(e.target.value) || 1),
                                      ),
                                    })
                                  }
                                  className="w-16 rounded border border-slate-600 bg-slate-700 px-2 py-1 text-xs text-white"
                                />
                                minuten
                              </label>
                            )}
                            <p className="text-[10px] text-slate-400">
                              Bij laden op tijd berekent TeslaNavigation het haalbare eindpercentage
                              met de laadcurve van jouw auto en het vermogen van deze Supercharger.
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ))}

              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => addWaypoint(false)}
                  className="flex items-center justify-center gap-1.5 px-2 py-2 rounded-lg border border-dashed border-slate-600 text-slate-400 hover:text-slate-300 hover:border-slate-500 transition-all text-xs"
                >
                  <Plus size={14} />
                  Via punt
                </button>
                <button
                  onClick={() => addWaypoint(true)}
                  className="flex items-center justify-center gap-1.5 px-2 py-2 rounded-lg border border-dashed border-slate-600 text-slate-400 hover:text-slate-300 hover:border-slate-500 transition-all text-xs"
                >
                  <Plus size={14} />
                  Langs punt
                </button>
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-400 mb-1.5">
                  <Navigation size={13} className="text-red-400" />
                  Bestemming
                </label>
                <PlaceField
                  value={destInput}
                  onChange={(value) => {
                    setDestInput(value);
                    onDestLabelChange(value);
                    const coord = parseCoordinateInput(value);
                    if (coord) {
                      setDestError("");
                      onDestChange(coord);
                    }
                  }}
                  onPick={(s) => {
                    setDestInput(s.label);
                    onDestLabelChange(s.label);
                    setDestError("");
                    onDestChange({ lat: s.lat, lng: s.lng });
                  }}
                  placeholder="Berlijn, winkel, camping of 52.5200, 13.4050"
                  accent="red"
                  disabled={isGeocoding}
                  onFieldBlur={handleDestBlur}
                />
                {destError && <p className="text-red-400 text-xs mt-1">{destError}</p>}
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-xs font-medium text-slate-400">
                    <Car size={13} className="text-slate-300" />
                    Kies je Tesla
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setVehiclePickerExpanded((value) => {
                        if (!value) setVehicleBaseSelection("");
                        return !value;
                      });
                    }}
                    aria-expanded={vehiclePickerExpanded}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/70 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
                  >
                    {vehiclePickerExpanded ? "Inklappen" : "Modellen tonen"}
                    {vehiclePickerExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>
                </div>
                {!vehiclePickerExpanded && (
                  <button
                    type="button"
                    onClick={() => setVehiclePickerExpanded(true)}
                    className="flex w-full items-center gap-3 rounded-lg border border-red-400/40 bg-red-500/10 p-2 text-left"
                  >
                    <div className="flex h-10 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-900/70">
                      {selectedVariant?.imageUrl ? (
                        <img
                          src={selectedVariant.imageUrl}
                          alt={selectedModel}
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <Car size={22} className="text-slate-400" />
                      )}
                    </div>
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold text-white">
                      {selectedModel}
                    </span>
                    <ChevronDown size={15} className="shrink-0 text-slate-400" />
                  </button>
                )}
                {vehiclePickerExpanded && (
                  <div className="space-y-3 rounded-xl border border-slate-700/70 bg-slate-900/60 p-2.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                      1. Kies eerst je Tesla-model
                    </p>
                    <div className="grid grid-cols-2 gap-1.5">
                      {teslaBaseModels.map((base) => {
                        const firstVariant = availableVehicleKeys.find(
                          (key) => baseModelForKey(key) === base,
                        );
                        const image = vehicleModels.find(
                          (vehicle) => vehicleKey(vehicle) === firstVariant,
                        )?.imageUrl;
                        return (
                          <button
                            key={base}
                            type="button"
                            onClick={() => {
                              setVehicleBaseSelection(base);
                            }}
                            className={`group overflow-hidden rounded-lg border text-left transition-all ${vehicleBaseSelection === base ? "border-red-400 bg-red-500/10 ring-1 ring-red-500/30" : "border-slate-700 bg-slate-800/60 hover:border-slate-500"}`}
                          >
                            <div className="flex h-16 items-center justify-center bg-gradient-to-br from-slate-700/70 to-slate-950">
                              {image ? (
                                <img
                                  src={image}
                                  alt={base}
                                  loading="lazy"
                                  className="h-full w-full object-contain p-1"
                                />
                              ) : (
                                <Car className="h-7 w-7 text-slate-500" />
                              )}
                            </div>
                            <div className="px-2 py-1.5 text-xs font-semibold text-white">
                              {base}
                            </div>
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => {
                          onModelChange("Handmatig");
                          onConsumptionModeChange("manual");
                          onManualConsumptionChange(
                            weatherMode === "winter"
                              ? manualWinterConsumption
                              : manualSummerConsumption,
                          );
                          setVehicleBaseSelection("");
                          setVehiclePickerExpanded(false);
                        }}
                        className={`col-span-2 flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left transition-all ${selectedModel === "Handmatig" ? "border-red-400 bg-red-500/10" : "border-slate-700 bg-slate-800/60 hover:border-slate-500"}`}
                      >
                        <Car className="h-6 w-6 shrink-0 text-slate-400" />
                        <span className="text-sm font-semibold text-white">Handmatig</span>
                        <span className="ml-auto text-xs text-slate-400">
                          Eigen voertuiggegevens
                        </span>
                      </button>
                    </div>
                    {vehicleBaseSelection && (
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                          2. Kies de uitvoering
                        </p>
                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          {variantsForBase.map((variantKey) => {
                            const chosen = selectedModel === variantKey;
                            const variantBase = baseModelForKey(variantKey);
                            const variantTrim = canonicalTrimForBase(variantKey, variantBase);
                            const variantData = vehicleModels
                              .filter(
                                (vehicle) =>
                                  vehicle.brand.toLowerCase() === "tesla" &&
                                  baseModelForKey(vehicleKey(vehicle)) === variantBase &&
                                  canonicalTrimForBase(vehicleKey(vehicle), variantBase) ===
                                    variantTrim &&
                                  hasAnyVehicleProfile(vehicle),
                              )
                              .sort((a, b) => (a.yearFrom ?? 2100) - (b.yearFrom ?? 2100))[0];
                            return (
                              <button
                                key={variantKey}
                                type="button"
                                onClick={() => {
                                  onModelChange(variantKey);
                                  setVehiclePickerExpanded(false);
                                }}
                                className={`rounded-lg border px-3 py-2 text-left text-xs transition-all ${chosen ? "border-red-400 bg-red-500/10 text-white" : "border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-500"}`}
                              >
                                <span className="font-semibold">
                                  {variantKey.replace(vehicleBaseSelection, "").trim() ||
                                    vehicleBaseSelection}
                                </span>
                                {variantData?.yearFrom != null && (
                                  <span className="mt-0.5 block text-[10px] text-slate-500">
                                    Profiel vanaf {variantData.yearFrom}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {selectedModel !== "Handmatig" &&
                  (!vehiclePickerExpanded ||
                    (Boolean(vehicleBaseSelection) &&
                      baseModelForKey(selectedModel) === vehicleBaseSelection)) && (
                    <div className="mt-2">
                      <label className="text-[11px] text-slate-400">3. Bouwjaar</label>
                      <input
                        type="number"
                        min={minYear}
                        max={maxYear}
                        value={modelYear}
                        onChange={(e) => onModelYearChange(parseInt(e.target.value) || minYear)}
                        onBlur={(e) => {
                          const y = parseInt(e.target.value) || minYear;
                          onModelYearChange(
                            nearestProfileYear(Math.max(minYear, Math.min(maxYear, y))),
                          );
                        }}
                        className="w-full bg-slate-800/70 border border-slate-600/50 rounded-lg px-2 py-1.5 text-sm text-white"
                      />
                    </div>
                  )}
                {selectedModel !== "Handmatig" &&
                  (!vehiclePickerExpanded ||
                    (Boolean(vehicleBaseSelection) &&
                      baseModelForKey(selectedModel) === vehicleBaseSelection)) &&
                  selectedVariant?.wheelSizes &&
                  selectedVariant.wheelSizes.length > 0 && (
                    <div className="mt-2">
                      <label className="mb-1.5 block text-[11px] font-medium text-slate-400">
                        4. Wielmaat
                      </label>
                      <div
                        className={
                          selectedVariant.wheelSizes.length === 1
                            ? "grid grid-cols-1"
                            : "grid grid-cols-2 gap-1.5"
                        }
                      >
                        {selectedVariant.wheelSizes.map((size) => {
                          const activeSize =
                            wheelSize != null && selectedVariant.wheelSizes.includes(wheelSize)
                              ? wheelSize
                              : (selectedVariant.defaultWheelSize ?? selectedVariant.wheelSizes[0]);
                          const chosen = activeSize === size;
                          return (
                            <button
                              key={size}
                              type="button"
                              onClick={() => onWheelSizeChange(size)}
                              className={`rounded-lg border px-3 py-2 text-left text-xs transition-all ${chosen ? "border-red-400 bg-red-500/10 text-white ring-1 ring-red-500/20" : "border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-500"}`}
                            >
                              <span className="font-semibold">{size} inch</span>
                              {size === selectedVariant.defaultWheelSize && (
                                <span className="ml-1 text-[10px] text-slate-400">Standaard</span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                {selectedVariant &&
                  selectedModel !== "Handmatig" &&
                  (() => {
                    const battery = selectedVariant.usableKWh ?? selectedVariant.batteryKWh ?? null;
                    // If the admin entered a seasonal practice range but did not
                    // separately store consumption, derive the matching consumption
                    // with the exact same +10% range convention used by the planner.
                    // This prevents a populated 2021 profile from showing
                    // "Nog niet ingesteld" while the planner already uses that value.
                    const derivedUseFromRange = (rangeKm: number | null | undefined) =>
                      battery && battery > 0 && rangeKm && rangeKm > 0
                        ? Math.round((battery / (rangeKm * 1.1)) * 100 * 10) / 10
                        : null;
                    const summerUse =
                      selectedVariant.summerConsumptionKWh100 ??
                      selectedVariant.consumptionKWh100 ??
                      derivedUseFromRange(selectedVariant.summerRangeKm);
                    const winterUse =
                      selectedVariant.winterConsumptionKWh100 ??
                      derivedUseFromRange(selectedVariant.winterRangeKm);
                    const seasonalUse = weatherMode === "winter" ? winterUse : summerUse;
                    const maxKw =
                      selectedVariant.maxChargeKw ?? teslaMaxChargeKw[selectedModel] ?? null;
                    const practicalRange =
                      practicalRangeKm > 0
                        ? Math.round(practicalRangeKm)
                        : battery && seasonalUse && seasonalUse > 0
                          ? Math.round((battery / seasonalUse) * 100)
                          : null;
                    return (
                      <div className="mt-2 rounded-lg border border-slate-700/70 bg-slate-800/50 p-2.5">
                        <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                          Specificaties · {modelYear}
                        </div>
                        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                          <div>
                            <span className="text-slate-500">Accu bruikbaar</span>
                            <div className="font-semibold text-white">
                              {battery ? `${battery} kWh` : "Onbekend"}
                            </div>
                          </div>
                          <div>
                            <span className="text-slate-500">Max. laadvermogen auto</span>
                            <div className="font-semibold text-white">
                              {maxKw ? `${maxKw} kW` : "Onbekend"}
                            </div>
                          </div>
                          <div>
                            <span className="text-slate-500">Zomerverbruik</span>
                            <div className="font-semibold text-white">
                              {summerUse ? `${summerUse} kWh/100 km` : "Nog niet ingesteld"}
                            </div>
                          </div>
                          <div>
                            <span className="text-slate-500">Winterverbruik</span>
                            <div className="font-semibold text-white">
                              {winterUse ? `${winterUse} kWh/100 km` : "Nog niet ingesteld"}
                            </div>
                          </div>
                          <div className="col-span-2">
                            <span className="text-slate-500">
                              Praktijkbereik (
                              {trailerEnabled
                                ? "met aanhanger/caravan"
                                : weatherMode === "winter"
                                  ? "winter"
                                  : "zomer"}
                              )
                            </span>
                            <div className="font-semibold text-white">
                              {practicalRange
                                ? `±${practicalRange.toLocaleString("nl-NL")} km`
                                : "Nog niet te berekenen"}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {practicalConsumptionKWh100.toLocaleString("nl-NL", {
                                maximumFractionDigits: 1,
                              })}{" "}
                              kWh/100 km · actuele omstandigheden
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                {selectedModel === "Handmatig" && (
                  <div className="mt-2 space-y-3 rounded-xl border border-cyan-500/25 bg-slate-800/45 p-3">
                    <div>
                      <p className="text-xs font-semibold text-white">
                        Handmatige voertuiginstellingen
                      </p>
                      <p className="mt-0.5 text-[10px] text-slate-400">
                        Vul je eigen praktijkgegevens in. Deze waarden worden gebruikt bij de
                        routeberekening.
                      </p>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-[11px] text-slate-400">
                        Praktijkbereik (km)
                        <input
                          type="number"
                          min={50}
                          max={1500}
                          value={manualRangeKm}
                          onChange={(e) =>
                            onManualRangeChange?.(
                              Math.max(50, Math.min(1500, Number(e.target.value) || 400)),
                            )
                          }
                          className="mt-1 w-full rounded-lg border border-slate-600/50 bg-slate-800/70 px-2 py-1.5 text-sm text-white"
                        />
                      </label>
                      <label className="text-[11px] text-slate-400">
                        Max. laadsnelheid (kW)
                        <input
                          type="number"
                          min={11}
                          max={500}
                          value={manualSpeedKw}
                          onChange={(e) =>
                            onManualSpeedChange?.(
                              Math.max(11, Math.min(500, Number(e.target.value) || 250)),
                            )
                          }
                          className="mt-1 w-full rounded-lg border border-slate-600/50 bg-slate-800/70 px-2 py-1.5 text-sm text-white"
                        />
                      </label>
                      <label className="text-[11px] text-slate-400">
                        Zomerverbruik (kWh/100 km)
                        <input
                          type="number"
                          min={5}
                          max={60}
                          step={0.1}
                          value={manualSummerConsumption}
                          onChange={(e) => {
                            const value = Math.max(5, Math.min(60, Number(e.target.value) || 17));
                            setManualSummerConsumption(value);
                            if (weatherMode === "summer") {
                              onConsumptionModeChange("manual");
                              onManualConsumptionChange(value);
                            }
                          }}
                          className="mt-1 w-full rounded-lg border border-slate-600/50 bg-slate-800/70 px-2 py-1.5 text-sm text-white"
                        />
                      </label>
                      <label className="text-[11px] text-slate-400">
                        Winterverbruik (kWh/100 km)
                        <input
                          type="number"
                          min={5}
                          max={60}
                          step={0.1}
                          value={manualWinterConsumption}
                          onChange={(e) => {
                            const value = Math.max(5, Math.min(60, Number(e.target.value) || 22));
                            setManualWinterConsumption(value);
                            if (weatherMode === "winter") {
                              onConsumptionModeChange("manual");
                              onManualConsumptionChange(value);
                            }
                          }}
                          className="mt-1 w-full rounded-lg border border-slate-600/50 bg-slate-800/70 px-2 py-1.5 text-sm text-white"
                        />
                      </label>
                    </div>
                    <label className="block text-[11px] text-slate-400">
                      Actief verbruik voor deze route (kWh/100 km)
                      <input
                        type="number"
                        min={5}
                        max={60}
                        step={0.1}
                        value={manualConsumptionKWh100}
                        onChange={(e) => {
                          onConsumptionModeChange("manual");
                          onManualConsumptionChange(
                            Math.max(5, Math.min(60, Number(e.target.value) || 17)),
                          );
                        }}
                        className="mt-1 w-full rounded-lg border border-slate-600/50 bg-slate-800/70 px-2 py-1.5 text-sm text-white"
                      />
                    </label>
                  </div>
                )}
                {new RegExp("model\\s*(s|x)", "i").test(selectedModel) && modelYear <= 2022 && (
                  <div className="mt-2 space-y-2 rounded-lg border border-slate-700/60 bg-slate-800/40 p-2.5">
                    <p className="text-xs font-semibold text-white">Heb je een CCS-adapter?</p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => onCcsAdapterChange(true)}
                        className={`rounded-lg border px-3 py-2 text-xs font-semibold ${hasCcsAdapter ? "border-green-500 bg-green-500/10 text-green-300" : "border-slate-600 bg-slate-800 text-slate-300"}`}
                      >
                        Ja
                      </button>
                      <button
                        type="button"
                        onClick={() => onCcsAdapterChange(false)}
                        className={`rounded-lg border px-3 py-2 text-xs font-semibold ${!hasCcsAdapter ? "border-amber-500 bg-amber-500/10 text-amber-300" : "border-slate-600 bg-slate-800 text-slate-300"}`}
                      >
                        Nee
                      </button>
                    </div>
                    {hasCcsAdapter ? (
                      <p className="text-[10px] text-green-300">
                        Je kunt ook laden bij CCS-Superchargers.
                      </p>
                    ) : (
                      <p className="text-[10px] text-amber-300">
                        Je kunt alleen laden bij Type 2 (V2)-Superchargers. CCS-Superchargers worden
                        overgeslagen.
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-400 mb-1.5">
                  <Battery size={13} className="text-green-400" />
                  Startbatterij: {batteryPercent}%
                </label>
                <input
                  type="range"
                  min={1}
                  max={100}
                  value={batteryPercent}
                  onChange={(e) => onBatteryChange(parseInt(e.target.value))}
                  className="w-full h-1.5 bg-slate-700 rounded-full appearance-none cursor-pointer accent-green-500"
                />
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-400 mb-1.5">
                  <Gauge size={13} className="text-blue-400" />
                  Opladen tot: {chargeTarget}%
                </label>
                <input
                  type="range"
                  min={50}
                  max={100}
                  value={chargeTarget}
                  onChange={(e) => onChargeTargetChange(parseInt(e.target.value))}
                  className="w-full h-1.5 bg-slate-700 rounded-full appearance-none cursor-pointer accent-blue-500"
                />
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-400 mb-1.5">
                  <Gauge size={13} className="text-amber-400" />
                  Aankomst bij Supercharger: {chargerArrivalTarget}%
                </label>
                <input
                  type="range"
                  min={5}
                  max={40}
                  value={chargerArrivalTarget}
                  onChange={(e) => onChargerArrivalTargetChange(parseInt(e.target.value))}
                  className="w-full h-1.5 bg-slate-700 rounded-full appearance-none cursor-pointer accent-amber-500"
                />
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-400 mb-1.5">
                  <MapPin size={13} className="text-red-400" />
                  Aankomst: {arrivalTarget}%
                </label>
                <input
                  type="range"
                  min={1}
                  max={100}
                  value={arrivalTarget}
                  onChange={(e) => onArrivalTargetChange(parseInt(e.target.value))}
                  className="w-full h-1.5 bg-slate-700 rounded-full appearance-none cursor-pointer accent-red-500"
                />
              </div>

              {/* Verbruik: automatisch of handmatig */}
              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-400 mb-1.5">
                  <Gauge size={13} className="text-emerald-400" />
                  Verbruik
                </label>
                <div className="grid grid-cols-2 gap-1">
                  {(["auto", "manual"] as const).map((m) => (
                    <button
                      key={m}
                      onClick={() => onConsumptionModeChange(m)}
                      className={`px-2 py-1.5 rounded text-[11px] font-medium transition-all ${
                        consumptionMode === m
                          ? "bg-emerald-600 text-white"
                          : "bg-slate-800 text-slate-400 hover:bg-slate-700"
                      }`}
                    >
                      {m === "auto" ? "Automatisch" : "Handmatig"}
                    </button>
                  ))}
                </div>
                <div className="mt-2 rounded-xl border border-white/10 bg-slate-800/40 p-3">
                  <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Vertrek
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[11px] text-slate-400">
                      Datum
                      <input
                        type="date"
                        min={new Date().toISOString().slice(0, 10)}
                        max={new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10)}
                        value={tripDate}
                        onChange={(e) => onTripDateChange(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-600/50 bg-slate-800/70 px-2 py-1.5 text-sm text-white"
                      />
                    </label>
                    <label className="text-[11px] text-slate-400">
                      Tijd
                      <input
                        type="time"
                        value={departTime}
                        onChange={(e) => onDepartTimeChange(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-600/50 bg-slate-800/70 px-2 py-1.5 text-sm text-white"
                      />
                    </label>
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    {tripDate || departTime
                      ? "Deze vertrektijd wordt gebruikt voor de routeplanning."
                      : "Leeg = nu vertrekken."}
                  </p>
                  {(tripDate || departTime) && (
                    <button
                      type="button"
                      onClick={() => {
                        onTripDateChange("");
                        onDepartTimeChange("");
                      }}
                      className="mt-1 text-[11px] text-slate-400 underline"
                    >
                      Nu vertrekken
                    </button>
                  )}
                </div>
                {consumptionMode === "manual" ? (
                  <div className="mt-2 space-y-2">
                    {/* Weather */}
                    <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1.5">
                        Weer
                      </label>
                      <div className="grid grid-cols-3 gap-1">
                        {[
                          { mode: "summer" as WeatherMode, label: "Zomer", icon: Sun },
                          { mode: "winter" as WeatherMode, label: "Winter", icon: CloudSnow },
                          { mode: "fog" as WeatherMode, label: "Mist", icon: CloudSnow },
                        ].map(({ mode, label, icon: Icon }) => (
                          <button
                            key={mode}
                            onClick={() => onWeatherModeChange(mode)}
                            className={`flex items-center justify-center gap-1 px-2 py-2 rounded-lg border text-xs font-medium transition-all ${
                              weatherMode === mode
                                ? "bg-blue-500/20 border-blue-500/50 text-blue-300"
                                : "bg-slate-800/50 border-slate-600/50 text-slate-400 hover:text-slate-300"
                            }`}
                          >
                            <Icon size={14} />
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Time of day (dag / nacht) — separate from season */}
                    <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1.5">
                        Tijd van de dag
                      </label>
                      <div className="grid grid-cols-3 gap-1">
                        {[
                          { mode: "day" as TimeMode, label: "Dag", icon: Sun },
                          { mode: "night" as TimeMode, label: "Nacht", icon: Moon },
                        ].map(({ mode, label, icon: Icon }) => (
                          <button
                            key={mode}
                            onClick={() => onTimeModeChange(mode)}
                            className={`flex items-center justify-center gap-1 px-2 py-2 rounded-lg border text-xs font-medium transition-all ${
                              timeMode === mode
                                ? "bg-indigo-500/20 border-indigo-500/50 text-indigo-300"
                                : "bg-slate-800/50 border-slate-600/50 text-slate-400 hover:text-slate-300"
                            }`}
                          >
                            <Icon size={14} />
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          ["tempC", "Temp (°C)", 1],
                          ["windMs", "Wind (m/s)", 1],
                          ["precipitationMm", "Regen (mm/u)", 0.1],
                        ] as const
                      ).map(([k, label, step]) => (
                        <div key={k}>
                          <label className="text-[11px] text-slate-400">{label}</label>
                          <input
                            type="number"
                            step={step}
                            placeholder="verwachting"
                            value={manualWeather[k] ?? ""}
                            onChange={(e) =>
                              onManualWeatherChange({
                                ...manualWeather,
                                [k]: e.target.value === "" ? undefined : parseFloat(e.target.value),
                              })
                            }
                            className="w-full bg-slate-800/70 border border-slate-600/50 rounded-lg px-2 py-1.5 text-sm text-white placeholder:text-slate-500"
                          />
                        </div>
                      ))}
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-400">
                        Verbruik (kWh/100 km) — leeg = berekend uit weer
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={60}
                        step={0.5}
                        placeholder="automatisch"
                        value={manualConsumptionKWh100 > 0 ? manualConsumptionKWh100 : ""}
                        onChange={(e) => onManualConsumptionChange(parseFloat(e.target.value) || 0)}
                        className="w-full bg-slate-800/70 border border-slate-600/50 rounded-lg px-2 py-1.5 text-sm text-white placeholder:text-slate-500"
                      />
                    </div>
                    {autoConsumptionKWh100 !== null && manualConsumptionKWh100 <= 0 && (
                      <p className="text-[11px] text-slate-400">
                        Berekend verbruik:{" "}
                        <span className="text-emerald-300 font-medium">
                          {autoConsumptionKWh100.toFixed(1)} kWh/100 km
                        </span>
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="mt-2 text-[11px] text-slate-400 space-y-0.5">
                    {autoConsumptionKWh100 !== null && (
                      <p>
                        Geschat verbruik:{" "}
                        <span className="text-emerald-300 font-medium">
                          {autoConsumptionKWh100.toFixed(1)} kWh/100 km
                        </span>
                      </p>
                    )}
                    {routeWeather && (
                      <p>
                        Weer langs route: {routeWeather.tempC}°C, wind {routeWeather.windMs} m/s
                        {routeWeather.precipitationMm > 0.05
                          ? `, regen ${routeWeather.precipitationMm} mm`
                          : ""}
                        {routeWeather.snowfallCm > 0.05
                          ? `, sneeuw ${routeWeather.snowfallCm} cm`
                          : ""}
                        {routeWeather.fogFraction > 0.05 ? ", mist" : ""}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Energieoverzicht + advies */}
              {energySummary && (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-[11px] text-slate-300 space-y-0.5">
                  <p className="font-semibold text-emerald-300 text-xs mb-1">Energieoverzicht</p>
                  <p>Verbruik: {energySummary.kWh100.toFixed(1)} kWh/100 km</p>
                  <p>Verbruikt: {energySummary.usedKWh.toFixed(1)} kWh</p>
                  <p>Bijgeladen: {energySummary.chargedKWh.toFixed(1)} kWh</p>
                </div>
              )}
              {routeAdvice.length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[11px] text-amber-100 space-y-2">
                  <p className="font-semibold text-xs">Route niet mogelijk met deze instellingen</p>
                  <p className="text-amber-200/80">
                    Pas een instelling hieronder aan. Daarna kun je de route opnieuw berekenen.
                  </p>
                  {routeAdvice.map((tip, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between gap-2 rounded-md bg-slate-950/30 p-2"
                    >
                      <span className="flex-1">{tip}</span>
                      {i === 3 ? (
                        <span className="shrink-0 text-[10px] text-amber-200">
                          Voeg laadstop toe
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onApplyRouteAdvice(i)}
                          className="shrink-0 rounded-md border border-amber-300/30 bg-amber-300/10 px-2 py-1 font-semibold text-amber-100 hover:bg-amber-300/20"
                        >
                          Toepassen
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Min charger speed — show orange warning when car can't use 250kW */}
              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-400 mb-1.5">
                  <Zap size={13} className="text-blue-400" />
                  Minimale laadsnelheid
                </label>
                <div className="grid grid-cols-6 gap-1">
                  {MIN_SPEEDS.map((s) => {
                    const carMax =
                      selectedVariant?.maxChargeKw ?? teslaMaxChargeKw[selectedModel] ?? 250;
                    const tooFast = s > carMax;
                    const selected = minChargerSpeedKw === s;
                    return (
                      <button
                        key={s}
                        onClick={() => onMinChargerSpeedChange(s)}
                        title={tooFast ? `${selectedModel} laadt max ${carMax}kW` : undefined}
                        className={`px-1 py-1.5 rounded text-[11px] font-medium transition-all ${
                          selected
                            ? tooFast
                              ? "bg-amber-500 text-white"
                              : "bg-blue-600 text-white"
                            : tooFast
                              ? "bg-amber-500/15 text-amber-400 hover:bg-amber-500/25 border border-amber-500/30"
                              : "bg-slate-800 text-slate-400 hover:bg-slate-700"
                        }`}
                      >
                        {s === 0 ? "Alle" : `${s}+`}
                      </button>
                    );
                  })}
                </div>
                {(() => {
                  const carMax =
                    selectedVariant?.maxChargeKw ?? teslaMaxChargeKw[selectedModel] ?? 250;
                  return carMax < 250 ? (
                    <p className="text-[10px] text-amber-400/80 mt-1">
                      ⚠ {selectedModel} laadt max {carMax}kW
                    </p>
                  ) : null;
                })()}
                <label className="mt-2 flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={avoidLowSpeed}
                    onChange={(e) => onAvoidLowSpeedChange(e.target.checked)}
                    className="accent-blue-500"
                  />
                  Lage laadsnelheid vermijden
                </label>
                <label className="mt-1.5 flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={avoidParkingFee}
                    onChange={(e) => onAvoidParkingFeeChange(e.target.checked)}
                    className="accent-blue-500"
                  />
                  Parkeerkosten vermijden
                </label>
                <label className="mt-1.5 flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={requireAccessibleStalls}
                    onChange={(e) => onRequireAccessibleStallsChange(e.target.checked)}
                    className="accent-blue-500"
                  />
                  Houd rekening met invalidenplek
                </label>
                {requireAccessibleStalls && (
                  <p className="ml-6 mt-1 text-[10px] text-sky-300/80">
                    De routeplanner probeert eerst Superchargers met een bevestigde invalidenplek.
                    Lukt de route daarmee niet, dan kiest hij automatisch een geschikte Supercharger
                    zonder invalidenplek.
                  </p>
                )}
                <label className="mt-1.5 flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={avoidNonTeslaOperators}
                    onChange={(e) => onAvoidNonTeslaOperatorsChange(e.target.checked)}
                    className="accent-blue-500"
                  />
                  Laden bij Superchargers met een andere exploitant vermijden
                </label>
              </div>

              {!tripDate &&
                !departTime &&
                (trafficFilesEnabled ? (
                  <>
                    <label className="flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-800/40 p-3 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={onlineTraffic}
                        onChange={(e) => onOnlineTrafficChange(e.target.checked)}
                        className="accent-green-500"
                      />
                      Files meenemen in routeberekening
                    </label>
                    {trafficFilesStatus && (
                      <p className="ml-6 text-[10px] leading-relaxed text-amber-300">
                        {trafficFilesStatus}
                      </p>
                    )}
                  </>
                ) : (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 p-3 text-xs text-slate-200">
                    <div className="font-semibold">Files meenemen in routeberekening</div>
                    <div className="mt-1 font-semibold text-amber-300">
                      Functie Niet Beschikbaar
                    </div>
                    {trafficFilesReason?.trim() && (
                      <p className="mt-1 text-slate-300">{trafficFilesReason}</p>
                    )}
                  </div>
                ))}
              <div className="rounded-lg border border-slate-700/60 bg-slate-800/40 p-3 space-y-1.5">
                {tollFeatureEnabled === false ? (
                  <div className="text-xs text-slate-200">
                    <div className="font-semibold">Tolgeld berekenen</div>
                    <div className="mt-1 font-semibold text-amber-300">
                      Functie Niet Beschikbaar
                    </div>
                    {tollFeatureReason?.trim() && (
                      <p className="mt-1 text-slate-300">{tollFeatureReason}</p>
                    )}
                  </div>
                ) : (
                  <>
                    <label className="flex items-center gap-2 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={calculateTolls}
                        onChange={(e) => onCalculateTollsChange(e.target.checked)}
                        className="accent-amber-500"
                      />
                      Tolgeld berekenen
                    </label>
                    <p className="ml-6 text-[10px] leading-relaxed text-slate-500">
                      Neemt beschikbare tolramingen mee in de totale routekosten. Niet iedere tolweg
                      levert een prijs op; onbekende bedragen worden als onbekend weergegeven.
                    </p>
                  </>
                )}
              </div>

              {/* Aanhanger / caravan */}
              <div>
                <button
                  onClick={() => {
                    const enabling = !trailerEnabled;
                    onTrailerChange(enabling, trailerLoss);
                    if (enabling) onPreferTrailerFriendlyChange(true);
                  }}
                  className={`w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border transition-all text-sm font-medium ${
                    trailerEnabled
                      ? "bg-amber-500/20 border-amber-500/50 text-amber-300"
                      : "bg-slate-800/50 border-slate-600/50 text-slate-400 hover:text-slate-300"
                  }`}
                >
                  <Truck size={16} />
                  {trailerEnabled
                    ? trailerKind === "caravan"
                      ? "Caravan"
                      : "Aanhanger"
                    : "Aanhanger / caravan"}
                </button>
                {trailerEnabled && (
                  <>
                    <div className="mt-2 space-y-2">
                      <label className="flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-800/40 p-3 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={preferTrailerFriendly}
                          onChange={(e) => onPreferTrailerFriendlyChange(e.target.checked)}
                          className="accent-blue-500"
                        />
                        Houd rekening met aanhangervriendelijke Superchargers
                      </label>
                    </div>
                    <div className="mt-2 bg-slate-800/60 border border-slate-700 rounded-lg p-3 space-y-2">
                      <div className="grid grid-cols-2 gap-1">
                        {(["trailer", "caravan"] as const).map((k) => (
                          <button
                            key={k}
                            onClick={() => setTrailerKind(k)}
                            className={`px-2 py-1.5 rounded text-[11px] font-medium ${trailerKind === k ? "bg-amber-600 text-white" : "bg-slate-800 text-slate-400"}`}
                          >
                            {k === "trailer" ? "Aanhanger" : "Caravan"}
                          </button>
                        ))}
                      </div>
                      <div
                        className={`grid gap-2 ${trailerKind === "caravan" ? "grid-cols-3" : "grid-cols-1"}`}
                      >
                        <div>
                          <label className="text-[11px] text-slate-400">Gewicht (kg)</label>
                          <input
                            type="number"
                            min={50}
                            max={3500}
                            value={trailerWeight}
                            onChange={(e) => setTrailerWeight(parseInt(e.target.value) || 0)}
                            className="w-full bg-slate-800/70 border border-slate-600/50 rounded-lg px-2 py-1.5 text-sm text-white"
                          />
                        </div>
                        {trailerKind === "caravan" && (
                          <>
                            <div>
                              <label className="text-[11px] text-slate-400">Breedte (m)</label>
                              <input
                                type="number"
                                step={0.1}
                                min={1}
                                max={2.6}
                                value={caravanWidth}
                                onChange={(e) => setCaravanWidth(parseFloat(e.target.value) || 0)}
                                className="w-full bg-slate-800/70 border border-slate-600/50 rounded-lg px-2 py-1.5 text-sm text-white"
                              />
                            </div>
                            <div>
                              <label className="text-[11px] text-slate-400">Hoogte (m)</label>
                              <input
                                type="number"
                                step={0.1}
                                min={1}
                                max={4}
                                value={caravanHeight}
                                onChange={(e) => setCaravanHeight(parseFloat(e.target.value) || 0)}
                                className="w-full bg-slate-800/70 border border-slate-600/50 rounded-lg px-2 py-1.5 text-sm text-white"
                              />
                            </div>
                          </>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Extra verbruik door{" "}
                        {trailerKind === "caravan" ? "gewicht en wind" : "gewicht"}: ongeveer{" "}
                        <span className="text-amber-300 font-medium">
                          {Math.round((trailerLoss / (100 - trailerLoss)) * 100)}% meer
                        </span>
                      </p>
                    </div>
                  </>
                )}
              </div>

              <div className="bg-slate-800/50 rounded-lg px-3 py-2 border border-slate-700/50">
                <div className="text-xs text-slate-400">
                  {autoConsumptionKWh100 !== null ? "Verwachte actieradius" : "Actieradius"}
                </div>
                <div className="text-lg font-bold text-white">{Math.round(availableRange)} km</div>
                <div className="text-[10px] text-slate-500">
                  {autoConsumptionKWh100 !== null
                    ? `Weer en vertrektijd verwerkt · ${practicalConsumptionKWh100.toFixed(1)} kWh/100 km`
                    : "Vul een startlocatie in voor de weerberekening"}
                </div>
              </div>

              <button
                onClick={onCalculate}
                disabled={isCalculating || isGeocoding}
                className="w-full bg-blue-600 hover:bg-blue-500 disabled:bg-blue-600/50 disabled:cursor-not-allowed text-white font-semibold py-2.5 rounded-lg transition-all text-sm shadow-lg shadow-blue-600/20"
              >
                <span className="flex items-center justify-center gap-2">
                  {(isCalculating || isGeocoding) && (
                    <LoaderCircle size={16} className="animate-spin" />
                  )}
                  {isCalculating
                    ? `Route berekenen · ${calculationProgress}%`
                    : isGeocoding
                      ? "Locatie zoeken…"
                      : "Route berekenen"}
                </span>
              </button>
              {isCalculating && (
                <div
                  className="-mt-2 h-1.5 overflow-hidden rounded-full bg-slate-800"
                  role="progressbar"
                  aria-valuenow={calculationProgress}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className="h-full rounded-full bg-blue-500 transition-[width] duration-300 ease-out"
                    style={{ width: `${calculationProgress}%` }}
                  />
                </div>
              )}

              {hasRoute && (
                <button
                  onClick={onStartNavigation}
                  className={`w-full flex items-center justify-center gap-2 py-2.5 rounded-lg font-semibold transition-all text-sm ${
                    isNavigating
                      ? "bg-green-600 text-white"
                      : "bg-green-500/20 border border-green-500/40 text-green-400 hover:bg-green-500/30"
                  }`}
                >
                  <Compass size={18} />
                  {isNavigating ? "Stop navigatie" : "Start navigatie"}
                </button>
              )}

              {totalDistanceKm !== null &&
                Number.isFinite(totalDistanceKm) &&
                totalDistanceKm > 0 &&
                totalDistanceKm <= 50000 && (
                  <div className="space-y-2 pt-1">
                    <div className="grid grid-cols-2 gap-2">
                      <div className="bg-slate-800/50 rounded-lg px-3 py-2 border border-slate-700/50">
                        <div className="text-[10px] text-slate-500 uppercase tracking-wider">
                          Afstand
                        </div>
                        <div className="text-base font-bold text-white">{totalDistanceKm} km</div>
                      </div>
                      <div className="bg-slate-800/50 rounded-lg px-3 py-2 border border-slate-700/50">
                        <div className="text-[10px] text-slate-500 uppercase tracking-wider">
                          Tijd
                        </div>
                        <div className="text-base font-bold text-white">
                          {formatTime(totalTimeMin ?? 0)}
                        </div>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="bg-slate-800/50 rounded-lg px-3 py-2 border border-slate-700/50">
                        <div className="text-[10px] text-slate-500 uppercase tracking-wider">
                          Oplaadstops
                        </div>
                        <div className="text-base font-bold text-white">{chargingStopsCount}</div>
                      </div>
                      {arrivalPercent !== null && (
                        <div className="bg-slate-800/50 rounded-lg px-3 py-2 border border-slate-700/50">
                          <div className="text-[10px] text-slate-500 uppercase tracking-wider">
                            Aankomst
                          </div>
                          <div className="text-base font-bold text-white">{arrivalPercent}%</div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

              <div className="text-[10px] text-slate-500 pt-2 border-t border-slate-800">
                {isLoadingChargers
                  ? "Laden van Superchargers..."
                  : `${superchargersCount} Superchargers geladen`}
                {lastAvailabilityUpdate && (
                  <div className="mt-1">
                    Beschikbaarheid: {new Date(lastAvailabilityUpdate).toLocaleTimeString("nl-NL")}
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
