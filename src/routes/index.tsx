import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, useCallback, useEffect, useRef, useMemo } from "react";
import { useServerFn } from "@tanstack/react-start";
import EvMap from "@/components/EvMap";
import InputPanel, { type PlannedWaypoint } from "@/components/InputPanel";
import {
  estimateConsumption,
  defaultModelConsumptionKWh100,
  needsCcsAdapter,
  type RouteWeather,
} from "@/lib/energy";
import { fetchRouteWeather } from "@/lib/weather";
import ChargingStops, { parkingCost } from "@/components/ChargingStops";
import { estimateChargingCost } from "@/lib/charging-cost";
import NavigationPanel from "@/components/NavigationPanel";
import { speedConsumptionFactor } from "@/lib/navigation-utils";
import ChargingScreen from "@/components/ChargingScreen";
import { AccountMenu } from "@/components/AccountMenu";
import { LanguageSwitcher, changeLanguage } from "@/components/LanguageProvider";
import {
  getMySavedRoute,
  saveMyRoute,
  getMyAccountSettings,
  listMyChargerFavorites,
  setMyChargerFavorite,
  createMyNotificationEvents,
  listMyVehicles,
} from "@/lib/account.functions";
import { getCurrentUser } from "@/lib/auth.functions";
import { listPublishedVehicleModels } from "@/lib/admin.functions";
import {
  getWinterSportsMode,
  getHolidayPeriodMode,
  getSiteFeatureSettings,
  type SiteFeatureSettings,
} from "@/lib/tesla.functions";
import { selectVehicleYearSpec, vehicleKey, type VehicleModel } from "@/lib/vehicle-types";

const hasSupabaseBrowserConfig = Boolean(
  import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
);
import {
  cacheSavedRouteRow,
  getCachedSavedRouteRow,
  saveLocalRoute,
  type LocalRoute,
} from "@/lib/local-store";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import {
  Bookmark,
  History,
  SlidersHorizontal,
  AlertTriangle,
  Loader2,
  Navigation as NavigationIcon,
} from "lucide-react";
import ChargerFilters from "@/components/ChargerFilters";
import ReportChargerDialog, { type ReportTarget } from "@/components/ReportChargerDialog";
import OwnerPanel from "@/components/OwnerPanel";
import ChargerCompareDialog from "@/components/ChargerCompareDialog";
import SuperchargerLab from "@/components/SuperchargerLab";
import SplashScreen from "@/components/SplashScreen";
import { useCurrencyContext } from "@/lib/system-currency";
import {
  Supercharger,
  ChargingStop,
  RouteResult,
  WeatherMode,
  TimeMode,
  teslaModels,
  teslaBatteryKWh,
  defaultChargerFilters,
  type ChargerFilterState,
} from "@/lib/tesla-types";
import {
  getAvailableRange,
  calculateChargingStopsWithAccessibilityPreference,
  calculateChargeDuration,
  parseMaxSpeed,
  effectiveChargeSpeedKw,
  distanceToRoute,
  distanceToRouteNear,
  passesCorridor,
  projectOntoRoute,
  projectOntoRouteNear,
  haversineDistance,
  isChargerOperationalAt,
  matchesChargerFilters,
  elevationConsumptionMultiplier,
  fetchElevationProfile,
} from "@/lib/tesla-utils";
import {
  fetchTrafficRoutes,
  fetchRouteTollEstimate,
  fetchRouteIncidents,
  type RouteTollEstimate,
  type RouteIncident,
} from "@/lib/traffic.functions";
import { getTrafficForecastAt, isSnowRegion } from "@/lib/traffic-forecast";
import { searchFerrySailings } from "@/lib/ferry.functions";

import {
  mapCloudSuperchargers,
  readCachedPublicSuperchargers,
  writeCachedPublicSuperchargers,
} from "@/lib/local-superchargers";
import { findThirdPartyCcsChargersAlongRoute, lookupThirdPartyCharger } from "@/lib/third-party";

const normalizeTeslaModelName = (value: string) =>
  value
    .replace(/^\s*Tesla\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();

export const Route = createFileRoute("/")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Tesla Routeplanner" },
      {
        name: "description",
        content:
          "Plan je Tesla rit met automatische Supercharger stops, live beschikbaarheid en navigatie.",
      },
      { property: "og:title", content: "Tesla Routeplanner" },
      {
        property: "og:description",
        content:
          "Plan je Tesla rit met automatische Supercharger stops, live beschikbaarheid en navigatie.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Index,
});

interface RouteStep {
  distance: number;
  duration: number;
  instruction: string;
  name: string;
  mode?: string;
  maneuver: {
    type: string;
    modifier?: string;
    exit?: number;
    location: [number, number];
  };
}

/** Normalize untrusted routing-provider instructions before they enter React state.
 * Public OSRM/Valhalla endpoints can return incomplete maneuver objects; every
 * downstream navigation component expects a complete, finite location.
 */
function normalizeRouteSteps(rawSteps: unknown, coordinates: [number, number][]): RouteStep[] {
  if (!Array.isArray(rawSteps) || coordinates.length === 0) return [];
  return rawSteps.flatMap((raw): RouteStep[] => {
    if (!raw || typeof raw !== "object") return [];
    const step = raw as Record<string, any>;
    const rawLocation = step.maneuver?.location;
    const location: [number, number] =
      Array.isArray(rawLocation) &&
      rawLocation.length >= 2 &&
      Number.isFinite(rawLocation[0]) &&
      Number.isFinite(rawLocation[1]) &&
      Math.abs(rawLocation[0]) <= 180 &&
      Math.abs(rawLocation[1]) <= 90
        ? [rawLocation[0], rawLocation[1]]
        : coordinates[0];
    const distance = Number(step.distance);
    const duration = Number(step.duration);
    return [
      {
        distance: Number.isFinite(distance) && distance >= 0 ? distance : 0,
        duration: Number.isFinite(duration) && duration >= 0 ? duration : 0,
        instruction: typeof step.instruction === "string" ? step.instruction : "",
        name: typeof step.name === "string" ? step.name : "",
        ...(typeof step.mode === "string" ? { mode: step.mode } : {}),
        maneuver: {
          type:
            step.maneuver?.type === "rotary"
              ? "roundabout"
              : typeof step.maneuver?.type === "string"
                ? step.maneuver.type
                : "continue",
          ...(typeof step.maneuver?.modifier === "string"
            ? { modifier: step.maneuver.modifier }
            : {}),
          ...(Number.isInteger(step.maneuver?.exit) && step.maneuver.exit > 0
            ? { exit: step.maneuver.exit }
            : {}),
          location,
        },
      },
    ];
  });
}

function polylineRoadDistanceKm(
  coordinates: [number, number][],
  ferrySegments: { startIndex: number; endIndex: number }[] = [],
): number {
  let total = 0;
  for (let index = 1; index < coordinates.length; index += 1) {
    if (
      ferrySegments.some(
        (segment) => index - 1 >= segment.startIndex && index - 1 < segment.endIndex,
      )
    )
      continue;
    const [aLng, aLat] = coordinates[index - 1];
    const [bLng, bLat] = coordinates[index];
    total += haversineDistance(aLat, aLng, bLat, bLng);
  }
  return total;
}

function detectFerrySegments(route: RouteResult, steps: RouteStep[]): RouteResult {
  const isFerryStep = (step: RouteStep) =>
    /ferry|boat|ship|veerboot|fähre/i.test(
      [step.mode, step.name, step.instruction, step.maneuver?.type].filter(Boolean).join(" "),
    );
  const nearestIndex = (location: [number, number]) => {
    let bestIndex = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    route.coordinates.forEach(([lng, lat], index) => {
      const distance = haversineDistance(location[1], location[0], lat, lng);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    });
    return bestIndex;
  };
  const cumulativeKm = (endIndex: number) => {
    let total = 0;
    for (let index = 1; index <= endIndex && index < route.coordinates.length; index += 1) {
      const [aLng, aLat] = route.coordinates[index - 1];
      const [bLng, bLat] = route.coordinates[index];
      total += haversineDistance(aLat, aLng, bLat, bLng);
    }
    return total;
  };
  const ferrySteps = steps
    .map((step, index) => ({ step, index }))
    .filter(
      ({ step }) =>
        isFerryStep(step) &&
        Array.isArray(step?.maneuver?.location) &&
        step.maneuver.location.length >= 2 &&
        Number.isFinite(step.maneuver.location[0]) &&
        Number.isFinite(step.maneuver.location[1]),
    );
  if (ferrySteps.length === 0) return route;
  const ferrySegments = ferrySteps
    .map(({ step, index }) => {
      const startIndex = nearestIndex(step.maneuver.location);
      const nextRoadStep = steps
        .slice(index + 1)
        .find(
          (candidate) => !isFerryStep(candidate) && Array.isArray(candidate?.maneuver?.location),
        );
      const endIndex = nextRoadStep
        ? nearestIndex(nextRoadStep.maneuver.location)
        : route.coordinates.length - 1;
      const duration = Number(step.duration);
      return {
        startIndex,
        endIndex: Math.min(route.coordinates.length - 1, Math.max(startIndex + 1, endIndex)),
        routeKm: cumulativeKm(startIndex),
        durationMin: Number.isFinite(duration) && duration > 0 ? duration / 60 : 0,
        label: step.name?.trim() || step.instruction?.trim() || "Veerboot",
      };
    })
    .filter((segment) => segment.endIndex > segment.startIndex);
  if (ferrySegments.length === 0) return route;
  // Bereken de zeekilometers uit de werkelijke polyline, ook als de router
  // bij de ferry-manoeuvre geen afstandswaarde teruggeeft.
  const ferryDistanceKm = ferrySegments.reduce((sum, segment) => {
    let distance = 0;
    for (let index = segment.startIndex + 1; index <= segment.endIndex; index += 1) {
      const [aLng, aLat] = route.coordinates[index - 1];
      const [bLng, bLat] = route.coordinates[index];
      distance += haversineDistance(aLat, aLng, bLat, bLng);
    }
    return sum + distance;
  }, 0);
  return {
    ...route,
    totalDistanceKm: polylineRoadDistanceKm(route.coordinates, ferrySegments),
    ferrySegments,
  };
}

interface RouteLeg {
  steps: RouteStep[];
}

interface OSRMRoute {
  geometry: { coordinates: [number, number][] };
  distance: number;
  duration: number;
  legs?: RouteLeg[];
}

/**
 * Wereldwijde reserve-router voor gebieden waar de twee OSRM-diensten geen
 * route teruggeven. De openbare Valhalla-demo gebruikt een volledige OSM-
 * planeetgrafiek; deze wordt alleen als fallback aangeroepen.
 */
async function fetchValhallaRoutes(
  points: [number, number][],
  alternatives = 0,
  avoidMotorway = false,
  timeoutMs = 15000,
): Promise<{ route: RouteResult; steps: RouteStep[] }[]> {
  if (points.length < 2) return [];
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch("https://valhalla1.openstreetmap.de/route", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Client-Id": "TeslaNavigation/1.0 (https://teslanavigation.milantuin12.workers.dev)",
      },
      body: JSON.stringify({
        locations: points.map(([lon, lat]) => ({ lat, lon })),
        costing: "auto",
        ...(avoidMotorway ? { costing_options: { auto: { use_highways: 0 } } } : {}),
        units: "km",
        language: "nl-NL",
        format: "osrm",
        shape_format: "geojson",
        directions_type: "instructions",
        alternates: points.length === 2 ? Math.max(0, Math.min(2, alternatives)) : 0,
      }),
      signal: controller.signal,
    });
    if (!response.ok) return [];
    const data = (await response.json()) as { routes?: OSRMRoute[] };
    return (data.routes ?? [])
      .filter(
        (route) =>
          Array.isArray(route.geometry?.coordinates) &&
          route.geometry.coordinates.length > 1 &&
          route.geometry.coordinates.every(
            (point) =>
              Array.isArray(point) &&
              point.length >= 2 &&
              Number.isFinite(point[0]) &&
              Number.isFinite(point[1]) &&
              Math.abs(point[0]) <= 180 &&
              Math.abs(point[1]) <= 90,
          ) &&
          // Valhalla's OSRM-compatibiliteitsformaat volgt OSRM: afstand is altijd meters,
          // ook wanneer units="km" in het verzoek staat. Lange internationale routes
          // (zoals Tallinn) werden hierdoor ten onrechte als >50.000 km afgekeurd.
          Number.isFinite(route.distance) &&
          route.distance > 0 &&
          route.distance <= 50_000_000 &&
          Number.isFinite(route.duration) &&
          route.duration >= 0 &&
          route.duration <= 30 * 24 * 60 * 60,
      )
      .map((route) => {
        const rawSteps = (route.legs ?? []).flatMap((leg) => leg.steps ?? []);
        const steps = normalizeRouteSteps(rawSteps, route.geometry.coordinates);
        return {
          route: detectFerrySegments(
            {
              coordinates: route.geometry.coordinates,
              totalDistanceKm: route.distance / 1000,
              totalTimeMin: route.duration / 60,
            },
            steps,
          ),
          steps,
        };
      });
  } catch {
    return [];
  } finally {
    globalThis.clearTimeout(timeoutId);
  }
}

interface RoutePlan {
  routeLabel?: string;
  /** Exacte 100%-praktijkrange waarmee alle laad-etappes zijn gevalideerd. */
  practicalRangeKm?: number;
  route: RouteResult;
  steps: RouteStep[];
  stops: ChargingStop[];
  arrivalPercent: number;
  tollEstimate?: RouteTollEstimate;
  whatIf?: {
    minus5: { reachable: boolean; arrivalPercent: number; stops: number };
    plus5: { reachable: boolean; arrivalPercent: number; stops: number };
  };
}

type EuroRates = Record<string, number>;
type FerryLookup = {
  departurePort: string;
  arrivalPort: string;
  arrivalAtPort: string;
  sailings: Array<{
    id: string;
    departure: string;
    arrival: string;
    departurePort: string;
    arrivalPort: string;
    operator: string;
    vessel: string;
    priceFromEuro: number | null;
    hasVehicles: boolean;
  }>;
  source: "Ferryhopper";
} | null;
type FerrySchedule = {
  departure: Date;
  arrival: Date;
  arrivalAtPort: Date;
  waitMinutes: number;
  sailingMinutes: number;
  departurePort: string;
  arrivalPort: string;
  operator: string;
  vessel: string;
  priceFromEuro: number | null;
  hasVehicles: boolean;
};
function convertToEuro(
  amount: number,
  currency: string | undefined,
  rates: EuroRates,
): number | null {
  const code = (currency || "EUR").trim().toUpperCase();
  if (!Number.isFinite(amount)) return null;
  // Zero is currency-independent: a genuinely free charge must never become "unknown"
  // just because an exchange-rate lookup is unavailable.
  if (amount === 0) return 0;
  if (code === "EUR") return amount;
  const rate = rates[code];
  return Number.isFinite(rate) && rate > 0 ? amount * rate : null;
}

function estimateRouteCost(
  plan: RoutePlan,
  departure: Date,
  modelName: string,
  packKWh: number,
  carMaxKwOverride: number | undefined,
  eurRates: EuroRates,
): number | null {
  if (plan.stops.length === 0) return null;
  let total = 0;
  for (const stop of plan.stops) {
    const eta = new Date(departure.getTime() + (stop.etaMinFromStart ?? 0) * 60000);
    const charge = estimateChargingCost(stop, eta, modelName, packKWh, carMaxKwOverride);
    if (!charge) return null;
    const chargingEuro = convertToEuro(charge.amount, charge.currency, eurRates);
    if (chargingEuro === null) return null;
    const parking = parkingCost(stop, eta, eurRates);
    if (stop.charger.parkingFee && parking === null) return null;
    total += chargingEuro + (parking ?? 0);
  }
  return Number.isFinite(total) ? total : null;
}

type SavedVehicle = {
  id: string;
  name: string;
  model_name: string;
  model_year?: number | null;
  battery_kwh?: number | null;
  summer_consumption_kwh100?: number | null;
  winter_consumption_kwh100?: number | null;
  max_charge_kw?: number | null;
  arrival_percent: number;
  trailer_enabled: boolean;
  trailer_consumption_increase_percent: number;
  battery_health_percent?: number | null;
  roof_or_rack_extra_percent?: number;
  winter_tires_extra_percent?: number;
  is_default: boolean;
};

const OFF_ROUTE_KM_THRESHOLD = 0.2; // 200m
const OFF_ROUTE_PERSIST_MS = 8000; // off-route for 8s before rerouting

function desiredRouteCount(_distanceKm: number): number {
  // Toon maximaal drie duidelijke alternatieven; lange ritten mogen niet
  // ineens zes of meer routes opleveren.
  return 3;
}

