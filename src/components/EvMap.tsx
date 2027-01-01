import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster";
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import {
  Supercharger,
  ChargingStop,
  RouteResult,
  ChargerStatus,
  constructionStepLabels,
  ConstructionStep,
  ChargerConfig,
  ParkingFeeBlock,
} from "@/lib/tesla-types";
import {
  describeChargerStatus,
  formatChargerConfig,
  formatOpeningHoursSummary,
  getChargerConfigs,
  getChargerStatus,
  isVisibleOnMap,
  getTotalStallsFromConfigs,
  getOpenStalls,
  formatStallAvailability,
  isChargerUsable,
  normalizeChargerConfigs,
  normalizeOpeningHours,
  openingDayKeys,
  openingDayLabels,
  parseMaxSpeed,
  shouldHideSpeed,
  distanceToRoute,
} from "@/lib/tesla-utils";
import {
  createRegionalTrafficForecast,
  getTrafficForecastAt,
  isSnowRegion,
} from "@/lib/traffic-forecast";
import { estimateChargingCost, getCurrentKwhPrice } from "@/lib/charging-cost";
import { useCurrencyContext } from "@/lib/system-currency";

// Exchange rates are reference rates, cached in memory for 24 hours.
const eurRateCache = new Map<string, { rate: number; date: string; expiresAt: number }>();
async function getCurrencyToEurRate(currency: string): Promise<{ rate: number; date: string }> {
  const code = currency.trim().toUpperCase();
  if (code === "EUR") return { rate: 1, date: "" };
  const cached = eurRateCache.get(code);
  if (cached && cached.expiresAt > Date.now()) return cached;
  const response = await fetch(
    `https://api.frankfurter.dev/v2/rate/${encodeURIComponent(code.toLowerCase())}/eur`,
  );
  if (!response.ok) throw new Error(`Wisselkoers voor ${code} niet beschikbaar`);
  const data = (await response.json()) as { rate?: number; date?: string };
  if (typeof data.rate !== "number" || !Number.isFinite(data.rate) || data.rate <= 0)
    throw new Error("Ongeldige wisselkoers ontvangen");
  const result = {
    rate: data.rate,
    date: data.date ?? "",
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
  };
  eurRateCache.set(code, result);
  return result;
}

interface EvMapProps {
  startCoord: { lat: number; lng: number } | null;
  destCoord: { lat: number; lng: number } | null;
  superchargers: Supercharger[];
  chargingStops: ChargingStop[];
  departure?: Date;
  modelName?: string;
  packKWh?: number;
  carMaxKwOverride?: number;
  route: RouteResult | null;
  routeVariants?: Partial<Record<string, RouteResult>>;
  selectedRouteType?: string;
  currentPosition?: { lat: number; lng: number } | null;
  isNavigating?: boolean;
  /** Heading in degrees clockwise from north; map rotates so this faces up when headingUp. */
  heading?: number | null;
  headingUp?: boolean;
  /** Toon ook niet-gepubliceerde (concept) laders. Standaard verborgen. */
  showDrafts?: boolean;
  /** Zoom naar deze locatie zodra hij verandert. */
  focusCoord?: { lat: number; lng: number } | null;
  waypoints?: {
    lat: number;
    lng: number;
    label: string;
    corridor: boolean;
    charge: boolean;
    chargeTo: number;
  }[];
  /** Route-only mode: show route chargers individually, without marker clusters. */
  routeChargersOnly?: boolean;
  favoriteChargerIds?: string[];
  winterSportsMode?: boolean;
  holidayPeriodMode?: boolean;
  mapType?: "road" | "satellite";
  mapZoom?: number;
  statusColors?: Record<string, string>;
  markerSize?: number;
}

const startIcon = L.divIcon({
  className: "custom-marker",
  html: `<div style="width:28px;height:28px;border-radius:50%;background:#3b82f6;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.3);display:flex;align-items:center;justify-content:center;color:#fff;font-size:14px;font-weight:700;">A</div>`,
  iconSize: [28, 28],
  iconAnchor: [14, 14],
});

const destIcon = L.divIcon({
  className: "custom-marker",
  html: `<div style="width:28px;height:28px;border-radius:50%;background:#ef4444;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.3);display:flex;align-items:center;justify-content:center;color:#fff;font-size:14px;font-weight:700;">B</div>`,
  iconSize: [28, 28],
  iconAnchor: [14, 14],
});

const waypointIcon = L.divIcon({
  className: "custom-marker",
  html: `<div style="width:28px;height:28px;border-radius:50%;background:#16a34a;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.3);display:flex;align-items:center;justify-content:center;color:#fff;font-size:14px;font-weight:800;">T</div>`,
  iconSize: [28, 28],
  iconAnchor: [14, 14],
});

function estimateFreeStalls(
  charger: Supercharger,
  at: Date,
  network: Supercharger[],
  holidayMode: boolean,
  winterMode: boolean,
) {
  const status = charger.status ?? "operational";
  if (!["operational", "expanding", "works"].includes(status)) return null;
  const total = getTotalStallsFromConfigs(charger.chargerConfigs) ?? charger.totalStalls ?? 0;
  if (!Number.isFinite(total) || total <= 0) return null;

  // De capaciteit op het verwachte aankomstmoment sluit uit:
  // laadgroepen die dicht zijn, actieve storingen en laadplekken die door
  // werkzaamheden buiten gebruik zijn.
  const capacity = getOpenStalls(charger, at);
  if (capacity <= 0) return null;

  // Handmatig door de beheerder ingestelde profielen zijn leidend.
  // Automatische profielen worden per locatie opnieuw opgebouwd op basis van
  // type locatie, capaciteit, nabije Superchargers en lokale netwerkdrukte.
  const adminForecast =
    charger.trafficForecast?.source === "admin" ? charger.trafficForecast : null;
  // createEmptyTrafficForecast() is only a neutral 25% placeholder. It is not
  // an intentionally configured per-location profile and must never suppress
  // the regional estimate (otherwise many stations inherit the same occupancy).
  const adminLevels = [
    ...(adminForecast?.weekdaySlots ?? []),
    ...(adminForecast?.weekendSlots ?? []),
    ...(adminForecast?.holidaySlots ?? []),
    ...(adminForecast?.slots ?? []),
  ].map((slot) => Number(slot.level));
  const hasCustomAdminForecast =
    !!adminForecast &&
    (adminLevels.some((level) => Number.isFinite(level) && level !== 25) ||
      !!adminForecast.note?.trim() ||
      (adminForecast.holidayPeriods?.length ?? 0) > 0);
  const forecastProfile = hasCustomAdminForecast
    ? adminForecast!
    : createRegionalTrafficForecast(charger, network);
  const forecast = getTrafficForecastAt(
    forecastProfile,
    at,
    charger.province ?? undefined,
    holidayMode || !!charger.holidayPeriodMode,
    (winterMode || !!charger.winterSportsMode) && isSnowRegion(charger),
  );
  if (!forecast) return null;

  // Naar beneden afronden voorkomt dat een gedeeltelijke laadplek als vrij
  // wordt getoond. De uitkomst blijft altijd binnen de werkelijk bruikbare capaciteit.
  const count = Math.max(0, Math.min(capacity, Math.floor(capacity * (1 - forecast.level / 100))));
  return {
    count,
    total: capacity,
    occupancy: forecast.level,
    confidence: forecast.confidence,
    source: forecast.source,
    holiday: forecast.holiday,
  };
}