function Index() {
  const { format: formatSystemCurrency } = useCurrencyContext();
  const formatMoney = (amount: number, sourceCurrency = "EUR") =>
    formatSystemCurrency(amount, sourceCurrency) ?? "Informatie is niet beschikbaar";
  const [superchargerLabOpen, setSuperchargerLabOpen] = useState(false);
  const [startCoord, setStartCoord] = useState<{ lat: number; lng: number } | null>(null);
  const [destCoord, setDestCoord] = useState<{ lat: number; lng: number } | null>(null);
  const [destinationName, setDestinationName] = useState("");
  const [waypoints, setWaypoints] = useState<PlannedWaypoint[]>([]);
  const [chargerArrivalTarget, setChargerArrivalTarget] = useState(15);
  const [preferTrailerFriendly, setPreferTrailerFriendly] = useState(false);

  const [selectedModel, setSelectedModel] = useState("Model 3 Long Range AWD");
  const [catalogueVehicles, setCatalogueVehicles] = useState<VehicleModel[]>([]);
  const [catalogueStatus, setCatalogueStatus] = useState<"loading" | "ready" | "error">("loading");
  const listCatalogueFn = useServerFn(listPublishedVehicleModels);
  const fetchTrafficRoutesFn = useServerFn(fetchTrafficRoutes);
  const fetchRouteIncidentsFn = useServerFn(fetchRouteIncidents);
  const fetchRouteTollsFn = useServerFn(fetchRouteTollEstimate);
  const [calculateTolls, setCalculateTolls] = useState(true);
  const [siteFeatures, setSiteFeatures] = useState<SiteFeatureSettings | null>(null);
  const siteFeaturesRef = useRef<SiteFeatureSettings | null>(null);
  siteFeaturesRef.current = siteFeatures;
  const siteFeatureSettingsFn = useServerFn(getSiteFeatureSettings);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void siteFeatureSettingsFn()
        .then((value) => {
          if (active) {
            setSiteFeatures(value);
          }
        })
        .catch(() => {});
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
    };
  }, [siteFeatureSettingsFn]);
  const searchFerrySailingsFn = useServerFn(searchFerrySailings);
  useEffect(() => {
    let active = true;
    void listCatalogueFn()
      .then((rows) => {
        if (active) {
          setCatalogueVehicles(rows as VehicleModel[]);
          setCatalogueStatus("ready");
        }
      })
      .catch(() => {
        if (active) {
          setCatalogueVehicles([]);
          setCatalogueStatus("error");
        }
      });
    return () => {
      active = false;
    };
  }, []);
  const [savedVehicles, setSavedVehicles] = useState<SavedVehicle[]>([]);
  const [selectedVehicleId, setSelectedVehicleId] = useState("");
  const activeVehicle = savedVehicles.find((vehicle) => vehicle.id === selectedVehicleId) ?? null;
  const [manualRangeKm, setManualRangeKm] = useState(400);
  const [manualSpeedKw, setManualSpeedKw] = useState(250);
  const [modelYear, setModelYear] = useState<number>(2022);
  const [wheelSize, setWheelSize] = useState<number | null>(null);
  const vehicleBaseModels = ["Model Y", "Model 3", "Model S", "Model X"];
  const baseModelForVehicleKey = (key: string) => {
    const normalized = normalizeTeslaModelName(key);
    return (
      vehicleBaseModels.find((base) => normalized === base || normalized.startsWith(base + " ")) ??
      ""
    );
  };
  const canonicalVehicleTrim = (key: string, base: string) => {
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
  const selectedVehicleBase = baseModelForVehicleKey(selectedModel);
  const selectedVehicleTrim = canonicalVehicleTrim(selectedModel, selectedVehicleBase);
  const matchingCatalogueVehicles = catalogueVehicles.filter(
    (vehicle) =>
      vehicle.brand.toLowerCase() === "tesla" &&
      baseModelForVehicleKey(vehicleKey(vehicle)) === selectedVehicleBase &&
      canonicalVehicleTrim(vehicleKey(vehicle), selectedVehicleBase) === selectedVehicleTrim,
  );
  const selectedCatalogueVehicle =
    selectedModel === "Handmatig"
      ? null
      : selectVehicleYearSpec(matchingCatalogueVehicles, modelYear);
  const effectiveWheelSize = selectedCatalogueVehicle?.wheelSizes?.includes(wheelSize ?? -1)
    ? wheelSize
    : (selectedCatalogueVehicle?.defaultWheelSize ??
      selectedCatalogueVehicle?.wheelSizes?.[0] ??
      null);
  const carMaxKwOverride =
    selectedCatalogueVehicle?.maxChargeKw ??
    activeVehicle?.max_charge_kw ??
    (selectedModel === "Handmatig" ? manualSpeedKw : undefined);
  const vehicleBatteryHealth =
    Math.max(40, Math.min(100, activeVehicle?.battery_health_percent ?? 100)) / 100;
  const catalogueBatteryCapacity =
    selectedCatalogueVehicle?.usableKWh ?? selectedCatalogueVehicle?.batteryKWh ?? null;
  const savedVehicleBatteryCapacity =
    activeVehicle?.battery_kwh && activeVehicle.battery_kwh > 0 ? activeVehicle.battery_kwh : null;
  const basePackKWh =
    catalogueBatteryCapacity ??
    savedVehicleBatteryCapacity ??
    (selectedModel === "Handmatig"
      ? Math.max(40, Math.round(manualRangeKm * 0.18))
      : teslaBatteryKWh[selectedModel] || 79);
  const packKWh = basePackKWh * vehicleBatteryHealth;
  const [batteryPercent, setBatteryPercent] = useState(80);
  const [targetArrivalPercent, setTargetArrivalPercent] = useState(10);
  const [chargeTargetPercent, setChargeTargetPercent] = useState(80);
  const [weatherMode, setWeatherMode] = useState<WeatherMode>("summer");
  const [timeMode, setTimeMode] = useState<TimeMode>("day");
  const [trailerEnabled, setTrailerEnabled] = useState(false);
  const [trailerReductionPercent, setTrailerReductionPercent] = useState(40);
  const [minChargerSpeedKw, setMinChargerSpeedKw] = useState(0);
  const [avoidLowSpeed, setAvoidLowSpeed] = useState(false);
  const [avoidParkingFee, setAvoidParkingFee] = useState(false);
  const [avoidNonTeslaOperators, setAvoidNonTeslaOperators] = useState(false);
  const [requireAccessibleStalls, setRequireAccessibleStalls] = useState(false);
  const [onlineTraffic, setOnlineTraffic] = useState(false);
  const [trafficProviderError, setTrafficProviderError] = useState<string | null>(null);
  // Live files are only meaningful for an immediate departure. A selected date OR time disables them.
  const [consumptionMode, setConsumptionMode] = useState<"auto" | "manual">("auto");
  const [manualConsumptionKWh100, setManualConsumptionKWh100] = useState(0);
  const applySavedVehicle = (vehicle: SavedVehicle) => {
    setSelectedVehicleId(vehicle.id);
    setSelectedModel(normalizeTeslaModelName(vehicle.model_name));
    if (vehicle.model_year) setModelYear(vehicle.model_year);
    // Saved vehicle consumption is a fallback for vehicles without a catalogue
    // profile. Do not silently switch the planner to manual mode: that would
    // override the admin's year-specific Tesla range profile.
    setTargetArrivalPercent(Math.max(0, Math.min(100, vehicle.arrival_percent ?? 10)));
    setTrailerEnabled(!!vehicle.trailer_enabled);
    setTrailerReductionPercent(
      (vehicle.trailer_consumption_increase_percent ?? 0) +
        (vehicle.roof_or_rack_extra_percent ?? 0) +
        (vehicle.winter_tires_extra_percent ?? 0),
    );
  };
  const [tripDate, setTripDate] = useState<string>("");
  const [departTime, setDepartTime] = useState<string>("");
  // Centrale admininstellingen zijn leidend voor alle accounts.
  const selfRouteFeatureEnabled = siteFeatures?.self_route?.enabled ?? true;
  const trafficFeatureEnabled = siteFeatures?.traffic_files?.enabled ?? true;
  const tollFeatureEnabled = siteFeatures?.toll?.enabled ?? true;
  const cheapestRouteFeatureEnabled = siteFeatures?.cheapest_route?.enabled ?? false;
  const useLiveTraffic = onlineTraffic && trafficFeatureEnabled && !tripDate && !departTime;
  const useTollCalculation = calculateTolls && tollFeatureEnabled;
  useEffect(() => {
    if (!useLiveTraffic) setTrafficProviderError(null);
  }, [useLiveTraffic]);
  useEffect(() => {
    if (tripDate || departTime || !trafficFeatureEnabled) setOnlineTraffic(false);
  }, [tripDate, departTime, trafficFeatureEnabled]);
  useEffect(() => {
    if (!tollFeatureEnabled) setCalculateTolls(false);
  }, [tollFeatureEnabled]);
  const [elevProfile, setElevProfile] = useState<number[] | null>(null);
  const departureDate = useMemo(() => {
    const now = new Date();
    if (!tripDate && !departTime) return now;
    const day = tripDate || now.toISOString().slice(0, 10);
    const d = new Date(`${day}T${departTime || now.toTimeString().slice(0, 5)}`);
    return Number.isNaN(d.getTime()) ? now : d;
  }, [tripDate, departTime]);
  const isFutureTrip = !!tripDate && tripDate !== new Date().toISOString().slice(0, 10);
  const [manualWeather, setManualWeather] = useState<{
    tempC?: number;
    windMs?: number;
    precipitationMm?: number;
  }>({});
  const [hasCcsAdapter, setHasCcsAdapter] = useState(false);
  const [autoConsumption, setAutoConsumption] = useState<number | null>(null);
  const [routeWeather, setRouteWeather] = useState<RouteWeather | null>(null);
  const [energySummary, setEnergySummary] = useState<{
    usedKWh: number;
    chargedKWh: number;
    kWh100: number;
  } | null>(null);
  const [routeAdvice, setRouteAdvice] = useState<string[]>([]);
  const [excludedChargerIds, setExcludedChargerIds] = useState<string[]>([]);
  const [acceptedUnknownIds, setAcceptedUnknownIds] = useState<string[]>([]);
  const [riskCharger, setRiskCharger] = useState<Supercharger | null>(null);
  const [riskChargerQueue, setRiskChargerQueue] = useState<Supercharger[]>([]);
  const strictUnknownExclusionRef = useRef(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [prefill, setPrefill] = useState<{ start: string; dest: string; key: number } | null>(null);

  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [countryPricesOpen, setCountryPricesOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [currentUser, setCurrentUser] = useState<{
    id: string;
    display_name: string | null;
    gender?: string | null;
  } | null>(null);
  const listVehiclesFn = useServerFn(listMyVehicles);
  useEffect(() => {
    if (!currentUser) {
      setSavedVehicles([]);
      setSelectedVehicleId("");
      return;
    }
    let active = true;
    void listVehiclesFn()
      .then((vehicles) => {
        if (!active) return;
        const list = vehicles as SavedVehicle[];
        setSavedVehicles(list);
        const preferred = list.find((vehicle) => vehicle.is_default) ?? list[0];
        if (preferred) applySavedVehicle(preferred);
      })
      .catch(() => {
        /* saved vehicles are optional */
      });
    return () => {
      active = false;
    };
  }, [currentUser?.id]);
  useEffect(() => {
    let active = true;
    void getCurrentUser()
      .then((user) => {
        if (active)
          setCurrentUser(
            user
              ? {
                  id: user.id,
                  display_name: user.display_name ?? null,
                  gender: user.gender ?? null,
                }
              : null,
          );
      })
      .catch(() => {
        if (active) setCurrentUser(null);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ display_name: string | null; gender?: string | null }>)
        .detail;
      const name = detail?.display_name ?? null;
      setCurrentUser((old) =>
        old ? { ...old, display_name: name, gender: detail?.gender ?? old.gender } : old,
      );
    };
    window.addEventListener("tn-profile-updated", handler);
    return () => window.removeEventListener("tn-profile-updated", handler);
  }, []);

  const readGlobalWinterSportsMode = useServerFn(getWinterSportsMode);
  const readGlobalHolidayPeriodMode = useServerFn(getHolidayPeriodMode);
  const [superchargers, setSuperchargers] = useState<Supercharger[]>([]);
  const [holidayPeriodMode, setHolidayPeriodModeState] = useState(false);
  const [winterSportsMode, setWinterSportsModeState] = useState(false);
  useEffect(() => {
    let active = true;
    void Promise.all([readGlobalWinterSportsMode(), readGlobalHolidayPeriodMode()])
      .then(([winter, holiday]) => {
        if (!active) return;
        setWinterSportsModeState(!!winter);
        setHolidayPeriodModeState(!!holiday);
      })
      .catch(() => {
        /* Admin map modes are optional if the settings endpoint is unavailable. */
      });
    return () => {
      active = false;
    };
  }, [readGlobalWinterSportsMode, readGlobalHolidayPeriodMode]);
  const [isLoadingChargers, setIsLoadingChargers] = useState(true);
  const [chargerLoadError, setChargerLoadError] = useState<string | null>(null);
  const liveMapLoadedRef = useRef(false);
  const chargerSnapshot = (items: Supercharger[]) =>
    new Map(
      items
        .filter((item) => item.id)
        .map((item) => [
          item.id!,
          JSON.stringify({
            status: item.status,
            available: item.isAvailable,
            stalls: item.stallStates,
            configs: item.chargerConfigs,
          }),
        ]),
    );
  const statusLabel = (status?: string, available?: boolean) => {
    const labels: Record<string, string> = {
      operational: "In bedrijf",
      construction: "In aanbouw",
      works: "Werkzaamheden",
      works_closed: "Gesloten wegens werkzaamheden",
      temp_closed: "Tijdelijk Gesloten",
      long_closed: "Langdurig Gesloten",
      permit: "Vergunning aangevraagd",
      expanding: "Uitbreiding",
      permanent_closed: "Permanent Gesloten",
      unknown: "Onbekend",
    };
    return status
      ? (labels[status] ?? status)
      : available === false
        ? "Niet beschikbaar"
        : "Beschikbaar";
  };
  const chargerConfigLabel = (config: {
    count: number;
    version: string;
    speedKw: number;
    isOpen?: boolean;
  }) =>
    `${config.count} ${config.version} ${config.speedKw}KW ${config.isOpen === false ? "Gesloten" : "In bedrijf"}`;
  const chargerGroupSummary = (charger: Supercharger) =>
    (charger.chargerConfigs ?? []).map((config) => `${config.count} ${config.version}`).join(" + ");
  const [favoriteChargerIds, setFavoriteChargerIds] = useState<string[]>([]);
  // Keep an immediate reference so rapid add/remove clicks cannot reuse stale React state.
  const favoriteIdsRef = useRef<string[]>([]);
  const favoriteWriteQueuesRef = useRef<Map<string, Promise<void>>>(new Map());
  const listFavoritesFn = useServerFn(listMyChargerFavorites);
  const setFavoriteFn = useServerFn(setMyChargerFavorite);
  const createNotificationsFn = useServerFn(createMyNotificationEvents);
  const [notifyPriceChanges, setNotifyPriceChanges] = useState(true);
  const [notifyStatusChanges, setNotifyStatusChanges] = useState(true);
  const [showFavoriteList, setShowFavoriteList] = useState(false);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("teslanavigation:favorites") || "[]");
      if (Array.isArray(saved)) {
        const ids = saved.filter((x): x is string => typeof x === "string");
        favoriteIdsRef.current = ids;
        setFavoriteChargerIds(ids);
      }
    } catch {
      /* ignore invalid local preferences */
    }
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem("teslanavigation:favorites", JSON.stringify(favoriteChargerIds));
    } catch {
      /* storage may be unavailable */
    }
  }, [favoriteChargerIds]);
  useEffect(() => {
    if (!currentUser) return;
    let active = true;
    void listFavoritesFn()
      .then(async (remoteIds) => {
        if (!active) return;
        let localIds: string[] = [];
        try {
          const saved = JSON.parse(localStorage.getItem("teslanavigation:favorites") || "[]");
          if (Array.isArray(saved))
            localIds = saved.filter((x): x is string => typeof x === "string");
        } catch {
          /* ignore invalid local preferences */
        }
        if (remoteIds.length === 0 && localIds.length > 0) {
          // One-time safe migration from this browser's existing favorites into the signed-in account.
          await Promise.all(
            localIds.map((charger_id) => setFavoriteFn({ data: { charger_id, favorite: true } })),
          );
          if (active) {
            favoriteIdsRef.current = localIds;
            setFavoriteChargerIds(localIds);
          }
        } else if (active) {
          favoriteIdsRef.current = remoteIds;
          setFavoriteChargerIds(remoteIds);
        }
      })
      .catch(() => {
        /* keep local favorites usable if D1 is temporarily unavailable */
      });
    return () => {
      active = false;
    };
  }, [currentUser?.id]);
  const toggleFavoriteCharger = useCallback(
    (id: string) => {
      const favorite = !favoriteIdsRef.current.includes(id);
      const updated = favorite
        ? [...favoriteIdsRef.current, id]
        : favoriteIdsRef.current.filter((item) => item !== id);
      // Update the ref and UI synchronously; this also makes repeated clicks reliable.
      favoriteIdsRef.current = updated;
      setFavoriteChargerIds(updated);
      if (!currentUser) return;

      // Serialize writes per charger so a quick add/remove sequence reaches D1 in click order.
      const previous = favoriteWriteQueuesRef.current.get(id) ?? Promise.resolve();
      const write = previous
        .catch(() => undefined)
        .then(() => setFavoriteFn({ data: { charger_id: id, favorite } }))
        .then(() => undefined)
        .catch(() => {
          toast.error(
            "Favoriet kon niet met je account worden bijgewerkt. De lokale keuze blijft bewaard.",
          );
        });
      favoriteWriteQueuesRef.current.set(id, write);
      void write.finally(() => {
        if (favoriteWriteQueuesRef.current.get(id) === write) {
          favoriteWriteQueuesRef.current.delete(id);
        }
      });
    },
    [currentUser?.id, setFavoriteFn],
  );
  // Price alerts for all Superchargers: changes are detected on the next app refresh.
  useEffect(() => {
    if (!currentUser || isLoadingChargers || superchargers.length === 0) return;
    const key = "teslanavigation:charger-price-snapshots";
    let previous: Record<string, string> = {};
    try {
      previous = JSON.parse(localStorage.getItem(key) || "{}") as Record<string, string>;
    } catch {
      previous = {};
    }
    const next: Record<string, string> = {};
    const changes: string[] = [];
    for (const charger of superchargers) {
      if (!charger.id) continue;
      const snapshot = JSON.stringify({
        currency: charger.priceCurrency || "EUR",
        blocks: charger.priceBlocks ?? [],
        legacy: charger.pricePerKwh ?? null,
        peak: charger.pricePerKwhPeak ?? null,
        peakHours: charger.peakHours ?? null,
      });
      next[charger.id] = snapshot;
      if (previous[charger.id] && previous[charger.id] !== snapshot) changes.push(charger.name);
    }
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* local storage may be disabled */
    }
    if (changes.length && currentUser && notifyPriceChanges) {
      const first = changes.slice(0, 3).join(", ");
      toast.info(
        `Laadprijs gewijzigd bij: ${first}${changes.length > 3 ? ` en ${changes.length - 3} andere locatie(s)` : ""}.`,
      );
      const events = superchargers
        .filter((charger) => !!charger.id && changes.includes(charger.name))
        .map((charger) => ({
          event_type: "price_change" as const,
          charger_id: charger.id!,
          dedupe_key: "price:" + charger.id + ":" + (next[charger.id!] ?? ""),
          title: "Laadprijs gewijzigd",
          body: "De laadprijs bij " + charger.name + " is gewijzigd.",
        }));
      if (events.length)
        void createNotificationsFn({ data: { events } }).catch((error) => {
          console.error("[TeslaNavigation] Gebundelde prijsmeldingen opslaan mislukt:", error);
        });
    }
  }, [isLoadingChargers, superchargers, notifyPriceChanges, currentUser?.id]);
  // Statuswijzigingen voor ALLE Superchargers vergelijken met de vorige
  // opgeslagen dataset. Daardoor blijven wijzigingen ook na herladen zichtbaar.
  useEffect(() => {
    if (!currentUser || isLoadingChargers || superchargers.length === 0) return;
    const key = "teslanavigation:charger-status-snapshots";
    let previous: Record<string, string> = {};
    try {
      previous = JSON.parse(localStorage.getItem(key) || "{}") as Record<string, string>;
    } catch {
      previous = {};
    }
    const next = chargerSnapshot(superchargers);
    const changed: { charger: Supercharger; before: string; after: string }[] = [];
    for (const charger of superchargers) {
      if (!charger.id) continue;
      const before = previous[charger.id];
      const after = next.get(charger.id);
      if (before && after && before !== after) changed.push({ charger, before, after });
    }
    try {
      localStorage.setItem(key, JSON.stringify(Object.fromEntries(next)));
    } catch {
      /* local storage may be disabled */
    }
    if (changed.length && currentUser && notifyStatusChanges) {
      const events = changed.flatMap(({ charger, before, after }) => {
        type Config = { count: number; version: string; speedKw: number; isOpen?: boolean };
        let oldData: {
          status?: string;
          available?: boolean;
          stalls?: unknown;
          configs?: Config[];
        } = {};
        let newData: {
          status?: string;
          available?: boolean;
          stalls?: unknown;
          configs?: Config[];
        } = {};
        try {
          oldData = JSON.parse(before);
          newData = JSON.parse(after);
        } catch {
          return [];
        }
        const statusChanged =
          oldData.status !== newData.status || oldData.available !== newData.available;
        const oldConfigs = oldData.configs ?? [];
        const newConfigs = newData.configs ?? [];
        const configKey = (config: Config) => `${config.version}:${config.speedKw}`;
        const changedConfigs = newConfigs.filter((config) => {
          const oldConfig = oldConfigs.find((item) => configKey(item) === configKey(config));
          return oldConfig && oldConfig.isOpen !== config.isOpen;
        });
        const details: string[] = [];
        if (statusChanged)
          details.push(
            `${charger.name}: ${statusLabel(oldData.status, oldData.available)} → ${statusLabel(newData.status, newData.available)}`,
          );
        if (changedConfigs.length) {
          const groups = chargerGroupSummary(charger);
          details.push(
            `${charger.name}${groups ? ` (${groups})` : ""}: ${changedConfigs.map(chargerConfigLabel).join(", ")}`,
          );
        }
        if (!details.length && JSON.stringify(oldData.stalls) !== JSON.stringify(newData.stalls))
          details.push(`${charger.name}: laadplekstatus gewijzigd`);
        if (!details.length) return [];
        return [
          {
            event_type: "status_change" as const,
            charger_id: charger.id,
            dedupe_key: "status:" + charger.id + ":" + before + ":" + after,
            title: "Status gewijzigd",
            body: details.join("\n"),
          },
        ];
      });
      if (events.length) {
        const detailLines = events.flatMap((event) => event.body.split("\n"));
        toast.info(
          detailLines.slice(0, 3).join(" · ") +
            (detailLines.length > 3 ? ` · +${detailLines.length - 3} andere wijziging(en)` : ""),
        );
        void createNotificationsFn({ data: { events } }).catch((error) => {
          console.error("[TeslaNavigation] Gebundelde statusmeldingen opslaan mislukt:", error);
        });
      }
    }
  }, [isLoadingChargers, superchargers, currentUser?.id, notifyStatusChanges]);

  const [rememberFilters, setRememberFilters] = useState(true);
  const [chargerFilters, setChargerFilters] = useState<ChargerFilterState>(() => {
    try {
      const saved =
        typeof window !== "undefined"
          ? localStorage.getItem("teslanavigation:charger-filters")
          : null;
      if (!saved) return { ...defaultChargerFilters };
      const parsed = JSON.parse(saved) as Partial<ChargerFilterState> & {
        country?: string;
        ownerId?: string;
      };
      return {
        ...defaultChargerFilters,
        ...parsed,
        // Oude opgeslagen filters en nieuwe meervoudige selecties compatibel houden.
        statuses: (parsed.statuses ?? defaultChargerFilters.statuses).filter(
          (status) => status !== "plan" && status !== "voting",
        ),
        countries: Array.isArray(parsed.countries)
          ? parsed.countries
          : parsed.country
            ? [parsed.country]
            : [],
        ownerIds: Array.isArray(parsed.ownerIds)
          ? parsed.ownerIds
          : parsed.ownerId
            ? [
                String(parsed.ownerId)
                  .normalize("NFKC")
                  .trim()
                  .replace(/\\s+/g, " ")
                  .toLocaleLowerCase("nl-NL"),
              ]
            : [],
      };
    } catch {
      return { ...defaultChargerFilters };
    }
  });
  useEffect(() => {
    try {
      if (rememberFilters)
        localStorage.setItem("teslanavigation:charger-filters", JSON.stringify(chargerFilters));
      else localStorage.removeItem("teslanavigation:charger-filters");
    } catch {
      /* local storage may be disabled */
    }
  }, [chargerFilters, rememberFilters]);
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null);

  // Standaard worden alleen bruikbare Superchargers getoond; bouwlocaties en permanent gesloten locaties verschijnen via Toon Alles.
  const [showAllStatuses, setShowAllStatuses] = useState(false);
  const [showAllChargers, setShowAllChargers] = useState(false);
  const [mapType, setMapType] = useState<"road" | "satellite">("satellite");
  const [mapZoom, setMapZoom] = useState(7);
  const [mapMarkerSize, setMapMarkerSize] = useState(30);
  const [statusColors, setStatusColors] = useState<Record<string, string>>({});
  const [preferredRoutePriority, setPreferredRoutePriority] = useState<
    "cheapest" | "fastest" | "fewest_stops"
  >("fastest");
  const [defaultChargePauseMin, setDefaultChargePauseMin] = useState(0);
  const [maxDetourKm, setMaxDetourKm] = useState(0);
  const [maxDistanceBetweenStopsKm, setMaxDistanceBetweenStopsKm] = useState(0);
  useEffect(() => {
    const handler = (event: Event) => {
      const prefs = (
        event as CustomEvent<{
          vehicle_model?: string | null;
          vehicle_year?: number | null;
          consumption_kwh100?: number | null;
          notifications?: { price_changes?: boolean; status_changes?: boolean };
          map?: { show_development_chargers?: boolean; remember_filters?: boolean };
          map_type?: "road" | "satellite";
          map_zoom?: number;
          map_marker_size?: number;
          status_colors?: Record<string, string>;
          route_preferences?: {
            priority?: "cheapest" | "fastest" | "fewest_stops";
            min_charger_kw?: number;
            default_charge_pause_min?: number;
            max_detour_km?: number;
            max_distance_between_stops_km?: number;
          };
          theme?: "light" | "dark" | "system";
          font_scale?: number;
          display_density?: "compact" | "comfortable";
          language?: string;
          profile_color?: string;
        }>
      ).detail;
      if (!prefs) return;
      setRememberFilters(prefs.map?.remember_filters ?? true);
      setNotifyPriceChanges(prefs.notifications?.price_changes ?? true);
      setNotifyStatusChanges(prefs.notifications?.status_changes ?? true);
      if (prefs.map_type) setMapType(prefs.map_type);
      if (typeof prefs.map_zoom === "number") setMapZoom(Math.max(3, Math.min(18, prefs.map_zoom)));
      if (typeof prefs.map_marker_size === "number")
        setMapMarkerSize(Math.max(20, Math.min(48, prefs.map_marker_size)));
      if (prefs.status_colors) setStatusColors(prefs.status_colors);
      if (prefs.route_preferences?.priority)
        setPreferredRoutePriority(prefs.route_preferences.priority);
      if (typeof prefs.route_preferences?.min_charger_kw === "number")
        setMinChargerSpeedKw(prefs.route_preferences.min_charger_kw);
      if (typeof prefs.route_preferences?.default_charge_pause_min === "number")
        setDefaultChargePauseMin(prefs.route_preferences.default_charge_pause_min);
      if (typeof prefs.route_preferences?.max_detour_km === "number")
        setMaxDetourKm(prefs.route_preferences.max_detour_km);
      if (typeof prefs.route_preferences?.max_distance_between_stops_km === "number")
        setMaxDistanceBetweenStopsKm(prefs.route_preferences.max_distance_between_stops_km);
      if (prefs.theme)
        document.documentElement.classList.toggle(
          "dark",
          prefs.theme === "dark" ||
            (prefs.theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches),
        );
      if (typeof prefs.font_scale === "number")
        document.documentElement.style.fontSize =
          16 * Math.max(0.85, Math.min(1.3, prefs.font_scale)) + "px";
      if (prefs.display_density)
        document.documentElement.dataset.displayDensity = prefs.display_density;
      if (prefs.profile_color && /^#[0-9a-fA-F]{6}$/.test(prefs.profile_color))
        document.documentElement.style.setProperty("--profile-accent", prefs.profile_color);
      if (prefs.language) changeLanguage(prefs.language);
      if (
        prefs.vehicle_model &&
        Object.prototype.hasOwnProperty.call(teslaModels, prefs.vehicle_model)
      )
        setSelectedModel(normalizeTeslaModelName(prefs.vehicle_model));
      if (typeof prefs.vehicle_year === "number") setModelYear(prefs.vehicle_year);
      if (typeof prefs.consumption_kwh100 === "number") {
        // Account-level consumption is a fallback value, not an instruction
        // to override the selected administrator year profile automatically.
        setManualConsumptionKWh100(prefs.consumption_kwh100);
      }
    };
    window.addEventListener("tn-preferences-updated", handler);
    return () => window.removeEventListener("tn-preferences-updated", handler);
  }, []);

  useEffect(() => {
    if (!currentUser) return;
    let active = true;
    void getMyAccountSettings()
      .then((account) => {
        if (!active) return;
        const prefs = account.preferences;
        setRememberFilters(prefs.map?.remember_filters ?? true);
        setNotifyPriceChanges(prefs.notifications?.price_changes ?? true);
        setNotifyStatusChanges(prefs.notifications?.status_changes ?? true);
        if (prefs.map_type) setMapType(prefs.map_type);
        if (typeof prefs.map_zoom === "number")
          setMapZoom(Math.max(3, Math.min(18, prefs.map_zoom)));
        if (typeof prefs.map_marker_size === "number")
          setMapMarkerSize(Math.max(20, Math.min(48, prefs.map_marker_size)));
        if (prefs.status_colors) setStatusColors(prefs.status_colors);
        if (prefs.route_preferences?.priority)
          setPreferredRoutePriority(prefs.route_preferences.priority);
        if (typeof prefs.route_preferences?.min_charger_kw === "number")
          setMinChargerSpeedKw(prefs.route_preferences.min_charger_kw);
        if (typeof prefs.route_preferences?.default_charge_pause_min === "number")
          setDefaultChargePauseMin(prefs.route_preferences.default_charge_pause_min);
        if (typeof prefs.route_preferences?.max_detour_km === "number")
          setMaxDetourKm(prefs.route_preferences.max_detour_km);
        if (typeof prefs.route_preferences?.max_distance_between_stops_km === "number")
          setMaxDistanceBetweenStopsKm(prefs.route_preferences.max_distance_between_stops_km);
        if (prefs.theme)
          document.documentElement.classList.toggle(
            "dark",
            prefs.theme === "dark" ||
              (prefs.theme === "system" &&
                window.matchMedia("(prefers-color-scheme: dark)").matches),
          );
        if (typeof prefs.font_scale === "number")
          document.documentElement.style.fontSize =
            16 * Math.max(0.85, Math.min(1.3, prefs.font_scale)) + "px";
        if (prefs.display_density)
          document.documentElement.dataset.displayDensity = prefs.display_density;
        if (prefs.profile_color && /^#[0-9a-fA-F]{6}$/.test(prefs.profile_color))
          document.documentElement.style.setProperty("--profile-accent", prefs.profile_color);
        if (prefs.language) changeLanguage(prefs.language);
        if (prefs.vehicle_model && teslaModels.includes(prefs.vehicle_model))
          setSelectedModel(normalizeTeslaModelName(prefs.vehicle_model));
        if (typeof prefs.vehicle_year === "number") setModelYear(prefs.vehicle_year);
        if (typeof prefs.consumption_kwh100 === "number") {
          // Account-level consumption is a fallback value, not an instruction
          // to override the selected administrator year profile automatically.
          setManualConsumptionKWh100(prefs.consumption_kwh100);
        }
      })
      .catch(() => {
        /* Profile settings are optional; the route planner remains usable. */
      });
    return () => {
      active = false;
    };
  }, [currentUser?.id]);

  const countryPriceStats = useMemo(() => {
    if (!countryPricesOpen) return [];
    const groups = new Map<
      string,
      { country: string; currency: string; total: number; count: number }
    >();
    for (const charger of superchargers) {
      if (charger.published === false || !charger.country?.trim()) continue;
      const hasKwhPrice =
        typeof charger.pricePerKwh === "number" ||
        (charger.priceBlocks ?? []).some(
          (block) => block.type !== "power" && typeof block.pricePerKwh === "number",
        );
      const hasMinutePrice = (charger.priceBlocks ?? []).some(
        (block) => block.type === "power" && typeof block.pricePerMinute === "number",
      );
      if (!hasKwhPrice && !hasMinutePrice) continue;
      const sampleStop: ChargingStop = {
        charger,
        batteryBefore: 10,
        batteryAfter: 80,
        distanceFromStart: 0,
        chargeDurationMin: 0,
        energyChargedKWh: packKWh * 0.7,
      };
      const estimate = estimateChargingCost(
        sampleStop,
        departureDate,
        selectedModel,
        packKWh,
        carMaxKwOverride,
      );
      if (!estimate) continue;
      // Landnamen kunnen tijdens imports verschillen in hoofdletters of spaties.
      // Normaliseer alleen de groepeerkey; de opgeslagen Superchargerdata blijft ongewijzigd.
      const normalizedCountry = charger.country.trim().normalize("NFKC").toLocaleLowerCase("nl-NL");
      const normalizedCurrency = estimate.currency.trim().toUpperCase();
      const key = `${normalizedCountry}|${normalizedCurrency}`;
      const group = groups.get(key) ?? {
        country: charger.country.trim(),
        currency: normalizedCurrency,
        total: 0,
        count: 0,
      };
      group.total += estimate.amount / (packKWh * 0.7);
      group.count += 1;
      groups.set(key, group);
    }
    return [...groups.values()]
      .map((group) => ({ ...group, average: group.total / group.count }))
      .sort((a, b) => a.currency.localeCompare(b.currency) || a.average - b.average);
  }, [countryPricesOpen, superchargers, departureDate, selectedModel, packKWh, carMaxKwOverride]);

  // Bruikbare Superchargers sluiten uitsluitend locaties in aanbouw en permanent gesloten locaties uit.
  const isUnavailableForDefaultMap = (charger: Supercharger) =>
    charger.status === "construction" || charger.status === "permanent_closed";
  const visibleChargers = useMemo(
    () =>
      superchargers.filter(
        (charger) =>
          matchesChargerFilters(charger, chargerFilters) &&
          (showAllStatuses || !isUnavailableForDefaultMap(charger)),
      ),
    [superchargers, chargerFilters, showAllStatuses],
  );
  const favoriteChargers = useMemo(
    () =>
      superchargers.filter((charger) => !!charger.id && favoriteChargerIds.includes(charger.id)),
    [superchargers, favoriteChargerIds],
  );

  useEffect(() => {
    const handler = (event: Event) => {
      const id = (event as CustomEvent<{ id: string }>).detail?.id;
      if (id) toggleFavoriteCharger(id);
    };
    window.addEventListener("sc-favorite", handler);
    return () => window.removeEventListener("sc-favorite", handler);
  }, [toggleFavoriteCharger]);

  // Meldknop in de kaart-popup
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string | null; name: string }>).detail;
      setReportTarget({ id: detail?.id ?? null, name: detail?.name ?? "" });
    };
    window.addEventListener("sc-report", handler);
    return () => window.removeEventListener("sc-report", handler);
  }, []);

  // Eigenaar aanklikken in de kaart-popup
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string | null }>).detail;
      if (detail?.id) setOwnerPanelId(detail.id);
    };
    window.addEventListener("sc-owner", handler);
    return () => window.removeEventListener("sc-owner", handler);
  }, []);

  const [route, setRoute] = useState<RouteResult | null>(null);
  const [showRouteInputs, setShowRouteInputs] = useState(true);
  const [showSelfRouteMenu, setShowSelfRouteMenu] = useState(false);
  const [isSelfRoute, setIsSelfRoute] = useState(false);
  useEffect(() => {
    if (!selfRouteFeatureEnabled && showSelfRouteMenu) {
      setShowSelfRouteMenu(false);
      setIsSelfRoute(false);
    }
  }, [selfRouteFeatureEnabled, showSelfRouteMenu]);
  const [routeOptions, setRouteOptions] = useState<RoutePlan[]>([]);
  const [selectedRouteIndex, setSelectedRouteIndex] = useState(0);
  const [ferrySearchResults, setFerrySearchResults] = useState<Record<number, FerryLookup>>({});
  const [eurRates, setEurRates] = useState<EuroRates>({});
  useEffect(() => {
    let active = true;
    const currencies = [
      ...new Set(
        [
          ...routeOptions.flatMap((plan) =>
            plan.stops.flatMap((stop) => [
              stop.charger.priceCurrency || "EUR",
              ...(stop.charger.parkingBlocks ?? []).map((block) => block.currency || "EUR"),
            ]),
          ),
          ...routeOptions.flatMap((plan) => Object.keys(plan.tollEstimate?.amounts ?? {})),
        ]
          .map((code) => code.trim().toUpperCase())
          .filter((code) => /^[A-Z]{3}$/.test(code) && code !== "EUR"),
      ),
    ];
    if (currencies.length === 0) {
      setEurRates({});
      return () => {
        active = false;
      };
    }
    Promise.all(
      currencies.map(async (code) => {
        try {
          const response = await fetch(
            `https://api.frankfurter.app/latest?from=${encodeURIComponent(code)}&to=EUR`,
            { cache: "no-store" },
          );
          if (!response.ok) throw new Error(`Koers ${code} niet beschikbaar`);
          const data = (await response.json()) as { rates?: { EUR?: number } };
          const rate = Number(data?.rates?.EUR);
          return Number.isFinite(rate) && rate > 0 ? ([code, rate] as const) : null;
        } catch {
          return null;
        }
      }),
    ).then((entries) => {
      if (active)
        setEurRates(
          Object.fromEntries(
            entries.filter((entry): entry is readonly [string, number] => entry !== null),
          ),
        );
    });
    return () => {
      active = false;
    };
  }, [routeOptions]);
  // Tolbedragen zijn optioneel. Ontbrekende prijsinformatie blijft onbekend en
  // wordt nooit als €0 verwerkt. Bij een overtocht vragen we tol alleen voor
  // de wegdelen; het veerbootsegment zelf is geen tolweg.
  useEffect(() => {
    if (!useTollCalculation || routeOptions.length === 0) return;
    const pending = routeOptions
      .map((plan, index) => ({ plan, index }))
      .filter(({ plan }) => plan.tollEstimate === undefined);
    if (pending.length === 0) return;
    let active = true;
    const toRequestSegments = (plan: RoutePlan): [number, number][][] => {
      const coordinates = plan.route.coordinates;
      if (!Array.isArray(coordinates) || coordinates.length < 2) return [];
      const ferries = [...(plan.route.ferrySegments ?? [])].sort(
        (a, b) => a.startIndex - b.startIndex,
      );
      const segments: [number, number][][] = [];
      let cursor = 0;
      for (const ferry of ferries) {
        const before = coordinates.slice(
          cursor,
          Math.min(coordinates.length, ferry.startIndex + 1),
        );
        if (before.length >= 2) segments.push(before);
        cursor = Math.max(cursor, ferry.endIndex);
      }
      const after = coordinates.slice(cursor);
      if (after.length >= 2) segments.push(after);
      const source = ferries.length ? segments : [coordinates];
      return source.map((segment) => {
        if (segment.length <= 1200) return segment;
        return Array.from(
          { length: 1200 },
          (_, i) => segment[Math.round((i * (segment.length - 1)) / 1199)],
        );
      });
    };
    void Promise.all(
      pending.map(async ({ plan, index }) => {
        const segments = toRequestSegments(plan);
        if (segments.length === 0)
          return {
            index,
            estimate: { known: false, hasTolls: false, amounts: {} } as RouteTollEstimate,
          };
        try {
          const estimate = (await fetchRouteTollsFn({ data: { segments } })) as RouteTollEstimate;
          return { index, estimate };
        } catch (error) {
          return {
            index,
            estimate: {
              known: false,
              hasTolls: false,
              amounts: {},
              providerMessage:
                error instanceof Error ? error.message : "Tolraming is tijdelijk niet beschikbaar.",
            } as RouteTollEstimate,
          };
        }
      }),
    ).then((results) => {
      if (!active) return;
      setRouteOptions((current) =>
        current.map((plan, index) => {
          const result = results.find((item) => item.index === index);
          return result ? { ...plan, tollEstimate: result.estimate } : plan;
        }),
      );
    });
    return () => {
      active = false;
    };
  }, [useTollCalculation, routeOptions, fetchRouteTollsFn]);
  // Zoek echte afvaarten voor iedere herkende overtocht. De aankomsttijd in de haven
  // wordt afgeleid van de rijtijd tot het begin van het ferrysegment.
  useEffect(() => {
    let active = true;
    const loadSelectedFerry = async () => {
      const plan = routeOptions[selectedRouteIndex];
      const segment = plan?.route.ferrySegments?.[0];
      if (!segment) {
        setFerrySearchResults({});
        return;
      }
      const from = plan.route.coordinates[segment.startIndex];
      const to = plan.route.coordinates[segment.endIndex];
      if (!from || !to) {
        setFerrySearchResults({});
        return;
      }
      const ferryMinutes = (plan.route.ferrySegments ?? []).reduce(
        (sum, item) => sum + item.durationMin,
        0,
      );
      const drivingMinutes = Math.max(0, plan.route.totalTimeMin - ferryMinutes);
      const driveToPort =
        plan.route.totalDistanceKm > 0
          ? (drivingMinutes * segment.routeKm) / plan.route.totalDistanceKm
          : 0;
      const arrivalAtPort = new Date(departureDate.getTime() + driveToPort * 60000);
      setFerrySearchResults({});
      try {
        const result = await searchFerrySailingsFn({
          from: { lat: from[1], lng: from[0] },
          to: { lat: to[1], lng: to[0] },
          arrivalAtPort: arrivalAtPort.toISOString(),
        });
        if (active) setFerrySearchResults({ [selectedRouteIndex]: result as FerryLookup });
      } catch {
        if (active) setFerrySearchResults({ [selectedRouteIndex]: null });
      }
    };
    void loadSelectedFerry();
    return () => {
      active = false;
    };
  }, [routeOptions, selectedRouteIndex, departureDate, searchFerrySailingsFn]);

  // Live schema en prijzen komen van Ferryhopper; geen vaste vaartijden of vaste tarieven.
  const ferrySchedules = routeOptions.map((plan, index): FerrySchedule | null => {
    const lookup = ferrySearchResults[index];
    const sailing = lookup?.sailings?.[0];
    if (!lookup || !sailing) return null;
    const arrivalAtPort = new Date(lookup.arrivalAtPort);
    const departure = new Date(sailing.departure);
    const arrival = new Date(sailing.arrival);
    if (!Number.isFinite(departure.getTime()) || !Number.isFinite(arrival.getTime())) return null;
    return {
      departure,
      arrival,
      arrivalAtPort,
      waitMinutes: Math.max(0, Math.round((departure.getTime() - arrivalAtPort.getTime()) / 60000)),
      sailingMinutes: Math.max(0, Math.round((arrival.getTime() - departure.getTime()) / 60000)),
      departurePort: sailing.departurePort,
      arrivalPort: sailing.arrivalPort,
      operator: sailing.operator,
      vessel: sailing.vessel,
      priceFromEuro: sailing.priceFromEuro,
      hasVehicles: sailing.hasVehicles,
    };
  });
  const routeTotalMinutes = (plan: RoutePlan, index: number) => {
    const schedule = ferrySchedules[index];
    const plannedFerryMinutes = (plan.route.ferrySegments ?? []).reduce(
      (sum, segment) => sum + segment.durationMin,
      0,
    );
    const actualFerryMinutes = schedule?.sailingMinutes ?? plannedFerryMinutes;
    return (
      plan.route.totalTimeMin +
      (actualFerryMinutes - plannedFerryMinutes) +
      (schedule?.waitMinutes ?? 0) +
      plan.stops.reduce((sum, stop) => sum + stop.chargeDurationMin, 0)
    );
  };
  const fastestRouteIndex = routeOptions.length
    ? routeOptions.reduce(
        (best, plan, i) =>
          routeTotalMinutes(plan, i) < routeTotalMinutes(routeOptions[best], best) ? i : best,
        0,
      )
    : -1;
  const fewestStopsIndex = routeOptions.length
    ? routeOptions.reduce(
        (best, plan, i) => (plan.stops.length < routeOptions[best].stops.length ? i : best),
        0,
      )
    : -1;
  const routeCosts = routeOptions.map((plan) => {
    const base = estimateRouteCost(
      plan,
      departureDate,
      selectedModel,
      packKWh,
      carMaxKwOverride,
      eurRates,
    );
    const hasFerry = Boolean(plan.route.ferrySegments?.length);
    // Ferryhopper geeft alleen indicatieve accommodatie-/vanafprijzen en
    // geen gepersonaliseerde voertuigprijs. Neem die nooit op in het
    // autokostentotaal alsof het de Tesla-overtochtprijs is.
    if (hasFerry) return null;
    // Tol wordt alleen meegenomen wanneer de gebruiker dit aanzet én de
    // prijsbron voor deze route een bekende uitkomst heeft gegeven.
    if (
      useTollCalculation &&
      (!plan.tollEstimate ||
        !plan.tollEstimate.known ||
        typeof plan.tollEstimate.amounts?.EUR !== "number")
    )
      return null;
    let tollEuro = 0;
    if (useTollCalculation) {
      for (const [currency, amount] of Object.entries(plan.tollEstimate?.amounts ?? {})) {
        const converted = convertToEuro(amount, currency, eurRates);
        if (converted === null) return null;
        tollEuro += converted;
      }
    }
    // Onbekende kosten mogen een route nooit kunstmatig goedkoop maken.
    // Een route zonder laadstops heeft €0 laad-/parkeerkosten; een veerboot
    // zonder bekende prijs blijft daarentegen een onvolledige kostenraming.
    const knownChargingAndParkingCost = base ?? (plan.stops.length === 0 ? 0 : null);
    if (knownChargingAndParkingCost === null) return null;
    return knownChargingAndParkingCost + tollEuro;
  });
  const selectedTollEstimate = routeOptions[selectedRouteIndex]?.tollEstimate;
  const selectedTollCostEUR = (() => {
    if (!useTollCalculation || !selectedTollEstimate?.known) return null;
    let total = 0;
    for (const [currency, amount] of Object.entries(selectedTollEstimate.amounts)) {
      const converted = convertToEuro(amount, currency, eurRates);
      if (converted === null) return null;
      total += converted;
    }
    return total;
  })();
  const pricedRoutes = routeCosts
    .map((cost, index) => ({ cost, index }))
    .filter((item): item is { cost: number; index: number } => item.cost !== null);
  const cheapestRouteIndex =
    cheapestRouteFeatureEnabled && pricedRoutes.length
      ? pricedRoutes.reduce((best, item) => (item.cost < best.cost ? item : best)).index
      : -1;
  useEffect(() => {
    if (!routeOptions.length) return;
    const effectivePriority =
      preferredRoutePriority === "cheapest" && cheapestRouteFeatureEnabled
        ? "cheapest"
        : preferredRoutePriority === "cheapest"
          ? "fastest"
          : preferredRoutePriority;
    const standardIndex =
      effectivePriority === "cheapest"
        ? cheapestRouteIndex
        : effectivePriority === "fewest_stops"
          ? fewestStopsIndex
          : fastestRouteIndex;
    let preferredIndex = standardIndex >= 0 ? standardIndex : 0;

    // Bij aanhanger- of rolstoelvoorkeur wint de route met de meeste passende
    // laadlocaties. Bij gelijke aantallen blijft de normale routevoorkeur leidend.
    if (preferTrailerFriendly || requireAccessibleStalls) {
      const facilityScore = (plan: RoutePlan) =>
        plan.stops.reduce((score, stop) => {
          const charger = stop.charger;
          const trailerSpaces =
            charger.construction?.trailerFriendlyStalls ??
            charger.trailerFriendlyStalls ??
            (charger.trailerFriendly ? 1 : 0);
          const hasTrailerSpace = trailerSpaces > 0;
          const construction = charger.construction as
            (typeof charger.construction & { wheelchair_accessible?: unknown }) | undefined;
          const accessibleFlag =
            construction?.wheelchairAccessible ?? construction?.wheelchair_accessible;
          const hasWheelchairSpace =
            accessibleFlag === true ||
            accessibleFlag === 1 ||
            (typeof accessibleFlag === "string" &&
              ["true", "1", "yes"].includes(accessibleFlag.trim().toLowerCase()));
          return (
            score +
            (preferTrailerFriendly && hasTrailerSpace ? 1 : 0) +
            (requireAccessibleStalls && hasWheelchairSpace ? 1 : 0)
          );
        }, 0);
      const scores = routeOptions.map(facilityScore);
      const bestScore = Math.max(...scores);
      if (bestScore > 0) {
        const bestIndices = scores
          .map((score, index) => ({ score, index }))
          .filter((item) => item.score === bestScore)
          .map((item) => item.index);
        preferredIndex = bestIndices.includes(preferredIndex) ? preferredIndex : bestIndices[0];
      }
    }
    setSelectedRouteIndex(preferredIndex);
  }, [
    routeOptions,
    preferredRoutePriority,
    cheapestRouteIndex,
    fewestStopsIndex,
    fastestRouteIndex,
    preferTrailerFriendly,
    requireAccessibleStalls,
    cheapestRouteFeatureEnabled,
  ]);
  // Vergelijk ook de verwachte drukte op de daadwerkelijke aankomsttijd bij elke laadstop.
  // Routes zonder bruikbare druktegegevens krijgen geen kunstmatig gunstige score.
  const routeCrowdLevels = routeOptions.map((plan) => {
    const levels = plan.stops
      .map((stop) => {
        if (!stop.charger.trafficForecast || typeof stop.etaMinFromStart !== "number") return null;
        return (
          getTrafficForecastAt(
            stop.charger.trafficForecast,
            new Date(departureDate.getTime() + stop.etaMinFromStart * 60000),
            stop.charger.province,
            holidayPeriodMode,
            winterSportsMode && isSnowRegion(stop.charger),
          )?.level ?? null
        );
      })
      .filter((level): level is number => typeof level === "number");
    return levels.length ? levels.reduce((sum, level) => sum + level, 0) / levels.length : null;
  });
  const crowdRankedRoutes = routeCrowdLevels
    .map((level, index) => ({ level, index }))
    .filter((item): item is { level: number; index: number } => item.level !== null);
  const quietestRouteIndex = crowdRankedRoutes.length
    ? crowdRankedRoutes.reduce((best, item) => (item.level < best.level ? item : best)).index
    : -1;
  const departureAdvice = useMemo(() => {
    const plan = routeOptions[selectedRouteIndex];
    if (!plan || plan.stops.length === 0) return null;
    // Gebruik uitsluitend de aparte globale vakantiemodus; wintersport is een losse instelling.
    const offsets = [-120, -60, -30, 0, 30, 60, 90, 120, 180, 240];
    const candidates = offsets
      .map((offset) => {
        const departure = new Date(departureDate.getTime() + offset * 60000);
        if (departure.getTime() < Date.now() - 60000) return null;
        const cost = estimateRouteCost(
          plan,
          departure,
          selectedModel,
          packKWh,
          carMaxKwOverride,
          eurRates,
        );
        if (cost === null) return null;
        const crowdLevels = plan.stops
          .map(
            (stop) =>
              getTrafficForecastAt(
                stop.charger.trafficForecast,
                new Date(departure.getTime() + (stop.etaMinFromStart ?? 0) * 60000),
                stop.charger.province,
                holidayPeriodMode,
                winterSportsMode && isSnowRegion(stop.charger),
              )?.level,
          )
          .filter((level): level is number => typeof level === "number");
        const traffic = crowdLevels.length
          ? crowdLevels.reduce((sum, level) => sum + level, 0) / crowdLevels.length
          : null;
        return { departure, cost, offset, traffic };
      })
      .filter(
        (item): item is { departure: Date; cost: number; offset: number; traffic: number | null } =>
          item !== null,
      );
    if (candidates.length < 2) return null;
    const current = candidates.find((item) => item.offset === 0);
    if (!current) return null;
    const trafficSafe =
      current.traffic === null
        ? candidates
        : candidates.filter(
            (item) => item.traffic === null || item.traffic <= current.traffic! + 10,
          );
    const pool = trafficSafe.length ? trafficSafe : candidates;
    const best = pool.reduce((a, b) => (b.cost < a.cost ? b : a));
    const saving = current.cost - best.cost;
    return saving >= 0.5 && best.offset !== 0
      ? { ...best, saving, currentTraffic: current.traffic }
      : null;
  }, [
    routeOptions,
    selectedRouteIndex,
    departureDate,
    selectedModel,
    packKWh,
    carMaxKwOverride,
    eurRates,
    holidayPeriodMode,
    winterSportsMode,
  ]);
  const [ownerPanelId, setOwnerPanelId] = useState<string | null>(null);
  const [focusCoord, setFocusCoord] = useState<{ lat: number; lng: number } | null>(null);

  const [chargingStops, setChargingStops] = useState<ChargingStop[]>([]);
  const [plannedPracticalRangeKm, setPlannedPracticalRangeKm] = useState<number | null>(null);
  const [arrivalPercent, setArrivalPercent] = useState<number | null>(null);
  const [routeSteps, setRouteSteps] = useState<RouteStep[]>([]);
  const [isCalculating, setIsCalculating] = useState(false);
  const [calculationProgress, setCalculationProgress] = useState(0);
  const [error, setError] = useState("");
  const [isNavigating, setIsNavigating] = useState(false);
  const [trafficNotice, setTrafficNotice] = useState<string | null>(null);
  const [trafficIncidents, setTrafficIncidents] = useState<RouteIncident[]>([]);
  const lastTrafficSnapshotRef = useRef<string | null>(null);
  const [currentPosition, setCurrentPosition] = useState<{ lat: number; lng: number } | null>(null);
  const currentPositionRef = useRef(currentPosition);
  useEffect(() => {
    currentPositionRef.current = currentPosition;
  }, [currentPosition]);
  const [gpsError, setGpsError] = useState(false);
  const [currentSpeedKmh, setCurrentSpeedKmh] = useState<number | null>(null);
  const [currentHeading, setCurrentHeading] = useState<number | null>(null);
  const [headingUp, setHeadingUp] = useState(false);
  const [liveBattery, setLiveBattery] = useState<number>(80);
  const [lastAvailabilityUpdate, setLastAvailabilityUpdate] = useState<string | null>(null);
  const [chargerRevision, setChargerRevision] = useState(0);
  const [navStartBattery, setNavStartBattery] = useState<number>(80);
  const [navConsumedPercent, setNavConsumedPercent] = useState(0);
  const [navConsumptionKWh100, setNavConsumptionKWh100] = useState<number | null>(null);
  const navLastProjectedKmRef = useRef<number | null>(null);
  const navLastRouteIndexRef = useRef<number | null>(null);
  const batteryRerouteCooldownRef = useRef(0);
  const navigationStartedAtRef = useRef<number | null>(null);
  const [routeChangedAt, setRouteChangedAt] = useState<number | null>(null);
  const [routeChangedStops, setRouteChangedStops] = useState<ChargingStop[] | null>(null);
  const [activeChargingStop, setActiveChargingStop] = useState<ChargingStop | null>(null);
  const chargedStopKeysRef = useRef<Set<string>>(new Set());
  const prevPositionRef = useRef<{ lat: number; lng: number } | null>(null);
  const prevPositionTimestampRef = useRef<number | null>(null);
  const displayedPositionRef = useRef<{ lat: number; lng: number } | null>(null);
  const gpsTargetPositionRef = useRef<{ lat: number; lng: number } | null>(null);
  const gpsAnimationFrameRef = useRef<number | null>(null);
  const calculationIdRef = useRef(0);
  const routePlanFailureReasonsRef = useRef<string[]>([]);
  // Cache én deel lopende hoogte-/weerverzoeken tussen routevarianten.
  // Zonder deze in-flight cache konden drie varianten tegelijk dezelfde API's aanroepen.
  type ElevationWeather = [number[] | null, import("@/lib/energy").RouteWeather | null];
  const elevationWeatherCacheRef = useRef<Map<string, ElevationWeather>>(new Map());
  const elevationWeatherPendingRef = useRef<Map<string, Promise<ElevationWeather>>>(new Map());
  const trailerReductionEffective = trailerEnabled ? trailerReductionPercent : 0;

  // Derive the profile's baseline consumption from the catalogue battery,
  // not a saved-vehicle battery override. Saved vehicles may be a different
  // trim/year; their battery must not distort the selected Tesla profile range.
  const catalogueBatteryForRange =
    selectedCatalogueVehicle?.usableKWh ?? selectedCatalogueVehicle?.batteryKWh ?? packKWh;
  const activeSeasonalConsumption =
    weatherMode === "winter"
      ? activeVehicle?.winter_consumption_kwh100
      : activeVehicle?.summer_consumption_kwh100;
  const catalogueSeasonalConsumption =
    weatherMode === "winter"
      ? (selectedCatalogueVehicle?.winterConsumptionKWh100 ?? null)
      : (selectedCatalogueVehicle?.summerConsumptionKWh100 ??
        selectedCatalogueVehicle?.consumptionKWh100 ??
        null);
  // De door de beheerder ingevulde praktijkactieradius per bouwjaar is leidend.
  // Deze waarde geldt als 100%-basis en krijgt de eerder afgesproken +10% praktijkcorrectie.
  const catalogueSeasonalRange =
    weatherMode === "winter"
      ? (selectedCatalogueVehicle?.winterRangeKm ?? null)
      : (selectedCatalogueVehicle?.summerRangeKm ?? null);
  const savedSeasonalConsumption =
    activeSeasonalConsumption && activeSeasonalConsumption > 0 ? activeSeasonalConsumption : null;
  const catalogueSeasonalConsumptionEffective =
    catalogueSeasonalConsumption && catalogueSeasonalConsumption > 0
      ? catalogueSeasonalConsumption
      : null;
  // A populated admin year-profile remains the range basis even when a
  // saved vehicle contains a personal consumption value. Manual consumption
  // may adjust the estimated consumption, but must not erase the real profile.
  const useCatalogueSeasonalRange = catalogueSeasonalRange !== null && catalogueSeasonalRange > 0;
  // Zet de ingevulde actieradius om naar een gelijkwaardig basisverbruik, zodat
  // dezelfde ingevoerde waarde ook in de laadstop- en batterijberekening wordt gebruikt.
  const catalogueRangeConsumption = useCatalogueSeasonalRange
    ? (catalogueBatteryForRange / (catalogueSeasonalRange * 1.1)) * 100
    : null;
  // Het verbruik dat bij het gekozen seizoen hoort is leidend. In winter
  // mag een eerder handmatig/zomer-verbruik nooit het winterverbruik overschrijven.
  const configuredBaseConsumption =
    (consumptionMode === "manual" && manualConsumptionKWh100 > 0
      ? manualConsumptionKWh100
      : null) ??
    catalogueSeasonalConsumptionEffective ??
    catalogueRangeConsumption ??
    savedSeasonalConsumption ??
    defaultModelConsumptionKWh100(selectedModel);
  // Grotere fabriekswielen verhogen het verbruik; 2,5% per inch boven de standaardmaat.
  const wheelConsumptionFactor =
    effectiveWheelSize != null && selectedCatalogueVehicle?.defaultWheelSize != null
      ? 1 + (effectiveWheelSize - selectedCatalogueVehicle.defaultWheelSize) * 0.025
      : 1;
  const wheelAdjustedBaseConsumption =
    configuredBaseConsumption * Math.max(0.9, wheelConsumptionFactor);
  // Toon de ingevulde bouwjaar-specifieke praktijkactieradius als basis; anders
  // berekenen we het bereik uit bruikbare accu en seizoensverbruik.
  const modelRange = useCatalogueSeasonalRange
    ? Math.round((catalogueSeasonalRange! * 1.1) / Math.max(0.9, wheelConsumptionFactor))
    : Math.round(
        (catalogueBatteryForRange / Math.max(9, wheelAdjustedBaseConsumption)) * 100 * 0.88,
      );
  const isTesla3OrY = /^Model [3Y](?:\\s|$)/.test(selectedModel);
  const isTeslaSOrX = /^Model [SX](?:\\s|$)/.test(selectedModel);
  const catalogueHasCcs =
    selectedCatalogueVehicle?.connectors?.some((connector) => /ccs|combo/i.test(connector)) ??
    false;
  // Aansluitingen volgen de vaste Tesla-regel: Model 3/Y altijd CCS;
  // Model S/X t/m 2022 Type 2 en vanaf 2023 CCS.
  const vehicleHasCcs = isTesla3OrY || (isTeslaSOrX ? modelYear >= 2023 : catalogueHasCcs);
  const ccsBlocked =
    selectedModel === "Handmatig"
      ? needsCcsAdapter(selectedModel, modelYear) && !hasCcsAdapter
      : !vehicleHasCcs && !hasCcsAdapter;
  const [autoConsumptionKWh100State, setAutoConsumptionState] = useState<number | null>(null);
  const [autoRangeKmState, setAutoRangeKmState] = useState<number | null>(null);
  // Na een routeberekening is dit de volledig gecorrigeerde praktijkwaarde:
  // basisverbruik + snelheid/verkeer + weer + hoogte + voertuig-/aanhangerextra's.
  // Vóór de eerste route gebruiken we de ingestelde seizoens-/handmatige basis.
  const fallbackTrailerFactor =
    trailerEnabled && trailerReductionEffective > 0
      ? 1 / (1 - Math.min(60, trailerReductionEffective) / 100)
      : 1;
  const effectiveKWh100 =
    autoConsumptionKWh100State ?? wheelAdjustedBaseConsumption * fallbackTrailerFactor;
  // Zonder route is de door de beheerder ingevulde seizoenspraktijkrange leidend.
  // Na een routeberekening nemen we het volledig gecorrigeerde verbruik over.
  // Als er een routeplan is gekozen, is exact diens gevalideerde praktijkrange leidend.
  // De losse preview mag de navigatie- en route-etappeberekening niet overschrijven.
  const fullEnergyRangeKm = Math.max(
    50,
    plannedPracticalRangeKm ??
      (autoRangeKmState != null ? autoRangeKmState : modelRange * fallbackTrailerFactor),
  );
  const availableRange = (fullEnergyRangeKm * batteryPercent) / 100;

  // De kaart leest live uit dezelfde Cloudflare D1-database als het Admin-paneel.
  // De ingebouwde JSON wordt alleen als noodweergave gebruikt als D1 tijdelijk niet bereikbaar is.
  const refreshSuperchargers = useCallback(async () => {
    let lastError: unknown = null;
    // Een tijdelijke Worker/D1-storing mag niet betekenen dat de gebruiker
    // handmatig meerdere keren moet herladen. Probeer kort en begrensd opnieuw.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 12000);
        let response: Response;
        try {
          response = await fetch("/api/public/superchargers", {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            headers: { Accept: "application/json" },
            signal: controller.signal,
          });
        } finally {
          window.clearTimeout(timeout);
        }
        const feed = (await response.json().catch(() => null)) as {
          chargers?: unknown;
          owners?: unknown;
          error?: string;
        } | null;
        if (!response.ok) {
          const error = new Error(
            feed?.error || "Live Superchargerdata kon niet uit Cloudflare D1 worden geladen.",
          );
          if (![502, 503, 504].includes(response.status)) throw error;
          lastError = error;
        } else if (!feed || !Array.isArray(feed.chargers)) {
          lastError = new Error("Cloudflare D1 gaf geen geldige openbare Superchargerlijst terug.");
        } else {
          const mapped = await mapCloudSuperchargers(
            feed.chargers as Parameters<typeof mapCloudSuperchargers>[0],
            Array.isArray(feed.owners)
              ? (feed.owners as Parameters<typeof mapCloudSuperchargers>[1])
              : [],
          );
          liveMapLoadedRef.current = true;
          setSuperchargers(mapped);
          setChargerLoadError(null);
          // D1 blijft leidend; IndexedDB is uitsluitend een lokale startcache.
          void writeCachedPublicSuperchargers(mapped);
          return mapped;
        }
      } catch (error) {
        lastError = error;
      }
      if (attempt < 3) {
        await new Promise((resolve) => window.setTimeout(resolve, 400 * 2 ** attempt));
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("Live Superchargerdata laden uit Cloudflare D1 is mislukt.");
  }, []);

  useEffect(() => {
    let mounted = true;
    let liveFeedLoaded = false;
    // Toon de laatst bekende kaart direct vanuit IndexedDB terwijl D1 op de
    // achtergrond ververst. Een late cache-read mag nooit nieuwere D1-data overschrijven.
    const cachePromise = readCachedPublicSuperchargers();
    void cachePromise.then((cached) => {
      if (!mounted || liveFeedLoaded || liveMapLoadedRef.current || !cached?.length) return;
      setSuperchargers(cached);
      setIsLoadingChargers(false);
    });

    void refreshSuperchargers()
      .then(() => {
        liveFeedLoaded = true;
      })
      .catch(async (error) => {
        console.error("[TeslaNavigation] Live D1-feed laden mislukt:", error);
        const cached = await cachePromise;
        if (cached?.length) {
          if (mounted)
            setChargerLoadError(
              "Live Superchargerdata laden mislukt: " +
                (error instanceof Error ? error.message : String(error)) +
                " De laatst opgeslagen kaartdata wordt getoond.",
            );
          return;
        }
        try {
          const { loadBundledSuperchargers } = await import("@/lib/local-superchargers");
          const fallback = await loadBundledSuperchargers();
          if (mounted) {
            setSuperchargers(fallback);
            setChargerLoadError(
              "Live D1 is niet bereikbaar; je ziet mogelijk verouderde Superchargerdata.",
            );
          }
        } catch (fallbackError) {
          if (mounted)
            setChargerLoadError(
              error instanceof Error ? error.message : "Superchargers konden niet worden geladen.",
            );
          console.error(
            "[TeslaNavigation] Ook de lokale noodlijst kon niet worden geladen:",
            fallbackError,
          );
        }
      })
      .finally(() => {
        if (mounted) setIsLoadingChargers(false);
      });
    return () => {
      mounted = false;
    };
  }, [refreshSuperchargers]);

  // Houd de kaart van openstaande gebruikers actueel wanneer een beheerder
  // een status, beschikbaarheid of laadplekken wijzigt. Alleen pollen op een
  // zichtbaar tabblad en nooit twee D1-verzoeken tegelijk uitvoeren.
  useEffect(() => {
    let refreshing = false;
    const refreshLiveMap = async () => {
      if (refreshing || document.visibilityState !== "visible") return;
      refreshing = true;
      try {
        await refreshSuperchargers();
      } catch (error) {
        // Laat de laatst bekende kaart staan; een tijdelijke netwerkfout mag
        // de kaart niet leegmaken of de gebruiker steeds waarschuwen.
        console.warn("[TeslaNavigation] Live kaartupdate tijdelijk mislukt:", error);
      } finally {
        refreshing = false;
      }
    };
    const timer = window.setInterval(() => {
      void refreshLiveMap();
    }, 30000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refreshLiveMap();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refreshSuperchargers]);

  useEffect(() => {
    setLastAvailabilityUpdate(new Date().toISOString());
  }, []);

  // Load saved route via ?load=<id>
  const [pendingLoadCalc, setPendingLoadCalc] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const loadId = params.get("load");
    if (!loadId) return;
    (async () => {
      type SavedRow = {
        id: string;
        start_lat: number;
        start_lng: number;
        end_lat: number;
        end_lng: number;
        model_name: string;
        battery_percent: number;
        trailer_mode: boolean;
        trailer_reduction: number;
        weather_mode: string;
        time_mode: string;
        payload: unknown;
      };
      // Cloudflare D1 is leidend: haal altijd eerst de nieuwste route op.
      // Gebruik de lokale kopie alleen als D1 tijdelijk niet bereikbaar is of de route daar ontbreekt.
      let data: SavedRow | null = null;
      let cloudError: unknown = null;
      try {
        data = (await getMySavedRoute({ data: { id: loadId } })) as SavedRow | null;
      } catch (error) {
        cloudError = error;
      }
      if (data) {
        cacheSavedRouteRow(data as unknown as { id: string } & Record<string, unknown>);
      } else {
        data = getCachedSavedRouteRow<SavedRow>(loadId);
      }
      if (!data) {
        toast.error(
          cloudError instanceof Error
            ? `Route laden mislukt: ${cloudError.message}`
            : "Route niet gevonden in Cloudflare D1 of lokale opslag",
        );
        return;
      }
      // Een opgeslagen route moet direct het volledige route-infoscherm openen.
      setIsNavigating(false);
      setShowRouteInputs(false);
      setShowSelfRouteMenu(false);
      setStartCoord({ lat: data.start_lat, lng: data.start_lng });
      setDestCoord({ lat: data.end_lat, lng: data.end_lng });
      setSelectedModel(normalizeTeslaModelName(data.model_name));
      setBatteryPercent(data.battery_percent);
      setTrailerEnabled(Boolean(data.trailer_mode));
      setTrailerReductionPercent(data.trailer_reduction);
      setWeatherMode(data.weather_mode as WeatherMode);
      setTimeMode(data.time_mode as TimeMode);
      const payload = (data.payload ?? {}) as {
        plan?: RoutePlan;
        settings?: Record<string, unknown>;
        waypoints?: PlannedWaypoint[];
        startLabel?: string;
        destLabel?: string;
      };
      const st = payload.settings ?? {};
      if (typeof st.targetArrivalPercent === "number")
        setTargetArrivalPercent(Math.max(0, Math.min(100, st.targetArrivalPercent)));
      if (typeof st.chargeTargetPercent === "number")
        setChargeTargetPercent(st.chargeTargetPercent);
      if (typeof st.chargerArrivalTarget === "number")
        setChargerArrivalTarget(st.chargerArrivalTarget);
      if (typeof st.modelYear === "number") setModelYear(st.modelYear);
      if (Array.isArray(payload.waypoints)) setWaypoints(payload.waypoints);
      setPrefill({
        start:
          data.start_address ||
          payload.startLabel ||
          `${data.start_lat.toFixed(5)}, ${data.start_lng.toFixed(5)}`,
        dest:
          data.end_address ||
          payload.destLabel ||
          `${data.end_lat.toFixed(5)}, ${data.end_lng.toFixed(5)}`,
        key: Date.now(),
      });
      if (payload.plan?.route?.coordinates?.length) {
        // Toon de opgeslagen route meteen, maar bereken daarna opnieuw met de herstelde auto-, accu-, datum- en weerinstellingen.
        // Anders blijven de dynamische energie- en aankomstberekeningen leeg bij een ingeladen route.
        setRouteOptions([payload.plan]);
        setSelectedRouteIndex(0);
        setRoute(payload.plan.route);
        setRouteSteps(payload.plan.steps ?? []);
        setChargingStops(payload.plan.stops ?? []);
        setArrivalPercent(payload.plan.arrivalPercent ?? null);
        setLiveBattery(data.battery_percent);
        setPendingLoadCalc(true);
        toast.success("Route geladen · berekeningen worden bijgewerkt");
      } else {
        setPendingLoadCalc(true);
      }
      // Clear query
      window.history.replaceState(null, "", window.location.pathname);
    })();
  }, []);

  useEffect(() => {
    setExcludedChargerIds([]);
    setAcceptedUnknownIds([]);
    setRiskCharger(null);
    setRiskChargerQueue([]);
    strictUnknownExclusionRef.current = false;
  }, [startCoord, destCoord]);
  const recalcAfterExcludeRef = useRef(false);
  useEffect(() => {
    if (!recalcAfterExcludeRef.current) return;
    recalcAfterExcludeRef.current = false;
    // Wacht tot de nieuwe berekenfunctie (met de uitsluiting) klaarstaat.
    const t = window.setTimeout(() => handleCalculateRef.current?.(), 0);
    return () => window.clearTimeout(t);
  }, [excludedChargerIds]);

  // Once superchargers are loaded and a pending load is queued, calculate
  const handleCalculateRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!pendingLoadCalc || superchargers.length === 0 || !startCoord || !destCoord) return;
    // Laat eerst alle herstelde route-/voertuiginstellingen in de berekenfunctie landen.
    const timer = window.setTimeout(() => {
      setPendingLoadCalc(false);
      handleCalculateRef.current?.();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [pendingLoadCalc, superchargers.length, startCoord, destCoord]);

  const watchIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (isNavigating) {
      if (!navigator.geolocation) {
        setGpsError(true);
        console.warn("[TeslaNavigation] Deze browser biedt geen GPS-locatie aan.");
        return;
      }
      watchIdRef.current = navigator.geolocation.watchPosition(
        (pos) => {
          setGpsError(false);
          const newPos = { lat: pos.coords.latitude, lng: pos.coords.longitude };
          let measuredSpeedKmh =
            typeof pos.coords.speed === "number" &&
            Number.isFinite(pos.coords.speed) &&
            pos.coords.speed >= 0
              ? pos.coords.speed * 3.6
              : null;
          if (
            measuredSpeedKmh === null &&
            prevPositionRef.current &&
            prevPositionTimestampRef.current !== null
          ) {
            const elapsedSeconds = (pos.timestamp - prevPositionTimestampRef.current) / 1000;
            if (elapsedSeconds >= 1 && elapsedSeconds <= 15) {
              const previous = prevPositionRef.current;
              const travelledKm = haversineDistance(
                previous.lat,
                previous.lng,
                newPos.lat,
                newPos.lng,
              );
              const derivedSpeed = travelledKm / (elapsedSeconds / 3600);
              if (Number.isFinite(derivedSpeed) && derivedSpeed <= 200)
                measuredSpeedKmh = derivedSpeed;
            }
          }
          setCurrentSpeedKmh(measuredSpeedKmh === null ? null : Math.round(measuredSpeedKmh));
          // Compute heading from GPS heading or from prev->new bearing
          let h: number | null =
            typeof pos.coords.heading === "number" && !isNaN(pos.coords.heading)
              ? pos.coords.heading
              : null;
          if (h === null && prevPositionRef.current) {
            const prev = prevPositionRef.current;
            const dy = newPos.lat - prev.lat;
            const dx =
              (newPos.lng - prev.lng) * Math.cos((((newPos.lat + prev.lat) / 2) * Math.PI) / 180);
            if (Math.abs(dx) + Math.abs(dy) > 1e-6) {
              h = (Math.atan2(dx, dy) * 180) / Math.PI;
              if (h < 0) h += 360;
            }
          }
          if (h !== null) setCurrentHeading(h);
          prevPositionRef.current = newPos;
          prevPositionTimestampRef.current = pos.timestamp;
          // Bewaar steeds de nieuwste GPS-fix als doel. Laat één doorlopende animatie
          // daar vloeiend naartoe bewegen; een nieuwe GPS-fix mag de huidige beweging
          // nooit afbreken of opnieuw vanaf nul laten beginnen.
          gpsTargetPositionRef.current = newPos;
          if (!displayedPositionRef.current) {
            displayedPositionRef.current = newPos;
            setCurrentPosition(newPos);
            return;
          }
          if (gpsAnimationFrameRef.current === null) {
            let previousFrameTime = 0;
            let lastPaint = 0;
            const animate = (now: number) => {
              const target = gpsTargetPositionRef.current;
              const current = displayedPositionRef.current;
              if (!target || !current) {
                gpsAnimationFrameRef.current = null;
                return;
              }
              const deltaMs = previousFrameTime ? Math.min(50, now - previousFrameTime) : 16;
              previousFrameTime = now;
              // Exponentiële smoothing is onafhankelijk van de GPS-updatefrequentie.
              const alpha = 1 - Math.exp(-deltaMs / 260);
              const next = {
                lat: current.lat + (target.lat - current.lat) * alpha,
                lng: current.lng + (target.lng - current.lng) * alpha,
              };
              const remaining = Math.abs(target.lat - next.lat) + Math.abs(target.lng - next.lng);
              const settled = remaining < 0.000003;
              const displayed = settled ? target : next;
              displayedPositionRef.current = displayed;
              // Maximaal 30 updates per seconde voorkomt onnodige zware kaart-redraws.
              if (now - lastPaint >= 33 || settled) {
                lastPaint = now;
                setCurrentPosition(displayed);
              }
              if (settled) {
                gpsAnimationFrameRef.current = null;
              } else {
                gpsAnimationFrameRef.current = requestAnimationFrame(animate);
              }
            };
            gpsAnimationFrameRef.current = requestAnimationFrame(animate);
          }
        },
        (error) => {
          console.warn("[TeslaNavigation] GPS niet beschikbaar:", error.message);
          setGpsError(true);
        },
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 },
      );
    } else {
      if (watchIdRef.current !== null) {
        navigator.geolocation?.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      setCurrentPosition(null);
      setGpsError(false);
      setCurrentSpeedKmh(null);
      setCurrentHeading(null);
      prevPositionRef.current = null;
      prevPositionTimestampRef.current = null;
      displayedPositionRef.current = null;
      if (gpsAnimationFrameRef.current !== null) {
        cancelAnimationFrame(gpsAnimationFrameRef.current);
        gpsAnimationFrameRef.current = null;
      }
    }
    return () => {
      if (watchIdRef.current !== null) {
        navigator.geolocation?.clearWatch(watchIdRef.current);
      }
      if (gpsAnimationFrameRef.current !== null) {
        cancelAnimationFrame(gpsAnimationFrameRef.current);
        gpsAnimationFrameRef.current = null;
      }
    };
  }, [isNavigating]);

  const fetchRouteWithInstructions = useCallback(
    async (
      start: [number, number],
      end: [number, number],
      intermediateWaypoints?: [number, number][],
      alternativeIndex: number = 0,
      avoidMotorway: boolean = false,
    ): Promise<{ route: RouteResult; steps: RouteStep[] } | null> => {
      const allPoints: [number, number][] = [start];
      if (intermediateWaypoints && intermediateWaypoints.length > 0) {
        allPoints.push(...intermediateWaypoints);
      }
      allPoints.push(end);

      const coordString = allPoints.map((c) => `${c[0]},${c[1]}`).join(";");

      const baseQuery = `overview=full&geometries=geojson&steps=true&alternatives=false`;
      const osrmUrls = [
        ...(avoidMotorway
          ? [
              `https://router.project-osrm.org/route/v1/driving/${coordString}?${baseQuery}&exclude=motorway`,
              `https://routing.openstreetmap.de/routed-car/route/v1/driving/${coordString}?${baseQuery}&exclude=motorway`,
            ]
          : []),
        `https://router.project-osrm.org/route/v1/driving/${coordString}?${baseQuery}`,
        `https://routing.openstreetmap.de/routed-car/route/v1/driving/${coordString}?${baseQuery}`,
      ];

      const parseResponse = async (
        osrmUrl: string,
      ): Promise<{ route: RouteResult; steps: RouteStep[] } | null> => {
        const controller = new AbortController();
        // Keep route calculation responsive when a public OSRM endpoint stalls.
        const timeoutId = globalThis.setTimeout(() => controller.abort(), 12000);
        try {
          const response = await fetch(osrmUrl, { signal: controller.signal });
          if (!response.ok) return null;
          const data = await response.json();
          if (!Array.isArray(data.routes) || data.routes.length === 0) return null;
          const osrmRoute: OSRMRoute =
            data.routes[Math.min(alternativeIndex, data.routes.length - 1)];
          const coordinates = osrmRoute.geometry?.coordinates;
          if (
            !Number.isFinite(osrmRoute.distance) ||
            osrmRoute.distance <= 0 ||
            osrmRoute.distance > 50_000_000 ||
            !Number.isFinite(osrmRoute.duration) ||
            osrmRoute.duration <= 0 ||
            osrmRoute.duration > 30 * 24 * 60 * 60 ||
            !Array.isArray(coordinates) ||
            coordinates.length < 2 ||
            !coordinates.every(
              (point) =>
                Array.isArray(point) &&
                point.length >= 2 &&
                Number.isFinite(point[0]) &&
                Number.isFinite(point[1]) &&
                Math.abs(point[0]) <= 180 &&
                Math.abs(point[1]) <= 90,
            )
          )
            return null;
          const rawSteps = (osrmRoute.legs ?? []).flatMap((leg) => leg.steps ?? []);
          const steps = normalizeRouteSteps(rawSteps, coordinates);
          return {
            route: detectFerrySegments(
              {
                coordinates,
                totalDistanceKm: Math.round(osrmRoute.distance / 1000),
                totalTimeMin: Math.round(osrmRoute.duration / 60),
              },
              steps,
            ),
            steps,
          };
        } catch {
          return null;
        } finally {
          globalThis.clearTimeout(timeoutId);
        }
      };

      // Eerst één aanvraag met alle laadstops als via-punten.
      const routed = await Promise.all(osrmUrls.map(parseResponse));
      const direct = routed.find(
        (result): result is { route: RouteResult; steps: RouteStep[] } => result !== null,
      );
      if (direct) return direct;

      // Reserve: probeer dezelfde punten via de wereldwijde Valhalla-router.
      const valhallaDirect = await fetchValhallaRoutes(allPoints, 0, avoidMotorway, 25000);
      const valhallaRoute =
        valhallaDirect[Math.min(alternativeIndex, Math.max(0, valhallaDirect.length - 1))];
      if (valhallaRoute) return valhallaRoute;

      // Bij precies twee punten zijn de OSRM- en Valhalla-aanvragen hierboven
      // al de volledige routepoging. De segmentfallback zou exact dezelfde
      // aanvraag opnieuw doen en de gebruiker onnodig laten wachten.
      if (allPoints.length === 2) return null;

      // Sommige publieke routers weigeren lange aanvragen met veel via-punten.
      // Routeer dan ieder deeltraject afzonderlijk, zodat geen laadstop wordt overgeslagen.
      const segmentQuery = "overview=full&geometries=geojson&steps=true&alternatives=false";
      const routeSegment = async (from: [number, number], to: [number, number]) => {
        const pair = [from, to].map((point) => `${point[0]},${point[1]}`).join(";");
        const urls = [
          `https://router.project-osrm.org/route/v1/driving/${pair}?${segmentQuery}`,
          `https://routing.openstreetmap.de/routed-car/route/v1/driving/${pair}?${segmentQuery}`,
        ];
        const responses = await Promise.all(urls.map(parseResponse));
        const osrmRoute = responses.find(
          (result): result is { route: RouteResult; steps: RouteStep[] } => result !== null,
        );
        if (osrmRoute) return osrmRoute;
        return (await fetchValhallaRoutes([from, to], 0))[0] ?? null;
      };
      const segments: { route: RouteResult; steps: RouteStep[] }[] = [];
      for (let index = 0; index < allPoints.length - 1; index += 1) {
        const segment = await routeSegment(allPoints[index], allPoints[index + 1]);
        if (!segment) return null;
        segments.push(segment);
      }
      const coordinates = segments.flatMap((segment, index) =>
        index === 0 ? segment.route.coordinates : segment.route.coordinates.slice(1),
      );
      return {
        route: {
          coordinates,
          totalDistanceKm: segments.reduce(
            (sum, segment) => sum + segment.route.totalDistanceKm,
            0,
          ),
          totalTimeMin: segments.reduce((sum, segment) => sum + segment.route.totalTimeMin, 0),
        },
        steps: segments.flatMap((segment) => segment.steps),
      };
    },
    [],
  );

  /** Haalt snel meerdere routevarianten op via twee onafhankelijke OSRM-providers. */
  const fetchRouteAlternatives = useCallback(
    async (
      start: [number, number],
      end: [number, number],
      via: [number, number][],
    ): Promise<{ route: RouteResult; steps: RouteStep[] }[]> => {
      const coordString = [start, ...via, end].map((c) => `${c[0]},${c[1]}`).join(";");
      const baseQuery = `overview=full&geometries=geojson&steps=true&alternatives=3`;
      const providers = [
        `https://router.project-osrm.org/route/v1/driving/${coordString}?${baseQuery}`,
        `https://routing.openstreetmap.de/routed-car/route/v1/driving/${coordString}?${baseQuery}`,
      ];

      const parse = async (
        url: string,
        timeoutMs = 10000,
      ): Promise<{ route: RouteResult; steps: RouteStep[] }[]> => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
          if (!response.ok) return [];
          const data = await response.json();
          const routes: OSRMRoute[] = Array.isArray(data.routes) ? data.routes : [];
          return routes
            .filter(
              (item) =>
                Number.isFinite(item.distance) &&
                item.distance > 0 &&
                item.distance <= 50_000_000 &&
                Number.isFinite(item.duration) &&
                item.duration > 0 &&
                item.duration <= 30 * 24 * 60 * 60 &&
                Array.isArray(item.geometry?.coordinates) &&
                item.geometry.coordinates.length > 1 &&
                item.geometry.coordinates.every(
                  (point) =>
                    Array.isArray(point) &&
                    point.length >= 2 &&
                    Number.isFinite(point[0]) &&
                    Number.isFinite(point[1]) &&
                    Math.abs(point[0]) <= 180 &&
                    Math.abs(point[1]) <= 90,
                ),
            )
            .map((osrmRoute) => {
              const rawSteps = (osrmRoute.legs ?? []).flatMap((leg) =>
                (leg.steps ?? []).filter((step) => step.maneuver?.type !== "depart"),
              );
              const steps = normalizeRouteSteps(rawSteps, osrmRoute.geometry.coordinates);
              return {
                route: detectFerrySegments(
                  {
                    coordinates: osrmRoute.geometry.coordinates,
                    totalDistanceKm: osrmRoute.distance / 1000,
                    totalTimeMin: osrmRoute.duration / 60,
                  },
                  steps,
                ),
                steps,
              };
            });
        } catch {
          return [];
        } finally {
          globalThis.clearTimeout(timeoutId);
        }
      };

      // De twee providers werken parallel; geen lange reeks van vijf aanvragen achter elkaar.
      let results = (await Promise.all(providers.map((url) => parse(url)))).flat();

      // Sommige publieke routers weigeren een alternatives-aanvraag. Probeer dan
      // parallel een lichte standaardroute, zodat één providerstoring niet alles blokkeert.
      if (results.length === 0) {
        const fallbackQuery = "overview=full&geometries=geojson&steps=true&alternatives=false";
        const [osrmFallback, valhallaFallback] = await Promise.all([
          Promise.all(
            providers.map((url) => parse(url.replace(baseQuery, fallbackQuery), 8000)),
          ).then((groups) => groups.flat()),
          fetchValhallaRoutes([start, ...via, end], via.length === 0 ? 2 : 0, false, 15000),
        ]);
        results = [...osrmFallback, ...valhallaFallback];
      }

      // OSRM kiest soms alleen een landroute en laat een bruikbare veerverbinding
      // weg. Controleer bij langere ritten daarom ook Valhalla en voeg uitsluitend
      // alternatieven toe waarin de router expliciet een ferry-manoeuvre herkent.
      if (
        !results.some((candidate) => (candidate.route.ferrySegments?.length ?? 0) > 0) &&
        haversineDistance(start[1], start[0], end[1], end[0]) > 150
      ) {
        const valhallaFerries = await fetchValhallaRoutes([start, ...via, end], 0, false, 7000);
        results.push(
          ...valhallaFerries.filter(
            (candidate) => (candidate.route.ferrySegments?.length ?? 0) > 0,
          ),
        );
      }

      // Verwijder alleen routes die vrijwel hetzelfde traject volgen.
      const unique: { route: RouteResult; steps: RouteStep[] }[] = [];
      const overlapRatio = (a: RouteResult, b: RouteResult) => {
        const coords = a.coordinates;
        if (coords.length < 2 || b.coordinates.length < 2) return 1;
        const samples = Array.from(
          { length: 25 },
          (_, index) =>
            coords[Math.min(coords.length - 1, Math.round((index * (coords.length - 1)) / 24))],
        );
        const near = samples.filter(
          ([lng, lat]) => distanceToRoute(lat, lng, b.coordinates) <= 3,
        ).length;
        return near / samples.length;
      };
      for (const candidate of results) {
        if (
          unique.some(
            (existing) =>
              overlapRatio(existing.route, candidate.route) >= 0.84 &&
              overlapRatio(candidate.route, existing.route) >= 0.84,
          )
        )
          continue;
        unique.push(candidate);
      }
      return unique.sort((a, b) => a.route.totalTimeMin - b.route.totalTimeMin);
    },
    [],
  );

  // Live actieradius-preview: bereken weer, hoogte en verwachte snelheid al
  // zodra er een startlocatie is gekozen; de gebruiker hoeft niet eerst de route te starten.
  const rangePreviewRequestRef = useRef(0);
  const routePreviewCacheRef = useRef<
    Map<string, { coordinates: [number, number][]; distanceKm: number; durationMin: number }>
  >(new Map());
  useEffect(() => {
    const requestId = ++rangePreviewRequestRef.current;
    let active = true;
    const origin = startCoord ?? currentPosition ?? destCoord;
    if (!origin) {
      setAutoConsumptionState(null);
      setAutoRangeKmState(null);
      setAutoConsumption(null);
      setRouteWeather(null);
      return () => {
        active = false;
      };
    }

    const localDate = [
      departureDate.getFullYear(),
      String(departureDate.getMonth() + 1).padStart(2, "0"),
      String(departureDate.getDate()).padStart(2, "0"),
    ].join("-");
    const selectedDepartureTime = departTime || departureDate.toTimeString().slice(0, 5);
    const preview = async () => {
      let coordinates: [number, number][] = [
        [origin.lng, origin.lat],
        [origin.lng + 0.01, origin.lat],
      ];
      let routeDistanceKm = 0;
      let routeDurationMin = 0;
      const hasDestination =
        !!destCoord && (destCoord.lat !== origin.lat || destCoord.lng !== origin.lng);

      if (hasDestination) {
        const start = { lat: origin.lat, lng: origin.lng };
        const end = destCoord!;
        const existingMatches =
          route?.coordinates?.length &&
          haversineDistance(
            route.coordinates[0][1],
            route.coordinates[0][0],
            start.lat,
            start.lng,
          ) < 2 &&
          haversineDistance(
            route.coordinates[route.coordinates.length - 1][1],
            route.coordinates[route.coordinates.length - 1][0],
            end.lat,
            end.lng,
          ) < 2;
        if (existingMatches && route) {
          coordinates = route.coordinates;
          routeDistanceKm = route.totalDistanceKm;
          routeDurationMin = route.totalTimeMin;
        } else {
          const via = waypoints
            .filter((point) => !point.corridor)
            .map((point) => [point.lng, point.lat] as [number, number]);
          const previewKey = [[start.lng, start.lat], ...via, [end.lng, end.lat]]
            .map(([lng, lat]) => `${lng.toFixed(3)},${lat.toFixed(3)}`)
            .join(";");
          const cachedRoute = routePreviewCacheRef.current.get(previewKey);
          if (cachedRoute) {
            coordinates = cachedRoute.coordinates;
            routeDistanceKm = cachedRoute.distanceKm;
            routeDurationMin = cachedRoute.durationMin;
          } else {
            const bases = await fetchRouteAlternatives(
              [start.lng, start.lat],
              [end.lng, end.lat],
              via,
            );
            if (bases.length) {
              const base = bases[0];
              coordinates = base.route.coordinates;
              routeDistanceKm = base.route.totalDistanceKm;
              routeDurationMin = base.route.totalTimeMin;
              routePreviewCacheRef.current.set(previewKey, {
                coordinates,
                distanceKm: routeDistanceKm,
                durationMin: routeDurationMin,
              });
              if (routePreviewCacheRef.current.size > 12) {
                const oldest = routePreviewCacheRef.current.keys().next().value;
                if (oldest) routePreviewCacheRef.current.delete(oldest);
              }
            }
          }
        }
      }

      const [profile, fetchedWeather] = await Promise.all([
        fetchElevationProfile(coordinates),
        fetchRouteWeather(coordinates, localDate, selectedDepartureTime),
      ]);
      if (!active || requestId !== rangePreviewRequestRef.current) return;

      let weather: RouteWeather | null = fetchedWeather;
      if (
        consumptionMode === "manual" &&
        (manualWeather.tempC !== undefined ||
          manualWeather.windMs !== undefined ||
          manualWeather.precipitationMm !== undefined)
      ) {
        weather = {
          tempC:
            manualWeather.tempC ?? fetchedWeather?.tempC ?? (weatherMode === "winter" ? 0 : 15),
          windMs: manualWeather.windMs ?? fetchedWeather?.windMs ?? 3,
          precipitationMm: manualWeather.precipitationMm ?? fetchedWeather?.precipitationMm ?? 0,
          snowfallCm: fetchedWeather?.snowfallCm ?? 0,
          fogFraction: fetchedWeather?.fogFraction ?? 0,
          temperatureSegments: fetchedWeather?.temperatureSegments,
          weatherSegments: fetchedWeather?.weatherSegments,
        };
      }
      const elevation =
        profile && routeDistanceKm > 0
          ? elevationConsumptionMultiplier(profile, routeDistanceKm)
          : { multiplier: 1, ascentM: 0, descentM: 0 };

      let avgSpeedKmh =
        routeDistanceKm > 0 && routeDurationMin > 0
          ? (routeDistanceKm / routeDurationMin) * 60
          : 90;
      // Geen TomTom-verkeersaanvragen tijdens de live bereik-preview.
      // Files worden pas gecontroleerd nadat de gebruiker een route heeft berekend,
      // op basis van de definitieve routegeometrie.

      const vehicleSeasonalConsumption = activeVehicle
        ? weatherMode === "winter"
          ? activeVehicle.winter_consumption_kwh100
          : activeVehicle.summer_consumption_kwh100
        : null;
      const catalogueBase =
        weatherMode === "winter"
          ? selectedCatalogueVehicle?.winterConsumptionKWh100
          : (selectedCatalogueVehicle?.summerConsumptionKWh100 ??
            selectedCatalogueVehicle?.consumptionKWh100);
      // In automatische modus zijn de ingevulde jaarspecificaties leidend.
      // Een opgeslagen persoonlijke auto is alleen een terugval als het
      // geselecteerde model/jaar geen verbruiksprofiel bevat.
      const manualBase =
        consumptionMode === "manual" && manualConsumptionKWh100 > 0
          ? manualConsumptionKWh100
          : null;
      const catalogueConsumption = catalogueBase && catalogueBase > 0 ? catalogueBase : null;
      const savedConsumption =
        vehicleSeasonalConsumption && vehicleSeasonalConsumption > 0
          ? vehicleSeasonalConsumption
          : null;
      const selectedBaseConsumption =
        (manualBase ??
          catalogueConsumption ??
          catalogueRangeConsumption ??
          savedConsumption ??
          defaultModelConsumptionKWh100(selectedModel)) * Math.max(0.9, wheelConsumptionFactor);
      const vehicleExtraPercent = activeVehicle
        ? (activeVehicle.roof_or_rack_extra_percent ?? 0) +
          (activeVehicle.winter_tires_extra_percent ?? 0)
        : 0;
      const estimate = estimateConsumption({
        modelName: selectedModel,
        batteryKWh: packKWh,
        rangeKm: modelRange,
        baseConsumptionKWh100: selectedBaseConsumption,
        avgSpeedKmh,
        weatherMode,
        timeMode,
        trailerReductionPercent: trailerEnabled ? trailerReductionEffective : 0,
        elevationMultiplier: elevation.multiplier,
        weather,
      });
      const correctedConsumption = estimate.kWh100 * (1 + vehicleExtraPercent / 100);
      setAutoConsumption(estimate.kWh100);
      setAutoConsumptionState(correctedConsumption);
      // Behoud de door de beheerder ingevoerde seizoensrange als basis.
      // Pas alleen de berekende route-/weercorrectie toe; leid de range niet
      // opnieuw af uit een mogelijk afwijkende accu-capaciteit.
      const correctionFactor = correctedConsumption / Math.max(1, selectedBaseConsumption);
      setAutoRangeKmState(Math.round(modelRange / Math.max(0.5, correctionFactor)));
      setRouteWeather(weather);
      setElevProfile(profile);
    };

    void preview().catch(() => {
      if (active && requestId === rangePreviewRequestRef.current) {
        // Houd de laatst geldige schatting vast; bij een tijdelijke weerdienststoring
        // valt de UI terug op de ingestelde seizoensbasis.
        setAutoConsumptionState(null);
        setAutoRangeKmState(null);
      }
    });
    return () => {
      active = false;
    };
  }, [
    startCoord,
    destCoord,
    currentPosition,
    waypoints,
    route,
    departureDate,
    departTime,
    tripDate,
    selectedModel,
    selectedCatalogueVehicle,
    activeVehicle,
    packKWh,
    modelRange,
    wheelConsumptionFactor,
    weatherMode,
    timeMode,
    trailerEnabled,
    trailerReductionEffective,
    consumptionMode,
    manualConsumptionKWh100,
    manualWeather,
    onlineTraffic,
    isFutureTrip,
    fetchRouteAlternatives,
    fetchTrafficRoutesFn,
  ]);

  // Dezelfde geselecteerde profielaccu wordt gebruikt voor bereik én laadtijd.
  const batteryCapacityOverride = packKWh;

  /** Berekent voor één routegeometrie de laadstops op basis van de ingevulde percentages. */
  const buildPlan = useCallback(
    async (
      base: { route: RouteResult; steps: RouteStep[] },
      fromCoord: { lat: number; lng: number },
      toCoord: { lat: number; lng: number },
      fromBattery: number,
      extraWaypoints: PlannedWaypoint[],
    ): Promise<RoutePlan | null> => {
      // Hoogte en weer zijn voor alle routevarianten vrijwel gelijk: cache op
      // afgeronde begin-/eindpunt zodat 5 varianten niet 5x het netwerk raken.
      const first = base.route.coordinates[0];
      const last = base.route.coordinates[base.route.coordinates.length - 1];
      const cacheKey =
        first && last
          ? `${first[0].toFixed(1)},${first[1].toFixed(1)}>${last[0].toFixed(1)},${last[1].toFixed(1)}|${tripDate || [departureDate.getFullYear(), String(departureDate.getMonth() + 1).padStart(2, "0"), String(departureDate.getDate()).padStart(2, "0")].join("-")}|${departTime || departureDate.toTimeString().slice(0, 5)}`
          : null;
      let elevationWeather = cacheKey ? elevationWeatherCacheRef.current.get(cacheKey) : undefined;
      if (!elevationWeather && cacheKey) {
        let pending = elevationWeatherPendingRef.current.get(cacheKey);
        if (!pending) {
          pending = Promise.all([
            fetchElevationProfile(base.route.coordinates),
            fetchRouteWeather(
              base.route.coordinates,
              tripDate ||
                [
                  departureDate.getFullYear(),
                  String(departureDate.getMonth() + 1).padStart(2, "0"),
                  String(departureDate.getDate()).padStart(2, "0"),
                ].join("-"),
              departTime || departureDate.toTimeString().slice(0, 5),
            ),
          ])
            .then(([profile, weather]) => {
              const value: ElevationWeather = [profile, weather];
              elevationWeatherCacheRef.current.set(cacheKey, value);
              if (elevationWeatherCacheRef.current.size > 12) {
                const oldest = elevationWeatherCacheRef.current.keys().next().value;
                if (oldest) elevationWeatherCacheRef.current.delete(oldest);
              }
              return value;
            })
            .finally(() => {
              elevationWeatherPendingRef.current.delete(cacheKey);
            });
          elevationWeatherPendingRef.current.set(cacheKey, pending);
        }
        // Weer/hoogte verrijken de berekening, maar mogen de route niet minutenlang ophouden.
        // De gedeelde aanvraag blijft op de achtergrond lopen en vult de cache voor de volgende berekening.
        elevationWeather = await Promise.race<ElevationWeather>([
          pending,
          new Promise<ElevationWeather>((resolve) => {
            setTimeout(() => resolve([null, null]), 1600);
          }),
        ]);
      }
      if (!elevationWeather) {
        elevationWeather = await Promise.race<ElevationWeather>([
          Promise.all([
            fetchElevationProfile(base.route.coordinates),
            fetchRouteWeather(
              base.route.coordinates,
              tripDate ||
                [
                  departureDate.getFullYear(),
                  String(departureDate.getMonth() + 1).padStart(2, "0"),
                  String(departureDate.getDate()).padStart(2, "0"),
                ].join("-"),
              departTime || departureDate.toTimeString().slice(0, 5),
            ),
          ]),
          new Promise<ElevationWeather>((resolve) => {
            setTimeout(() => resolve([null, null]), 1600);
          }),
        ]);
      }
      const [elevationProfile, fetchedWeather] = elevationWeather;
      // Handmatig: ingevuld weer gaat vóór de verwachting.
      let weather: RouteWeather | null = fetchedWeather;
      if (
        consumptionMode === "manual" &&
        (manualWeather.tempC !== undefined ||
          manualWeather.windMs !== undefined ||
          manualWeather.precipitationMm !== undefined)
      ) {
        weather = {
          tempC: manualWeather.tempC ?? fetchedWeather?.tempC ?? 15,
          windMs: manualWeather.windMs ?? fetchedWeather?.windMs ?? 3,
          precipitationMm: manualWeather.precipitationMm ?? fetchedWeather?.precipitationMm ?? 0,
          snowfallCm: fetchedWeather?.snowfallCm ?? 0,
          fogFraction: fetchedWeather?.fogFraction ?? 0,
          temperatureSegments: fetchedWeather?.temperatureSegments,
        };
      }
      const elevation = elevationProfile
        ? elevationConsumptionMultiplier(elevationProfile, base.route.totalDistanceKm)
        : { multiplier: 1, ascentM: 0, descentM: 0 };
      // Gebruik, wanneer live files zijn ingeschakeld, dezelfde verkeersroute
      // en reistijd ook voor het energieverbruik. Zo wordt stapvoets verkeer
      // niet behandeld alsof de auto de vrije-doorstromingssnelheid rijdt.
      const trafficRouteForEnergy =
        useLiveTraffic &&
        !base.route.ferrySegments?.length &&
        !extraWaypoints.some((point) => point.corridor)
          ? await fetchTrafficRoutesFn({
              data: {
                origin: fromCoord,
                destination: toCoord,
                waypoints: extraWaypoints
                  .filter((point) => !point.corridor)
                  .slice(0, 20)
                  .map((point) => ({ lat: point.lat, lng: point.lng })),
                routeCoordinates: base.route.coordinates,
                baseDistanceKm: base.route.totalDistanceKm,
                baseTimeMin: Math.max(
                  1,
                  base.route.totalTimeMin -
                    (base.route.ferrySegments ?? []).reduce(
                      (sum, segment) => sum + segment.durationMin,
                      0,
                    ),
                ),
                avoidHighways: false,
                alternatives: false,
              },
            })
              .then((routes) => {
                setTrafficProviderError(null);
                return routes?.[0] ?? null;
              })
              .catch((error: unknown) => {
                setTrafficProviderError(
                  error instanceof Error ? error.message : "Files konden niet worden opgehaald.",
                );
                return null;
              })
          : null;
      const speedDistanceKm = trafficRouteForEnergy?.totalDistanceKm ?? base.route.totalDistanceKm;
      const ferryDurationMin = (base.route.ferrySegments ?? []).reduce(
        (sum, segment) => sum + segment.durationMin,
        0,
      );
      const speedTimeMin =
        trafficRouteForEnergy?.totalTimeMin ??
        Math.max(1, base.route.totalTimeMin - ferryDurationMin);
      const avgSpeedKmh = speedTimeMin > 0 ? (speedDistanceKm / speedTimeMin) * 60 : 90;
      const vehicleSeasonalConsumption = activeVehicle
        ? weatherMode === "winter"
          ? activeVehicle.winter_consumption_kwh100
          : activeVehicle.summer_consumption_kwh100
        : null;
      const vehicleExtraPercent = activeVehicle
        ? (activeVehicle.roof_or_rack_extra_percent ?? 0) +
          (activeVehicle.winter_tires_extra_percent ?? 0)
        : 0;
      const catalogueBase =
        weatherMode === "winter"
          ? selectedCatalogueVehicle?.winterConsumptionKWh100
          : (selectedCatalogueVehicle?.summerConsumptionKWh100 ??
            selectedCatalogueVehicle?.consumptionKWh100);
      // De admin-jaarspecificatie is in automatische modus leidend.
      // Persoonlijke voertuigwaarden zijn alleen een terugval als het
      // gekozen model/jaar geen ingevuld seizoensverbruik of praktijkbereik heeft.
      const manualBase =
        consumptionMode === "manual" && manualConsumptionKWh100 > 0
          ? manualConsumptionKWh100
          : null;
      const catalogueConsumption = catalogueBase && catalogueBase > 0 ? catalogueBase : null;
      const savedConsumption =
        vehicleSeasonalConsumption && vehicleSeasonalConsumption > 0
          ? vehicleSeasonalConsumption
          : null;
      const selectedBaseConsumption =
        (manualBase ??
          catalogueConsumption ??
          catalogueRangeConsumption ??
          savedConsumption ??
          defaultModelConsumptionKWh100(selectedModel)) * Math.max(0.9, wheelConsumptionFactor);
      const auto = estimateConsumption({
        modelName: selectedModel,
        batteryKWh: packKWh,
        rangeKm: modelRange,
        baseConsumptionKWh100: selectedBaseConsumption,
        avgSpeedKmh,
        weatherMode,
        timeMode,
        trailerReductionPercent: trailerReductionEffective,
        elevationMultiplier: elevation.multiplier,
        weather,
      });
      const baseConsumptionKWh100 = auto.kWh100;
      // Ook handmatig ingevoerd verbruik is een basiswaarde, geen uitschakeling
      // van de correcties voor snelheid/verkeer, weer, hoogte en aanhanger.
      const consumptionKWh100 = baseConsumptionKWh100 * (1 + vehicleExtraPercent / 100);
      // Dezelfde correctie als de zichtbare bereik-preview: admin-praktijkrange
      // gedeeld door alle routegebonden verbruiksfactoren (weer, snelheid, hoogte,
      // aanhanger en voertuigextra's). Deze waarde stuurt ook de laadstopplanner.
      const practicalRangeKm = Math.max(
        50,
        modelRange / Math.max(0.5, consumptionKWh100 / selectedBaseConsumption),
      ); // één range voor UI, laadstopkeuze en definitieve validatie
      setAutoConsumption(auto.kWh100);
      setAutoConsumptionState(consumptionKWh100);
      setRouteWeather(weather);
      setElevProfile(elevationProfile);
      const folkestone = distanceToRoute(51.096, 1.132, base.route.coordinates) < 15;
      const coquelles = distanceToRoute(50.934, 1.811, base.route.coordinates) < 15;
      // Laden bij een tussenstop: zelf gekozen Supercharger (vergrendeld = nooit vervangen),
      // anders Supercharger binnen 1,5 km, anders lader van derden met echte naam.
      const forcedStops = await Promise.all(
        extraWaypoints
          .filter(
            (wp) =>
              !wp.corridor &&
              ((wp.locked && wp.chargerId) || wp.chargeMode === "forced" || wp.charge),
          )
          .map(async (wp) => {
            const picked = wp.chargerId
              ? (superchargers.find((c) => c.id === wp.chargerId) ?? null)
              : null;
            let nearest: Supercharger | null = picked;
            let best = 1.5;
            if (!nearest) {
              for (const c of superchargers) {
                const d = haversineDistance(wp.lat, wp.lng, c.lat, c.lng);
                if (d < best) {
                  best = d;
                  nearest = c;
                }
              }
            }
            const charger: Supercharger =
              nearest ?? (await lookupThirdPartyCharger(wp.lat, wp.lng, wp.label));
            return {
              routeKm: projectOntoRoute(
                nearest?.lat ?? wp.lat,
                nearest?.lng ?? wp.lng,
                base.route.coordinates,
              ).km,
              chargeTo: Math.max(10, Math.min(100, wp.chargeTo || 80)),
              chargeMinutes: wp.chargeMinutes,
              charger,
              kw: nearest
                ? effectiveChargeSpeedKw(
                    parseMaxSpeed(nearest.stallTypes, nearest.maxSpeedKw, nearest.chargerConfigs),
                    selectedModel,
                    carMaxKwOverride,
                  )
                : Math.min(charger.maxSpeedKw ?? 50, carMaxKwOverride ?? 250),
            };
          }),
      );
      // Een CCS-adapter maakt ook publieke CCS-snellaadstations bruikbaar.
      // Dit is noodzakelijk voor internationale trajecten waar Tesla geen dekking heeft
      // (onder meer delen van de Balkan). Zoek stations langs de daadwerkelijke wegroute.
      const thirdPartyCcsChargers = ccsBlocked
        ? []
        : await findThirdPartyCcsChargersAlongRoute(base.route.coordinates);
      const isTeslaOperator = (charger: Supercharger) => {
        const operator = charger.construction?.ownerIsOperator
          ? charger.ownerName || charger.construction?.operatorName || "Tesla"
          : charger.construction?.operatorName?.trim() || "Tesla";
        return operator.trim().toLocaleLowerCase("nl-NL") === "tesla";
      };
      const eligibleSuperchargers = avoidNonTeslaOperators
        ? superchargers.filter(isTeslaOperator)
        : superchargers;
      const routeChargers = [
        ...eligibleSuperchargers,
        ...thirdPartyCcsChargers.filter(
          (candidate) =>
            !eligibleSuperchargers.some(
              (existing) =>
                haversineDistance(candidate.lat, candidate.lng, existing.lat, existing.lng) < 1,
            ),
        ),
      ];

      const calcOpts = {
        modelRangeKm: practicalRangeKm,
        practicalRangeKm,
        batteryPercent: fromBattery,
        trailerReductionPercent: trailerReductionEffective,
        // Onbekende locaties worden pas als laatste redmiddel geprobeerd.
        // Als een route zonder onbekende status niet haalbaar is, volgt hieronder een risicokeuze.
        chargers: routeChargers.filter(
          (charger) =>
            charger.status !== "unknown" ||
            acceptedUnknownIds.includes(charger.id ?? "") ||
            acceptedUnknownIds.includes(charger.name),
        ),
        modelName: selectedModel,
        // Een aankomstreserve van 100% is fysiek niet haalbaar na een rit.
        // Beperk ook rechtstreeks ingevoerde/oude waarden centraal voor elke routeberekening.
        targetArrivalPercent: Math.max(0, Math.min(100, targetArrivalPercent)),
        weatherMode,
        timeMode,
        minChargerSpeedKw,
        maxDetourKm,
        maxDistanceBetweenStopsKm,
        defaultChargePauseMin,
        carMaxKwOverride,
        batteryCapacityKWhOverride: batteryCapacityOverride,
        chargeTargetPercent,
        maxArrivalAtChargerPercent: chargerArrivalTarget,
        minSafetyPercent: chargerArrivalTarget,
        preferTrailerFriendly,
        excludeParkingGarage: preferTrailerFriendly,
        avoidLowSpeed,
        avoidParkingFee,
        requireWheelchairAccessible: requireAccessibleStalls,
        favoriteChargerIds,
        allowEurotunnel: folkestone && coquelles,
        consumptionMultiplier: elevation.multiplier,
        consumptionKWh100,
        usableBatteryKWh: packKWh,
        ccsBlocked,
        forcedStops,
        excludeIds: excludedChargerIds,
        preferNearestCharger: strictUnknownExclusionRef.current,
        departureTime: departureDate,
      };
      let result = calculateChargingStopsWithAccessibilityPreference(base.route, calcOpts);
      // Alleen wanneer er zonder onbekende locaties geen haalbare route bestaat,
      // proberen we onbekende Superchargers. De gebruiker krijgt dan eerst een keuze.
      if (result.unreachable) {
        const riskFallbackOpts = { ...calcOpts, chargers: routeChargers };
        const riskFallback = calculateChargingStopsWithAccessibilityPreference(
          base.route,
          riskFallbackOpts,
        );
        if (!riskFallback.unreachable) {
          Object.assign(calcOpts, riskFallbackOpts);
          result = riskFallback;
        }
      }
      // "Liever niet hier laden": kan het niet anders, dan toch die lader gebruiken.
      if (
        result.unreachable &&
        excludedChargerIds.length > 0 &&
        !strictUnknownExclusionRef.current
      ) {
        const retry = calculateChargingStopsWithAccessibilityPreference(base.route, {
          ...calcOpts,
          excludeIds: [],
        });
        if (!retry.unreachable) {
          result = retry;
          toast.info("Zonder die Supercharger lukt de route niet — hij wordt toch gebruikt.");
        }
      }

      if (result.unreachable) {
        routePlanFailureReasonsRef.current.push(
          result.reason || "Geen haalbare laadstop gevonden.",
        );
        if (result.suggestions?.length) setRouteAdvice(result.suggestions);
        return null;
      }
      const minus5Result = calculateChargingStopsWithAccessibilityPreference(base.route, {
        ...calcOpts,
        batteryPercent: Math.max(0, fromBattery - 5),
      });
      const plus5Result = calculateChargingStopsWithAccessibilityPreference(base.route, {
        ...calcOpts,
        batteryPercent: Math.min(100, fromBattery + 5),
      });
      let whatIf = {
        minus5: {
          reachable: !minus5Result.unreachable,
          arrivalPercent: minus5Result.arrivalPercent,
          stops: minus5Result.stops.length,
        },
        plus5: {
          reachable: !plus5Result.unreachable,
          arrivalPercent: plus5Result.arrivalPercent,
          stops: plus5Result.stops.length,
        },
      };
      setRouteAdvice([]);
      setEnergySummary({
        usedKWh: Math.round((base.route.totalDistanceKm / 100) * consumptionKWh100),
        chargedKWh: Math.round(
          result.stops.reduce((sum, stop) => sum + (stop.energyChargedKWh ?? 0), 0),
        ),
        kWh100: consumptionKWh100,
      });
      if (result.stops.length === 0) {
        // Verkeersroutes zijn gewone autoroutes; ze mogen de samengestelde ferryroute
        // niet vervangen, anders verdwijnen de ferry-segmenten en de aparte zeelijn.
        if (
          !base.route.ferrySegments?.length &&
          useLiveTraffic &&
          !extraWaypoints.some((point) => point.corridor)
        ) {
          const waypoints = extraWaypoints
            .filter((point) => !point.corridor)
            .slice(0, 20)
            .map((point) => ({ lat: point.lat, lng: point.lng }));
          const trafficRoute =
            trafficRouteForEnergy ??
            (await fetchTrafficRoutesFn({
              data: {
                origin: fromCoord,
                destination: toCoord,
                waypoints,
                routeCoordinates: base.route.coordinates,
                baseDistanceKm: base.route.totalDistanceKm,
                baseTimeMin: Math.max(
                  1,
                  base.route.totalTimeMin -
                    (base.route.ferrySegments ?? []).reduce(
                      (sum, segment) => sum + segment.durationMin,
                      0,
                    ),
                ),
                avoidHighways: false,
                alternatives: false,
              },
            })
              .then((routes) => {
                setTrafficProviderError(null);
                return routes?.[0] ?? null;
              })
              .catch((error: unknown) => {
                setTrafficProviderError(
                  error instanceof Error ? error.message : "Files konden niet worden opgehaald.",
                );
                return null;
              }));
          if (trafficRoute) {
            return {
              route: {
                coordinates: trafficRoute.coordinates,
                totalDistanceKm: trafficRoute.totalDistanceKm,
                totalTimeMin: trafficRoute.totalTimeMin,
                trafficDelayMin: trafficRoute.delayMin,
                trafficSegments: trafficRoute.slowSegments,
              },
              steps: base.steps,
              stops: [],
              arrivalPercent: result.arrivalPercent,
              whatIf,
            };
          }
        }
        return {
          route: base.route,
          steps: base.steps,
          stops: [],
          arrivalPercent: result.arrivalPercent,
          whatIf,
        };
      }

      const finalWaypoints = [
        // Gewone tussenpunten blijven behouden; corridorpunten zijn geen verplichte stops.
        ...extraWaypoints
          .filter((point) => !point.corridor && point.chargeMode !== "forced" && !point.charge)
          .map((point) => ({
            point: [point.lng, point.lat] as [number, number],
            km: projectOntoRoute(point.lat, point.lng, base.route.coordinates).km,
          })),
        // Routeer via de daadwerkelijke Supercharger-locatie voor iedere berekende laadstop,
        // inclusief geforceerde stops (die kunnen iets afwijken van het gekozen tussenpunt).
        ...result.stops.map((stop) => ({
          point: [stop.charger.lng, stop.charger.lat] as [number, number],
          km: stop.distanceFromStart,
        })),
      ]
        .sort((a, b) => a.km - b.km)
        .map((entry) => entry.point);

      // Een ferryroute bestaat uit twee afzonderlijke autoritten. De havenpunten
      // zijn eind-/startpunten van die ritten, nooit gewone tussenstops voor een autorouter.
      const ferrySegment = base.route.ferrySegments?.[0];
      const hasCorridors = extraWaypoints.some((point) => point.corridor);
      let finalResult: { route: RouteResult; steps: RouteStep[] } | null = null;

      // Herbruikbare ferry-routebouwer: houd de twee autoritten gescheiden en
      // plaats alle laadstops/corridorpunten aan de juiste kant van de overtocht.
      const buildFerryFinalRoute = async (
        stopsToRoute: ChargingStop[],
      ): Promise<{ route: RouteResult; steps: RouteStep[] } | null> => {
        if (!ferrySegment) return null;
        const ferryStart = base.route.coordinates[ferrySegment.startIndex];
        const ferryEnd = base.route.coordinates[ferrySegment.endIndex];
        const orderedStops = [
          ...extraWaypoints
            // Corridorpunten zijn uitsluitend een hemelsbrede afstandscontrole;
            // de auto hoeft deze locatie nooit te bezoeken.
            .filter((point) => !point.corridor && point.chargeMode !== "forced" && !point.charge)
            .map((point) => ({
              point: [point.lng, point.lat] as [number, number],
              km: projectOntoRoute(
                point.lat,
                point.lng,
                base.route.coordinates,
                base.route.ferrySegments,
              ).km,
            })),
          ...stopsToRoute.map((stop) => ({
            point: [stop.charger.lng, stop.charger.lat] as [number, number],
            km: projectOntoRoute(
              stop.charger.lat,
              stop.charger.lng,
              base.route.coordinates,
              base.route.ferrySegments,
            ).km,
            corridor: false,
          })),
        ]
          .filter((entry) => {
            const [lng, lat] = entry.point;
            const nearFerryPort =
              haversineDistance(lat, lng, ferryStart[1], ferryStart[0]) < 3 ||
              haversineDistance(lat, lng, ferryEnd[1], ferryEnd[0]) < 3;
            return !nearFerryPort;
          })
          .sort((a, b) => a.km - b.km);

        const isOutboundEntry = (entry: (typeof orderedStops)[number]) => {
          const distanceToDeparture = haversineDistance(
            entry.point[1],
            entry.point[0],
            ferryStart[1],
            ferryStart[0],
          );
          const distanceToArrival = haversineDistance(
            entry.point[1],
            entry.point[0],
            ferryEnd[1],
            ferryEnd[0],
          );
          const nearPort = Math.min(distanceToDeparture, distanceToArrival) < 3;
          if (entry.corridor && nearPort) return distanceToDeparture <= distanceToArrival;
          return entry.km < ferrySegment.routeKm;
        };
        const outboundStops = orderedStops.filter(isOutboundEntry).map((entry) => entry.point);
        const inboundStops = orderedStops
          .filter((entry) => !isOutboundEntry(entry))
          .map((entry) => entry.point);
        const [outbound, inbound] = await Promise.all([
          fetchRouteWithInstructions([fromCoord.lng, fromCoord.lat], ferryStart, outboundStops, 0),
          fetchRouteWithInstructions(ferryEnd, [toCoord.lng, toCoord.lat], inboundStops, 0),
        ]);
        if (!outbound || !inbound) return null;

        const ferryStartIndex = outbound.route.coordinates.length - 1;
        const ferryEndIndex = ferryStartIndex + 1;
        const ferryDurationMin = ferrySegment.durationMin;
        const ferryStep: RouteStep = {
          distance: 0,
          duration: ferryDurationMin * 60,
          instruction: `Neem de veerboot van ${ferrySegment.label || "de vertrekhaven"}`,
          name: ferrySegment.label || "Veerboot",
          mode: "ferry",
          maneuver: { type: "ferry", location: ferryStart },
        };
        return {
          route: {
            coordinates: [
              ...outbound.route.coordinates.slice(0, -1),
              ferryStart,
              ferryEnd,
              ...inbound.route.coordinates.slice(1),
            ],
            totalDistanceKm: outbound.route.totalDistanceKm + inbound.route.totalDistanceKm,
            totalTimeMin:
              outbound.route.totalTimeMin + ferryDurationMin + inbound.route.totalTimeMin,
            trafficDelayMin:
              (outbound.route.trafficDelayMin ?? 0) + (inbound.route.trafficDelayMin ?? 0),
            ferrySegments: [
              {
                ...ferrySegment,
                startIndex: ferryStartIndex,
                endIndex: ferryEndIndex,
                // De aanrijroute kan door automatisch ingevoegde laadstops langer
                // zijn dan de oorspronkelijke route; gebruik de nieuwe havenafstand.
                routeKm: outbound.route.totalDistanceKm,
              },
            ],
          },
          steps: [...outbound.steps, ferryStep, ...inbound.steps],
        };
      };

      if (ferrySegment) {
        finalResult = await buildFerryFinalRoute(result.stops);
        if (!finalResult) {
          routePlanFailureReasonsRef.current.push(
            "De definitieve autoroute vóór of na de veerboot kon niet via alle tussen- en laadstops worden opgebouwd.",
          );
          return null;
        }
      } else if (hasCorridors) {
        // Ook bij "Langs punt" moet de definitieve autoroute alle laadstops bevatten.
        // Vraag eerst een route via de normale via-punten en gekozen Superchargers.
        // Als de router daardoor buiten een corridor komt, dwing de corridorpunten
        // als extra tussenpunten af en controleer daarna opnieuw de echte geometrie.
        const corridorWaypoints = extraWaypoints.filter((point) => point.corridor);
        // finalWaypoints is already sorted in travel order along the original route.
        const chargingAndViaWaypoints = finalWaypoints;
        const satisfiesAllCorridors = (
          candidate: { route: RouteResult; steps: RouteStep[] } | null,
        ) =>
          !!candidate &&
          corridorWaypoints.every((point) =>
            passesCorridor(candidate.route.coordinates, {
              lat: point.lat,
              lng: point.lng,
              radiusKm: point.radiusKm,
            }),
          );

        let directions = await fetchRouteWithInstructions(
          [fromCoord.lng, fromCoord.lat],
          [toCoord.lng, toCoord.lat],
          chargingAndViaWaypoints,
          0,
        );

        // Langs-punten zijn nooit routeringsstops. Controleer alleen of de
        // gekozen weg binnen de ingestelde hemelsbrede straal blijft. Als de
        // router een route buiten de corridor teruggeeft, wijs die af in plaats
        // van de bestuurder van de snelweg af naar het punt te sturen.
        if (!satisfiesAllCorridors(directions)) {
          routePlanFailureReasonsRef.current.push(
            "De gekozen route blijft niet binnen de ingestelde hemelsbrede afstand van alle Langs-punten. Het punt wordt niet als tussenstop afgedwongen.",
          );
          return null;
        }
        finalResult = directions;
      } else {
        const finalWaypoints = [
          ...extraWaypoints
            .filter((point) => !point.corridor && point.chargeMode !== "forced" && !point.charge)
            .map((point) => [point.lng, point.lat] as [number, number]),
          ...result.stops.map((stop) => [stop.charger.lng, stop.charger.lat] as [number, number]),
        ];
        let trafficFailureMessage: string | null = null;
        const trafficRequest = useLiveTraffic
          ? fetchTrafficRoutesFn({
              data: {
                origin: fromCoord,
                destination: toCoord,
                waypoints: finalWaypoints.slice(0, 20).map(([lng, lat]) => ({ lat, lng })),
                routeCoordinates: base.route.coordinates,
                baseDistanceKm: base.route.totalDistanceKm,
                baseTimeMin: Math.max(
                  1,
                  base.route.totalTimeMin -
                    (base.route.ferrySegments ?? []).reduce(
                      (sum, segment) => sum + segment.durationMin,
                      0,
                    ),
                ),
                avoidHighways: false,
                alternatives: false,
              },
            })
              .then((routes) => routes?.[0] ?? null)
              .catch((error: unknown) => {
                trafficFailureMessage =
                  error instanceof Error ? error.message : "Onbekende fout bij TomTom Traffic API.";
                return null;
              })
          : Promise.resolve(null);
        const directionsRequest = fetchRouteWithInstructions(
          [fromCoord.lng, fromCoord.lat],
          [toCoord.lng, toCoord.lat],
          finalWaypoints,
          0,
        );
        const [trafficRoute, directions] = await Promise.all([trafficRequest, directionsRequest]);
        if (useLiveTraffic) {
          setTrafficProviderError(
            trafficRoute
              ? null
              : (trafficFailureMessage ??
                  "TomTom gaf geen bruikbare verkeersgegevens terug. Controleer TOMTOM_API_KEY en de Traffic API-toegang."),
          );
        }
        if (trafficRoute) {
          finalResult = {
            route: {
              coordinates: trafficRoute.coordinates,
              totalDistanceKm: trafficRoute.totalDistanceKm,
              totalTimeMin: trafficRoute.totalTimeMin,
              trafficDelayMin: trafficRoute.delayMin,
              trafficSegments: trafficRoute.slowSegments,
            },
            steps: directions?.steps ?? base.steps,
          };
        } else {
          finalResult = directions;
        }
      }
      if (
        !finalResult ||
        !Number.isFinite(finalResult.route.totalDistanceKm) ||
        finalResult.route.totalDistanceKm <= 0 ||
        finalResult.route.totalDistanceKm > 50000 ||
        !Number.isFinite(finalResult.route.totalTimeMin) ||
        finalResult.route.totalTimeMin <= 0
      ) {
        // Een ontbrekende of onmogelijke providerafstand mag nooit als route worden getoond.
        routePlanFailureReasonsRef.current.push(
          "De routeprovider gaf geen geldige, realistische routeafstand terug.",
        );
        return null;
      }
      const missedCorridors = extraWaypoints.filter(
        (point) =>
          point.corridor &&
          !passesCorridor(finalResult!.route.coordinates, {
            lat: point.lat,
            lng: point.lng,
            radiusKm: point.radiusKm,
          }),
      );
      if (missedCorridors.length > 0) {
        routePlanFailureReasonsRef.current.push(
          `De definitieve route komt niet binnen de ingestelde afstand van ${missedCorridors.map((point) => point.label || "een Langs-punt").join(", ")}.`,
        );
        return null;
      }

      // De definitieve route kan langer worden dan de eerste route doordat alle
      // laadstations en tussenpunten als echte routeringspunten worden toegevoegd.
      // Herbereken laadstops daarom op de definitieve geometrie en bouw de route
      // opnieuw op totdat dezelfde laadstations ook op die route haalbaar zijn.
      // Veerbootroutes worden hieronder apart behandeld; hun twee rijsegmenten
      // mogen niet als één doorlopende autoroute worden gerouteerd.
      const initialRouteNeedsCorrection = (() => {
        let travelledKm = 0;
        let batteryAtPreviousStop = fromBattery;
        const projectedStops = result.stops
          .map((stop) => ({
            ...stop,
            distanceFromStart: projectOntoRoute(
              stop.charger.lat,
              stop.charger.lng,
              finalResult!.route.coordinates,
              finalResult!.route.ferrySegments,
            ).km,
          }))
          .sort((a, b) => a.distanceFromStart - b.distanceFromStart);
        for (const stop of projectedStops) {
          const legKm = Math.max(0, stop.distanceFromStart - travelledKm);
          const arrival = Math.max(
            0,
            Math.round(batteryAtPreviousStop - (legKm / practicalRangeKm) * 100),
          );
          if (arrival < chargerArrivalTarget) return true;
          batteryAtPreviousStop = stop.forced
            ? Math.max(arrival, stop.batteryAfter)
            : stop.batteryAfter;
          travelledKm = stop.distanceFromStart;
        }
        const finalLegKm = Math.max(0, finalResult!.route.totalDistanceKm - travelledKm);
        const destinationArrival = Math.max(
          0,
          Math.round(batteryAtPreviousStop - (finalLegKm / practicalRangeKm) * 100),
        );
        return destinationArrival < targetArrivalPercent;
      })();

      if (initialRouteNeedsCorrection) {
        const chargerKey = (stops: ChargingStop[]) =>
          stops
            .map(
              (stop) =>
                stop.charger.id ??
                `${stop.charger.name}:${stop.charger.lat.toFixed(4)},${stop.charger.lng.toFixed(4)}`,
            )
            .join("|");
        let plannedStopKey = chargerKey(result.stops);
        let converged = false;

        for (let correction = 0; correction < 4; correction += 1) {
          const forcedStopsOnRoute = (calcOpts.forcedStops ?? []).map((stop) => ({
            ...stop,
            routeKm: projectOntoRoute(
              stop.charger.lat,
              stop.charger.lng,
              finalResult!.route.coordinates,
              finalResult!.route.ferrySegments,
            ).km,
          }));
          const validated = calculateChargingStopsWithAccessibilityPreference(finalResult.route, {
            ...calcOpts,
            forcedStops: forcedStopsOnRoute,
          });
          if (validated.unreachable) {
            routePlanFailureReasonsRef.current.push(
              validated.reason ||
                "De definitieve route heeft geen volledig haalbare laadstopvolgorde.",
            );
            return null;
          }

          result = validated;
          const validatedKey = chargerKey(validated.stops);
          if (validatedKey === plannedStopKey) {
            converged = true;
            break;
          }
          // Na drie route-aanpassingen nog één keer controleren; geen route tonen
          // waarvan de laadstopvolgorde niet aantoonbaar stabiel en haalbaar is.
          if (correction === 3) break;

          if (ferrySegment) {
            const rebuiltFerryRoute = await buildFerryFinalRoute(validated.stops);
            if (!rebuiltFerryRoute) {
              routePlanFailureReasonsRef.current.push(
                "De extra laadstop kon niet veilig in de autoritten rond de veerboot worden ingevoegd.",
              );
              return null;
            }
            finalResult = rebuiltFerryRoute;
            plannedStopKey = validatedKey;
            continue;
          }

          const rerouteWaypoints = [
            ...extraWaypoints
              .filter((point) => point.chargeMode !== "forced" && !point.charge)
              .map((point) => ({
                point: [point.lng, point.lat] as [number, number],
                km: projectOntoRoute(
                  point.lat,
                  point.lng,
                  finalResult!.route.coordinates,
                  finalResult!.route.ferrySegments,
                ).km,
              })),
            ...validated.stops.map((stop) => ({
              point: [stop.charger.lng, stop.charger.lat] as [number, number],
              km: projectOntoRoute(
                stop.charger.lat,
                stop.charger.lng,
                finalResult!.route.coordinates,
                finalResult!.route.ferrySegments,
              ).km,
            })),
          ]
            .sort((a, b) => a.km - b.km)
            .map((entry) => entry.point);

          const directions = await fetchRouteWithInstructions(
            [fromCoord.lng, fromCoord.lat],
            [toCoord.lng, toCoord.lat],
            rerouteWaypoints,
            0,
          );
          if (!directions) {
            routePlanFailureReasonsRef.current.push(
              "De route kon niet opnieuw worden opgebouwd via de automatisch gekozen haalbare laadstops.",
            );
            return null;
          }

          let correctedRoute = directions;
          if (useLiveTraffic) {
            const trafficReroute = await fetchTrafficRoutesFn({
              data: {
                origin: fromCoord,
                destination: toCoord,
                waypoints: rerouteWaypoints.slice(0, 20).map(([lng, lat]) => ({ lat, lng })),
                routeCoordinates: directions.route.coordinates,
                baseDistanceKm: directions.route.totalDistanceKm,
                baseTimeMin: Math.max(1, directions.route.totalTimeMin),
                avoidHighways: false,
                alternatives: false,
              },
            })
              .then((routes) => routes?.[0] ?? null)
              .catch((error: unknown) => {
                setTrafficProviderError(
                  error instanceof Error
                    ? error.message
                    : "Files konden niet opnieuw worden gecontroleerd.",
                );
                return null;
              });
            if (trafficReroute) {
              setTrafficProviderError(null);
              correctedRoute = {
                route: {
                  coordinates: trafficReroute.coordinates,
                  totalDistanceKm: trafficReroute.totalDistanceKm,
                  totalTimeMin: trafficReroute.totalTimeMin,
                  trafficDelayMin: trafficReroute.delayMin,
                  trafficSegments: trafficReroute.slowSegments,
                },
                steps: directions.steps,
              };
            }
          }

          finalResult = correctedRoute;
          plannedStopKey = validatedKey;
        }

        if (!converged) {
          routePlanFailureReasonsRef.current.push(
            "De laadstoproute bleef veranderen nadat extra Superchargers waren ingevoegd. De onzekere route is niet getoond; probeer een andere routevariant.",
          );
          return null;
        }

        const finalForcedStops = (calcOpts.forcedStops ?? []).map((stop) => ({
          ...stop,
          routeKm: projectOntoRoute(
            stop.charger.lat,
            stop.charger.lng,
            finalResult!.route.coordinates,
            finalResult!.route.ferrySegments,
          ).km,
        }));
        const finalCalcOpts = { ...calcOpts, forcedStops: finalForcedStops };
        const finalMinus5 = calculateChargingStopsWithAccessibilityPreference(finalResult.route, {
          ...finalCalcOpts,
          batteryPercent: Math.max(0, fromBattery - 5),
        });
        const finalPlus5 = calculateChargingStopsWithAccessibilityPreference(finalResult.route, {
          ...finalCalcOpts,
          batteryPercent: Math.min(100, fromBattery + 5),
        });
        whatIf = {
          minus5: {
            reachable: !finalMinus5.unreachable,
            arrivalPercent: finalMinus5.arrivalPercent,
            stops: finalMinus5.stops.length,
          },
          plus5: {
            reachable: !finalPlus5.unreachable,
            arrivalPercent: finalPlus5.arrivalPercent,
            stops: finalPlus5.stops.length,
          },
        };
      }

      // Controleer na iedere correctie én eventuele Files-herroutering opnieuw
      // of de allerlaatste route binnen alle Langs-punt-corridors blijft.
      const corridorsMissedAfterCorrection = extraWaypoints.filter(
        (point) =>
          point.corridor &&
          !passesCorridor(finalResult!.route.coordinates, {
            lat: point.lat,
            lng: point.lng,
            radiusKm: point.radiusKm,
          }),
      );
      if (corridorsMissedAfterCorrection.length > 0) {
        routePlanFailureReasonsRef.current.push(
          "De laatste routeaanpassing kwam buiten een of meer Langs-punt-afstanden. Deze route is niet als haalbaar getoond.",
        );
        return null;
      }

      // Uitsluitend op verbruik: bereik = bruikbare kWh / kWh per km.
      const fullRange = practicalRangeKm;
      const batteryKWh = batteryCapacityOverride ?? packKWh;
      const kmPerMin =
        finalResult.route.totalDistanceKm > 0 && finalResult.route.totalTimeMin > 0
          ? finalResult.route.totalDistanceKm / finalResult.route.totalTimeMin
          : 1.5;
      let runningKm = 0;
      let runningBattery = fromBattery;
      let runningMin = 0;
      const fixedStops = result.stops
        .map((stop) => ({
          ...stop,
          distanceFromStart: Math.round(
            projectOntoRoute(
              stop.charger.lat,
              stop.charger.lng,
              finalResult.route.coordinates,
              finalResult.route.ferrySegments,
            ).km,
          ),
        }))
        .sort((a, b) => a.distanceFromStart - b.distanceFromStart)
        .map((stop, idx) => {
          const legKm = Math.max(0, stop.distanceFromStart - runningKm);
          const batteryBefore = Math.max(0, Math.round(runningBattery - (legKm / fullRange) * 100));
          const rawChargerKw = parseMaxSpeed(
            stop.charger.stallTypes,
            stop.charger.maxSpeedKw,
            stop.charger.chargerConfigs,
          );
          const chargerSpeedKw = effectiveChargeSpeedKw(
            rawChargerKw,
            selectedModel,
            carMaxKwOverride,
          );
          const batteryAfter = stop.forced
            ? Math.max(batteryBefore, stop.batteryAfter)
            : stop.batteryAfter;
          const chargeDurationMin = calculateChargeDuration(
            batteryBefore,
            batteryAfter,
            batteryKWh,
            chargerSpeedKw,
          );
          runningMin += legKm / kmPerMin;
          const etaMinFromStart = Math.round(runningMin);
          runningMin += chargeDurationMin;
          runningKm = stop.distanceFromStart;
          runningBattery = batteryAfter;
          return {
            ...stop,
            stopNumber: idx + 1,
            batteryBefore,
            batteryAfter,
            chargeDurationMin,
            etaMinFromStart,
          };
        });
      const finalLegKm = Math.max(0, finalResult.route.totalDistanceKm - runningKm);
      const calculatedArrivalPercent = Math.round(
        Math.max(0, runningBattery - (finalLegKm / fullRange) * 100),
      );
      // De laadstops zijn eerst op de basisroute berekend, maar de uiteindelijke
      // route met alle laadstops kan langer zijn. Valideer daarom opnieuw de
      // werkelijke afstanden op de definitieve route; anders kan een onhaalbaar
      // traject (bijv. 319 km bij 80% -> 5%) toch als haalbaar worden getoond.
      const unsafeStop = fixedStops.find((stop) => stop.batteryBefore < chargerArrivalTarget);
      if (unsafeStop) {
        routePlanFailureReasonsRef.current.push(
          `De definitieve route naar ${unsafeStop.charger.name} vereist meer dan de beschikbare accu: aankomst ${unsafeStop.batteryBefore}% (minimum ${chargerArrivalTarget}%).`,
        );
        return null;
      }
      if (calculatedArrivalPercent < targetArrivalPercent) {
        routePlanFailureReasonsRef.current.push(
          `De definitieve route haalt de bestemming niet met de ingestelde reserve: ${calculatedArrivalPercent}% (minimum ${targetArrivalPercent}%).`,
        );
        return null;
      }
      return {
        route: {
          ...finalResult.route,
          trafficDelayMin: finalResult.route.trafficDelayMin ?? base.route.trafficDelayMin,
          trafficSegments: finalResult.route.trafficSegments ?? base.route.trafficSegments,
        },
        practicalRangeKm,
        steps: finalResult.steps,
        stops: fixedStops,
        arrivalPercent: calculatedArrivalPercent,
        whatIf,
      };
    },
    [
      departureDate,
      excludedChargerIds,
      acceptedUnknownIds,
      ccsBlocked,
      consumptionMode,
      manualConsumptionKWh100,
      tripDate,
      manualWeather,
      packKWh,
      wheelConsumptionFactor,
      avoidLowSpeed,
      avoidParkingFee,
      batteryCapacityOverride,
      carMaxKwOverride,
      chargeTargetPercent,
      chargerArrivalTarget,
      fetchRouteWithInstructions,
      minChargerSpeedKw,
      maxDetourKm,
      maxDistanceBetweenStopsKm,
      defaultChargePauseMin,
      requireAccessibleStalls,
      avoidNonTeslaOperators,
      modelRange,
      preferTrailerFriendly,
      selectedModel,
      superchargers,
      targetArrivalPercent,
      timeMode,
      trailerReductionEffective,
      weatherMode,
      activeVehicle,
      onlineTraffic,
      isFutureTrip,
      fetchTrafficRoutesFn,
    ],
  );

  const applyPlan = useCallback((index: number, plan: RoutePlan) => {
    setSelectedRouteIndex(index);
    const planRange = Number(plan.practicalRangeKm);
    const validatedRange = Number.isFinite(planRange) && planRange > 0 ? planRange : null;
    setPlannedPracticalRangeKm(validatedRange);
    if (validatedRange !== null) setAutoRangeKmState(Math.round(validatedRange));
    setRoute(plan.route);
    setRouteSteps(plan.steps);
    setChargingStops(plan.stops);
    setArrivalPercent(plan.arrivalPercent);
    setShowRouteInputs(false);
  }, []);

  const computeRoute = useCallback(
    async (
      fromCoord: { lat: number; lng: number },
      toCoord: { lat: number; lng: number },
      fromBattery: number,
      extraWaypoints: PlannedWaypoint[],
    ): Promise<{ ok: boolean; error?: string; plan?: RoutePlan }> => {
      const calculationId = ++calculationIdRef.current;
      routePlanFailureReasonsRef.current = [];
      // Oude opgeslagen routes kunnen geen corridorafstand bevatten. Herstel dan
      // de expliciete standaard van 20 km en begrens waarden op dezelfde limiet
      // die in het invoerveld wordt getoond.
      const routeWaypoints = extraWaypoints.map((waypoint) => {
        if (!waypoint.corridor) return waypoint;
        const radius = Number(waypoint.radiusKm);
        return {
          ...waypoint,
          radiusKm: Number.isFinite(radius) && radius > 0 ? Math.min(200, Math.max(1, radius)) : 20,
        };
      });
      const invalidCorridor = routeWaypoints.find(
        (waypoint) =>
          waypoint.corridor &&
          (!Number.isFinite(waypoint.lat) ||
            waypoint.lat < -90 ||
            waypoint.lat > 90 ||
            !Number.isFinite(waypoint.lng) ||
            waypoint.lng < -180 ||
            waypoint.lng > 180),
      );
      if (invalidCorridor) {
        return {
          ok: false,
          error:
            "Een Langs-punt heeft ongeldige GPS-coördinaten. Kies het punt opnieuw uit de zoekresultaten.",
        };
      }
      const via = routeWaypoints.filter((w) => !w.corridor);
      const corridors = routeWaypoints.filter((w) => w.corridor);
      setCalculationProgress(8);

      const startPoint: [number, number] = [fromCoord.lng, fromCoord.lat];
      const endPoint: [number, number] = [toCoord.lng, toCoord.lat];
      const normalVia = via.map((w) => [w.lng, w.lat] as [number, number]);

      // Voor ritten vanuit Noord-/West-Europa naar het Griekse vasteland
      // bied twee echte corridors aan: Italië + Ancona–Igoumenitsa en
      // over land via Servië/Bulgarije. Dit mag niet afhangen van Groningen
      // of Thessaloniki als exacte vertrek- en bestemmingsplaats.
      const destinationIsGreekMainland =
        toCoord.lat >= 37.0 && toCoord.lat <= 41.8 && toCoord.lng >= 20.2 && toCoord.lng <= 25.5;
      const originIsNorthOrWestOfGreece = fromCoord.lng < 19.5 || fromCoord.lat > 42.5;
      const isMainlandGreeceTrip = destinationIsGreekMainland && originIsNorthOrWestOfGreece;
      // Marokko ligt voor de autorouter aan de overkant van de Straat van Gibraltar.
      // Splits daarom de rit expliciet bij Algeciras en Tanger Med, in beide richtingen.
      const isMorocco = (point: [number, number]) =>
        point[1] >= 20.0 && point[1] <= 36.5 && point[0] >= -17.5 && point[0] <= -1.0;
      const originIsMorocco = isMorocco(startPoint);
      const destinationIsMorocco = isMorocco(endPoint);
      const isMoroccoTrip =
        originIsMorocco !== destinationIsMorocco &&
        (originIsMorocco ? endPoint[1] > 35.5 : startPoint[1] > 35.5);
      type RouteCandidate = {
        base: { route: RouteResult; steps: RouteStep[] };
        label?: string;
        waypoints: PlannedWaypoint[];
      };
      let specialCandidates: RouteCandidate[] | null = null;
      let bases: { route: RouteResult; steps: RouteStep[] }[] = [];

      if (isMainlandGreeceTrip) {
        const serbiaWaypoints: PlannedWaypoint[] = [
          {
            lat: 44.7866,
            lng: 20.4489,
            label: "Belgrado (Servië)",
            corridor: false,
            radiusKm: 20,
            charge: false,
            chargeTo: 100,
            chargeMode: "none",
          },
          {
            lat: 42.6977,
            lng: 23.3219,
            label: "Sofia (Bulgarije)",
            corridor: false,
            radiusKm: 20,
            charge: false,
            chargeTo: 100,
            chargeMode: "none",
          },
        ];
        // Bouw de Italië-veerbootroute expliciet op uit twee autoritten en een
        // rechte zeelijn. Vertrouw hiervoor niet op de automatische ferrykeuze van
        // Valhalla: die kiest op deze lange verbinding soms uitsluitend Servië.
        const ancona: [number, number] = [13.5189, 43.6158];
        const igoumenitsa: [number, number] = [20.2653, 39.5034];
        const [outboundValhalla, inboundValhalla, ferryFallbacks, serbiaRoutes] = await Promise.all(
          [
            fetchValhallaRoutes([startPoint, ancona], 0),
            fetchValhallaRoutes([igoumenitsa, endPoint], 0),
            fetchValhallaRoutes([startPoint, endPoint], 2),
            fetchRouteAlternatives(startPoint, endPoint, [
              ...normalVia,
              ...serbiaWaypoints.map((point) => [point.lng, point.lat] as [number, number]),
            ]),
          ],
        );
        // Valhalla is de eerste keuze, maar een tijdelijke storing daar mag de
        // Italië-optie niet laten verdwijnen: probeer per landdeel ook OSRM.
        const [outboundFallback, inboundFallback] = await Promise.all([
          outboundValhalla[0]
            ? Promise.resolve(null)
            : fetchRouteWithInstructions(startPoint, ancona),
          inboundValhalla[0]
            ? Promise.resolve(null)
            : fetchRouteWithInstructions(igoumenitsa, endPoint),
        ]);
        const outbound = outboundValhalla[0] ?? outboundFallback ?? undefined;
        const inbound = inboundValhalla[0] ?? inboundFallback ?? undefined;
        let italyFerryRoute: { route: RouteResult; steps: RouteStep[] } | undefined;
        if (outbound && inbound) {
          const seaDistanceKm = haversineDistance(
            ancona[1],
            ancona[0],
            igoumenitsa[1],
            igoumenitsa[0],
          );
          // Leg de zee-oversteek expliciet vast tussen de twee havenpunten.
          // De indices zijn exact, niet afhankelijk van de manoeuvre-instructies
          // van een router die soms een andere stapvolgorde teruggeeft.
          const outboundCoordinates = [...outbound.route.coordinates];
          const inboundCoordinates = [...inbound.route.coordinates];
          outboundCoordinates[outboundCoordinates.length - 1] = ancona;
          inboundCoordinates[0] = igoumenitsa;
          const ferryStartIndex = outboundCoordinates.length - 1;
          const ferryEndIndex = ferryStartIndex + 1;
          // De ferry-polyline moet de twee échte havenpunten verbinden.
          // inboundCoordinates[0] is Igoumenitsa; slice(1) zonder dit punt
          // tekent de zeelijn anders naar het eerste wegpunt ná de haven.
          const coordinates = [...outboundCoordinates, igoumenitsa, ...inboundCoordinates.slice(1)];
          const ferryStep: RouteStep = {
            distance: seaDistanceKm * 1000,
            duration: 0,
            instruction: "Neem de veerboot van Ancona naar Igoumenitsa",
            name: "Ancona – Igoumenitsa",
            mode: "ferry",
            maneuver: { type: "ferry", location: ancona },
          };
          const steps = [...outbound.steps, ferryStep, ...inbound.steps];
          italyFerryRoute = {
            route: {
              coordinates,
              // De overtocht telt niet mee als gereden kilometers of
              // energieverbruik; de vaartijd wordt door de live dienstregeling toegevoegd.
              totalDistanceKm: polylineRoadDistanceKm(coordinates, [
                { startIndex: ferryStartIndex, endIndex: ferryEndIndex },
              ]),
              totalTimeMin: outbound.route.totalTimeMin + inbound.route.totalTimeMin,
              ferrySegments: [
                {
                  startIndex: ferryStartIndex,
                  endIndex: ferryEndIndex,
                  routeKm: polylineRoadDistanceKm(outboundCoordinates),
                  durationMin: 0,
                  label: "Ancona – Igoumenitsa",
                },
              ],
            },
            steps,
          };
        }
        const providerFerryRoute = ferryFallbacks.find(
          (candidate) => (candidate.route.ferrySegments?.length ?? 0) > 0,
        );
        const ferryRoute = italyFerryRoute ?? providerFerryRoute;
        if (serbiaRoutes.length === 0 && !ferryRoute) {
          return {
            ok: false,
            error: "De routeproviders konden geen route via Italië/veerboot of over land opbouwen.",
          };
        }
        specialCandidates = [
          ...(ferryRoute
            ? [{ base: ferryRoute, label: "Via Italië + veerboot", waypoints: routeWaypoints }]
            : []),
          ...(serbiaRoutes[0]
            ? [
                {
                  base: serbiaRoutes[0],
                  label: "Via Servië + Bulgarije",
                  waypoints: [...routeWaypoints, ...serbiaWaypoints],
                },
              ]
            : []),
        ];
        bases = specialCandidates.map((candidate) => candidate.base);
      } else if (isMoroccoTrip) {
        // Expliciete voertuigveerboot over de Straat van Gibraltar.
        // Zo kan een router nooit een onmogelijke autorit via Ceuta/Gibraltar tekenen.
        const algeciras: [number, number] = [-5.453, 36.132];
        const tangerMed: [number, number] = [-5.503, 35.883];
        const ferryStart = originIsMorocco ? tangerMed : algeciras;
        const ferryEnd = originIsMorocco ? algeciras : tangerMed;
        const roadStart = startPoint;
        const roadEnd = endPoint;
        const [toPortValhalla, fromPortValhalla] = await Promise.all([
          fetchValhallaRoutes([roadStart, ferryStart], 0),
          fetchValhallaRoutes([ferryEnd, roadEnd], 0),
        ]);
        const [toPortFallback, fromPortFallback] = await Promise.all([
          toPortValhalla[0]
            ? Promise.resolve(null)
            : fetchRouteWithInstructions(roadStart, ferryStart),
          fromPortValhalla[0]
            ? Promise.resolve(null)
            : fetchRouteWithInstructions(ferryEnd, roadEnd),
        ]);
        const toPort = toPortValhalla[0] ?? toPortFallback ?? undefined;
        const fromPort = fromPortValhalla[0] ?? fromPortFallback ?? undefined;
        if (!toPort || !fromPort) {
          return {
            ok: false,
            error:
              "De autoroute naar Algeciras/Tanger Med kon niet worden opgebouwd. De route is niet via een onjuiste landverbinding getekend.",
          };
        }
        const firstRoad = [...toPort.route.coordinates];
        const secondRoad = [...fromPort.route.coordinates];
        firstRoad[firstRoad.length - 1] = ferryStart;
        secondRoad[0] = ferryEnd;
        const ferryStartIndex = firstRoad.length - 1;
        const ferryEndIndex = ferryStartIndex + 1;
        const coordinates = [...firstRoad, ferryEnd, ...secondRoad.slice(1)];
        const seaDistanceKm = haversineDistance(
          ferryStart[1],
          ferryStart[0],
          ferryEnd[1],
          ferryEnd[0],
        );
        const ferryLabel = originIsMorocco ? "Tanger Med – Algeciras" : "Algeciras – Tanger Med";
        const ferryStep: RouteStep = {
          distance: seaDistanceKm * 1000,
          duration: 0,
          instruction: `Neem de veerboot van ${ferryLabel}`,
          name: ferryLabel,
          mode: "ferry",
          maneuver: { type: "ferry", location: ferryStart },
        };
        const route: RouteResult = {
          coordinates,
          totalDistanceKm: polylineRoadDistanceKm(coordinates, [
            { startIndex: ferryStartIndex, endIndex: ferryEndIndex },
          ]),
          totalTimeMin: toPort.route.totalTimeMin + fromPort.route.totalTimeMin,
          ferrySegments: [
            {
              startIndex: ferryStartIndex,
              endIndex: ferryEndIndex,
              routeKm: polylineRoadDistanceKm(firstRoad),
              durationMin: 0,
              label: ferryLabel,
            },
          ],
        };
        const steps = [...toPort.steps, ferryStep, ...fromPort.steps];
        const moroccoRoute = { route, steps };
        specialCandidates = [
          { base: moroccoRoute, label: "Via Spanje + veerboot", waypoints: routeWaypoints },
        ];
        bases = [moroccoRoute];
      } else {
        // De router levert ook ferry-manoeuvres terug als de overtocht onderdeel
        // is van de route; die segmenten worden later als aparte zeelijn behandeld.
        bases = await fetchRouteAlternatives(startPoint, endPoint, normalVia);
      }
      // De alternatieven-endpoint kan bij lange internationale trajecten (zoals Tallinn)
      // zonder resultaten terugkomen. Probeer dan dezelfde route via de normale
      // instructierouter, die ook de wereldwijde Valhalla-fallback gebruikt.
      if (bases.length === 0 && !specialCandidates) {
        const internationalFallback = await fetchRouteWithInstructions(
          startPoint,
          endPoint,
          normalVia,
          0,
          false,
        );
        if (internationalFallback) bases = [internationalFallback];
      }
      if (corridors.length > 0) {
        // "Langs punt" is uitsluitend een hemelsbrede afstandsvoorwaarde:
        // het punt is NOOIT een routerings-/via-punt. Houd alleen normale
        // wegroute-alternatieven over die binnen iedere ingestelde straal liggen.
        // Zo blijft de auto op de snelweg als die binnen de corridor valt.
        const unfilteredBases = bases;
        bases = unfilteredBases.filter((base) =>
          corridors.every((point) =>
            passesCorridor(base.route.coordinates, {
              lat: point.lat,
              lng: point.lng,
              radiusKm: point.radiusKm,
            }),
          ),
        );
        if (bases.length === 0 && unfilteredBases.length > 0) {
          const bestDistance = Math.min(
            ...unfilteredBases.map((base) =>
              Math.max(
                ...corridors.map((point) =>
                  distanceToRoute(point.lat, point.lng, base.route.coordinates),
                ),
              ),
            ),
          );
          const limit = Math.min(...corridors.map((point) => point.radiusKm));
          return {
            ok: false,
            error: `Geen normale route blijft binnen ${limit} km hemelsbreed van alle Langs-punten. De dichtstbijzijnde route kwam tot ${Number.isFinite(bestDistance) ? bestDistance.toFixed(1) : "onbekend"} km. Het punt wordt niet als tussenstop bezocht.`,
          };
        }
        // Corridorpunten zijn geen tussenstops; speciale routekandidaten mogen
        // de expliciete afstandscontrole niet omzeilen.
        specialCandidates = null;
      }
      // De routeproviders leveren eerst normale wegroute-alternatieven; extra
      // corridor-aanvragen gebeuren alleen wanneer dat echt nodig is.
      if (calculationId !== calculationIdRef.current)
        return { ok: false, error: "Berekening vervangen." };
      setCalculationProgress(32);
      if (bases.length === 0)
        return {
          ok: false,
          error:
            "De routeproviders hebben geen route teruggegeven. Probeer het opnieuw; het aantal alternatieve routes is geen vereiste.",
        };

      // Valideer de werkelijke afstand tot ieder "Langs punt"-punt.
      // Routes die ook maar één ingestelde minimale afstand onderschrijden vallen af.
      if (corridors.length > 0) {
        const withinDistance = bases.filter((base) =>
          corridors.every((point) =>
            passesCorridor(base.route.coordinates, {
              lat: point.lat,
              lng: point.lng,
              radiusKm: point.radiusKm,
            }),
          ),
        );
        if (withinDistance.length > 0) {
          bases = withinDistance;
        } else {
          const bestDistance = Math.min(
            ...bases.map((base) =>
              Math.max(
                ...corridors.map((point) =>
                  distanceToRoute(point.lat, point.lng, base.route.coordinates),
                ),
              ),
            ),
          );
          const limit = Math.min(...corridors.map((c) => c.radiusKm));
          return {
            ok: false,
            error: `Geen route komt binnen ${limit} km van alle ingestelde punten. De dichtstbijzijnde route kwam tot ${Number.isFinite(bestDistance) ? bestDistance.toFixed(1) : "onbekend"} km. Kies een andere route of vergroot de afstand.`,
          };
        }
      }
      setCalculationProgress(48);

      // Bereken meerdere onderscheidende wegroute-alternatieven; lange ritten krijgen meer opties.
      const routeCount = desiredRouteCount(bases[0].route.totalDistanceKm);
      // De bijzondere Groningen–Thessaloniki-reis toont exact de twee gevraagde corridors.
      const candidates: RouteCandidate[] =
        specialCandidates ??
        bases
          .slice(0, useLiveTraffic ? Math.min(2, routeCount) : routeCount)
          .map((base) => ({ base, waypoints: routeWaypoints }));
      let completed = 0;
      const plans = (
        await Promise.all(
          candidates.map(async (candidate) => {
            const plan = await buildPlan(
              candidate.base,
              fromCoord,
              toCoord,
              fromBattery,
              candidate.waypoints,
            );
            if (plan && candidate.label) plan.routeLabel = candidate.label;
            completed += 1;
            if (calculationId === calculationIdRef.current)
              setCalculationProgress(48 + Math.round((completed / candidates.length) * 47));
            return plan;
          }),
        )
      ).filter(
        (plan): plan is RoutePlan =>
          plan !== null &&
          Number.isFinite(plan.route.totalDistanceKm) &&
          plan.route.totalDistanceKm > 0 &&
          plan.route.totalDistanceKm <= 50000,
      );
      if (calculationId !== calculationIdRef.current)
        return { ok: false, error: "Berekening vervangen." };

      if (plans.length === 0) {
        const reasons = [...new Set(routePlanFailureReasonsRef.current)].slice(0, 2);
        return {
          ok: false,
          error: reasons.length
            ? `Geen routeplan gevonden. Oorzaak: ${reasons.join("; ")}`
            : "Geen routeplan gevonden. Controleer of er geschikte Superchargers langs de route beschikbaar zijn.",
        };
      }

      // Geef routes zonder onbekende Superchargers altijd voorrang.
      plans.sort((a, b) => {
        const unknownA = a.stops.filter((stop) => stop.charger.status === "unknown").length;
        const unknownB = b.stops.filter((stop) => stop.charger.status === "unknown").length;
        return unknownA - unknownB || a.route.totalDistanceKm - b.route.totalDistanceKm;
      });
      const selectedPlan = plans[0];
      setRouteOptions(plans);
      applyPlan(0, selectedPlan);
      setCalculationProgress(100);
      return { ok: true, plan: selectedPlan };
    },
    [applyPlan, buildPlan, fetchRouteAlternatives, fetchRouteWithInstructions],
  );

  const handleCalculate = useCallback(async () => {
    setError("");
    if (siteFeaturesRef.current?.route_calculation?.enabled === false) {
      setError(
        siteFeaturesRef.current.route_calculation.reason?.trim()
          ? `Functie Niet Beschikbaar: ${siteFeaturesRef.current.route_calculation.reason}`
          : "Functie Niet Beschikbaar",
      );
      return;
    }
    setIsNavigating(false);

    if (!startCoord || !destCoord) {
      setError("Voer start- en bestemmingslocatie in");
      return;
    }
    if (catalogueStatus === "loading") {
      setError("De ingevulde voertuigprofielen worden nog geladen. Wacht even en probeer opnieuw.");
      return;
    }
    if (catalogueStatus === "error" && selectedModel !== "Handmatig") {
      setError(
        "De voertuigprofielen konden niet uit de database worden geladen. De route is niet berekend met standaardwaarden.",
      );
      return;
    }
    if (selectedModel !== "Handmatig" && !selectedCatalogueVehicle) {
      setError(
        "Geen passend ingevuld voertuigprofiel gevonden voor deze uitvoering. Controleer het model en bouwjaar in de voertuigendatabase.",
      );
      return;
    }
    if (superchargers.length === 0) {
      setError("Superchargers worden nog geladen. Wacht even en probeer opnieuw.");
      return;
    }

    setRiskCharger(null);
    setRiskChargerQueue([]);
    setIsCalculating(true);
    setCalculationProgress(2);
    setLiveBattery(batteryPercent);
    try {
      const res = await computeRoute(startCoord, destCoord, batteryPercent, waypoints);
      strictUnknownExclusionRef.current = false;
      const riskyStops = (res.plan?.stops ?? []).filter(
        (st) =>
          st.charger.status === "unknown" &&
          !(st.charger.id && acceptedUnknownIds.includes(st.charger.id)) &&
          !acceptedUnknownIds.includes(st.charger.name),
      );
      setRiskCharger(riskyStops[0]?.charger ?? null);
      setRiskChargerQueue(riskyStops.slice(1).map((st) => st.charger));
      if (!res.ok) setError(res.error || "Er ging iets mis.");
    } catch (error) {
      console.error("[TeslaNavigation] Routeberekening mislukt:", error);
      const detail = error instanceof Error ? error.message : String(error);
      const referenceFrame =
        error instanceof ReferenceError
          ? error.stack?.split("\n").find((line) => line.trim().startsWith("at "))
          : undefined;
      const diagnostic = referenceFrame ? ` (${referenceFrame.trim()})` : "";
      setError(
        detail
          ? `Routeberekening mislukt: ${detail}${diagnostic}`
          : "Routeberekening mislukt door een onbekende fout. Probeer opnieuw.",
      );
    } finally {
      strictUnknownExclusionRef.current = false;
      setIsCalculating(false);
    }
  }, [
    startCoord,
    destCoord,
    superchargers,
    batteryPercent,
    waypoints,
    computeRoute,
    acceptedUnknownIds,
    catalogueStatus,
    selectedModel,
    selectedCatalogueVehicle,
  ]);

  // Keep the latest callback available without restarting route calculation when
  // the optional online traffic overlay is enabled or refreshed.
  useEffect(() => {
    handleCalculateRef.current = handleCalculate;
  }, [handleCalculate]);

  const handleSelectRoute = useCallback(
    (index: number) => {
      const plan = routeOptions[index];
      if (plan) applyPlan(index, plan);
    },
    [applyPlan, routeOptions],
  );

  const handleStartNavigation = useCallback(() => {
    if (!route) return;
    setLiveBattery(batteryPercent);
    setNavStartBattery(batteryPercent);
    navFullRangeKmRef.current = plannedPracticalRangeKm ?? fullEnergyRangeKm;
    setNavConsumedPercent(0);
    setNavConsumptionKWh100(null);
    navLastProjectedKmRef.current = null;
    navLastRouteIndexRef.current = null;
    setHeadingUp(true);
    navigationStartedAtRef.current = Date.now();
    setIsNavigating(true);
    setRouteChangedStops(null);
    setRouteChangedAt(null);
    setActiveChargingStop(null);
    chargedStopKeysRef.current = new Set();
  }, [route, batteryPercent, fullEnergyRangeKm, plannedPracticalRangeKm]);

  const handleStopNavigation = useCallback(() => {
    navigationStartedAtRef.current = null;
    setIsNavigating(false);
    navFullRangeKmRef.current = null;
    setHeadingUp(false);
    setActiveChargingStop(null);
  }, []);

  // Position projected onto route
  const positionProj = useMemo(() => {
    if (!isNavigating || !currentPosition || !route) {
      navLastRouteIndexRef.current = null;
      return null;
    }
    const projected = projectOntoRouteNear(
      currentPosition.lat,
      currentPosition.lng,
      route.coordinates,
      navLastRouteIndexRef.current,
      route.ferrySegments ?? [],
    );
    navLastRouteIndexRef.current = projected.index;
    return projected;
  }, [isNavigating, currentPosition, route]);

  // Houd de verbruikte energie tijdens het rijden bij. Elke nieuwe routepositie
  // telt alleen de afgelegde afstand erbij; sneller rijden verhoogt het verbruik
  // blijvend en een latere lagere snelheid draait de accuschattingswaarde niet terug.
  // Bevries de gecorrigeerde praktijkrange bij het starten van navigatie.
  // Een preview-/weersupdate tijdens het rijden mag het actuele aankomstpercentage
  // niet plotseling omhoog of omlaag laten springen.
  const navFullRangeKmRef = useRef<number | null>(null);
  // Een tijdens het rijden opgegeven werkelijk verbruik geldt vanaf dat moment
  // voor alle resterende kilometers; reeds verbruikte accu blijft behouden.
  const fullRangeKmActive =
    navConsumptionKWh100 && navConsumptionKWh100 > 0
      ? Math.max(50, (packKWh / navConsumptionKWh100) * 100)
      : (navFullRangeKmRef.current ?? fullEnergyRangeKm);
  useEffect(() => {
    if (!isNavigating || !positionProj || !route) {
      navLastProjectedKmRef.current = null;
      return;
    }
    const currentKm = positionProj.km;
    const previousKm = navLastProjectedKmRef.current;
    navLastProjectedKmRef.current = currentKm;
    if (previousKm === null || currentKm <= previousKm) return;
    const deltaKm = currentKm - previousKm;
    // Geen batterijverbruik boeken zolang de auto stilstaat of alleen GPS-ruis
    // vertoont. De projectie mag wel doorlopen zodat stilstand niet later
    // alsnog als gereden kilometers wordt ingehaald.
    if (currentSpeedKmh === null || currentSpeedKmh <= 3.5 || deltaKm <= 0) return;
    const ferryMinutes = (route.ferrySegments ?? []).reduce(
      (sum, segment) => sum + segment.durationMin,
      0,
    );
    const drivingMinutes = Math.max(1, route.totalTimeMin - ferryMinutes);
    const plannedAverageSpeed =
      route.totalDistanceKm > 0 ? route.totalDistanceKm / (drivingMinutes / 60) : 90;
    // Een handmatig opgegeven actueel praktijkverbruik bevat de werkelijke
    // snelheid en omstandigheden al; pas de snelheidsfactor dan niet dubbel toe.
    const factor = navConsumptionKWh100
      ? 1
      : speedConsumptionFactor(currentSpeedKmh, plannedAverageSpeed);
    setNavConsumedPercent((used) =>
      Math.min(100, used + (deltaKm / fullRangeKmActive) * 100 * factor),
    );
  }, [isNavigating, positionProj, route, currentSpeedKmh, fullRangeKmActive, navConsumptionKWh100]);

  const estimatedBattery = useMemo(() => {
    if (!isNavigating || !positionProj) return null;
    return Math.max(0, navStartBattery - navConsumedPercent);
  }, [isNavigating, positionProj, navStartBattery, navConsumedPercent]);

  // Bereken de routekilometers van manoeuvres één keer per route, niet bij elke GPS-update.
  const routeStepDistances = useMemo(() => {
    if (
      !route ||
      routeSteps.length === 0 ||
      !Array.isArray(route.coordinates) ||
      route.coordinates.length === 0
    )
      return [];
    // Externe routeproviders leveren soms een onvolledige manoeuvre terug.
    // Een ontbrekende locatie mag de volledige routeplanner niet laten crashen.
    return routeSteps.map((step) => {
      const location = step?.maneuver?.location;
      if (
        !Array.isArray(location) ||
        !Number.isFinite(location[0]) ||
        !Number.isFinite(location[1])
      ) {
        return Infinity;
      }
      try {
        return projectOntoRoute(
          location[1],
          location[0],
          route.coordinates,
          route.ferrySegments ?? [],
        ).km;
      } catch (error) {
        console.warn("[TeslaNavigation] Ongeldige route-instructie overgeslagen:", error);
        return Infinity;
      }
    });
  }, [route, routeSteps]);

  // Derived values for navigation HUD
  const navInfo = useMemo(() => {
    if (!isNavigating || !currentPosition || !route || !destCoord || !positionProj) return null;
    const proj = positionProj;
    const batteryNow = estimatedBattery ?? liveBattery;
    const remainingKm = Math.max(0, route.totalDistanceKm - proj.km);
    // De vastgezette praktijkrange bevat al de routegemiddelde snelheid,
    // weer, hoogte en aanhanger. Pas de actuele GPS-snelheid niet nogmaals op
    // de volledige resterende rit toe; dat veroorzaakte springende aankomstpercentages.
    const remainingSpeedFactor = 1;
    const remainingMin =
      route.totalTimeMin > 0 && route.totalDistanceKm > 0
        ? Math.round((remainingKm / route.totalDistanceKm) * route.totalTimeMin)
        : 0;

    let nextStop: ChargingStop | null = null;
    let nextKmFromStart = Infinity;
    for (const s of chargingStops) {
      // Houd de laadstop zichtbaar tot vlak bij/iets voorbij de locatie, zodat
      // het aankomstscherm niet verdwijnt in de laatste 500 meter.
      if (s.distanceFromStart > proj.km - 0.2 && s.distanceFromStart < nextKmFromStart) {
        nextStop = s;
        nextKmFromStart = s.distanceFromStart;
      }
    }

    let nextCharging = null as null | {
      stop: ChargingStop;
      kmFromHere: number;
      etaMin: number;
      arrivalPercent: number;
    };
    if (nextStop) {
      const km = Math.max(0, nextStop.distanceFromStart - proj.km);
      const minEta =
        route.totalDistanceKm > 0
          ? Math.round((km / route.totalDistanceKm) * route.totalTimeMin)
          : 0;
      const consumed = (km / fullRangeKmActive) * 100 * remainingSpeedFactor;
      const arrivalPct = Math.max(0, batteryNow - consumed);
      nextCharging = { stop: nextStop, kmFromHere: km, etaMin: minEta, arrivalPercent: arrivalPct };
    }

    const destConsumed = (remainingKm / fullRangeKmActive) * 100 * remainingSpeedFactor;
    // For destination % we assume charging happens at planned stops
    let destPct = batteryNow;
    let runningKm = proj.km;
    let runningBat = batteryNow;
    for (const s of chargingStops) {
      if (s.distanceFromStart <= proj.km) continue;
      const leg = s.distanceFromStart - runningKm;
      runningBat = Math.max(0, runningBat - (leg / fullRangeKmActive) * 100 * remainingSpeedFactor);
      runningBat = Math.max(runningBat, s.batteryAfter);
      runningKm = s.distanceFromStart;
    }
    const finalLeg = route.totalDistanceKm - runningKm;
    destPct = Math.max(0, runningBat - (finalLeg / fullRangeKmActive) * 100 * remainingSpeedFactor);
    if (chargingStops.length === 0) destPct = Math.max(0, batteryNow - destConsumed);

    // Bepaal de afstand tot een manoeuvre via de echte routegeometrie.
    // OSRM step-afstanden beginnen per leg/step opnieuw; ze optellen vanaf nul
    // geeft daardoor een foutieve afstand (bijv. 1,4 km terwijl de afslag 300 m is).
    let currentStepIdx = 0;
    let distanceToNextManeuver: number | null = null;
    if (routeSteps.length > 0) {
      const traveledKm = proj.km;
      let foundIdx = -1;
      for (let i = 0; i < routeSteps.length; i++) {
        const remainingKm = (routeStepDistances[i] ?? Infinity) - traveledKm;
        if (remainingKm > 0.01) {
          foundIdx = i;
          distanceToNextManeuver = remainingKm * 1000;
          break;
        }
      }
      currentStepIdx = foundIdx >= 0 ? foundIdx : routeSteps.length - 1;
      const fallbackLocation = routeSteps[currentStepIdx]?.maneuver?.location;
      if (
        distanceToNextManeuver === null &&
        Array.isArray(fallbackLocation) &&
        Number.isFinite(fallbackLocation[0]) &&
        Number.isFinite(fallbackLocation[1])
      ) {
        distanceToNextManeuver =
          haversineDistance(
            currentPosition.lat,
            currentPosition.lng,
            fallbackLocation[1],
            fallbackLocation[0],
          ) * 1000;
      }
    }

    return {
      currentStepIdx,
      distanceToNextManeuver,
      nextCharging,
      destination: { kmFromHere: remainingKm, etaMin: remainingMin, arrivalPercent: destPct },
      rangeWarning:
        nextCharging && nextCharging.arrivalPercent < 5
          ? `Je verwachte aankomst bij ${nextCharging.stop.charger.name} is ${Math.round(nextCharging.arrivalPercent)}%. De routebewaking zoekt zo nodig een eerdere laadstop.`
          : null,
      offRouteKm: distanceToRouteNear(
        currentPosition.lat,
        currentPosition.lng,
        route.coordinates,
        proj.index,
      ),
    };
  }, [
    isNavigating,
    currentPosition,
    route,
    destCoord,
    chargingStops,
    routeSteps,
    routeStepDistances,
    positionProj,
    liveBattery,
    estimatedBattery,
    fullRangeKmActive,
  ]);

  // Vernieuw live verkeersstroming tijdens navigatie. Een gewijzigde reistijd
  // wordt direct in route.totalTimeMin gezet; navInfo rekent daardoor ETA opnieuw uit.
  useEffect(() => {
    if (
      !isNavigating ||
      !useLiveTraffic ||
      !route ||
      !startCoord ||
      !destCoord ||
      route.ferrySegments?.length
    ) {
      lastTrafficSnapshotRef.current = null;
      setTrafficNotice(null);
      return;
    }
    let active = true;
    let busy = false;
    const refreshTraffic = async () => {
      if (busy || !active) return;
      busy = true;
      try {
        const result = await fetchTrafficRoutesFn({
          data: {
            origin: currentPositionRef.current ?? startCoord,
            destination: destCoord,
            waypoints: [],
            routeCoordinates: route.coordinates,
            baseDistanceKm: route.totalDistanceKm,
            baseTimeMin: Math.max(1, route.totalTimeMin),
            avoidHighways: false,
            alternatives: false,
          },
        });
        if (!active || !result?.[0]) return;
        const live = result[0];
        const segments = live.slowSegments ?? [];
        const snapshot = segments
          .map((segment) => `${segment.severity}:${segment.startIndex}-${segment.endIndex}`)
          .join("|");
        const previous = lastTrafficSnapshotRef.current;
        const added =
          previous === null
            ? 0
            : segments.filter(
                (segment) =>
                  !previous
                    .split("|")
                    .includes(`${segment.severity}:${segment.startIndex}-${segment.endIndex}`),
              ).length;
        setRoute((current) =>
          current
            ? {
                ...current,
                totalTimeMin: live.totalTimeMin,
                trafficDelayMin: live.delayMin,
                trafficSegments: segments,
              }
            : current,
        );
        if (
          previous !== null &&
          (snapshot !== previous || Math.abs(live.delayMin - (route.trafficDelayMin ?? 0)) >= 2)
        ) {
          const jamCount = segments.filter((segment) => segment.severity === "jam").length;
          const slowCount = segments.length - jamCount;
          const details = [
            jamCount ? `${jamCount} file${jamCount === 1 ? "" : "s"}` : "",
            slowCount ? `${slowCount} trage verkeerszone${slowCount === 1 ? "" : "s"}` : "",
          ]
            .filter(Boolean)
            .join(" en ");
          const delta = live.delayMin - (route.trafficDelayMin ?? 0);
          setTrafficNotice(
            added > 0
              ? `Nieuwe verkeershinder: ${details || "verkeerssituatie gewijzigd"}.`
              : `Verkeerssituatie gewijzigd: ${details || "minder verkeershinder"}.`,
          );
        }
        lastTrafficSnapshotRef.current = snapshot;
      } catch (error) {
        console.warn("[TeslaNavigation] Live verkeersupdate mislukt:", error);
      } finally {
        busy = false;
      }
    };
    void refreshTraffic();
    const timer = window.setInterval(() => {
      void refreshTraffic();
    }, 90000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [
    isNavigating,
    useLiveTraffic,
    route?.coordinates,
    route?.totalDistanceKm,
    startCoord,
    destCoord,
    fetchTrafficRoutesFn,
  ]);

  // TomTom levert ook geplande incidenten. Vernieuw die tijdens navigatie
  // apart van de 90-seconden flowmeting; ETA wordt bij nieuwe actuele files aangepast.
  useEffect(() => {
    if (
      !isNavigating ||
      !useLiveTraffic ||
      !route ||
      !startCoord ||
      !destCoord ||
      route.ferrySegments?.length
    ) {
      setTrafficIncidents([]);
      return;
    }
    let active = true;
    let busy = false;
    const refreshIncidents = async () => {
      if (busy || !active) return;
      busy = true;
      try {
        const incidents = await fetchRouteIncidentsFn({
          data: {
            origin: startCoord,
            destination: destCoord,
            waypoints: [],
            routeCoordinates: route.coordinates,
            baseDistanceKm: route.totalDistanceKm,
            baseTimeMin: Math.max(1, route.totalTimeMin),
            avoidHighways: false,
            alternatives: false,
          },
        });
        if (!active) return;
        setTrafficIncidents((previous) => {
          const previousIds = new Set(previous.map((incident) => incident.id));
          const newlyAdded = incidents.filter((incident) => !previousIds.has(incident.id));
          const planned = newlyAdded.filter((incident) => incident.timeValidity === "future");
          if (planned.length) {
            setTrafficNotice(
              `Nieuwe geplande verkeershinder op je route: ${planned.length} melding${planned.length === 1 ? "" : "en"}.`,
            );
          } else if (newlyAdded.some((incident) => incident.timeValidity === "present")) {
            setTrafficNotice("Nieuwe verkeersincidenten op je route gevonden.");
          }
          return incidents;
        });
      } catch (error) {
        console.warn("[TeslaNavigation] TomTom incidentupdate mislukt:", error);
      } finally {
        busy = false;
      }
    };
    void refreshIncidents();
    const timer = window.setInterval(() => {
      void refreshIncidents();
    }, 180000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [
    isNavigating,
    useLiveTraffic,
    route?.coordinates,
    route?.totalDistanceKm,
    startCoord,
    destCoord,
    fetchRouteIncidentsFn,
  ]);

  // Auto-reroute when off-route
  const offRouteSinceRef = useRef<number | null>(null);
  const isReroutingRef = useRef(false);
  useEffect(() => {
    if (!navInfo || !isNavigating || !currentPosition || !destCoord) return;
    if (isReroutingRef.current) return;

    if (navInfo.offRouteKm > OFF_ROUTE_KM_THRESHOLD) {
      if (offRouteSinceRef.current === null) offRouteSinceRef.current = Date.now();
      const elapsed = Date.now() - offRouteSinceRef.current;
      if (elapsed > OFF_ROUTE_PERSIST_MS) {
        isReroutingRef.current = true;
        offRouteSinceRef.current = null;
        (async () => {
          await computeRoute(currentPosition, destCoord, estimatedBattery ?? liveBattery, []);
          isReroutingRef.current = false;
        })();
      }
    } else {
      offRouteSinceRef.current = null;
    }
  }, [
    navInfo,
    isNavigating,
    currentPosition,
    destCoord,
    liveBattery,
    estimatedBattery,
    computeRoute,
  ]);

  // Auto-reroute when live battery insufficient for next charging stop, or when we can skip it
  useEffect(() => {
    if (!isNavigating || !navInfo || !currentPosition || !destCoord || !route) return;
    if (isReroutingRef.current) return;
    const fullRange = fullRangeKmActive;
    if (!Number.isFinite(fullRange) || fullRange <= 0) return;
    const batteryNow = estimatedBattery ?? liveBattery;
    const remainingSpeedFactor = 1;

    // Als er nog geen laadstop in het plan staat, bewaak dan ook of de
    // eindbestemming met de actuele rijsnelheid nog haalbaar is.
    const requiredPercent = navInfo.nextCharging
      ? (navInfo.nextCharging.kmFromHere / fullRange) * 100 + chargerArrivalTarget
      : (navInfo.destination.kmFromHere / fullRange) * 100 + targetArrivalPercent;
    // Herbereken zodra de voorspelde aankomst bij de volgende lader onder
    // de ingestelde veiligheidsreserve zakt — dus ruim vóór 0%.
    const batteryRisk =
      batteryNow < requiredPercent ||
      Boolean(navInfo.nextCharging && navInfo.nextCharging.arrivalPercent < chargerArrivalTarget);
    // De complete route is vóór Start al op alle laad-etappes gevalideerd.
    // Geef de GPS-/batterijschatting na het starten even tijd om te stabiliseren;
    // echte omleidingen door een routeafwijking of gesloten lader blijven actief.
    const navigationSettled =
      navigationStartedAtRef.current !== null &&
      Date.now() - navigationStartedAtRef.current > 45_000;
    const cooldownReady =
      navigationSettled && Date.now() - batteryRerouteCooldownRef.current > 15_000;
    const shouldReroute = cooldownReady && batteryRisk;
    if (shouldReroute) {
      isReroutingRef.current = true;
      batteryRerouteCooldownRef.current = Date.now();
      void (async () => {
        try {
          const res = await computeRoute(currentPosition, destCoord, batteryNow, []);
          if (res.ok && res.plan) {
            // computeRoute past de nieuwe route al toe; controleer expliciet
            // of er nu een laadstop vóór de bestemming is ingepland.
            const newStops = res.plan.stops ?? [];
            setRouteChangedAt(Date.now());
            setRouteChangedStops(newStops);
            if (
              newStops.length === 0 &&
              navInfo.destination.arrivalPercent < targetArrivalPercent
            ) {
              toast.error(
                "Er is geen bereikbare Supercharger gevonden. De bestemming is met de huidige acculading niet veilig haalbaar.",
              );
            } else if (newStops.length > 0) {
              toast.success("Navigatie opnieuw berekend · nieuwe laadstop toegevoegd.");
            }
            setTimeout(() => {
              setRouteChangedStops(null);
              setRouteChangedAt(null);
            }, 12000);
          } else {
            toast.error(
              res.error ||
                "Automatisch een nieuwe laadstop zoeken is niet gelukt. Er wordt opnieuw geprobeerd.",
            );
          }
        } finally {
          isReroutingRef.current = false;
        }
      })();
    }
  }, [
    liveBattery,
    estimatedBattery,
    currentSpeedKmh,
    isNavigating,
    navInfo,
    currentPosition,
    destCoord,
    route,
    modelRange,
    fullEnergyRangeKm,
    trailerReductionEffective,
    weatherMode,
    timeMode,
    computeRoute,
    chargingStops,
    positionProj,
    targetArrivalPercent,
  ]);

  useEffect(() => {
    if (!isNavigating || !navInfo?.nextCharging || !currentPosition || !destCoord) return;
    if (isReroutingRef.current) return;
    const eta = new Date(Date.now() + navInfo.nextCharging.etaMin * 60000);
    if (isChargerOperationalAt(navInfo.nextCharging.stop.charger, eta)) return;
    isReroutingRef.current = true;
    setError("Volgende Supercharger is dicht of niet beschikbaar. Route wordt aangepast.");
    (async () => {
      const res = await computeRoute(
        currentPosition,
        destCoord,
        estimatedBattery ?? liveBattery,
        [],
      );
      setRouteChangedAt(Date.now());
      setRouteChangedStops(res.plan?.stops ?? null);
      setTimeout(() => {
        setRouteChangedStops(null);
        setRouteChangedAt(null);
      }, 12000);
      isReroutingRef.current = false;
    })();
  }, [
    computeRoute,
    currentPosition,
    destCoord,
    isNavigating,
    liveBattery,
    estimatedBattery,
    navInfo,
  ]);

  // Iedere adminwijziging wordt direct in een actieve navigatie verwerkt.
  const lastHandledRevisionRef = useRef(0);
  useEffect(() => {
    if (chargerRevision === 0 || chargerRevision === lastHandledRevisionRef.current) return;
    const rerouteOrigin = isNavigating ? currentPosition : startCoord;
    if (!route || !rerouteOrigin || !destCoord || isReroutingRef.current) return;
    lastHandledRevisionRef.current = chargerRevision;
    isReroutingRef.current = true;
    void (async () => {
      const res = await computeRoute(
        rerouteOrigin,
        destCoord,
        isNavigating ? (estimatedBattery ?? liveBattery) : batteryPercent,
        isNavigating ? [] : waypoints,
      );
      if (res.ok) {
        setRouteChangedAt(Date.now());
        setRouteChangedStops(res.plan?.stops ?? []);
        setTimeout(() => {
          setRouteChangedStops(null);
          setRouteChangedAt(null);
        }, 12000);
      }
      isReroutingRef.current = false;
    })();
  }, [
    batteryPercent,
    chargerRevision,
    computeRoute,
    currentPosition,
    destCoord,
    isNavigating,
    liveBattery,
    estimatedBattery,
    route,
    startCoord,
    waypoints,
  ]);

  // Auto-open charging screen when arrived at (or nearly at) next supercharger
  useEffect(() => {
    if (!isNavigating || !navInfo?.nextCharging || activeChargingStop) return;
    if (navInfo.nextCharging.kmFromHere > 0.05) return;
    const stop = navInfo.nextCharging.stop;
    const key = `${stop.charger.id ?? stop.charger.name}-${stop.distanceFromStart}`;
    if (chargedStopKeysRef.current.has(key)) return;
    chargedStopKeysRef.current.add(key);
    setActiveChargingStop(stop);
  }, [isNavigating, navInfo, activeChargingStop]);

  // When user manually updates liveBattery, reset estimate baseline
  useEffect(() => {
    if (!isNavigating) return;
    setNavStartBattery(liveBattery);
    setNavConsumedPercent(0);
    navLastProjectedKmRef.current = positionProj?.km ?? null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveBattery]);

  const handleChargerBatteryChange = useCallback(
    (index: number, newBatteryAfter: number) => {
      setChargingStops((prev) =>
        prev.map((stop, i) => {
          if (i !== index) return stop;
          const chargerSpeedKw = effectiveChargeSpeedKw(
            parseMaxSpeed(
              stop.charger.stallTypes,
              stop.charger.maxSpeedKw,
              stop.charger.chargerConfigs,
            ),
            selectedModel,
            carMaxKwOverride,
          );
          const batteryKWh = batteryCapacityOverride ?? packKWh;
          const chargeDurationMin = calculateChargeDuration(
            stop.batteryBefore,
            newBatteryAfter,
            batteryKWh,
            chargerSpeedKw,
          );
          return { ...stop, batteryAfter: newBatteryAfter, chargeDurationMin };
        }),
      );
    },
    [batteryCapacityOverride, carMaxKwOverride, packKWh, selectedModel],
  );

  const handleChargerArrivalChange = useCallback(
    (index: number, arrival: number) => {
      setChargingStops((current) =>
        current.map((stop, stopIndex) => {
          if (stopIndex === index) return { ...stop, batteryBefore: arrival };
          if (stopIndex !== index - 1) return stop;
          const legKm = Math.max(0, current[index].distanceFromStart - stop.distanceFromStart);
          const requiredDeparture = Math.min(
            100,
            Math.ceil(arrival + (legKm / fullRangeKmActive) * 100),
          );
          const chargerSpeedKw = effectiveChargeSpeedKw(
            parseMaxSpeed(
              stop.charger.stallTypes,
              stop.charger.maxSpeedKw,
              stop.charger.chargerConfigs,
            ),
            selectedModel,
            carMaxKwOverride,
          );
          const batteryKWh = batteryCapacityOverride ?? packKWh;
          return {
            ...stop,
            batteryAfter: requiredDeparture,
            chargeDurationMin: calculateChargeDuration(
              stop.batteryBefore,
              requiredDeparture,
              batteryKWh,
              chargerSpeedKw,
            ),
          };
        }),
      );
    },
    [batteryCapacityOverride, carMaxKwOverride, fullRangeKmActive, packKWh, selectedModel],
  );

  // Bij een route worden standaard alleen de gekozen laadstops getoond.
  // "Alles tonen" toont alle normale Superchargers, maar nooit bouwlocaties.
  const mapChargers = useMemo(() => {
    if (!route || showAllChargers || showAllStatuses) return visibleChargers;
    const used = new Set(chargingStops.map((s) => s.charger.id ?? s.charger.name));
    return visibleChargers.filter((c) => used.has(c.id ?? c.name));
  }, [route, showAllChargers, showAllStatuses, chargingStops, visibleChargers]);

  const handleRemoveCharger = useCallback(
    (index: number) => {
      // "Liever niet hier laden": sluit deze lader uit en zoek een andere Supercharger.
      const stop = chargingStops[index];
      if (!stop) return;
      const key = stop.charger.id ?? stop.charger.name;
      recalcAfterExcludeRef.current = true;
      setExcludedChargerIds((prev) => (prev.includes(key) ? prev : [...prev, key]));
    },
    [chargingStops],
  );

  return (
    <div className="h-screen w-screen flex flex-col lg:flex-row bg-slate-900 text-white overflow-hidden">
      {!isNavigating && (
        <div
          className={`w-full ${route && !showRouteInputs ? "lg:w-[520px] xl:w-[560px]" : "lg:w-[380px] xl:w-[420px]"} flex-shrink-0 bg-slate-900 border-b lg:border-b-0 lg:border-r border-slate-700/50 flex flex-col overflow-hidden`}
        >
          <div
            className={`${route && !showRouteInputs ? "flex-none" : "flex-1"} overflow-y-auto overscroll-contain`}
            style={{ WebkitOverflowScrolling: "touch", touchAction: "pan-y" }}
          >
            {route && !showRouteInputs && (
              <div className="px-4 pt-4">
                <button
                  type="button"
                  onClick={() => {
                    setShowRouteInputs(true);
                    setShowSelfRouteMenu(isSelfRoute);
                  }}
                  className="w-full rounded-xl border border-white/15 bg-slate-800/70 px-3 py-2 text-sm font-semibold text-slate-100 transition-colors hover:bg-slate-700/80"
                >
                  ROUTE AANPASSEN
                </button>
              </div>
            )}
            {(!route || showRouteInputs) && (
              <div className="px-4 pt-3">
                <button
                  type="button"
                  disabled={!selfRouteFeatureEnabled || siteFeatures?.self_route?.enabled === false}
                  aria-disabled={
                    !selfRouteFeatureEnabled || siteFeatures?.self_route?.enabled === false
                  }
                  onClick={() => {
                    if (!selfRouteFeatureEnabled || siteFeatures?.self_route?.enabled === false)
                      return;
                    setShowRouteInputs(true);
                    setShowSelfRouteMenu((v) => {
                      setIsSelfRoute(!v);
                      return !v;
                    });
                  }}
                  className={`relative w-full overflow-hidden rounded-xl border px-4 py-3 text-sm font-bold tracking-wide transition-colors ${selfRouteFeatureEnabled ? (showSelfRouteMenu ? "border-cyan-300 bg-cyan-400/15 text-cyan-100" : "border-cyan-500/50 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20") : "border-slate-700 bg-slate-900/80 text-slate-400 cursor-not-allowed"}`}
                >
                  {selfRouteFeatureEnabled && siteFeatures?.self_route?.enabled !== false ? (
                    showSelfRouteMenu ? (
                      "← TERUG NAAR ROUTEPLANNER"
                    ) : (
                      "＋ ZELF ROUTE MAKEN"
                    )
                  ) : (
                    <span className="block text-left">
                      ＋ ZELF ROUTE MAKEN
                      <span className="mt-1 block text-xs font-semibold text-amber-300">
                        Functie Niet Beschikbaar
                      </span>
                      {siteFeatures?.self_route?.reason?.trim() && (
                        <span className="mt-1 block text-xs font-normal text-slate-300">
                          {siteFeatures.self_route.reason}
                        </span>
                      )}
                    </span>
                  )}
                </button>
              </div>
            )}
            {(!route || showRouteInputs) && (
              <>
                {savedVehicles.length > 0 && (
                  <div className="px-4 pt-3">
                    <label className="mb-1 block text-xs font-medium text-slate-400">
                      Voertuigprofiel
                    </label>
                    <select
                      value={selectedVehicleId}
                      onChange={(event) => {
                        const id = event.target.value;
                        setSelectedVehicleId(id);
                        const vehicle = savedVehicles.find((item) => item.id === id);
                        if (vehicle) applySavedVehicle(vehicle);
                      }}
                      className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white"
                    >
                      <option value="">Gebruik standaard modelkeuze</option>
                      {savedVehicles.map((vehicle) => (
                        <option key={vehicle.id} value={vehicle.id}>
                          {vehicle.name}
                          {vehicle.is_default ? " · standaard" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <InputPanel
                  prefill={prefill}
                  onStartChange={setStartCoord}
                  onDestChange={setDestCoord}
                  onDestLabelChange={setDestinationName}
                  onWaypointsChange={setWaypoints}
                  selfRouteOpen={showSelfRouteMenu}
                  trafficFilesEnabled={trafficFeatureEnabled}
                  trafficFilesStatus={trafficProviderError}
                  trafficFilesReason={siteFeatures?.traffic_files?.reason}
                  tollFeatureEnabled={tollFeatureEnabled}
                  tollFeatureReason={siteFeatures?.toll?.reason}
                  calculateTolls={useTollCalculation}
                  onCalculateTollsChange={setCalculateTolls}
                  onSelfRouteSubmit={(start, dest, stops) => {
                    setIsSelfRoute(true);
                    setStartCoord({ lat: start.lat, lng: start.lng });
                    setDestCoord({ lat: dest.lat, lng: dest.lng });
                    setDestinationName(dest.label);
                    setWaypoints(
                      stops.map((stop) => ({
                        lat: stop.charger.lat,
                        lng: stop.charger.lng,
                        label: stop.charger.name,
                        corridor: false,
                        radiusKm: 20,
                        charge: true,
                        chargeTo: stop.chargeTo,
                        chargeMinutes:
                          stop.chargeMode === "minutes" ? stop.chargeMinutes : undefined,
                        chargeMode: "forced" as const,
                        chargerId: stop.charger.id ?? null,
                        locked: true,
                        restMin: 0,
                      })),
                    );
                    window.setTimeout(() => handleCalculateRef.current?.(), 150);
                  }}
                  superchargers={superchargers}
                  vehicleModels={catalogueVehicles}
                  onModelChange={(model) => {
                    setSelectedVehicleId("");
                    setSelectedModel(normalizeTeslaModelName(model));
                    setAutoConsumption(null);
                    setAutoConsumptionState(null);
                    setAutoRangeKmState(null);
                  }}
                  onBatteryChange={setBatteryPercent}
                  onArrivalTargetChange={(value) =>
                    setTargetArrivalPercent(Math.max(0, Math.min(100, value)))
                  }
                  onChargeTargetChange={setChargeTargetPercent}
                  onChargerArrivalTargetChange={setChargerArrivalTarget}
                  chargerArrivalTarget={chargerArrivalTarget}
                  preferTrailerFriendly={preferTrailerFriendly}
                  onPreferTrailerFriendlyChange={setPreferTrailerFriendly}

                  onTrailerChange={(enabled, pct) => {
                    setTrailerEnabled(enabled);
                    setTrailerReductionPercent(pct);
                    setAutoConsumptionState(null);
                    setAutoRangeKmState(null);
                  }}
                  onWeatherModeChange={setWeatherMode}
                  onTimeModeChange={setTimeMode}
                  onMinChargerSpeedChange={setMinChargerSpeedKw}
                  onAvoidLowSpeedChange={setAvoidLowSpeed}
                  onAvoidParkingFeeChange={setAvoidParkingFee}
                  onRequireAccessibleStallsChange={setRequireAccessibleStalls}
                  onAvoidNonTeslaOperatorsChange={setAvoidNonTeslaOperators}
                  onOnlineTrafficChange={setOnlineTraffic}
                  onManualRangeChange={setManualRangeKm}
                  onManualSpeedChange={setManualSpeedKw}
                  manualRangeKm={manualRangeKm}
                  manualSpeedKw={manualSpeedKw}

                  onCalculate={handleCalculate}
                  onStartNavigation={handleStartNavigation}
                  selectedModel={selectedModel}
                  batteryPercent={batteryPercent}
                  arrivalTarget={targetArrivalPercent}
                  chargeTarget={chargeTargetPercent}
                  trailerEnabled={trailerEnabled}
                  trailerReductionPercent={trailerReductionPercent}
                  weatherMode={weatherMode}
                  timeMode={timeMode}
                  minChargerSpeedKw={minChargerSpeedKw}
                  avoidLowSpeed={avoidLowSpeed}
                  avoidParkingFee={avoidParkingFee}
                  onlineTraffic={useLiveTraffic}
                  consumptionMode={consumptionMode}
                  onConsumptionModeChange={setConsumptionMode}
                  manualConsumptionKWh100={manualConsumptionKWh100}
                  onManualConsumptionChange={setManualConsumptionKWh100}

                  modelYear={modelYear}
                  onModelYearChange={(year) => {
                    setModelYear(year);
                    setWheelSize(null);
                    setAutoConsumption(null);
                    setAutoConsumptionState(null);
                    setAutoRangeKmState(null);
                  }}
                  wheelSize={effectiveWheelSize}
                  onWheelSizeChange={(size) => {
                    setWheelSize(size);
                    setAutoConsumption(null);
                    setAutoConsumptionState(null);
                    setAutoRangeKmState(null);
                  }}

                  autoConsumptionKWh100={autoConsumption}
                  practicalRangeKm={fullEnergyRangeKm}
                  practicalConsumptionKWh100={effectiveKWh100}
                  routeWeather={routeWeather}
                  energySummary={energySummary}
                  routeAdvice={routeAdvice}
                  onApplyRouteAdvice={(index) => {
                    if (index === 0) setBatteryPercent((value) => Math.min(100, value + 10));
                    else if (index === 1)
                      setChargeTargetPercent((value) => Math.min(100, value + 10));
                    else if (index === 2) {
                      setMinChargerSpeedKw(0);
                      setAvoidLowSpeed(false);
                    } else if (index === 4)
                      setTargetArrivalPercent((value) => Math.max(0, value - 5));
                    toast.success(
                      "Instelling aangepast. Bereken de route opnieuw om het effect te zien.",
                    );
                  }}

                  tripDate={tripDate}
                  onTripDateChange={setTripDate}
                  departTime={departTime}
                  onDepartTimeChange={setDepartTime}
                  manualWeather={manualWeather}
                  onManualWeatherChange={setManualWeather}

                  hasCcsAdapter={hasCcsAdapter}
                  onCcsAdapterChange={setHasCcsAdapter}
                  ccsBlocked={ccsBlocked}
                  requireAccessibleStalls={requireAccessibleStalls}
                  avoidNonTeslaOperators={avoidNonTeslaOperators}
                  isCalculating={isCalculating}
                  calculationProgress={calculationProgress}
                  totalDistanceKm={route?.totalDistanceKm ?? null}
                  totalTimeMin={route?.totalTimeMin ?? null}
                  chargingStopsCount={chargingStops.length}
                  availableRange={availableRange}
                  superchargersCount={superchargers.length}
                  isLoadingChargers={isLoadingChargers}
                  hasRoute={!!route}
                  isNavigating={isNavigating}
                  lastAvailabilityUpdate={lastAvailabilityUpdate}
                  arrivalPercent={arrivalPercent}
                />
              </>
            )}
          </div>

          {route && !showRouteInputs && (
            <div className="border-t border-slate-700/50 flex-1 min-h-0 overflow-y-auto">
              {useTollCalculation && (
                <div className="mx-3 mb-2 rounded-lg border border-amber-500/25 bg-amber-950/20 px-3 py-2 text-xs">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-slate-300">Tolgeld (raming)</span>
                    <strong className="text-right text-amber-200">
                      {!selectedTollEstimate
                        ? "Berekenen…"
                        : selectedTollEstimate.rangeEUR
                          ? `${selectedTollEstimate.partial ? "Deelroute: " : "Raming: "}${formatMoney(selectedTollEstimate.rangeEUR.min)}–${formatMoney(selectedTollEstimate.rangeEUR.max)}`
                          : !selectedTollEstimate.known
                            ? "Informatie is niet beschikbaar"
                            : !selectedTollEstimate.hasTolls
                              ? "Geen tol gevonden"
                              : selectedTollCostEUR === null
                                ? "Valutakoers niet beschikbaar"
                                : formatMoney(selectedTollCostEUR)}
                    </strong>
                  </div>
                  {selectedTollEstimate?.partial && selectedTollEstimate.rangeEUR && (
                    <p className="mt-1 text-[10px] font-semibold leading-relaxed text-amber-100">
                      Dit bedrag bevat alleen de herkende routegedeelten en is dus geen totaalprijs
                      voor de hele rit.
                    </p>
                  )}
                  {selectedTollEstimate?.providerMessage && (
                    <p className="mt-1 text-[10px] leading-relaxed text-amber-100/80">
                      {selectedTollEstimate.providerMessage}
                    </p>
                  )}
                  {selectedTollEstimate && (
                    <p className="mt-1 text-[10px] text-slate-400">
                      Data:{" "}
                      <a
                        href="https://openvan.camp/"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline underline-offset-2"
                      >
                        OpenVan.camp
                      </a>{" "}
                      (CC BY 4.0)
                    </p>
                  )}
                  {!!selectedTollEstimate?.tolls?.length && (
                    <div className="mt-2 space-y-2 border-t border-amber-500/20 pt-2">
                      <div className="font-semibold text-amber-100">Tolpunten op deze route</div>
                      {selectedTollEstimate.tolls.map((toll, tollIndex) => (
                        <div
                          key={`${toll.name}-${tollIndex}`}
                          className="flex items-start justify-between gap-3 rounded-md bg-slate-950/35 px-2 py-2"
                        >
                          <div className="min-w-0">
                            <a
                              href={`https://www.openstreetmap.org/?mlat=${toll.lat}&mlon=${toll.lng}#map=16/${toll.lat}/${toll.lng}`}
                              target="_blank"
                              rel="noreferrer"
                              className="font-medium text-amber-100 underline decoration-amber-100/40 underline-offset-2"
                            >
                              {toll.name}
                            </a>
                            <div className="mt-0.5 text-[10px] text-slate-300">
                              {[toll.road, toll.country].filter(Boolean).join(" · ")}
                            </div>
                            <div className="text-[10px] text-slate-400">{toll.paymentMethod}</div>
                            {toll.arrivalTime && (
                              <div className="text-[10px] text-slate-400">
                                Verwachte passage:{" "}
                                {new Date(toll.arrivalTime).toLocaleTimeString("nl-NL", {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </div>
                            )}
                          </div>
                          <strong className="shrink-0 text-amber-200">
                            {toll.amount === null
                              ? "Prijs n.b."
                              : formatMoney(toll.amount, toll.currency)}
                          </strong>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {cheapestRouteFeatureEnabled &&
              routeCosts[selectedRouteIndex] !== null &&
              routeCosts[selectedRouteIndex] !== undefined ? (
                <div className="mx-3 mb-3 flex items-center justify-between rounded-xl border border-slate-600 bg-slate-900/70 px-3 py-2 text-sm">
                  <span className="font-medium text-slate-200">Totale indicatieve routekosten</span>
                  <strong className="text-base text-white">
                    {formatMoney(routeCosts[selectedRouteIndex]!)}
                  </strong>
                </div>
              ) : useTollCalculation && cheapestRouteFeatureEnabled ? (
                <div className="mx-3 mb-3 rounded-xl border border-amber-500/25 bg-amber-950/20 px-3 py-2 text-xs text-amber-200">
                  Totale routekosten niet compleet: laad-, parkeer-, veerboot- of tolprijs
                  ontbreekt.
                </div>
              ) : null}
              <ChargingStops
                stops={chargingStops}
                allChargers={superchargers}
                holidayMode={holidayPeriodMode}
                winterSportsMode={winterSportsMode}
                totalDistanceKm={route?.totalDistanceKm ?? null}
                onBatteryChange={handleChargerBatteryChange}
                onRemoveCharger={handleRemoveCharger}
                departure={departureDate}
                route={route}
                packKWh={packKWh}
                consumptionKWh100={effectiveKWh100}
                arrivalPercent={arrivalPercent}
                weather={routeWeather}
                elevation={elevProfile}
                liveTraffic={useLiveTraffic}
                ccsBlocked={ccsBlocked}
                showTrailer={
                  trailerEnabled || preferTrailerFriendly || trailerReductionEffective > 0
                }
                modelName={selectedModel}
                carMaxKwOverride={carMaxKwOverride}
                requireAccessibleStalls={requireAccessibleStalls}

                whatIf={routeOptions[selectedRouteIndex]?.whatIf}
                ferrySchedule={ferrySchedules[selectedRouteIndex]}
                restMin={waypoints
                  .filter((w) => !w.corridor)
                  .reduce((sum, w) => {
                    if (!w.departAt || !route) return sum + (w.restMin ?? 0);
                    const kmAtWaypoint = projectOntoRoute(w.lat, w.lng, route.coordinates).km;
                    const travelMinToWaypoint =
                      route.totalDistanceKm > 0
                        ? (kmAtWaypoint / route.totalDistanceKm) * route.totalTimeMin
                        : 0;
                    const estimatedArrivalMs =
                      departureDate.getTime() + (travelMinToWaypoint + sum) * 60000;
                    const plannedDepartureMs = new Date(w.departAt).getTime();
                    const waitMin = Number.isFinite(plannedDepartureMs)
                      ? Math.max(0, Math.ceil((plannedDepartureMs - estimatedArrivalMs) / 60000))
                      : 0;
                    return sum + waitMin;
                  }, 0)}
              />
              {trafficProviderError && (
                <div className="mx-3 mb-2 rounded-lg border border-amber-500/25 bg-amber-950/20 px-3 py-2 text-[11px] leading-relaxed text-amber-100">
                  Files niet beschikbaar: {trafficProviderError}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="flex-1 relative">
        {!isNavigating && (
          <>
            {!superchargerLabOpen && (
              <div className="pointer-events-auto absolute top-20 left-3 z-[2000] isolate">
                <Button
                  size="sm"
                  variant="outline"
                  className="dark inline-flex items-center gap-2 rounded-full border border-white/10 bg-slate-950/85 px-4 text-foreground shadow-[0_8px_28px_rgba(0,0,0,.32)] backdrop-blur-xl hover:bg-slate-900"
                  onClick={() => setShowFavoriteList((v) => !v)}
                >
                  Favorieten ({favoriteChargerIds.length})
                </Button>
                {showFavoriteList && (
                  <div className="mt-2 w-[min(320px,calc(100vw-24px))] max-h-[45vh] overflow-y-auto rounded-xl border border-slate-700 bg-slate-950/95 p-2 shadow-2xl">
                    <div className="px-2 py-1 text-xs font-semibold text-slate-300">
                      Mijn favoriete Superchargers
                    </div>
                    {favoriteChargers.length === 0 ? (
                      <p className="px-2 py-3 text-xs text-slate-400">
                        Nog geen favorieten. Open een Supercharger op de kaart en tik op de ster.
                      </p>
                    ) : (
                      favoriteChargers.map((charger) => (
                        <div
                          key={charger.id}
                          className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-white/5"
                        >
                          <button
                            type="button"
                            className="min-w-0 flex-1 text-left"
                            onClick={() => {
                              setFocusCoord({ lat: charger.lat, lng: charger.lng });
                              setShowFavoriteList(false);
                            }}
                          >
                            <span
                              data-no-translate
                              className="block truncate text-xs font-medium text-white"
                            >
                              {charger.name}
                            </span>
                            <span className="block truncate text-[10px] text-slate-400">
                              {[charger.city, charger.country].filter(Boolean).join(", ")}
                            </span>
                          </button>
                          <button
                            type="button"
                            aria-label={charger.name + " uit favorieten verwijderen"}
                            title="Uit favorieten verwijderen"
                            className="rounded-md px-2 py-1 text-lg leading-none text-amber-400 hover:bg-amber-400/10"
                            onClick={() => toggleFavoriteCharger(charger.id!)}
                          >
                            ★
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}
            {chargerLoadError && (
              <div
                role="alert"
                className="absolute top-20 left-3 z-[1100] max-w-[min(420px,calc(100vw-24px))] rounded-lg border border-red-500/40 bg-slate-950/95 px-3 py-2 text-xs text-red-200 shadow-xl"
              >
                Superchargers laden mislukt: {chargerLoadError}
                <button
                  type="button"
                  className="ml-2 underline underline-offset-2"
                  onClick={() => {
                    setChargerLoadError(null);
                    setIsLoadingChargers(true);
                    refreshSuperchargers()
                      .then((data) => {
                        setChargerLoadError(
                          data.length ? null : "Er zijn geen Superchargers ontvangen.",
                        );
                      })
                      .catch((error) => {
                        console.error(
                          "[TeslaNavigation] Superchargers opnieuw laden mislukt:",
                          error,
                        );
                        setChargerLoadError(
                          error instanceof Error
                            ? error.message
                            : "Superchargers konden niet worden geladen.",
                        );
                      })
                      .finally(() => setIsLoadingChargers(false));
                  }}
                >
                  Opnieuw proberen
                </button>
              </div>
            )}
            {!superchargerLabOpen && (
              <div className="absolute top-3 right-3 z-[1000] flex flex-col items-end gap-2">
                <div className="flex items-center gap-2">
                  <div className="flex items-center rounded-lg border border-border bg-background/90 p-1 shadow-lg">
                    <Button
                      size="sm"
                      variant={!showAllStatuses ? "default" : "ghost"}
                      aria-pressed={!showAllStatuses}
                      className={!showAllStatuses ? "bg-blue-600 text-white hover:bg-blue-700" : "dark text-foreground"}
                      onClick={() => setShowAllStatuses(false)}
                    >
                      Toon Bruikbare Superchargers
                    </Button>
                    <Button
                      size="sm"
                      variant={showAllStatuses ? "default" : "ghost"}
                      aria-pressed={showAllStatuses}
                      className={showAllStatuses ? "bg-blue-600 text-white hover:bg-blue-700" : "dark text-foreground"}
                      onClick={() => setShowAllStatuses(true)}
                    >
                      Toon Alles
                    </Button>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="dark bg-background/90 text-foreground border-border"
                    onClick={() => setFiltersOpen((v) => !v)}
                    title="Filters"
                  >
                    <SlidersHorizontal className="size-4" aria-hidden="true" />
                    <span className="hidden sm:inline">Filters</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="dark bg-background/90 text-foreground border-border"
                    onClick={() => setCountryPricesOpen(true)}
                  >
                    Prijs per land
                  </Button>
                  {siteFeatures?.charger_compare?.enabled === false ? (
                    <span className="rounded-md border border-amber-500/30 px-2 py-1 text-xs text-amber-300">
                      Vergelijk locaties · Functie Niet Beschikbaar
                      {siteFeatures.charger_compare.reason?.trim()
                        ? `: ${siteFeatures.charger_compare.reason}`
                        : ""}
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      className="dark bg-background/90 text-foreground border-border"
                      onClick={() => setCompareOpen(true)}
                    >
                      Vergelijk locaties
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    className="dark bg-background/90 text-foreground border-border"
                    onClick={() => setSuperchargerLabOpen(true)}
                  >
                    ✦ Ontdek
                  </Button>
                  <AccountMenu />
                </div>
                {filtersOpen && (
                  <div className="glass-panel w-[min(340px,90vw)] max-h-[70vh] overflow-y-auto rounded-xl p-3">
                    <ChargerFilters
                      filters={chargerFilters}
                      onChange={setChargerFilters}
                      chargers={superchargers}
                      visibleCount={visibleChargers.length}
                    />
                  </div>
                )}
                {departureAdvice && (
                  <div className="glass-panel rounded-xl border border-amber-400/20 px-3 py-2 text-[11px] text-amber-200">
                    💡 Tariefadvies: vertrek rond{" "}
                    {departureAdvice.departure.toLocaleTimeString("nl-NL", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}{" "}
                    voor ongeveer {formatMoney(departureAdvice.saving, "EUR")} lagere laadkosten.
                    <span className="ml-1 text-slate-400">
                      {departureAdvice.traffic !== null
                        ? `Verwachte drukte bij laadstops: ${Math.round(departureAdvice.traffic)}%`
                        : "Geen druktegegevens voor deze laadstops"}
                      . Het weer wordt op reisdatum geschat; verkeerssituatie kan veranderen.
                    </span>
                  </div>
                )}
                {routeOptions.length > 0 && (
                  <div className="glass-panel flex flex-wrap items-center gap-1.5 rounded-xl px-2 py-1.5">
                    {cheapestRouteFeatureEnabled && cheapestRouteIndex >= 0 ? (
                      <button
                        onClick={() => handleSelectRoute(cheapestRouteIndex)}
                        className="rounded-lg bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
                      >
                        Goedkoopst mogelijke route ·{" "}
                        {(() => {
                          const totalMin = Math.round(
                            routeTotalMinutes(routeOptions[cheapestRouteIndex], cheapestRouteIndex),
                          );
                          const h = Math.floor(totalMin / 60);
                          const m = totalMin % 60;
                          return h > 0 ? `${h} uur ${m} min` : `${m} min`;
                        })()}{" "}
                        ·{" "}
                        {routeCosts[cheapestRouteIndex] === 0
                          ? "GRATIS"
                          : routeCosts[cheapestRouteIndex] == null
                            ? "Kosten onbekend"
                            : formatMoney(routeCosts[cheapestRouteIndex]!)}
                      </button>
                    ) : cheapestRouteFeatureEnabled ? (
                      <div className="rounded-lg border border-amber-500/25 bg-amber-950/20 px-2.5 py-1 text-xs text-amber-200">
                        Kostenvergelijking niet beschikbaar: niet alle routeprijzen zijn bekend.
                      </div>
                    ) : (
                      <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 px-2.5 py-2 text-xs text-slate-200">
                        <div className="font-semibold">Goedkoopst mogelijke route</div>
                        <div className="mt-1 font-semibold text-amber-300">
                          Functie Niet Beschikbaar
                        </div>
                        {siteFeatures?.cheapest_route?.reason?.trim() && (
                          <div className="mt-1 text-slate-300">
                            {siteFeatures.cheapest_route.reason}
                          </div>
                        )}
                      </div>
                    )}
                    {quietestRouteIndex >= 0 && (
                      <button
                        onClick={() => handleSelectRoute(quietestRouteIndex)}
                        className="rounded-lg bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25"
                      >
                        Kies rustigste route
                      </button>
                    )}
                    {routeOptions.map((plan, i) => (
                      <button
                        key={i}
                        onClick={() => handleSelectRoute(i)}
                        className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-all ${selectedRouteIndex === i ? "bg-blue-600 text-white shadow-lg shadow-blue-600/30" : "text-slate-300 hover:bg-white/10 hover:text-white"}`}
                      >
                        {plan.routeLabel ?? `Route ${i + 1}`} ·{" "}
                        {plan.route.totalDistanceKm.toLocaleString("nl-NL", {
                          maximumFractionDigits: 1,
                        })}{" "}
                        km · {plan.stops.length} stop{plan.stops.length === 1 ? "" : "s"} ·{" "}
                        {(() => {
                          const totalMin = Math.round(routeTotalMinutes(plan, i));
                          const hours = Math.floor(totalMin / 60);
                          const minutes = totalMin % 60;
                          return hours > 0
                            ? `${hours} uur ${minutes} min totaal`
                            : `${minutes} min totaal`;
                        })()}
                        {i === fastestRouteIndex && (
                          <span className="ml-1 rounded bg-emerald-500/20 px-1 text-emerald-300">
                            Snelst
                          </span>
                        )}
                        {i === fewestStopsIndex && (
                          <span className="ml-1 rounded bg-blue-500/20 px-1 text-blue-300">
                            Minste stops
                          </span>
                        )}
                        {cheapestRouteFeatureEnabled && i === cheapestRouteIndex && (
                          <span className="ml-1 rounded bg-amber-500/20 px-1 text-amber-300">
                            Goedkoopst ·{" "}
                            {routeCosts[i] === 0
                              ? "GRATIS"
                              : routeCosts[i] == null
                                ? "Kosten onbekend"
                                : formatMoney(routeCosts[i]!)}
                          </span>
                        )}
                        {i === quietestRouteIndex && routeCrowdLevels[i] !== null && (
                          <span className="ml-1 rounded bg-emerald-500/20 px-1 text-emerald-300">
                            Rustigst · {Math.round(routeCrowdLevels[i]!)}% drukte
                          </span>
                        )}
                        {routeCrowdLevels[i] !== null && i !== quietestRouteIndex && (
                          <span className="ml-1 text-slate-400">
                            ± {Math.round(routeCrowdLevels[i]!)}% drukte
                          </span>
                        )}
                        {cheapestRouteFeatureEnabled &&
                          routeCosts[i] !== null &&
                          i !== cheapestRouteIndex && (
                            <span className="ml-1 text-slate-400">
                              ± {routeCosts[i] === 0 ? "GRATIS" : formatMoney(routeCosts[i]!)}
                            </span>
                          )}
                        {(plan.route.trafficDelayMin ?? 0) > 0 && (
                          <span
                            className={
                              plan.route.trafficDelayMin! >= 20 ? "text-red-400" : "text-amber-400"
                            }
                          >
                            {" "}
                            · +{plan.route.trafficDelayMin} min file
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}

                {route && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="dark bg-background/90 text-foreground border-border"
                    onClick={() => setShowAllChargers((v) => !v)}
                  >
                    {showAllChargers ? "Alleen laders van mijn route" : "Alles tonen"}
                  </Button>
                )}
                {route && currentUser && (
                  <Button
                    size="sm"
                    onClick={() => setSaveOpen(true)}
                    className="bg-red-600 hover:bg-red-700"
                  >
                    <Bookmark className="w-4 h-4 mr-1" />
                    Opslaan
                  </Button>
                )}
              </div>
            )}
          </>
        )}
        {error && (
          <div className="absolute top-4 left-1/2 -translate-x-1/2 z-[1000] bg-red-500/90 backdrop-blur-sm text-white text-sm font-medium px-4 py-2 rounded-lg shadow-lg max-w-md text-center">
            {error}
          </div>
        )}
        {isCalculating && (
          <div className="absolute inset-0 z-[1200] flex items-center justify-center bg-slate-950/60 backdrop-blur-sm pointer-events-auto">
            <div className="bg-slate-900/95 border border-blue-500/40 rounded-2xl p-6 shadow-2xl flex flex-col items-center gap-4 max-w-sm w-[90%] text-center animate-in fade-in zoom-in-95 duration-200">
              <div className="relative flex items-center justify-center">
                <Loader2 className="w-14 h-14 text-blue-500 animate-spin" />
              </div>
              <div>
                <div className="text-base font-bold text-white">Route & laadstops berekenen…</div>
                <div className="text-xs text-slate-400 mt-1">
                  Energieverbruik, weersomstandigheden en laadtijden worden geoptimaliseerd
                </div>
              </div>
              <div className="w-full bg-slate-800 rounded-full h-2 overflow-hidden mt-1">
                <div
                  className="bg-blue-500 h-full rounded-full transition-all duration-300"
                  style={{ width: `${calculationProgress}%` }}
                />
              </div>
              <div className="text-xs font-mono text-blue-400 font-semibold">
                {calculationProgress}%
              </div>
            </div>
          </div>
        )}

        {siteFeatures?.discover?.enabled === false ? (
          <div className="mx-3 rounded-lg border border-amber-500/30 bg-slate-900 p-3 text-xs">
            <b>Ontdek</b>
            <div className="mt-1 font-semibold text-amber-300">Functie Niet Beschikbaar</div>
            {siteFeatures.discover.reason?.trim() && (
              <p className="mt-1 text-slate-300">{siteFeatures.discover.reason}</p>
            )}
          </div>
        ) : (
          <SuperchargerLab
            open={superchargerLabOpen}
            onOpenChange={setSuperchargerLabOpen}
            chargers={superchargers}
          />
        )}

        {siteFeatures?.map?.enabled === false ? (
          <div className="flex min-h-[50vh] flex-1 items-center justify-center bg-slate-950 p-8 text-center">
            <div className="max-w-md rounded-xl border border-amber-500/30 bg-slate-900 p-6">
              <h2 className="font-semibold text-white">Superchargerkaart</h2>
              <p className="mt-2 font-semibold text-amber-300">Functie Niet Beschikbaar</p>
              {siteFeatures.map.reason?.trim() && (
                <p className="mt-2 text-sm text-slate-300">{siteFeatures.map.reason}</p>
              )}
            </div>
          </div>
        ) : (
          <EvMap
            startCoord={startCoord}
            destCoord={destCoord}
            superchargers={mapChargers}
            chargingStops={chargingStops}
            departure={departureDate}
            modelName={selectedModel}
            packKWh={packKWh}
            carMaxKwOverride={carMaxKwOverride}
            route={route}
            routeVariants={Object.fromEntries(
              routeOptions.map((plan, i) => [String(i), plan.route]),
            )}
            selectedRouteType={String(selectedRouteIndex)}
            focusCoord={focusCoord}

            currentPosition={currentPosition}
            isNavigating={isNavigating}
            heading={currentHeading}
            headingUp={headingUp}
            waypoints={waypoints}
            routeChargersOnly={!!route && !showAllChargers}
            favoriteChargerIds={favoriteChargerIds}
            mapType={mapType}
            mapZoom={mapZoom}
            markerSize={mapMarkerSize}
            statusColors={statusColors}
            winterSportsMode={winterSportsMode}
            holidayPeriodMode={holidayPeriodMode}
          />
        )}

        {route && !isNavigating && (
          <div className="absolute bottom-5 right-4 z-[1200] pointer-events-auto">
            <Button
              onClick={handleStartNavigation}
              className="h-14 rounded-2xl bg-blue-600 hover:bg-blue-500 px-6 text-base font-bold shadow-2xl shadow-blue-950/60 ring-1 ring-white/20"
            >
              <NavigationIcon className="mr-2 h-5 w-5" /> Start navigatie
            </Button>
          </div>
        )}

        {isNavigating && (
          <NavigationPanel
            steps={routeSteps}
            currentStepIndex={navInfo?.currentStepIdx ?? 0}
            distanceToNextManeuver={navInfo?.distanceToNextManeuver ?? null}
            nextChargingStop={navInfo?.nextCharging ?? null}
            destination={navInfo?.destination ?? null}
            destinationName={destinationName}
            rangeWarning={navInfo?.rangeWarning ?? null}
            currentBattery={liveBattery}
            currentConsumptionKWh100={navConsumptionKWh100 ?? effectiveKWh100}
            onConsumptionSubmit={(value) => {
              setNavConsumptionKWh100(value);
              toast.success(
                `Verbruik bijgewerkt naar ${value.toFixed(1).replace(".", ",")} kWh/100 km. Aankomstpercentage wordt aangepast.`,
              );
            }}
            estimatedBattery={estimatedBattery}
            onBatteryChange={setLiveBattery}
            onStop={handleStopNavigation}
            headingUp={headingUp}
            onToggleHeadingUp={() => setHeadingUp((v) => !v)}
            routeChangedStops={routeChangedStops}
            currentSpeedKmh={currentSpeedKmh}
            totalDistanceKm={route?.totalDistanceKm ?? 0}
            hasGps={!!currentPosition}
            gpsError={gpsError}
            trafficNotice={trafficNotice}
            trafficDelayMin={route?.trafficDelayMin ?? 0}
            trafficIncidents={trafficIncidents}
          />
        )}
        {isNavigating && activeChargingStop && (
          <ChargingScreen
            stop={activeChargingStop}
            modelName={selectedModel}
            batteryCapacityKWhOverride={batteryCapacityOverride}
            carMaxKwOverride={carMaxKwOverride}
            currentBattery={Math.round(estimatedBattery ?? liveBattery)}
            onDone={(finalPct) => {
              setLiveBattery(finalPct);
              setActiveChargingStop(null);
            }}
            onSkip={() => setActiveChargingStop(null)}
          />
        )}
      </div>
      {siteFeatures?.charger_compare?.enabled === false ? null : (
        <ChargerCompareDialog
          open={compareOpen}
          onOpenChange={setCompareOpen}
          chargers={superchargers}
          departure={departureDate}
        />
      )}
      <Dialog open={countryPricesOpen} onOpenChange={setCountryPricesOpen}>
        <DialogContent className="max-h-[80vh] overflow-y-auto bg-slate-900 border-slate-700 text-white">
          <DialogHeader>
            <DialogTitle>Laadprijzen per land vergelijken</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-slate-400">
            Gemiddelde geschatte prijs per kWh-equivalent voor laden van 10% naar 80% met{" "}
            {selectedModel}. Zowel kWh-tarieven als tarieven per minuut worden omgerekend met de
            laadcurve en vermogenslimieten. Tijdstarieven worden beoordeeld op het geplande
            vertrekmoment.
          </p>
          {countryPriceStats.length === 0 ? (
            <p className="text-sm text-slate-400">
              Er zijn nog niet genoeg bekende tarieven om landen te vergelijken.
            </p>
          ) : (
            <div className="space-y-2">
              {countryPriceStats.map((item) => (
                <div
                  key={item.country + item.currency}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2"
                >
                  <div>
                    <div className="text-sm font-medium">{item.country}</div>
                    <div className="text-[10px] text-slate-400">
                      {item.count} Superchargers met bekend tarief
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-semibold tabular-nums">
                      {formatMoney(item.average, item.currency)}/kWh
                    </div>
                    <div className="text-[10px] text-slate-500">gemiddelde</div>
                  </div>
                </div>
              ))}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setCountryPricesOpen(false)}>
              Sluiten
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent className="bg-slate-900 border-slate-700 text-white">
          <DialogHeader>
            <DialogTitle>Route opslaan</DialogTitle>
          </DialogHeader>
          <div>
            <Label>Naam</Label>
            <Input
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              className="bg-slate-800 border-slate-700"
              placeholder="Bijv. Amsterdam → Berlijn"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveOpen(false)}>
              Annuleren
            </Button>
            <Button
              className="bg-red-600 hover:bg-red-700"
              onClick={async () => {
                if (!currentUser || !startCoord || !destCoord || !route) return;
                const row = {
                  id: crypto.randomUUID(),
                  name: saveName || "Naamloze route",
                  start_address: prefill?.start ?? null,
                  start_lat: startCoord.lat,
                  start_lng: startCoord.lng,
                  end_address: prefill?.dest ?? null,
                  end_lat: destCoord.lat,
                  end_lng: destCoord.lng,
                  model_name: selectedModel,
                  battery_percent: Math.max(0, Math.min(100, Math.round(batteryPercent))),
                  trailer_mode: trailerEnabled,
                  trailer_reduction: trailerReductionPercent,
                  weather_mode: weatherMode,
                  time_mode: timeMode,
                  route_type: `route-${selectedRouteIndex + 1}`,
                  charger_ids: chargingStops
                    .map((s) => s.charger.id)
                    .filter((x): x is string => !!x),
                  payload: JSON.parse(
                    JSON.stringify({
                      plan: {
                        route,
                        steps: routeSteps,
                        stops: chargingStops,
                        arrivalPercent: arrivalPercent ?? 0,
                      },
                      waypoints,
                      startLabel: prefill?.start ?? null,
                      destLabel: prefill?.dest ?? null,
                      settings: {
                        targetArrivalPercent,
                        chargeTargetPercent,
                        chargerArrivalTarget,
                        modelYear,
                        departureDate: departureDate.toISOString(),
                        packKWh,
                      },
                    }),
                  ),
                  total_distance_km: route.totalDistanceKm,
                  total_time_min: Math.round(route.totalTimeMin),
                };
                // Altijd eerst lokaal bewaren; cloud is een extra kopie.
                cacheSavedRouteRow({
                  ...row,
                  start_address: null,
                  end_address: null,
                  created_at: new Date().toISOString(),
                });
                saveLocalRoute({
                  id: row.id,
                  name: row.name,
                  createdAt: new Date().toISOString(),
                  startAddress: prefill?.start ?? null,
                  endAddress: prefill?.dest ?? null,
                  modelName: selectedModel,
                  totalDistanceKm: route.totalDistanceKm,
                  totalTimeMin: Math.round(route.totalTimeMin),
                  payload: row.payload as Record<string, unknown>,
                });
                let cloudOk = false;
                try {
                  await saveMyRoute({ data: row });
                  cloudOk = true;
                } catch {
                  cloudOk = false;
                }
                toast.success(
                  cloudOk
                    ? "Route opgeslagen in Cloudflare D1"
                    : "Route lokaal opgeslagen (Cloudflare D1 niet bereikbaar)",
                );
                setSaveOpen(false);
                setSaveName("");
              }}
            >
              Opslaan
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!riskCharger}
        onOpenChange={(o) => {
          if (!o) setRiskCharger(null);
        }}
      >
        <DialogContent className="max-w-md overflow-hidden rounded-2xl border border-amber-400/25 bg-slate-950 p-0 text-white shadow-2xl">
          <div className="relative h-36 overflow-hidden bg-gradient-to-br from-amber-950 via-slate-900 to-black">
            {riskCharger?.photos?.[0] ? (
              <img
                src={riskCharger.photos[0]}
                alt=""
                className="h-full w-full object-cover opacity-65"
              />
            ) : (
              <div className="flex h-full items-center justify-center">
                <AlertTriangle className="size-12 text-amber-400/80" />
              </div>
            )}
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950 to-transparent p-4 pt-8">
              <div className="text-xs font-semibold uppercase tracking-wider text-amber-300">
                Controleer voor vertrek
              </div>
              <div className="text-lg font-bold">{riskCharger?.name}</div>
            </div>
          </div>
          <div className="space-y-3 p-4">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <AlertTriangle className="size-5 text-amber-400" />
                Wilt u het risico aangaan om hier op te laden?
              </DialogTitle>
            </DialogHeader>
            <p className="text-sm leading-relaxed text-slate-300">
              De status van deze Supercharger is Onbekend. Het is niet bevestigd of je hier kunt
              laden. Kies je Ja, dan blijft deze locatie als laadstop in je route. Kies je Nee, dan
              zoeken we een andere Supercharger en berekenen we de route opnieuw.
            </p>
            <DialogFooter className="flex-col gap-2 sm:flex-col">
              <Button
                className="w-full bg-amber-600 hover:bg-amber-700"
                onClick={() => {
                  const key = riskCharger?.id ?? riskCharger?.name;
                  if (key)
                    setAcceptedUnknownIds((prev) => (prev.includes(key) ? prev : [...prev, key]));
                  const [next, ...remaining] = riskChargerQueue;
                  setRiskChargerQueue(remaining);
                  setRiskCharger(next ?? null);
                }}
              >
                Ja, daar opladen
              </Button>
              <Button
                variant="outline"
                className="w-full border-slate-700"
                onClick={() => {
                  const key = riskCharger?.id ?? riskCharger?.name;
                  setRiskCharger(null);
                  setRiskChargerQueue([]);
                  if (key) {
                    strictUnknownExclusionRef.current = true;
                    recalcAfterExcludeRef.current = true;
                    setExcludedChargerIds((prev) => (prev.includes(key) ? prev : [...prev, key]));
                  }
                }}
              >
                Nee, zoek een andere lader
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
      <ReportChargerDialog target={reportTarget} onClose={() => setReportTarget(null)} />
      <OwnerPanel
        ownerId={ownerPanelId}
        chargers={superchargers}
        onClose={() => setOwnerPanelId(null)}
        onSelectCharger={(charger: Supercharger) => {
          setFocusCoord({ lat: charger.lat, lng: charger.lng });
          setOwnerPanelId(null);
        }}
      />
      <SplashScreen show={isLoadingChargers} />
    </div>
  );
}