function chargerIcon(
  charger: Supercharger,
  status: ChargerStatus,
  isFavorite = false,
  routeUsed = false,
  statusColorOverride?: string,
  markerSize = 30,
) {
  // Na 14 dagen blijft een permanent gesloten locatie als klein zwart kruis zichtbaar.
  const permanentClosedAt = charger.permanentlyClosedAt
    ? new Date(charger.permanentlyClosedAt).getTime()
    : NaN;
  // Zonder geregistreerde sluitingsdatum behandelen we de locatie als langer
  // dan 14 dagen gesloten: toon direct het kleine zwarte X-icoon.
  const isOldPermanentClosure =
    charger.status === "permanent_closed" &&
    (!Number.isFinite(permanentClosedAt) ||
      Date.now() - permanentClosedAt > 14 * 24 * 60 * 60 * 1000);
  if (isOldPermanentClosure) {
    return L.divIcon({
      className: "custom-marker tn-old-permanent-closure",
      html: '<div title="Permanent gesloten" style="width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#111827;border:2px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,.65);color:#fff;font:900 20px/18px Arial,sans-serif;">×</div>',
      iconSize: [22, 22],
      iconAnchor: [11, 11],
    });
  }
  // Kleurlogica ongewijzigd: groen = open, rood = gesloten (openingstijden/sluiting), grijs = niet beschikbaar.
  let color = "#22c55e"; // groen = open/beschikbaar
  if (status === "Niet beschikbaar" || status === "Langdurig gesloten")
    color = "#94a3b8"; // grijs
  else if (status === "In aanbouw")
    color = "#f59e0b"; // oranje voor in aanbouw
  else if (status === "Werkzaamheden" || status === "Druk")
    color = "#f59e0b"; // oranje
  else if (status === "Onbekend") color = "#64748b";
  else if (status === "Vergunning aangevraagd") color = "#a855f7";
  else if (status === "Wordt uitgebreid") color = "#22c55e";
  else if (status === "Permanent gesloten") color = "#0f172a";
  else if (status === "Tijdelijk gesloten") color = "#cbd5e1";
  else if (status !== "Beschikbaar" && status !== "In bedrijf") color = "#ef4444"; // rood: gesloten varianten
  if (statusColorOverride) color = statusColorOverride;
  if (routeUsed) color = "#7dd3fc"; // lichtblauw = geselecteerde laadstop

  const isConstruction = status === "In aanbouw";
  const isPermit = status === "Vergunning aangevraagd";
  const hasOpenWorks = charger.status === "works" || charger.status === "expanding";
  const hasClosedWorks = charger.status === "works_closed";
  const isClosedStatus =
    hasClosedWorks ||
    [
      "Niet beschikbaar",
      "Gesloten",
      "Dicht door werkzaamheden",
      "Tijdelijk gesloten",
      "Langdurig gesloten",
      "Permanent gesloten",
    ].includes(status);
  const isLowSpeed = !!charger.lowSpeed;

  // Geen live bezettingsaantallen op kaartmarkers tonen.

  const ringStyle = isConstruction
    ? "border:2px dashed #fff;outline:2px dashed rgba(245,158,11,0.9);outline-offset:2px;"
    : "border:2px solid #fff;";

  const wrenchGlyph = isConstruction
    ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);" xmlns="http://www.w3.org/2000/svg"><path d="M21.71 5.29a1 1 0 0 0-1.41 0l-2.13 2.12-1.58-1.58 2.12-2.13a1 1 0 0 0 0-1.41 5.5 5.5 0 0 0-7.44 7.44l-8.1 8.1a2.12 2.12 0 1 0 3 3l8.1-8.1a5.5 5.5 0 0 0 7.44-7.44z" fill="#fff"/></svg>`
    : isPermit
      ? `<svg width="12" height="13" viewBox="0 0 24 24" fill="none" style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);" xmlns="http://www.w3.org/2000/svg"><path d="M6 2h9l5 5v15H6z" fill="#fff"/><path d="M15 2v5h5" fill="#e9d5ff"/><path d="M9 12h8M9 15h8M9 18h5" stroke="#a855f7" stroke-width="1.6"/></svg>`
      : "";

  const size = Math.max(20, Math.min(48, markerSize));
  // Het kaarticoon toont uitsluitend het aantal bruikbare laadplekken, niet de voorspelde vrije plekken.
  const totalStalls = getTotalStallsFromConfigs(charger.chargerConfigs) ?? charger.totalStalls ?? 0;
  const usableStalls = getOpenStalls(charger);
  const markerAvailability = usableStalls > 0 ? String(usableStalls) : "";
  const centerGlyph =
    status === "Onbekend"
      ? '<span style="font-size:19px;font-weight:900;line-height:1;color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.6);">?</span>'
      : isClosedStatus
        ? '<span style="font-size:17px;font-weight:900;line-height:1;color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.5);">×</span>'
        : wrenchGlyph || (totalStalls > 0 ? markerAvailability : "");
  const badges: string[] = [];
  if (hasOpenWorks) {
    badges.push(
      `<div style="position:absolute;top:-3px;left:-3px;width:14px;height:14px;border-radius:50%;background:#f59e0b;border:1.5px solid #fff;display:flex;align-items:center;justify-content:center;color:#fff;font-size:9px;font-weight:800;line-height:1;">&#10003;</div>`,
    );
  }
  if (hasClosedWorks) {
    badges.push(
      `<div style="position:absolute;top:-3px;left:-3px;width:13px;height:13px;border-radius:50%;background:#dc2626;border:1.5px solid #fff;display:flex;align-items:center;justify-content:center;color:#fff;font-size:9px;font-weight:800;line-height:1;">&times;</div>`,
    );
  }
  if (charger.winterSportsMode && isSnowRegion(charger)) {
    badges.push(
      `<div title="Wintersportgebied" style="position:absolute;top:-5px;left:-5px;width:15px;height:15px;border-radius:50%;background:#e0f2fe;border:1.5px solid #fff;display:flex;align-items:center;justify-content:center;color:#0369a1;font-size:10px;line-height:1;">❄</div>`,
    );
  }
  const markerOperator = charger.construction?.ownerIsOperator
    ? charger.ownerName || charger.construction?.operatorName || "Tesla"
    : charger.construction?.operatorName?.trim() || "Tesla";
  if (markerOperator.trim().toLocaleLowerCase("nl-NL") !== "tesla") {
    badges.push(`<div title="Andere exploitant dan Tesla" style="position:absolute;top:-6px;right:-6px;width:17px;height:17px;border-radius:50%;background:#fff;border:1.5px solid #dc2626;box-shadow:0 1px 4px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;overflow:hidden;">
      <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5.2C7.2 3.8 16.8 3.8 21 5.2L19.2 8H14v12h-4V8H4.8L3 5.2Z" fill="#111827"/><path d="M3 21 21 3" stroke="#dc2626" stroke-width="3.2" stroke-linecap="round"/></svg>
    </div>`);
  }
  if (
    charger.plannedUpgrade &&
    (charger.plannedUpgrade.fromConfigs?.length || charger.plannedUpgrade.toConfigs?.length)
  ) {
    badges.push(
      `<div title="Geplande upgrade" style="position:absolute;bottom:-4px;right:-4px;width:15px;height:15px;border-radius:50%;background:#2563eb;border:1.5px solid #fff;display:flex;align-items:center;justify-content:center;color:#fff;font-size:13px;font-weight:900;line-height:1;">+</div>`,
    );
  }
  if (isLowSpeed) {
    badges.push(
      `<div style="position:absolute;bottom:-3px;left:-3px;width:13px;height:13px;border-radius:50%;background:#0f172a;border:1.5px solid #fff;display:flex;align-items:center;justify-content:center;color:#fbbf24;font-size:9px;line-height:1;">&#9660;</div>`,
    );
  }

  return L.divIcon({
    className: "custom-marker",
    html: `<div style="position:relative;width:${size}px;height:${size}px;">
      <div style="width:${size}px;height:${size}px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${color};${ringStyle}${isFavorite ? "outline:3px solid #fbbf24;outline-offset:3px;" : ""}box-shadow:0 3px 8px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;">
        <div style="transform:rotate(45deg);color:#fff;font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;position:relative;">${centerGlyph}</div>
      </div>
      ${badges.join("")}
    </div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size],
    popupAnchor: [0, -size],
  });
}

function currentPositionIcon(heading?: number | null) {
  const rotation = typeof heading === "number" && Number.isFinite(heading) ? heading : 0;
  const html =
    '<div style="position:relative;width:42px;height:42px;display:flex;align-items:center;justify-content:center;filter:drop-shadow(0 2px 8px rgba(0,0,0,.55))"><div style="position:absolute;inset:2px;border-radius:50%;background:rgba(34,153,255,.20);border:1px solid rgba(255,255,255,.38);animation:gps-ring 2s ease-out infinite"></div><div style="position:relative;width:30px;height:30px;border-radius:50%;background:linear-gradient(145deg,#62c7ff,#0878ed);border:3px solid #fff;box-shadow:0 0 0 2px #0878ed,0 0 18px rgba(0,132,255,.85);display:flex;align-items:center;justify-content:center"><div style="width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;border-bottom:13px solid #fff;transform:translateY(-2px) rotate(' +
    rotation +
    'deg);transform-origin:50% 60%"></div></div></div><style>@keyframes gps-ring{0%{transform:scale(.75);opacity:.85}100%{transform:scale(1.45);opacity:0}}</style>';
  return L.divIcon({
    className: "tesla-gps-marker",
    html,
    iconSize: [42, 42],
    iconAnchor: [21, 21],
  });
}

function installMapBaseTiles(
  map: L.Map,
  mapType: "road" | "satellite",
  baseRef: { current: L.TileLayer | null },
  labelRef: { current: L.TileLayer | null },
) {
  const installRoadTiles = (useCartoFallback = false) => {
    const layer = useCartoFallback
      ? L.tileLayer("https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png", {
          attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
          maxZoom: 19,
        })
      : L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
          attribution: "&copy; OpenStreetMap contributors",
          maxZoom: 19,
        });
    if (!useCartoFallback) {
      let tileErrors = 0;
      layer.on("tileerror", () => {
        tileErrors += 1;
        if (tileErrors < 3 || baseRef.current !== layer) return;
        console.warn(
          "[TeslaNavigation] OpenStreetMap-tegels laden niet; schakel over op de gratis CARTO-kaart.",
        );
        map.removeLayer(layer);
        const fallback = installRoadTiles(true);
        baseRef.current = fallback;
      });
    }
    return layer.addTo(map);
  };

  if (mapType === "satellite") {
    const satellite = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      { attribution: "Tiles &copy; Esri, Maxar, Earthstar Geographics", maxZoom: 18 },
    );
    let tileErrors = 0;
    satellite.on("tileerror", () => {
      tileErrors += 1;
      if (tileErrors < 3 || baseRef.current !== satellite) return;
      console.warn(
        "[TeslaNavigation] Satelliettegels laden niet; schakel over op de gratis wegenkaart.",
      );
      map.removeLayer(satellite);
      if (labelRef.current) map.removeLayer(labelRef.current);
      labelRef.current = null;
      baseRef.current = installRoadTiles();
    });
    baseRef.current = satellite.addTo(map);
    labelRef.current = L.tileLayer(
      "https://services.arcgisonline.com/arcgis/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
      { attribution: "&copy; Esri Boundaries", maxZoom: 18, pane: "overlayPane", opacity: 0.9 },
    ).addTo(map);
  } else {
    baseRef.current = installRoadTiles();
    labelRef.current = null;
  }
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"]/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] || char,
  );
}

function groupChargerConfigs(configs: ChargerConfig[]): string[] {
  const grouped = new Map<string, number>();
  configs.forEach((config) => {
    const key = `${config.version}|${config.speedKw}`;
    grouped.set(key, (grouped.get(key) || 0) + config.count);
  });
  return Array.from(grouped.entries()).map(([key, count]) => {
    const [version, speedKw] = key.split("|");
    return `${count}x ${version} ${speedKw} kW`;
  });
}

export default function EvMap({
  startCoord,
  destCoord,
  superchargers,
  chargingStops = [],
  departure,
  modelName = "Model 3 Long Range AWD",
  packKWh,
  carMaxKwOverride,
  route,
  routeVariants,
  selectedRouteType,
  currentPosition,
  isNavigating,
  heading,
  headingUp,
  showDrafts = false,
  focusCoord,
  waypoints = [],
  routeChargersOnly = false,
  favoriteChargerIds = [],
  winterSportsMode = false,
  holidayPeriodMode = false,
  mapType = "satellite",
  mapZoom = 7,
  statusColors = {},
  markerSize = 30,
}: EvMapProps) {
  const { currency: displayCurrency, convert: convertSystemCurrency } = useCurrencyContext();
  // Toon de oorspronkelijke landvaluta en daarna de ingestelde websitevaluta.
  const formatLocalAndDisplayCurrency = (
    amount: number,
    sourceCurrency?: string | null,
    digits = 2,
  ) => {
    const source = (sourceCurrency || "EUR").trim().toUpperCase();
    const formatIn = (value: number, code: string) => {
      try {
        return (
          new Intl.NumberFormat("nl-NL", {
            minimumFractionDigits: digits,
            maximumFractionDigits: digits,
          }).format(value) +
          " " +
          code
        );
      } catch {
        return value.toFixed(digits) + " " + code;
      }
    };
    const original = formatIn(amount, source);
    if (source === displayCurrency) return original;
    const convertedAmount = convertSystemCurrency(amount, source);
    return convertedAmount === null
      ? original + " → Informatie is niet beschikbaar in " + displayCurrency
      : original + " → " + formatIn(convertedAmount, displayCurrency);
  };
  const mapRef = useRef<L.Map | null>(null);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const baseTileRef = useRef<L.TileLayer | null>(null);
  const labelTileRef = useRef<L.TileLayer | null>(null);
  const markersRef = useRef<L.LayerGroup>(L.layerGroup());
  const clusterRef = useRef<L.MarkerClusterGroup | null>(null);
  const physicalGroupLayerRef = useRef<L.LayerGroup>(L.layerGroup());
  const permanentClosureLayerRef = useRef<L.LayerGroup>(L.layerGroup());
  const routeRef = useRef<L.LayerGroup | null>(null);
  const routeVariantsRef = useRef<L.LayerGroup>(L.layerGroup());
  const trafficLayerRef = useRef<L.LayerGroup>(L.layerGroup());
  const currentMarkerRef = useRef<L.Marker | null>(null);
  const followPausedUntilRef = useRef(0);
  const lastAutoPanRef = useRef(0);
  const [statusTick, setStatusTick] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [mapSearchOpen, setMapSearchOpen] = useState(false);
  const [mapSearchQuery, setMapSearchQuery] = useState("");
  const [mapSearchResults, setMapSearchResults] = useState<
    Array<{ label: string; lat: number; lng: number; kind: "charger" | "place" }>
  >([]);
  const [mapSearchLoading, setMapSearchLoading] = useState(false);
  const [mapSearchError, setMapSearchError] = useState("");
  const priceHighlightRef = useRef<L.LayerGroup>(L.layerGroup());
  const fullscreenActive = fullscreen || !!isNavigating;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isNavigating) setFullscreen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isNavigating]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const timer = window.setTimeout(() => map.invalidateSize({ animate: false }), 220);
    return () => window.clearTimeout(timer);
  }, [fullscreenActive]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (baseTileRef.current) map.removeLayer(baseTileRef.current);
    if (labelTileRef.current) map.removeLayer(labelTileRef.current);
    baseTileRef.current = null;
    labelTileRef.current = null;
    installMapBaseTiles(map, mapType, baseTileRef, labelTileRef);
    if (map.getZoom() !== mapZoom) map.setZoom(mapZoom);
    window.requestAnimationFrame(() => map.invalidateSize({ animate: false }));
  }, [mapType, mapZoom]);

  // Refresh charger colours every 60s zodat openingstijden/beschikbaarheid live is.
  useEffect(() => {
    const id = setInterval(() => setStatusTick((v) => v + 1), 60000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [52.3676, 4.9041],
      zoom: mapZoom,
      zoomControl: false,
      // Soepeler zoomen: kleinere stappen en vloeiende animatie.
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      wheelPxPerZoomLevel: 90,
      zoomAnimation: true,
      fadeAnimation: true,
      markerZoomAnimation: true,
    });
    // Houd de zoomknoppen uit de linkerbovenhoek, waar zoeken en favorieten staan.
    L.control.zoom({ position: "bottomright" }).addTo(map);

    installMapBaseTiles(map, mapType, baseTileRef, labelTileRef);

    const pauseFollow = () => {
      followPausedUntilRef.current = Date.now() + 8000;
    };
    map.on("dragstart zoomstart", pauseFollow);

    map.on("popupopen", (event: L.PopupEvent) => {
      const node = event.popup.getElement();
      // The open popup covers the marker; handle double-clicks on its content too.
      const popupBody = node?.querySelector<HTMLElement>(".tn-sc-popup");
      popupBody?.addEventListener("dblclick", (domEvent) => {
        if ((domEvent.target as HTMLElement | null)?.closest("img,button,a")) return;
        const source = (event.popup as L.Popup & { _source?: L.Marker })._source;
        if (!source) return;
        L.DomEvent.stop(domEvent);
        source.fire("dblclick", { latlng: source.getLatLng(), originalEvent: domEvent });
      });
      const button = node?.querySelector<HTMLButtonElement>("[data-report-id]");
      if (button) {
        button.addEventListener(
          "click",
          () => {
            window.dispatchEvent(
              new CustomEvent("sc-report", {
                detail: {
                  id: button.dataset.reportId || null,
                  name: button.dataset.reportName || "",
                },
              }),
            );
            map.closePopup();
          },
          { once: true },
        );
      }
      node?.querySelectorAll<HTMLImageElement>("img[data-photo]").forEach((img) => {
        // Laad foto's pas wanneer de popup echt wordt geopend; duizenden ongeopende
        // popups mogen niet tegelijk netwerkverzoeken voor foto's starten.
        const deferredPhoto = img.dataset.src;
        if (deferredPhoto && !img.src) {
          img.src = deferredPhoto;
          img.loading = "eager";
          delete img.dataset.src;
        }
        img.addEventListener("dblclick", () => {
          const overlay = document.createElement("div");
          overlay.style.cssText =
            "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.88);display:flex;align-items:center;justify-content:center;cursor:zoom-out;";
          const big = document.createElement("img");
          big.src = img.dataset.photo || img.src;
          big.style.cssText =
            "max-width:94vw;max-height:92vh;border-radius:12px;box-shadow:0 10px 40px rgba(0,0,0,0.6);";
          overlay.appendChild(big);
          overlay.addEventListener("click", () => overlay.remove());
          document.body.appendChild(overlay);
        });
      });
      const favoriteButton = node?.querySelector<HTMLButtonElement>("[data-favorite-id]");
      if (favoriteButton)
        favoriteButton.addEventListener(
          "click",
          () => {
            window.dispatchEvent(
              new CustomEvent("sc-favorite", {
                detail: { id: favoriteButton.dataset.favoriteId || "" },
              }),
            );
            map.closePopup();
          },
          { once: true },
        );
      const ownerButton = node?.querySelector<HTMLButtonElement>("[data-owner-id]");
      if (ownerButton) {
        ownerButton.addEventListener(
          "click",
          () => {
            window.dispatchEvent(
              new CustomEvent("sc-owner", { detail: { id: ownerButton.dataset.ownerId || null } }),
            );
            map.closePopup();
          },
          { once: true },
        );
      }
    });

    // Clustergroep voor duizenden Superchargers: houdt de kaart soepel.
    const cluster = L.markerClusterGroup({
      chunkedLoading: true,
      chunkInterval: 50,
      chunkDelay: 10,
      maxClusterRadius: 65,
      // Keep clustering active at city zoom levels; rendering every charger
      // as an individual DOM marker above zoom 12 makes map dragging stutter.
      disableClusteringAtZoom: 17,
      // Avoid expensive cluster fade/zoom animations while panning thousands of pins.
      animate: false,
      animateAddingMarkers: false,
      removeOutsideVisibleBounds: true,
      spiderfyOnMaxZoom: false,
      showCoverageOnHover: false,
      zoomToBoundsOnClick: true,
      iconCreateFunction: (c) => {
        const count = c.getChildCount();
        const size = count < 10 ? 34 : count < 100 ? 40 : 48;
        return L.divIcon({
          html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:linear-gradient(135deg,#1d4ed8,#0ea5e9);border:2px solid rgba(255,255,255,0.9);box-shadow:0 2px 8px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:${count < 100 ? 13 : 12}px;font-family:system-ui;">${count}</div>`,
          className: "sc-cluster",
          iconSize: [size, size],
        });
      },
    });
    clusterRef.current = cluster;
    cluster.addTo(map);

    markersRef.current.addTo(map);
    const updateZoomedLayers = () => {
      const zoomedIn = map.getZoom() >= 14.5;
      if (zoomedIn) {
        if (!map.hasLayer(physicalGroupLayerRef.current)) physicalGroupLayerRef.current.addTo(map);
      } else if (map.hasLayer(physicalGroupLayerRef.current)) {
        map.removeLayer(physicalGroupLayerRef.current);
      }

      // Toon oude permanent gesloten locaties zodra de zichtbare clusters
      // vrijwel opgelost zijn. Een klein restcluster van 2 (of 3) locaties
      // mag blijven staan; grotere clusters houden de X'en nog verborgen.
      // Inspect only cluster DOM elements currently rendered on screen.
      // Scanning every charger and calling getVisibleParent() on each pan is
      // needlessly expensive with thousands of Superchargers.
      const hasLargeVisibleCluster =
        !routeChargersOnly &&
        Array.from(map.getContainer().querySelectorAll<HTMLElement>(".marker-cluster")).some(
          (element) => {
            const count = Number((element.textContent ?? "").trim());
            return Number.isFinite(count) && count > 3;
          },
        );
      const shouldShowClosures = !hasLargeVisibleCluster;
      if (shouldShowClosures && !map.hasLayer(permanentClosureLayerRef.current)) {
        permanentClosureLayerRef.current.addTo(map);
      } else if (!shouldShowClosures && map.hasLayer(permanentClosureLayerRef.current)) {
        map.removeLayer(permanentClosureLayerRef.current);
      }
    };
    // Re-evaluate only after a completed pan/zoom or cluster animation.
    // Per-marker layeradd events fire thousands of times during bulk updates.
    map.on("zoomend moveend", updateZoomedLayers);
    cluster.on("animationend", updateZoomedLayers);
    routeVariantsRef.current.addTo(map);
    trafficLayerRef.current.addTo(map);
    priceHighlightRef.current.addTo(map);
    mapRef.current = map;
    window.requestAnimationFrame(() => map.invalidateSize({ animate: false }));

    return () => {
      try {
        map.remove();
      } catch {
        /* ignore */
      }
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    // Bouw eerst de nieuwe markers op en vervang daarna pas de zichtbare lagen.
    // Zo verdwijnt de bestaande kaart niet tijdelijk tijdens een gegevensupdate.
    const nextChargerMarkers: L.Marker[] = [];
    const nextPhysicalGroupLayers: L.Layer[] = [];
    const nextPermanentClosureMarkers: L.Marker[] = [];
    const nextStandaloneMarkers: L.Marker[] = [];
    // Eén lineaire scan vooraf voorkomt een dure superchargers.some()-scan
    // voor iedere marker (kwadratisch werk bij duizenden locaties).
    const normalizeCountry = (value?: string | null) =>
      (value ?? "").trim().normalize("NFKC").replace(/\s+/g, " ").toLocaleLowerCase("nl-NL");
    const countriesWithKwhPrice = new Set(
      superchargers
        .filter(
          (item) =>
            item.published !== false &&
            ((typeof item.pricePerKwh === "number" &&
              Number.isFinite(item.pricePerKwh) &&
              item.pricePerKwh >= 0) ||
              (item.priceBlocks ?? []).some(
                (block) =>
                  block.type !== "power" &&
                  typeof block.pricePerKwh === "number" &&
                  Number.isFinite(block.pricePerKwh) &&
                  block.pricePerKwh >= 0,
              )),
        )
        .map((item) => normalizeCountry(item.country)),
    );
    if (routeChargersOnly) clusterRef.current?.remove();
    else clusterRef.current?.addTo(map);

    superchargers.forEach((charger) => {
      try {
        // The public D1 feed already excludes only explicitly hidden rows.
        // Match the Admin list: unpublished records must still be visible on the map.
        if (!isVisibleOnMap(charger)) return;

        const status = getChargerStatus(charger);
        const permanentClosedAt = charger.permanentlyClosedAt
          ? new Date(charger.permanentlyClosedAt).getTime()
          : NaN;
        const isOldPermanentClosure =
          charger.status === "permanent_closed" &&
          (!Number.isFinite(permanentClosedAt) ||
            Date.now() - permanentClosedAt > 14 * 24 * 60 * 60 * 1000);
        const isRouteStop = chargingStops.some((stop) =>
          stop.charger.id && charger.id
            ? stop.charger.id === charger.id
            : stop.charger.name === charger.name,
        );
        const marker = L.marker([charger.lat, charger.lng], {
          icon: chargerIcon(
            charger,
            status,
            favoriteChargerIds.includes(charger.id ?? ""),
            isRouteStop,
            statusColors[status],
            markerSize,
          ),
        });
        const physicalGroups = (charger.construction?.chargerGroups ?? []).filter(
          (group) =>
            Number.isFinite(group.lat) &&
            Number.isFinite(group.lng) &&
            Math.abs(group.lat) <= 90 &&
            Math.abs(group.lng) <= 180 &&
            group.count > 0,
        );
        if (physicalGroups.length > 1) {
          // The parent pin remains the single navigation destination. Clicking it
          // reveals the separate physical charger islands at a useful zoom level.
          marker.on("click", () => {
            const targetZoom = Math.max(map.getZoom(), 15);
            map.flyTo([charger.lat, charger.lng], targetZoom, { duration: 0.7 });
          });
          physicalGroups.forEach((group, groupIndex) => {
            const unavailable = [
              "temp_closed",
              "long_closed",
              "works_closed",
              "permanent_closed",
            ].includes(group.status);
            const fill = unavailable
              ? "#64748b"
              : group.status === "works"
                ? "#d97706"
                : group.status === "construction"
                  ? "#f59e0b"
                  : "#059669";
            const icon = L.divIcon({
              className: "tn-charger-group-marker",
              html: `<div style="width:34px;height:34px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:${fill};border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.4);color:#fff;font:800 12px system-ui;">${group.count}</div>`,
              iconSize: [34, 34],
              // Spread the group counters around the shared site pin so even
              // a first group at the parent coordinates remains independently visible.
              iconAnchor: [17 + (groupIndex % 2 === 0 ? -18 : 18), 17],
            });
            const groupMarker = L.marker([group.lat, group.lng], {
              icon,
              zIndexOffset: 500 + groupIndex,
            });
            const groupStatus =
              group.status === "operational" ? "Operationeel" : group.status.replaceAll("_", " ");
            groupMarker.bindPopup(
              `<div style="font:13px system-ui;min-width:170px;color:#0f172a;"><strong>${escapeHtml(charger.name)} · Groep ${groupIndex + 1}</strong><div style="margin-top:5px;">${group.count} laders · ${escapeHtml(group.version)} · max. ${group.speedKw} kW</div><div style="margin-top:4px;color:${fill};font-weight:700;">${escapeHtml(groupStatus)}</div>${group.closureReason ? `<div style="margin-top:4px;">${escapeHtml(group.closureReason)}</div>` : ""}<div style="margin-top:5px;color:#64748b;font-size:11px;">Prijs en navigatie: algemene locatie</div></div>`,
            );
            // Verbind iedere fysieke groep visueel met de algemene locatie.
            const from = L.latLng(charger.lat, charger.lng);
            const to = L.latLng(group.lat, group.lng);
            nextPhysicalGroupLayers.push(
              L.polyline([from, to], {
                color: "#15803d",
                weight: 2.5,
                opacity: 0.9,
                dashArray: "5 5",
                interactive: false,
              }),
            );
            const mid = L.latLng((from.lat + to.lat) / 2, (from.lng + to.lng) / 2);
            nextPhysicalGroupLayers.push(
              L.marker(mid, {
                interactive: false,
                keyboard: false,
                zIndexOffset: 700 + groupIndex,
                icon: L.divIcon({
                  className: "tn-group-connector-arrow",
                  html: '<div style="color:#15803d;font:900 20px/18px system-ui;text-shadow:0 1px 2px #fff,0 -1px 2px #fff;">➜</div>',
                  iconSize: [20, 20],
                  iconAnchor: [10, 10],
                }),
              }),
            );
            nextPhysicalGroupLayers.push(groupMarker);
          });
        }
        const maxSpeed = parseMaxSpeed(
          charger.stallTypes,
          charger.maxSpeedKw,
          charger.chargerConfigs,
        );
        const configuredPhysicalGroups = charger.construction?.chargerGroups ?? [];
        // Hardware van permanent gesloten fysieke groepen hoort niet meer in
        // de algemene laadgroepinformatie van de locatie te verschijnen.
        const configs = configuredPhysicalGroups.length
          ? normalizeChargerConfigs(
              configuredPhysicalGroups
                .filter((group) => group.status !== "permanent_closed")
                .flatMap((group) =>
                  group.configs?.length
                    ? group.configs
                    : [{ count: group.count, version: group.version, speedKw: group.speedKw }],
                ),
            )
          : getChargerConfigs(charger);
        const usable = isChargerUsable(charger);
        const statusColor =
          statusColors[status] ||
          (usable
            ? charger.status === "works"
              ? "#b45309"
              : "#16a34a"
            : charger.status === "construction"
              ? "#f59e0b"
              : charger.status === "long_closed" || charger.isAvailable === false
                ? "#64748b"
                : "#dc2626");
        const place = [charger.city, charger.province, charger.country].filter(Boolean).join(", ");
        const isFavorite = favoriteChargerIds.includes(charger.id ?? "");
        const displayOperator = charger.construction?.ownerIsOperator
          ? charger.ownerName || charger.construction?.operatorName || "Tesla"
          : charger.construction?.operatorName?.trim() || "Tesla";
        const superchargerTitle = `${displayOperator} Supercharger`;
        const ownerDisplayName = charger.ownerName?.trim() || "";
        const ownerPanelKey =
          charger.ownerId?.trim() ||
          (ownerDisplayName
            ? `name:${ownerDisplayName.normalize("NFKC").replace(/\s+/g, " ").toLocaleLowerCase("nl-NL")}`
            : "");
        const normalizedOwnerName = ownerDisplayName
          .normalize("NFKC")
          .trim()
          .replace(/\s+/g, " ")
          .toLocaleLowerCase("nl-NL");
        const ownerLocationCount = ownerDisplayName
          ? superchargers.filter(
              (item) =>
                (item.ownerName ?? "")
                  .normalize("NFKC")
                  .trim()
                  .replace(/\s+/g, " ")
                  .toLocaleLowerCase("nl-NL") === normalizedOwnerName,
            ).length
          : superchargers.filter((item) => item.ownerId?.trim() === ownerPanelKey).length;
        let popup = `<style>
.leaflet-popup-content-wrapper:has(.tn-sc-popup){background:#fff!important;border:1px solid #e5e7eb!important;border-radius:18px!important;padding:0!important;overflow:hidden;box-shadow:0 16px 48px rgba(15,23,42,.22)!important}
.leaflet-popup-content:has(.tn-sc-popup){margin:0!important;width:auto!important;min-width:0!important}
.leaflet-popup-tip{background:#fff!important}
.tn-sc-popup{box-sizing:border-box!important;display:block!important;width:min(350px,calc(100vw - 76px))!important;max-width:350px!important;min-width:260px!important;padding:18px!important;background:#fff!important;color:#172033!important;color-scheme:light!important;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,sans-serif!important;font-size:13px!important;line-height:1.55!important}
.tn-sc-popup *{box-sizing:border-box}
.tn-sc-popup strong{color:#111827!important;letter-spacing:-.02em}
.tn-sc-popup div,.tn-sc-popup span,.tn-sc-popup p{ text-shadow:none!important}
.tn-sc-popup img{border-radius:12px!important}
.tn-sc-popup button[data-favorite-id]{width:38px!important;height:38px!important;border-radius:12px!important;background:#f3f4f6!important;color:#475569!important;font-size:22px!important}
.tn-sc-popup button[data-owner-id]{padding:9px 11px!important;border-radius:11px!important;background:#eff6ff!important;color:#1d4ed8!important;text-decoration:none!important;width:100%;box-sizing:border-box}
.tn-sc-popup button[data-report-id]{padding:10px 12px!important;border-radius:11px!important;background:#fff1f2!important;border:1px solid #fecdd3!important;color:#be123c!important;margin-top:12px!important}
.tn-sc-popup button{transition:transform .15s ease,background .15s ease}
.tn-sc-popup button:active{transform:scale(.98)}
.tn-sc-popup [style*="color:#64748b"],.tn-sc-popup [style*="color: #64748b"]{color:#64748b!important}
.tn-sc-popup [style*="color:#475569"],.tn-sc-popup [style*="color: #475569"]{color:#475569!important}
.tn-sc-popup [style*="color:#334155"],.tn-sc-popup [style*="color: #334155"]{color:#334155!important}
.tn-sc-popup [style*="border-radius:7px"],.tn-sc-popup [style*="border-radius: 7px"]{border-radius:12px!important}
.tn-sc-popup [style*="border-top:1px"],.tn-sc-popup [style*="border-top: 1px"]{border-color:#e5e7eb!important}
</style><div class="tn-sc-popup" style="font-family:system-ui;font-size:13px;min-width:240px;color:#0f172a;">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding-right:2px;">
            <div style="min-width:0;flex:1;">
              <div data-no-translate="true" style="font-size:11px;font-weight:700;color:#64748b;display:block;">${escapeHtml(superchargerTitle)}</div>
              <strong data-no-translate="true" style="font-size:15px;display:block;">${escapeHtml(charger.name)}</strong>
              ${place ? `<div style="color:#64748b;font-size:11px;">${escapeHtml(place)}</div>` : ""}
              ${ownerDisplayName ? (ownerPanelKey && ownerLocationCount > 1 ? `<button type="button" data-owner-id="${escapeHtml(ownerPanelKey)}" aria-label="Bekijk alle Superchargers van ${escapeHtml(ownerDisplayName)}" title="Bekijk eigenaar en locaties" style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px;padding:9px 11px;width:100%;border:1px solid #bfdbfe;border-radius:11px;background:#eff6ff;color:#1d4ed8;text-align:left;cursor:pointer;"><span data-no-translate="true" style="font-size:12px;font-weight:700;">${escapeHtml(ownerDisplayName)}</span><span style="font-size:10px;font-weight:600;white-space:nowrap;">Bekijk locaties →</span></button>` : `<div data-no-translate="true" style="margin-top:8px;padding:9px 11px;border:1px solid #e2e8f0;border-radius:11px;background:#f8fafc;color:#334155;font-size:12px;font-weight:700;">${escapeHtml(ownerDisplayName)}</div>`) : ""}
            </div>
            <button type="button" data-favorite-id="${escapeHtml(charger.id ?? "")}" aria-label="${isFavorite ? "Favoriet verwijderen" : "Favoriet maken"}" title="${isFavorite ? "Favoriet verwijderen" : "Favoriet maken"}" style="all:unset;box-sizing:border-box;flex:none;width:22px;height:22px;margin:-2px -4px 0 0;display:flex;align-items:center;justify-content:center;border:0;background:transparent;color:${isFavorite ? "#f59e0b" : "#94a3b8"};font-size:18px;line-height:1;cursor:pointer;">${isFavorite ? "★" : "☆"}</button>
          </div>
          <div style="display:flex;gap:6px;margin-top:7px;">
          </div>
          <div style="margin-top:4px;color:${statusColor};font-weight:700;">${escapeHtml(status)}</div>`;

        const hideSpeed = shouldHideSpeed(charger);
        const photoUrls = (charger.photos ?? []).filter(
          (url) => typeof url === "string" && url.trim().length > 0,
        );
        if (photoUrls.length > 0) {
          // Toon alle opgeslagen foto's; lazy loading in Leaflet-popups liet soms
          // afbeeldingen onzichtbaar totdat de popup opnieuw werd geopend.
          popup += `<div style="margin-top:6px;display:flex;gap:4px;overflow-x:auto;">${photoUrls
            .map((url) => {
              const photoUrl = escapeHtml(url.trim());
              return `<img data-photo="${photoUrl}" data-src="${photoUrl}" title="Dubbelklik om te vergroten" alt="Supercharger foto" loading="lazy" referrerpolicy="no-referrer" style="cursor:zoom-in;width:110px;height:72px;object-fit:cover;border-radius:6px;flex:none;background:#e2e8f0;" />`;
            })
            .join("")}</div>`;
        }

        if (charger.construction?.customLabel) {
          popup += `<div style="margin-top:5px;padding:3px 7px;display:inline-block;border-radius:5px;background:#eff6ff;color:#1d4ed8;font-size:11px;font-weight:700;">${escapeHtml(charger.construction.customLabel)}</div>`;
        }

        const statusLines = describeChargerStatus(charger);
        if (statusLines.length > 1) {
          popup += `<div style="margin-top:4px;display:grid;gap:2px;color:#334155;">${statusLines
            .slice(1)
            .map((line) => `<div>${escapeHtml(line)}</div>`)
            .join("")}</div>`;
        }

        if (charger.closure?.upcoming) {
          const period = [charger.closure.plannedFrom, charger.closure.plannedUntil]
            .filter(Boolean)
            .join(" t/m ");
          popup += `<div style="margin-top:7px;padding:7px 9px;border:1px solid #f59e0b;border-radius:7px;background:#fffbeb;color:#92400e;"><strong>⚠ Binnenkort gesloten</strong>${period ? `<div style="margin-top:2px;font-size:11px;">Periode: ${escapeHtml(period)}</div>` : ""}${charger.closure.upcomingReason ? `<div style="margin-top:2px;font-size:11px;">${escapeHtml(charger.closure.upcomingReason)}</div>` : ""}</div>`;
        }
        if (charger.works?.upcoming) {
          const period = [charger.works.plannedFrom, charger.works.plannedUntil]
            .filter(Boolean)
            .join(" t/m ");
          popup += `<div style="margin-top:7px;padding:7px 9px;border:1px solid #38bdf8;border-radius:7px;background:#f0f9ff;color:#075985;"><strong>🔧 Binnenkort werkzaamheden</strong>${period ? `<div style="margin-top:2px;font-size:11px;">Periode: ${escapeHtml(period)}</div>` : ""}${charger.works.upcomingReason ? `<div style="margin-top:2px;font-size:11px;">${escapeHtml(charger.works.upcomingReason)}</div>` : ""}</div>`;
        }

        if (hideSpeed) {
          popup += `<div style="margin-top:6px;color:#b45309;font-weight:600;">Gegevens nog onbekend</div>`;
        } else if (configs.length > 0) {
          // Toon alle hardwaregroepen. Open groepen staan normaal vermeld zonder
          // statusbadge; alleen gesloten groepen worden rood doorgestreept.
          popup += `<div style="margin-top:6px;display:grid;gap:4px;">${configs
            .map((config) => {
              const line = formatChargerConfig(config);
              if (config.isOpen !== false)
                return `<div style="color:#334155;">${escapeHtml(line)}</div>`;
              const reason =
                typeof config.closureReason === "string" ? config.closureReason.trim() : "";
              return `<div style="color:#dc2626;"><span style="text-decoration:line-through;text-decoration-thickness:2px;font-weight:700;">${escapeHtml(line)}</span><span style="font-size:10px;font-weight:800;margin-left:5px;">GESLOTEN</span>${reason ? `<div style="font-size:11px;color:#991b1b;margin-top:1px;">Reden: ${escapeHtml(reason)}</div>` : ""}</div>`;
            })
            .join("")}</div>`;
        } else if (charger.totalStalls) {
          popup += `<br/><span style="color:#475569;">${charger.totalStalls} laadplekken</span>`;
        }

        const routeStop = chargingStops.find((stop) =>
          stop.charger.id && charger.id
            ? stop.charger.id === charger.id
            : stop.charger.name === charger.name,
        );
        const forecastAt =
          routeStop?.etaMinFromStart != null
            ? new Date((departure ?? new Date()).getTime() + routeStop.etaMinFromStart * 60000)
            : new Date();
        // Toon de prognose op de werkelijke aankomsttijd wanneer dit een laadstop op de route is.
        const closedByOpeningHours = getChargerStatus(charger) === "Gesloten";
        const currentAvailability = closedByOpeningHours
          ? null
          : estimateFreeStalls(
              charger,
              forecastAt,
              superchargers,
              holidayPeriodMode,
              winterSportsMode,
            );
        if (currentAvailability) {
          popup += `<div style="margin-top:7px;padding:7px 8px;border-radius:7px;background:#eff6ff;color:#1e3a8a;">
            <div style="font-weight:800;">Waarschijnlijk ${currentAvailability.count} van de ${currentAvailability.total} plekken vrij</div>
          </div>`;
        }
        const routeCost = routeStop
          ? estimateChargingCost(routeStop, forecastAt, modelName, packKWh, carMaxKwOverride)
          : null;
        if (routeCost) {
          const formattedCost =
            formatLocalAndDisplayCurrency(routeCost.amount, routeCost.currency) ??
            "Informatie is niet beschikbaar";
          popup += `<div style="margin-top:5px;color:#047857;font-weight:700;">Geschatte laadkosten: ${formattedCost} ${routeCost.type === "minute" ? "· per minuut" : "· kWh-tarief"}</div>`;
        }
        const isUnderConstructionForSnow =
          ["construction", "permit", "expanding"].includes(charger.status ?? "") ||
          ["In aanbouw", "Vergunning aangevraagd", "Wordt uitgebreid"].includes(status);
        const isClosedForSnow =
          ["works_closed", "temp_closed", "long_closed", "permanent_closed"].includes(
            charger.status ?? "",
          ) ||
          [
            "Niet beschikbaar",
            "Gesloten",
            "Dicht door werkzaamheden",
            "Tijdelijk gesloten",
            "Langdurig gesloten",
            "Permanent gesloten",
          ].includes(status) ||
          charger.isAvailable === false;
        if (
          winterSportsMode &&
          isSnowRegion(charger) &&
          !isUnderConstructionForSnow &&
          !isClosedForSnow
        ) {
          popup += `<div style="margin-top:8px;padding:8px;border-radius:7px;background:#e0f2fe;color:#075985;font-weight:700;">❄️ Let op! Waarschijnlijk erg druk bij deze Supercharger! In verband met sneeuw kan het zijn dat er laadplekken niet beschikbaar zijn. Houd hier rekening mee!</div>`;
        }

        if (charger.status === "works" || charger.status === "works_closed") {
          const workSteps = (charger.works?.steps ?? []).filter(
            (step) => step.enabled !== false && step.label.trim(),
          );
          if (workSteps.length > 0) {
            popup += `<div style="margin-top:8px;padding-top:6px;border-top:1px dashed #e2e8f0;"><strong>Werkzaamheden</strong><div style="display:grid;gap:3px;margin-top:4px;">${workSteps
              .map((step) => {
                const done = !!step.completed;
                const groupNames = (charger.construction?.chargerGroups ?? [])
                  .filter((group) => (step.chargerGroupIds ?? []).includes(group.id))
                  .map((group) => `${group.count} laders`);
                return `<div style="color:${done ? "#16a34a" : "#64748b"};">${done ? "&#10003;" : "&#9675;"} ${escapeHtml(step.label)}${groupNames.length ? ` <span style="font-size:10px;color:#94a3b8;">(${escapeHtml(groupNames.join(", "))})</span>` : ""}</div>`;
              })
              .join("")}</div></div>`;
          }
          const closedConfigs = normalizeChargerConfigs(charger.works?.closedConfigs);
          if (closedConfigs.length > 0) {
            const total =
              getTotalStallsFromConfigs(charger.chargerConfigs) ?? charger.totalStalls ?? 0;
            const closed = closedConfigs.reduce((sum, c) => sum + c.count, 0);
            const available = Math.max(0, total - closed);
            popup += `<div style="margin-top:4px;color:#b45309;font-weight:600;">${total} totaal · ${closed} buiten gebruik · ${available} beschikbaar</div>`;
          }
        }

        if (charger.status === "construction") {
          const customSteps = (charger.construction?.customSteps ?? []).filter(
            (step) => step.enabled !== false && step.label.trim(),
          );
          if (customSteps.length > 0) {
            popup += `<div style="margin-top:8px;padding-top:6px;border-top:1px dashed #e2e8f0;"><strong>Extra bouwstappen</strong><div style="display:grid;gap:3px;margin-top:4px;">${customSteps
              .map((step) => {
                const done = !!step.completed;
                const groupNames = (charger.construction?.chargerGroups ?? [])
                  .filter((group) => (step.chargerGroupIds ?? []).includes(group.id))
                  .map((group) => `${group.count} laders`);
                return `<div style="color:${done ? "#16a34a" : "#64748b"};">${done ? "&#10003;" : "&#9675;"} ${escapeHtml(step.label)}${groupNames.length ? ` <span style="font-size:10px;color:#94a3b8;">(${escapeHtml(groupNames.join(", "))})</span>` : ""}</div>`;
              })
              .join("")}</div></div>`;
          }
          const steps = charger.construction?.steps || [];
          if (steps.length > 0) {
            popup += `<div style="margin-top:8px;padding-top:6px;border-top:1px dashed #e2e8f0;display:grid;gap:2px;">${(
              Object.keys(constructionStepLabels) as ConstructionStep[]
            )
              .map((key) => {
                const done = steps.includes(key);
                return `<div style="color:${done ? "#16a34a" : "#94a3b8"};display:flex;align-items:center;gap:6px;">
                <span style="width:14px;height:14px;border-radius:50%;background:${done ? "#16a34a" : "transparent"};border:1.5px solid ${done ? "#16a34a" : "#cbd5e1"};display:inline-flex;align-items:center;justify-content:center;color:#fff;font-size:9px;">${done ? "&#10003;" : ""}</span>
                <span>${escapeHtml(constructionStepLabels[key])}</span>
              </div>`;
              })
              .join("")}</div>`;
          }
          if (charger.construction?.expectedOpenMonth) {
            popup += `<div style="margin-top:6px;color:#b45309;font-weight:600;">Verwachte opening: ${escapeHtml(charger.construction.expectedOpenMonth)}</div>`;
          }
        }

        if (
          charger.plannedUpgrade &&
          (charger.plannedUpgrade.fromConfigs?.length || charger.plannedUpgrade.toConfigs?.length)
        ) {
          const fromLines = groupChargerConfigs(
            normalizeChargerConfigs(charger.plannedUpgrade.fromConfigs),
          );
          const toLines = groupChargerConfigs(
            normalizeChargerConfigs(charger.plannedUpgrade.toConfigs),
          );
          popup += `<div style="margin-top:6px;padding-top:6px;border-top:1px solid #e2e8f0;">
            ${charger.plannedUpgrade.label ? `<div style="font-weight:600;color:#334155;">${escapeHtml(charger.plannedUpgrade.label)}</div>` : ""}
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px;">
              <span style="color:#dc2626;">${escapeHtml(fromLines.join(", ") || "huidig")}</span>
              <span style="color:#64748b;">&#8594;</span>
              <span style="color:#16a34a;">${escapeHtml(toLines.join(", ") || "nieuw")}</span>
            </div>
            ${charger.plannedUpgrade.expected ? `<div style="color:#64748b;font-size:11px;margin-top:2px;">Verwacht: ${escapeHtml(charger.plannedUpgrade.expected)}</div>` : ""}
          </div>`;
        }

        if (!hideSpeed && maxSpeed > 0) {
          popup += `<div style="margin-top:6px;color:#2563eb;font-weight:600;">Max ${maxSpeed} kW</div>`;
        }

        const permanentlyClosed =
          charger.status === "long_closed" || status === "Permanent gesloten";
        const underConstruction = charger.status === "construction" || status === "In aanbouw";
        const hideOpeningHours =
          permanentlyClosed || underConstruction || status === "Vergunning aangevraagd";
        if (!hideOpeningHours) {
          popup += `<div style="margin-top:3px;color:#475569;">${escapeHtml(formatOpeningHoursSummary(charger))}</div>`;
        }

        // Een locatie in aanbouw heeft nog geen actueel laadtarief, ook niet als
        // er alvast toekomstige tariefdata aan het record is gekoppeld.
        const currentKwhPrice =
          permanentlyClosed || underConstruction
            ? null
            : getCurrentKwhPrice(charger.priceBlocks, charger.pricePerKwh, new Date());
        const normalizeCountry = (value?: string | null) =>
          (value ?? "").trim().normalize("NFKC").replace(/\\s+/g, " ").toLocaleLowerCase("nl-NL");
        const countryHasAnyKwhPrice = countriesWithKwhPrice.has(normalizeCountry(charger.country));
        const minuteRates = (charger.priceBlocks ?? [])
          .filter(
            (block) =>
              block?.type === "power" &&
              typeof block.pricePerMinute === "number" &&
              Number.isFinite(block.pricePerMinute) &&
              block.pricePerMinute >= 0,
          )
          .map((block) => block.pricePerMinute as number);
        if (currentKwhPrice !== null) {
          const rawPriceCurrency =
            typeof charger.priceCurrency === "string"
              ? charger.priceCurrency.trim().toUpperCase()
              : "EUR";
          const priceCurrency = /^[A-Z]{3}$/.test(rawPriceCurrency) ? rawPriceCurrency : "EUR";
          const currentPriceText =
            currentKwhPrice === 0
              ? "GRATIS"
              : (formatLocalAndDisplayCurrency(currentKwhPrice, priceCurrency) ??
                "Informatie is niet beschikbaar");
          popup += `<div style="margin-top:6px;padding:6px 8px;border-radius:7px;background:#eff6ff;color:#1e40af;font-weight:700;">⚡ Actueel tarief per kWh: <span data-current-kwh-price>${escapeHtml(currentPriceText)}</span></div>`;
        } else if (!permanentlyClosed && !underConstruction && minuteRates.length === 0) {
          const missingPriceLabel = countryHasAnyKwhPrice
            ? "Onbekend"
            : "Niet Beschikbaar Voor Dit Land";
          popup += `<div style="margin-top:6px;padding:6px 8px;border-radius:7px;background:#eff6ff;color:#1e40af;font-weight:700;">⚡ Actueel tarief per kWh: ${missingPriceLabel}</div>`;
        }
        if (!permanentlyClosed && !underConstruction && minuteRates.length > 0) {
          const minMinuteRate = Math.min(...minuteRates);
          const maxMinuteRate = Math.max(...minuteRates);
          const minuteRangeText =
            minMinuteRate === 0 && maxMinuteRate === 0
              ? "GRATIS"
              : minMinuteRate === maxMinuteRate
                ? (formatLocalAndDisplayCurrency(minMinuteRate, charger.priceCurrency || "EUR") ??
                  "Informatie is niet beschikbaar")
                : `${formatLocalAndDisplayCurrency(minMinuteRate, charger.priceCurrency || "EUR") ?? "Informatie is niet beschikbaar"}–${formatLocalAndDisplayCurrency(maxMinuteRate, charger.priceCurrency || "EUR") ?? "Informatie is niet beschikbaar"}`;
          popup += `<div style="margin-top:6px;padding:6px 8px;border-radius:7px;background:#fff7ed;color:#9a3412;font-weight:700;">⏱️ Actueel tarief: <span data-current-minute-range>${escapeHtml(minuteRangeText)}</span> / min</div>`;
        }

        if (charger.notes) {
          popup += `<div style="margin-top:6px;color:#64748b;font-size:11px;font-style:italic;">${escapeHtml(charger.notes)}</div>`;
        }

        const extras: string[] = [];
        if (charger.trailerFriendly) extras.push("Aanhangervriendelijk");
        if (charger.construction?.wheelchairAccessible) extras.push("♿ Invalidenplek aanwezig");
        if (charger.inParkingGarage) extras.push("In parkeergarage");
        if (charger.parkingFee) extras.push("Parkeergeld verplicht");
        if (extras.length > 0) {
          popup += `<div style="margin-top:6px;padding-top:6px;border-top:1px solid #e2e8f0;display:grid;gap:2px;color:#334155;font-weight:500;">${extras.map((line) => `<div>• ${escapeHtml(line)}</div>`).join("")}</div>`;
        }

        popup += `<button type="button" data-report-id="${escapeHtml(charger.id ?? "")}" data-report-name="${escapeHtml(charger.name ?? "")}" style="margin-top:8px;width:100%;padding:6px 8px;border-radius:6px;border:1px solid #cbd5e1;background:#f8fafc;color:#b91c1c;font-weight:600;cursor:pointer;">Fout melden</button>`;
        popup += `</div>`;
        if (!hideOpeningHours) {
          const outerClose = popup.lastIndexOf("</div>");
          popup =
            popup.slice(0, outerClose) +
            '<div style="margin-top:6px;color:#64748b;font-size:11px;">Dubbelklik voor openingstijden en parkeergegevens</div>' +
            popup.slice(outerClose);
        }
        marker.bindPopup(popup);
        marker.on("popupopen", async (event: L.PopupEvent) => {
          const priceElement = event.popup
            .getElement()
            ?.querySelector<HTMLElement>("[data-current-kwh-price]");
          if (!priceElement || currentKwhPrice === null) return;
          const rawCode =
            typeof charger.priceCurrency === "string"
              ? charger.priceCurrency.trim().toUpperCase()
              : "EUR";
          const code = /^[A-Z]{3}$/.test(rawCode) ? rawCode : "EUR";
          const formatted = formatLocalAndDisplayCurrency(currentKwhPrice, code);
          priceElement.textContent =
            currentKwhPrice === 0 ? "GRATIS" : (formatted ?? "Informatie is niet beschikbaar");
          const minuteElement = event.popup
            .getElement()
            ?.querySelector<HTMLElement>("[data-current-minute-range]");
          if (minuteElement) {
            const rates = (charger.priceBlocks ?? [])
              .filter(
                (block) =>
                  block?.type === "power" &&
                  typeof block.pricePerMinute === "number" &&
                  Number.isFinite(block.pricePerMinute) &&
                  block.pricePerMinute >= 0,
              )
              .map((block) => block.pricePerMinute as number);
            if (rates.length) {
              const minRate = Math.min(...rates);
              const maxRate = Math.max(...rates);
              if (minRate === 0 && maxRate === 0) {
                minuteElement.textContent = "GRATIS";
                return;
              }
              const code =
                typeof charger.priceCurrency === "string" &&
                /^[A-Z]{3}$/.test(charger.priceCurrency.trim().toUpperCase())
                  ? charger.priceCurrency.trim().toUpperCase()
                  : "EUR";
              const format = (value: number) =>
                formatLocalAndDisplayCurrency(value, code) ?? "Informatie is niet beschikbaar";
              minuteElement.textContent =
                minRate === maxRate ? format(minRate) : `${format(minRate)}–${format(maxRate)}`;
            }
          }
        });
        if (!permanentlyClosed)
          marker.on("dblclick", async (ev: L.LeafletMouseEvent) => {
            try {
              L.DomEvent.stop(ev);
              const rawCurrency =
                typeof charger.priceCurrency === "string"
                  ? charger.priceCurrency.trim().toUpperCase()
                  : "EUR";
              const currency = /^[A-Z]{3}$/.test(rawCurrency) ? rawCurrency : "EUR";
              const eur = (v?: number | null) => {
                if (typeof v !== "number" || !Number.isFinite(v)) return "—";
                if (v === 0) return "GRATIS";
                return formatLocalAndDisplayCurrency(v, currency);
              };
              const parkingBlocks = (
                Array.isArray(charger.parkingBlocks) ? charger.parkingBlocks : []
              ) as ParkingFeeBlock[];
              const parkingMoney = (amount: number, rawCode: string) => {
                const code = /^[A-Z]{3}$/.test(rawCode) ? rawCode : "EUR";
                return formatLocalAndDisplayCurrency(amount, code);
              };
              const row = (k: string, v: string) =>
                `<div style="display:flex;justify-content:space-between;gap:12px;"><span style="color:#64748b;">${k}</span><strong>${v}</strong></div>`;
              const allPriceBlocks = (
                Array.isArray(charger.priceBlocks) ? charger.priceBlocks : []
              ).filter((b) => !!b);
              const priceBlocks = allPriceBlocks.filter(
                (b) =>
                  b.type !== "power" &&
                  typeof b.pricePerKwh === "number" &&
                  Number.isFinite(b.pricePerKwh),
              );
              const powerPriceBlocks = allPriceBlocks.filter(
                (b) =>
                  b.type === "power" &&
                  typeof b.pricePerMinute === "number" &&
                  Number.isFinite(b.pricePerMinute),
              );
              const hasTimeBasedPricing = priceBlocks.length > 0;
              const hasPowerPricing = powerPriceBlocks.length > 0;
              const hasRegularPricing =
                charger.pricePerKwh != null ||
                charger.pricePerKwhPeak != null ||
                !!charger.peakHours;
              let d = `<div style="font-family:system-ui;font-size:13px;min-width:260px;color:#0f172a;display:grid;gap:4px;">
            <strong data-no-translate="true" style="font-size:15px;">${escapeHtml(charger.name || "Onbekend")}</strong>`;
              if (!permanentlyClosed && hasTimeBasedPricing) {
                d += `<div style="font-weight:700;margin-top:4px;">⚡ Prijzen per tijdsblok</div>
              ${priceBlocks.map((b) => row(escapeHtml(`${b.days ?? "Dagelijks"} ${b.from ?? ""}–${b.to ?? ""}`), eur(b.pricePerKwh))).join("")}`;
              }
              if (!permanentlyClosed && hasPowerPricing) {
                d += `<div style="font-weight:700;margin-top:8px;">⏱️ Prijzen per minuut · actueel laadvermogen</div>
              ${powerPriceBlocks
                .sort((a, b) => (a.minKw ?? 0) - (b.minKw ?? 0))
                .map((b) =>
                  row(
                    escapeHtml(`${b.minKw ?? 0}–${b.maxKw == null ? "∞" : b.maxKw} kW`),
                    eur(b.pricePerMinute) + " / min",
                  ),
                )
                .join("")}`;
              }
              if (
                !permanentlyClosed &&
                !hasTimeBasedPricing &&
                !hasPowerPricing &&
                hasRegularPricing
              ) {
                d += `<div style="font-weight:700;margin-top:4px;">⚡ Prijzen</div>
              ${charger.pricePerKwh != null ? row("Per kWh", eur(charger.pricePerKwh)) : ""}
              ${charger.pricePerKwhPeak != null ? row("Piek per kWh", eur(charger.pricePerKwhPeak)) : ""}
              ${charger.peakHours ? row("Piekuren", escapeHtml(charger.peakHours)) : ""}`;
              }
              if (!permanentlyClosed) {
                const openingHours = normalizeOpeningHours(
                  charger.openingHours,
                  charger.openingTime,
                  charger.closingTime,
                );
                const openingHoursHtml =
                  openingHours.mode === "24_7"
                    ? `<div style="font-weight:700;margin-top:6px;">🕒 Openingstijden</div><div>24/7 open</div>`
                    : `
              <div style="font-weight:700;margin-top:6px;">🕒 Openingstijden hele week</div>
              <div style="display:grid;gap:3px;margin-top:2px;">
                ${(() => {
                  const todayKey = (["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const)[
                    new Date().getDay()
                  ];
                  return openingDayKeys
                    .map((day) => {
                      const dayHours = openingHours.days[day];
                      const isToday = day === todayKey;
                      const value = dayHours?.closed
                        ? "Gesloten"
                        : `${dayHours?.open ?? "00:00"} – ${dayHours?.close ?? "23:59"}`;
                      return `<div style="display:flex;justify-content:space-between;gap:12px;padding:2px 5px;border-radius:4px;background:${isToday ? "#eff6ff" : "transparent"};font-weight:${isToday ? "700" : "400"};"><span>${openingDayLabels[day]}${isToday ? " · vandaag" : ""}</span><span style="color:${dayHours?.closed ? "#dc2626" : "#334155"};">${escapeHtml(value)}</span></div>`;
                    })
                    .join("");
                })()}
              </div>`;
                d += openingHoursHtml;
              }
              d += `<div style="font-weight:700;margin-top:6px;">🅿️ Parkeren</div>`;
              // Free initial periods may be stored in the legacy field or as a zero-cost
              // parking block. Detect them for every Supercharger.
              const freeBlockIndex = parkingBlocks.findIndex(
                (block) =>
                  Number(block.amount) === 0 &&
                  Number(block.afterMinutes) === 0 &&
                  Number(block.durationMinutes) > 0,
              );
              const freeMinutes =
                Number(charger.parkingFreeMinutes) > 0
                  ? Number(charger.parkingFreeMinutes)
                  : freeBlockIndex >= 0
                    ? Number(parkingBlocks[freeBlockIndex].durationMinutes)
                    : 0;
              const hasFreeInitialPeriod = freeMinutes > 0;
              if (!charger.parkingFee && !hasFreeInitialPeriod) {
                d += `<div>Gratis parkeren</div>`;
              } else {
                if (hasFreeInitialPeriod)
                  d += `<div style="font-weight:600;">${freeMinutes} minuten gratis</div>`;
                const paidBlocks = parkingBlocks.filter((_, index) => index !== freeBlockIndex);
                if (paidBlocks.length > 0) {
                  d += paidBlocks
                    .map((block, index) => {
                      const durationLabel =
                        block.durationMinutes >= 60 && block.durationMinutes % 60 === 0
                          ? block.durationMinutes / 60 + " uur"
                          : block.durationMinutes + " min";
                      const isHourlyRepeat = !!block.repeat && block.durationMinutes === 60;
                      const label =
                        block.label ||
                        (hasFreeInitialPeriod && index === 0
                          ? "Daarna"
                          : block.durationMinutes === 0
                            ? "Vast bedrag"
                            : `Vanaf ${block.afterMinutes} min`);
                      const period =
                        block.durationMinutes > 0
                          ? block.repeat
                            ? ` per ${durationLabel}`
                            : ` voor ${durationLabel}`
                          : " eenmalig";
                      const displayLabel =
                        isHourlyRepeat && hasFreeInitialPeriod && index === 0
                          ? "Daarna per uur:"
                          : label + period;
                      return row(
                        escapeHtml(displayLabel),
                        parkingMoney(block.amount, block.currency || "EUR"),
                      );
                    })
                    .join("");
                } else {
                  if (charger.parkingFeeAmount)
                    d += row("Vast bedrag", eur(charger.parkingFeeAmount));
                  if (charger.parkingPerMinutes && charger.parkingPerEuro)
                    d += row(
                      hasFreeInitialPeriod ? "Daarna per uur:" : "Daarna",
                      `${eur(charger.parkingPerEuro)} per ${charger.parkingPerMinutes} min`,
                    );
                  if (!charger.parkingFeeAmount && !charger.parkingPerEuro && !hasFreeInitialPeriod)
                    d += `<div>Parkeergeld verplicht (bedrag onbekend)</div>`;
                }
              }
              if (charger.inParkingGarage) d += `<div>In parkeergarage</div>`;
              if (charger.trailerFriendly) d += `<div>Aanhangervriendelijk</div>`;
              if (!hideSpeed && configs.length)
                d += `<div style="font-weight:700;margin-top:6px;">🔌 Laders</div>${groupChargerConfigs(
                  configs,
                )
                  .map((l) => `<div>${escapeHtml(l)}</div>`)
                  .join("")}`;
              d += `</div>`;
              L.popup({ maxWidth: 360 })
                .setLatLng([charger.lat, charger.lng])
                .setContent(d)
                .openOn(map);
            } catch (error) {
              console.error("Supercharger details popup failed:", error);
              const errorMessage = error instanceof Error ? error.message : String(error);
              const fallback = `<div style="font-family:system-ui;font-size:14px;min-width:220px;"><strong data-no-translate="true">${escapeHtml(charger.name || "Supercharger")}</strong><div style="margin-top:6px;">Fout bij laden details: ${escapeHtml(errorMessage)}</div></div>`;
              L.popup({ maxWidth: 360 })
                .setLatLng([charger.lat, charger.lng])
                .setContent(fallback)
                .openOn(map);
            }
          });
        // Oude permanent gesloten locaties blijven als losse X zichtbaar,
        // ook wanneer omliggende Superchargers in een cluster worden samengevoegd.
        if (isOldPermanentClosure) nextPermanentClosureMarkers.push(marker);
        else nextChargerMarkers.push(marker);
      } catch {
        /* skip bad charger */
      }
    });

    if (startCoord) {
      nextStandaloneMarkers.push(L.marker([startCoord.lat, startCoord.lng], { icon: startIcon }));
    }
    if (destCoord) {
      nextStandaloneMarkers.push(L.marker([destCoord.lat, destCoord.lng], { icon: destIcon }));
    }
    waypoints.forEach((waypoint) => {
      const marker = L.marker([waypoint.lat, waypoint.lng], { icon: waypointIcon });
      const detail = waypoint.corridor
        ? `Route binnen de ingestelde straal`
        : waypoint.charge
          ? `Tussenstop · opladen tot ${waypoint.chargeTo}%`
          : "Tussenstop";
      marker.bindPopup(
        `<div style="font-family:system-ui;font-size:13px"><strong>${escapeHtml(waypoint.label || "Tussenstop")}</strong><br/>${detail}</div>`,
      );
      nextStandaloneMarkers.push(marker);
    });

    // Vervang zichtbare markers zonder eerst alle Superchargers leeg te maken.
    // Nieuwe clusterlagen worden in chunks toegevoegd; de oude blijven staan tot
    // de volledige nieuwe set klaar is. Zo flitsen locaties niet weg tijdens updates.
    const activeCluster = clusterRef.current;
    const previousClusterMarkers = activeCluster?.getLayers() ?? [];
    markersRef.current.clearLayers();
    physicalGroupLayerRef.current.clearLayers();
    nextPhysicalGroupLayers.forEach((layer) => physicalGroupLayerRef.current.addLayer(layer));
    permanentClosureLayerRef.current.clearLayers();
    nextPermanentClosureMarkers.forEach((marker) =>
      permanentClosureLayerRef.current.addLayer(marker),
    );
    if (map.getZoom() >= 14.5) {
      if (!map.hasLayer(physicalGroupLayerRef.current)) physicalGroupLayerRef.current.addTo(map);
    } else if (map.hasLayer(physicalGroupLayerRef.current)) {
      map.removeLayer(physicalGroupLayerRef.current);
    }
    if (map.hasLayer(permanentClosureLayerRef.current))
      map.removeLayer(permanentClosureLayerRef.current);
    if (routeChargersOnly) {
      activeCluster?.clearLayers();
      nextChargerMarkers.forEach((marker) => markersRef.current.addLayer(marker));
    } else if (activeCluster) {
      if (nextChargerMarkers.length === 0) {
        activeCluster.clearLayers();
      } else {
        // Replace the cluster set synchronously. Overlapping chunked addLayers()
        // jobs could finish out of order and remove markers from a newer set.
        const wasChunkedLoading = activeCluster.options.chunkedLoading;
        activeCluster.options.chunkedLoading = false;
        activeCluster.addLayers(nextChargerMarkers);
        activeCluster.removeLayers(previousClusterMarkers);
        activeCluster.options.chunkedLoading = wasChunkedLoading;
      }
    }
    nextStandaloneMarkers.forEach((marker) => markersRef.current.addLayer(marker));
    window.requestAnimationFrame(() => {
      const activeMap = mapRef.current;
      if (activeMap) activeMap.fire("moveend");
    });
  }, [
    startCoord,
    destCoord,
    superchargers,
    chargingStops,
    departure,
    modelName,
    packKWh,
    carMaxKwOverride,
    statusTick,
    showDrafts,
    waypoints,
    routeChargersOnly,
    favoriteChargerIds,
    winterSportsMode,
    holidayPeriodMode,
    statusColors,
    markerSize,
    displayCurrency,
    convertSystemCurrency,
  ]);
  // Markeer de goedkoopste en duurste actuele kWh-tarieven. Vergelijk altijd
  // omgerekend naar EUR, zodat locaties met verschillende landvaluta eerlijk worden vergeleken.
  useEffect(() => {
    let cancelled = false;
    const updatePriceHighlights = async () => {
      const group = priceHighlightRef.current;
      group.clearLayers();
      const now = new Date();
      const candidates = superchargers
        .filter((charger) => {
          if (
            !isVisibleOnMap(charger) ||
            charger.published === false ||
            !Number.isFinite(charger.lat) ||
            !Number.isFinite(charger.lng)
          )
            return false;
          const status = getChargerStatus(charger);
          if (
            [
              "Gesloten",
              "Permanent gesloten",
              "Tijdelijk gesloten",
              "Langdurig gesloten",
              "Niet beschikbaar",
              "In aanbouw",
              "Vergunning aangevraagd",
            ].includes(status)
          )
            return false;
          return getCurrentKwhPrice(charger.priceBlocks, charger.pricePerKwh, now) !== null;
        })
        .map((charger) => ({
          charger,
          price: getCurrentKwhPrice(charger.priceBlocks, charger.pricePerKwh, now) as number,
          currency: /^[A-Z]{3}$/.test((charger.priceCurrency ?? "EUR").trim().toUpperCase())
            ? (charger.priceCurrency ?? "EUR").trim().toUpperCase()
            : "EUR",
        }));
      if (!candidates.length) return;
      const currencies = Array.from(new Set(candidates.map((item) => item.currency)));
      const rates = new Map<string, number>();
      await Promise.all(
        currencies.map(async (currency) => {
          try {
            rates.set(currency, (await getCurrencyToEurRate(currency)).rate);
          } catch {
            /* onbekende koers niet vergelijken */
          }
        }),
      );
      if (cancelled) return;
      const comparable = candidates
        .filter((item) => rates.has(item.currency))
        .map((item) => ({ ...item, eurPrice: item.price * rates.get(item.currency)! }));
      if (!comparable.length) return;
      // Met één prijsvergelijkbare locatie is er geen vergelijking mogelijk.
      // Als alle locaties hetzelfde tarief hebben, markeren we ook niets.
      if (comparable.length < 2) return;
      const minPrice = Math.min(...comparable.map((item) => item.eurPrice));
      const maxPrice = Math.max(...comparable.map((item) => item.eurPrice));
      if (Math.abs(maxPrice - minPrice) < 0.000001) return;

      const cheapest = comparable.filter((item) => Math.abs(item.eurPrice - minPrice) < 0.000001);
      const mostExpensive = comparable.filter(
        (item) => Math.abs(item.eurPrice - maxPrice) < 0.000001,
      );
      const addPriceMarker = (charger: Supercharger, kind: "cheap" | "expensive") => {
        const isCheap = kind === "cheap";
        const label = isCheap
          ? "Goedkoopste Supercharger in prijs"
          : "Duurste Supercharger in prijs";
        const color = isCheap ? "#15803d" : "#b91c1c";
        const glyph = isCheap ? "€↓" : "€↑";
        const marker = L.marker([charger.lat, charger.lng], {
          icon: L.divIcon({
            className: "tn-price-marker",
            html: `<div style="width:28px;height:28px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:${color};border:2px solid #fff;box-shadow:0 2px 7px rgba(0,0,0,.4);color:#fff;font:800 12px system-ui;white-space:nowrap">${glyph}</div>`,
            iconSize: [28, 28],
            iconAnchor: [14, 14],
          }),
          keyboard: true,
          riseOnHover: true,
        });
        marker.bindPopup(`<div style="font:600 13px system-ui;padding:2px 4px">${label}</div>`);
        group.addLayer(marker);
      };
      cheapest.forEach(({ charger }) => addPriceMarker(charger, "cheap"));
      mostExpensive.forEach(({ charger }) => addPriceMarker(charger, "expensive"));
    };
    void updatePriceHighlights();
    return () => {
      cancelled = true;
    };
  }, [superchargers, statusTick]);

  // Draai de kaart tijdens navigatie wanneer rijrichting boven is ingeschakeld.

  // Teken uitsluitend filesegmenten die de routeprovider op deze route teruggeeft.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    try {
      if (routeRef.current) {
        map.removeLayer(routeRef.current);
        routeRef.current = null;
      }
      routeVariantsRef.current.clearLayers();
      trafficLayerRef.current.clearLayers();

      const drawTraffic = (r: RouteResult) => {
        const segments = r.trafficSegments ?? [];
        if (segments.length === 0) return;
        let worst: { lat: number; lng: number } | null = null;
        let worstLen = 0;
        for (const seg of segments) {
          const slice = r.coordinates.slice(seg.startIndex, seg.endIndex + 1);
          if (slice.length < 2) continue;
          const latLngs = slice.map(([lng, lat]) => [lat, lng] as L.LatLngExpression);
          const fileLine = L.polyline(latLngs, {
            color: seg.severity === "jam" ? "#dc2626" : "#f59e0b",
            weight: 7,
            opacity: 0.85,
            smoothFactor: 1,
          });
          const fileTitle = seg.severity === "jam" ? "File" : "Langzaam verkeer";
          const fileDelay = Math.max(1, Math.round(seg.delayMin ?? 1));
          fileLine.bindPopup(
            `<div style="font:13px system-ui;min-width:170px"><strong>${fileTitle}</strong><br/>Geschatte extra reistijd: <strong>+${fileDelay} min</strong><br/><span style="color:#64748b">TomTom verkeersmeting op deze route</span></div>`,
          );
          trafficLayerRef.current.addLayer(fileLine);
          const mid = slice[Math.floor(slice.length / 2)];
          trafficLayerRef.current.addLayer(
            L.marker([mid[1], mid[0]], {
              icon: L.divIcon({
                className: "",
                html: `<div style="background:${seg.severity === "jam" ? "#dc2626" : "#d97706"};color:#fff;border-radius:9999px;padding:3px 8px;font:700 11px system-ui;box-shadow:0 1px 4px rgba(0,0,0,.4);white-space:nowrap">${seg.severity === "jam" ? "🚗 File" : "⚠️ Traag"} · +${fileDelay} min</div>`,
                iconSize: [112, 22],
                iconAnchor: [56, 26],
              }),
            }).bindPopup(fileLine.getPopup()!),
          );
          if (seg.severity === "jam" && slice.length > worstLen) {
            worstLen = slice.length;
            const mid = slice[Math.floor(slice.length / 2)];
            worst = { lat: mid[1], lng: mid[0] };
          }
        }
        if (worst) {
          const w = worst as { lat: number; lng: number };
          trafficLayerRef.current.addLayer(
            L.marker([w.lat, w.lng], {
              icon: L.divIcon({
                className: "",
                html: '<div style="background:#dc2626;color:#fff;border-radius:9999px;padding:3px 8px;font:600 11px system-ui;box-shadow:0 1px 4px rgba(0,0,0,.4);white-space:nowrap">🚗 File</div>',
                iconSize: [60, 22],
                iconAnchor: [30, 26],
              }),
              interactive: false,
            }),
          );
        }
      };

      const variantEntries = Object.entries(routeVariants || {}).filter(
        (entry): entry is [string, RouteResult] => !!entry[1],
      );
      if (variantEntries.length > 1) {
        variantEntries.forEach(([type, variantRoute]) => {
          const selected = type === selectedRouteType;
          const style = {
            color: selected ? "#3b82f6" : "#94a3b8",
            weight: selected ? 5 : 3,
            opacity: selected ? 0.95 : 0.55,
            smoothFactor: 1,
          };
          const routeGroup = L.layerGroup();
          const ferry = variantRoute.ferrySegments ?? [];
          let cursor = 0;
          for (const crossing of ferry) {
            const roadBefore = variantRoute.coordinates.slice(cursor, crossing.startIndex + 1);
            if (roadBefore.length > 1)
              routeGroup.addLayer(
                L.polyline(
                  roadBefore.map(([lng, lat]) => [lat, lng] as L.LatLngExpression),
                  style,
                ),
              );
            const seaLeg = variantRoute.coordinates.slice(
              crossing.startIndex,
              crossing.endIndex + 1,
            );
            if (seaLeg.length > 1)
              routeGroup.addLayer(
                L.polyline(
                  seaLeg.map(([lng, lat]) => [lat, lng] as L.LatLngExpression),
                  {
                    color: selected ? "#0ea5e9" : "#94a3b8",
                    weight: selected ? 5 : 3,
                    opacity: selected ? 1 : 0.6,
                    dashArray: "10 9",
                    lineCap: "round",
                    smoothFactor: 0,
                  },
                ),
              );
            cursor = crossing.endIndex;
          }
          const roadAfter = variantRoute.coordinates.slice(cursor);
          if (roadAfter.length > 1)
            routeGroup.addLayer(
              L.polyline(
                roadAfter.map(([lng, lat]) => [lat, lng] as L.LatLngExpression),
                style,
              ),
            );
          if (ferry.length === 0)
            routeGroup.addLayer(
              L.polyline(
                variantRoute.coordinates.map(([lng, lat]) => [lat, lng] as L.LatLngExpression),
                style,
              ),
            );
          routeVariantsRef.current.addLayer(routeGroup);
          if (selected) routeRef.current = routeGroup;
        });

        const selectedRoute = routeVariants?.[selectedRouteType || ""] || route;
        if (selectedRoute) drawTraffic(selectedRoute);
        if (selectedRoute && selectedRoute.coordinates.length > 0 && !isNavigating) {
          const bounds = L.latLngBounds(
            selectedRoute.coordinates.map(([lng, lat]) => [lat, lng] as L.LatLngExpression),
          );
          map.fitBounds(bounds, { padding: [40, 40], maxZoom: 13 });
        }
        return;
      }

      if (route && route.coordinates.length > 0) {
        const roadStyle = {
          color: "#3b82f6",
          weight: 4,
          opacity: 0.85,
          smoothFactor: 1,
        };
        const routeGroup = L.layerGroup().addTo(map);
        const ferry = route.ferrySegments ?? [];
        let cursor = 0;
        for (const crossing of ferry) {
          const roadBefore = route.coordinates.slice(cursor, crossing.startIndex + 1);
          if (roadBefore.length > 1)
            routeGroup.addLayer(
              L.polyline(
                roadBefore.map(([lng, lat]) => [lat, lng] as L.LatLngExpression),
                roadStyle,
              ),
            );
          const seaLeg = route.coordinates.slice(crossing.startIndex, crossing.endIndex + 1);
          if (seaLeg.length > 1)
            routeGroup.addLayer(
              L.polyline(
                seaLeg.map(([lng, lat]) => [lat, lng] as L.LatLngExpression),
                {
                  color: "#0ea5e9",
                  weight: 5,
                  opacity: 1,
                  dashArray: "10 9",
                  lineCap: "round",
                  smoothFactor: 0,
                },
              ),
            );
          cursor = crossing.endIndex;
        }
        const roadAfter = route.coordinates.slice(cursor);
        if (roadAfter.length > 1)
          routeGroup.addLayer(
            L.polyline(
              roadAfter.map(([lng, lat]) => [lat, lng] as L.LatLngExpression),
              roadStyle,
            ),
          );
        if (ferry.length === 0)
          routeGroup.addLayer(
            L.polyline(
              route.coordinates.map(([lng, lat]) => [lat, lng] as L.LatLngExpression),
              roadStyle,
            ),
          );
        routeRef.current = routeGroup;
        drawTraffic(route);
        const bounds = L.latLngBounds(
          route.coordinates.map(([lng, lat]) => [lat, lng] as L.LatLngExpression),
        );
        if (route.coordinates.length > 1 && !isNavigating)
          map.fitBounds(bounds, { padding: [40, 40], maxZoom: 13 });
      }
    } catch {
      /* ignore route rendering errors */
    }
  }, [route, routeVariants, selectedRouteType, isNavigating]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!isNavigating || !currentPosition) {
      if (currentMarkerRef.current) {
        map.removeLayer(currentMarkerRef.current);
        currentMarkerRef.current = null;
      }
      return;
    }
    const position: L.LatLngExpression = [currentPosition.lat, currentPosition.lng];
    const icon = currentPositionIcon(heading);
    if (!currentMarkerRef.current) {
      currentMarkerRef.current = L.marker(position, {
        icon,
        interactive: false,
        keyboard: false,
        zIndexOffset: 10000,
      }).addTo(map);
    } else {
      currentMarkerRef.current.setLatLng(position);
      currentMarkerRef.current.setIcon(icon);
    }
  }, [currentPosition, heading, isNavigating]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isNavigating || !currentPosition) return;
    const now = Date.now();
    if (now < followPausedUntilRef.current || now - lastAutoPanRef.current < 80) return;
    lastAutoPanRef.current = now;

    const targetZoom = 16;
    if (map.getZoom() < 14) {
      map.setView([currentPosition.lat, currentPosition.lng], targetZoom, {
        animate: true,
        duration: 1.2,
      });
    } else {
      // GPS itself is interpolated; another overlapping Leaflet animation causes jitter.
      map.panTo([currentPosition.lat, currentPosition.lng], { animate: false });
    }
  }, [currentPosition, isNavigating]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusCoord) return;
    map.flyTo([focusCoord.lat, focusCoord.lng], Math.max(map.getZoom(), 13), { duration: 0.9 });
  }, [focusCoord]);

  return (
    <div
      className={
        fullscreenActive
          ? "fixed inset-0 z-[5000] h-[100dvh] w-screen overflow-hidden bg-slate-950"
          : "relative h-full min-h-[400px] w-full overflow-hidden"
      }
      style={{ zIndex: fullscreenActive ? 5000 : 0 }}
    >
      \n{" "}
      <style>{`
        @keyframes tn-price-ring-pulse { 0%,100% { stroke-opacity: .95; stroke-width: 4px; } 50% { stroke-opacity: .3; stroke-width: 8px; } }
        .tn-price-ring-cheapest, .tn-price-ring-expensive { animation: tn-price-ring-pulse 1.6s ease-in-out infinite; }
      `}</style>
      <div className="absolute left-3 top-3 z-[1100] w-[min(360px,calc(100%-24px))]">
        {!mapSearchOpen ? (
          <button
            type="button"
            onClick={() => {
              setMapSearchOpen(true);
              setMapSearchError("");
            }}
            aria-label="Zoeken op de kaart"
            title="Zoeken op de kaart"
            className="group flex h-11 w-11 items-center justify-center rounded-2xl border border-white/15 bg-slate-950/80 text-cyan-100 shadow-[0_8px_28px_rgba(0,0,0,.38)] backdrop-blur-xl transition-all duration-200 hover:scale-105 hover:border-cyan-300/40 hover:bg-slate-900/95 hover:text-cyan-300"
          >
            <svg
              width="21"
              height="21"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            >
              <circle cx="10.8" cy="10.8" r="6.8" />
              <path d="m16 16 5 5" />
            </svg>
          </button>
        ) : (
          <div className="rounded-xl border border-slate-200 bg-white/95 p-2 shadow-xl backdrop-blur">
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                const query = mapSearchQuery.trim();
                if (!query) return;
                setMapSearchLoading(true);
                setMapSearchError("");
                setMapSearchResults([]);
                try {
                  const normalized = query.toLocaleLowerCase("nl-NL");
                  const localMatches = superchargers
                    .filter(
                      (charger) =>
                        isVisibleOnMap(charger) &&
                        [charger.name, charger.city, charger.province, charger.country].some(
                          (value) => value?.toLocaleLowerCase("nl-NL").includes(normalized),
                        ),
                    )
                    .slice(0, 8);
                  if (localMatches.length) {
                    setMapSearchResults(
                      localMatches.map((charger) => ({
                        label: [charger.name, charger.city, charger.country]
                          .filter(Boolean)
                          .join(" · "),
                        lat: charger.lat,
                        lng: charger.lng,
                        kind: "charger" as const,
                      })),
                    );
                  } else {
                    const response = await fetch(
                      `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=${encodeURIComponent(query)}`,
                      { headers: { Accept: "application/json" } },
                    );
                    if (!response.ok) throw new Error("Zoeken is momenteel niet beschikbaar.");
                    const results = (await response.json()) as Array<{
                      display_name?: string;
                      lat?: string;
                      lon?: string;
                    }>;
                    const places = results
                      .filter(
                        (item) =>
                          item.display_name &&
                          Number.isFinite(Number(item.lat)) &&
                          Number.isFinite(Number(item.lon)),
                      )
                      .map((item) => ({
                        label: item.display_name!,
                        lat: Number(item.lat),
                        lng: Number(item.lon),
                        kind: "place" as const,
                      }));
                    if (!places.length)
                      setMapSearchError("Geen locaties gevonden. Probeer een andere zoekterm.");
                    else setMapSearchResults(places);
                  }
                } catch (error) {
                  setMapSearchError(error instanceof Error ? error.message : "Zoeken is mislukt.");
                } finally {
                  setMapSearchLoading(false);
                }
              }}
              className="flex items-center gap-2"
            >
              <svg
                width="19"
                height="19"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <circle cx="10.8" cy="10.8" r="6.8" />
                <path d="m16 16 5 5" />
              </svg>
              <input
                autoFocus
                value={mapSearchQuery}
                onChange={(event) => setMapSearchQuery(event.target.value)}
                placeholder="Zoek een plaats of Supercharger…"
                aria-label="Zoek een plaats of Supercharger"
                className="min-w-0 flex-1 bg-transparent py-2 text-sm text-slate-900 outline-none placeholder:text-slate-500"
              />
              <button
                type="button"
                onClick={() => {
                  setMapSearchOpen(false);
                  setMapSearchResults([]);
                  setMapSearchError("");
                }}
                aria-label="Zoeken sluiten"
                className="rounded-lg px-2 py-1 text-lg text-slate-500 hover:bg-slate-100"
              >
                ×
              </button>
              <button
                type="submit"
                disabled={mapSearchLoading || !mapSearchQuery.trim()}
                aria-label="Zoeken"
                className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                {mapSearchLoading ? "…" : "Zoek"}
              </button>
            </form>
            {mapSearchError && (
              <div className="px-2 pb-1 text-xs text-red-600">{mapSearchError}</div>
            )}
            {mapSearchResults.length > 0 && (
              <div className="mt-1 max-h-56 overflow-y-auto border-t border-slate-200 pt-1">
                {mapSearchResults.map((result, index) => (
                  <button
                    key={`${result.kind}-${index}-${result.lat}-${result.lng}`}
                    type="button"
                    onClick={() => {
                      mapRef.current?.flyTo(
                        [result.lat, result.lng],
                        result.kind === "charger" ? 14 : 12,
                        { duration: 1.1 },
                      );
                      if (result.kind === "charger") {
                        const match = superchargers.find(
                          (charger) => charger.lat === result.lat && charger.lng === result.lng,
                        );
                        if (match)
                          window.setTimeout(() => {
                            const marker = [
                              ...(clusterRef.current?.getLayers() ?? []),
                              ...markersRef.current.getLayers(),
                            ].find(
                              (layer) =>
                                layer instanceof L.Marker &&
                                (layer as L.Marker).getLatLng().lat === result.lat &&
                                (layer as L.Marker).getLatLng().lng === result.lng,
                            ) as L.Marker | undefined;
                            marker?.openPopup();
                          }, 700);
                      }
                      setMapSearchOpen(false);
                      setMapSearchResults([]);
                    }}
                    className="block w-full rounded-lg px-3 py-2 text-left text-xs text-slate-800 hover:bg-slate-100"
                  >
                    {result.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {isNavigating && (
        <div
          className="pointer-events-none absolute right-3 top-3 z-[1100] flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-slate-950/75 shadow-lg backdrop-blur-md"
          aria-label={headingUp ? "Kaart draait mee met rijrichting" : "Noord boven"}
        >
          <div className="relative flex h-8 w-8 items-center justify-center">
            <span className="absolute top-0 text-[9px] font-black text-white">N</span>
            <div
              className="absolute top-[7px] h-[17px] w-[2px] rounded-full bg-white"
              style={{
                transform: `rotate(${headingUp && typeof heading === "number" ? heading : 0}deg)`,
                transformOrigin: "50% 100%",
              }}
            />
            <div
              className="absolute top-[6px] h-0 w-0 border-x-[4px] border-b-[7px] border-x-transparent border-b-red-500"
              style={{
                transform: `rotate(${headingUp && typeof heading === "number" ? heading : 0}deg)`,
                transformOrigin: "50% 100%",
              }}
            />
            <div className="absolute bottom-0 h-1.5 w-1.5 rounded-full bg-white" />
          </div>
        </div>
      )}
      {isNavigating && (
        <button
          type="button"
          onClick={() => setFullscreen((value) => !value)}
          aria-label="Kaart fullscreen"
          title="Kaart fullscreen"
          className="absolute right-3 top-3 z-[1000] rounded-lg border border-slate-300/70 bg-white/95 px-3 py-2 text-sm font-semibold text-slate-800 shadow-lg hover:bg-white"
        >
          ⛶ Fullscreen
        </button>
      )}
      <div
        ref={mapContainerRef}
        className="absolute"
        style={{
          width: "100%",
          height: "100%",
          left: "0",
          top: "0",
        }}
      />
    </div>
  );
}
