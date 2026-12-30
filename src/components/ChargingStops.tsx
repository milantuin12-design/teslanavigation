import { useEffect, useState } from "react";
import {
  Zap,
  BatteryCharging,
  MapPin,
  Gauge,
  Clock,
  Ban,
  Mountain,
  Thermometer,
  Wind,
  CloudRain,
  Car,
  Flag,
  Route as RouteIcon,
} from "lucide-react";
import type { ChargingStop, RouteResult, Supercharger } from "@/lib/tesla-types";
import type { RouteWeather } from "@/lib/energy";
import { getChargeCurvePoints, parseMaxSpeed, v2SpeedKw } from "@/lib/tesla-utils";
import { getTrafficForecastAt, isSnowRegion } from "@/lib/traffic-forecast";
import { getOpenStalls } from "@/lib/tesla-utils";
import { estimateChargingCost } from "@/lib/charging-cost";
import { useCurrencyContext } from "@/lib/system-currency";

interface ChargingStopsProps {
  stops: ChargingStop[];
  allChargers?: Supercharger[];
  holidayMode?: boolean;
  winterSportsMode?: boolean;
  totalDistanceKm: number | null;
  onBatteryChange?: (index: number, newBatteryAfter: number) => void;
  onRemoveCharger?: (index: number) => void;
  onArrivalChange?: (index: number, arrivalPercent: number) => void;
  departure?: Date;
  route?: RouteResult | null;
  packKWh?: number;
  consumptionKWh100?: number | null;
  arrivalPercent?: number | null;
  weather?: RouteWeather | null;
  elevation?: number[] | null;
  liveTraffic?: boolean;
  ccsBlocked?: boolean;
  showTrailer?: boolean;
  restMin?: number;
  modelName?: string;
  carMaxKwOverride?: number;
  requireAccessibleStalls?: boolean;
  whatIf?: {
    minus5: { reachable: boolean; arrivalPercent: number; stops: number };
    plus5: { reachable: boolean; arrivalPercent: number; stops: number };
  };
  ferrySchedule?: {
    departurePort: string;
    arrivalPort: string;
    operator: string;
    vessel: string;
    departure: Date;
    arrival: Date;
    waitMinutes: number;
    sailingMinutes: number;
    priceFromEuro: number | null;
  } | null;
}

function isWeekend(d: Date) {
  const day = d.getDay();
  return day === 0 || day === 6;
}

function batteryPreheatMinutes(tempC: number | null | undefined): number | null {
  if (tempC == null || !Number.isFinite(tempC)) return null;
  if (tempC <= -15) return 55;
  if (tempC <= -10) return 50;
  if (tempC <= -5) return 40;
  if (tempC <= 0) return 35;
  if (tempC <= 5) return 30;
  if (tempC <= 10) return 25;
  if (tempC <= 15) return 20;
  if (tempC <= 20) return 12;
  return 5;
}

export function parkingCost(stop: ChargingStop, at?: Date, rates: EuroRates = {}): number | null {
  const c = stop.charger;
  if (!c.parkingFee) return null;
  if (Array.isArray(c.parkingBlocks) && c.parkingBlocks.length > 0) {
    const duration = Math.max(0, stop.chargeDurationMin);
    // If any block has an upper boundary, exactly one duration tier applies.
    if (c.parkingBlocks.some((block) => block.untilMinutes !== undefined)) {
      const tier = [...c.parkingBlocks]
        .sort((a, b) => a.afterMinutes - b.afterMinutes)
        .find(
          (block) =>
            duration > block.afterMinutes &&
            (block.untilMinutes == null || duration <= block.untilMinutes),
        );
      if (!tier || tier.amount <= 0) return 0;
      return convertToEuro(tier.amount, tier.currency || "EUR", rates);
    }
    let totalEuro = 0;
    for (const block of c.parkingBlocks) {
      if (block.amount <= 0 || duration <= block.afterMinutes) continue;
      const raw =
        block.durationMinutes <= 0
          ? block.amount
          : block.repeat
            ? Math.ceil(Math.max(0, duration - block.afterMinutes) / block.durationMinutes) *
              block.amount
            : block.amount;
      const converted = convertToEuro(raw, block.currency || "EUR", rates);
      if (converted === null) return null;
      totalEuro += converted;
    }
    return totalEuro;
  }
  // "alleen weekend" in de notitie/piekuren: doordeweeks gratis.
  const weekendOnly =
    /weekend/i.test(`${c.peakHours ?? ""} ${c.notes ?? ""}`) &&
    /park/i.test(`${c.peakHours ?? ""} ${c.notes ?? ""}`);
  if (weekendOnly && at && !isWeekend(at)) return 0;
  if (typeof c.parkingFeeAmount === "number" && c.parkingFeeAmount > 0) return c.parkingFeeAmount;
  const free = c.parkingFreeMinutes ?? 0;
  const perMin = c.parkingPerMinutes ?? 0;
  const perEuro = c.parkingPerEuro ?? 0;
  if (perMin > 0 && perEuro > 0) {
    const billable = Math.max(0, stop.chargeDurationMin - free);
    return Math.ceil(billable / perMin) * perEuro;
  }
  return null;
}

/** Kiest het geldende kWh-tarief op het laadmoment: tijdsblokken hebben voorrang. */
export function activePricePerKwh(stop: ChargingStop, at?: Date): number | null {
  const blocks = stop.charger.priceBlocks;
  if (at && Array.isArray(blocks) && blocks.length > 0) {
    const day = at.getDay(); // 0 = zo
    const mins = at.getHours() * 60 + at.getMinutes();
    const dayMatch = (d?: string) => {
      const s = (d ?? "").toLowerCase();
      if (!s || s.includes("dagelijks") || s.includes("daily")) return true;
      if (s.includes("weekend")) return day === 0 || day === 6;
      if (s.includes("ma-vr") || s.includes("weekdag")) return day >= 1 && day <= 5;
      return true;
    };
    for (const b of blocks) {
      if (b.type === "power" || !dayMatch(b.days)) continue;
      const from = b.from
        ? parseInt(b.from.slice(0, 2), 10) * 60 + parseInt(b.from.slice(3, 5) || "0", 10)
        : 0;
      const to = b.to
        ? parseInt(b.to.slice(0, 2), 10) * 60 + parseInt(b.to.slice(3, 5) || "0", 10)
        : 1439;
      if (mins >= from && mins < to && typeof b.pricePerKwh === "number" && b.pricePerKwh >= 0)
        return b.pricePerKwh;
    }
    return null;
  }
  const price = stop.charger.pricePerKwh;
  return typeof price === "number" && Number.isFinite(price) && price >= 0 ? price : null;
}

function chargingCost(stop: ChargingStop, at?: Date): number | null {
  const price = activePricePerKwh(stop, at);
  if (price === null) return null;
  const kwh = stop.energyChargedKWh ?? 0;
  if (kwh <= 0) return null;
  return kwh * price;
}

const euro = (n: number) => `€ ${n.toFixed(2).replace(".", ",")}`;
type EuroRates = Record<string, number>;
const convertToEuro = (
  amount: number,
  currency: string | undefined,
  rates: EuroRates,
): number | null => {
  const code = (currency || "EUR").trim().toUpperCase();
  if (!Number.isFinite(amount)) return null;
  if (amount === 0) return 0;
  if (code === "EUR") return amount;
  const rate = rates[code];
  return Number.isFinite(rate) && rate > 0 ? amount * rate : null;
};
const euroEquivalent = (amount: number, currency: string | undefined, rates: EuroRates) => {
  const converted = convertToEuro(amount, currency, rates);
  return converted === null || (currency || "EUR").toUpperCase() === "EUR"
    ? ""
    : ` → ${euro(converted)}`;
};
const localCurrency = (n: number, currency?: string) =>
  new Intl.NumberFormat("nl-NL", { style: "currency", currency: currency ?? "EUR" }).format(n);
const dur = (min: number) =>
  min >= 60 ? `${Math.floor(min / 60)}u${min % 60 ? ` ${min % 60}m` : ""}` : `${min}m`;
const time = (d: Date) => d.toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" });

/** Klimmen/dalen tussen twee posities (km) op basis van het gelijkmatig gesamplede hoogteprofiel. */
function climb(
  profile: number[] | null | undefined,
  totalKm: number,
  fromKm: number,
  toKm: number,
) {
  if (!profile || profile.length < 2 || totalKm <= 0) return null;
  const n = profile.length - 1;
  const a = Math.max(0, Math.min(n, Math.round((fromKm / totalKm) * n)));
  const b = Math.max(0, Math.min(n, Math.round((toKm / totalKm) * n)));
  let up = 0;
  let down = 0;
  for (let i = a + 1; i <= b; i++) {
    const d = profile[i] - profile[i - 1];
    if (d > 0) up += d;
    else down -= d;
  }
  return { up: Math.round(up), down: Math.round(down) };
}

function LegRow({
  fromLabel,
  toLabel,
  km,
  kWh,
  rangeKm,
  from,
  to,
  climbInfo,
  temperatureC,
  segmentWeather,
}: {
  fromLabel: string;
  toLabel: string;
  km: number;
  kWh: number | null;
  rangeKm: number | null;
  from: number;
  to: number;
  climbInfo: { up: number; down: number } | null;
  temperatureC: number | null;
  segmentWeather?: { windMs: number; precipitationMm: number; snowfallCm: number } | null;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-dashed border-white/10 px-3 py-2 text-[11px] text-slate-400">
      <span className="flex items-center gap-1 text-slate-300">
        <RouteIcon size={11} />
        {fromLabel} → {toLabel}
      </span>
      <span>{Math.round(km)} km</span>
      {segmentWeather && (
        <span className="flex items-center gap-1">
          <Wind size={11} />
          {segmentWeather.windMs.toFixed(0)} m/s
        </span>
      )}
      {segmentWeather && segmentWeather.precipitationMm > 0 && (
        <span className="flex items-center gap-1">
          <CloudRain size={11} />
          {segmentWeather.precipitationMm.toFixed(1)} mm
        </span>
      )}
      {segmentWeather && segmentWeather.snowfallCm > 0 && (
        <span>❄ {segmentWeather.snowfallCm.toFixed(1)} cm</span>
      )}
      {temperatureC !== null && (
        <span className="flex items-center gap-1 text-amber-300">
          <Thermometer size={11} />
          {temperatureC.toFixed(1)}°C
        </span>
      )}
      {kWh !== null && <span className="text-emerald-300">⚡ {kWh.toFixed(1)} kWh</span>}
      <span>
        🔋 {from}% → {to}%
      </span>
      {climbInfo && (
        <span className="flex items-center gap-1">
          <Mountain size={11} />↑{climbInfo.up} m ↓{climbInfo.down} m
        </span>
      )}
      {rangeKm !== null && <span className="text-blue-300">bereik ± {rangeKm} km</span>}
    </div>
  );
}

export default function ChargingStops({
  stops,
  allChargers = [],
  holidayMode = false,
  winterSportsMode = false,
  totalDistanceKm,
  onBatteryChange,
  onRemoveCharger,
  onArrivalChange,
  departure,
  route,
  packKWh,
  consumptionKWh100,
  arrivalPercent,
  weather,
  elevation,
  liveTraffic,
  ccsBlocked,
  showTrailer,
  restMin = 0,
  modelName = "Model 3 Long Range AWD",
  carMaxKwOverride,
  requireAccessibleStalls = false,
  whatIf,
  ferrySchedule,
}: ChargingStopsProps) {
  const { format: formatSystemCurrency } = useCurrencyContext();
  const money = (amount: number, sourceCurrency = "EUR") =>
    formatSystemCurrency(amount, sourceCurrency) ?? "Informatie is niet beschikbaar";
  const [eurRates, setEurRates] = useState<EuroRates>({});
  useEffect(() => {
    let active = true;
    const currencies = [
      ...new Set(
        stops
          .flatMap((stop) => [
            stop.charger.priceCurrency || "EUR",
            ...(stop.charger.priceBlocks ?? []).map(() => stop.charger.priceCurrency || "EUR"),
            ...(stop.charger.parkingBlocks ?? []).map((block) => block.currency || "EUR"),
          ])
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
        const endpoints = [
          `https://api.frankfurter.dev/v1/latest?base=${encodeURIComponent(code)}&symbols=EUR`,
          `https://api.frankfurter.app/latest?from=${encodeURIComponent(code)}&to=EUR`,
        ];
        for (const endpoint of endpoints) {
          try {
            const response = await fetch(endpoint, { cache: "no-store" });
            if (!response.ok) continue;
            const data = (await response.json()) as { rates?: { EUR?: number } };
            const rate = Number(data?.rates?.EUR);
            if (Number.isFinite(rate) && rate > 0) return [code, rate] as const;
          } catch {
            /* probeer de reservekoersbron */
          }
        }
        return null;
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
  }, [stops]);
  const start = departure ?? new Date();
  const total = route?.totalDistanceKm ?? totalDistanceKm ?? 0;
  const k100 = consumptionKWh100 && consumptionKWh100 > 0 ? consumptionKWh100 : null;
  const fullRange = k100 && packKWh ? Math.round((packKWh / k100) * 100) : null;
  const totalKWh = k100 ? (total / 100) * k100 : null;
  const totalClimb = climb(elevation, total, 0, total);
  const totalChargeMin = stops.reduce((s, x) => s + x.chargeDurationMin, 0);
  const stopCosts = stops.map((stop) => {
    const at = new Date(start.getTime() + (stop.etaMinFromStart ?? 0) * 60000);
    const estimate = estimateChargingCost(stop, at, modelName, packKWh, carMaxKwOverride);
    const chargeCurrency = estimate?.currency ?? stop.charger.priceCurrency ?? "EUR";
    const chargeAmount = estimate?.amount ?? chargingCost(stop, at);
    const charge =
      chargeAmount !== null ? convertToEuro(chargeAmount, chargeCurrency, eurRates) : null;
    const parking = parkingCost(stop, at, eurRates);
    const parkingKnown = !stop.charger.parkingFee || parking !== null;
    return {
      charge,
      parking,
      known: charge !== null && parkingKnown,
      originalCharge: chargeAmount,
      chargeCurrency,
    };
  });
  const allCostsKnown = stops.length > 0 && stopCosts.every((cost) => cost.known);
  const knownStopCosts = stopCosts
    .map((cost, index) => ({
      ...cost,
      index,
      total:
        cost.charge !== null && (!stops[index].charger.parkingFee || cost.parking !== null)
          ? cost.charge + (cost.parking ?? 0)
          : null,
    }))
    .filter((cost): cost is typeof cost & { total: number } => cost.total !== null);
  const cheapestStopIndex = knownStopCosts.length
    ? knownStopCosts.reduce((best, item) => (item.total < best.total ? item : best)).index
    : -1;
  const totalChargingCost = stopCosts.reduce((sum, cost) => sum + (cost.charge ?? 0), 0);
  const totalParkingCost = stopCosts.reduce((sum, cost) => sum + (cost.parking ?? 0), 0);
  const chargingCostsKnown = stopCosts.every((cost) => cost.charge !== null);
  const parkingCostsKnown = stopCosts.every(
    (cost, index) => !stops[index].charger.parkingFee || cost.parking !== null,
  );
  const totalCost = totalChargingCost + totalParkingCost;
  const arrivalTime = route
    ? new Date(start.getTime() + (route.totalTimeMin + totalChargeMin + restMin) * 60000)
    : null;

  if (totalDistanceKm === null || !route) {
    if (stops.length === 0) return null;
  }

  const summary = route && (
    <div className="rounded-2xl border border-white/10 bg-gradient-to-br from-slate-800/80 via-slate-900/80 to-blue-950/40 p-3 shadow-lg animate-fade-in">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Route-overzicht
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[10px] font-semibold text-emerald-300">
          ✓ Route is mogelijk
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-lg bg-white/5 p-2">
          <div className="text-slate-400">Afstand</div>
          <div className="text-sm font-semibold text-white">{Math.round(total)} km</div>
        </div>
        <div className="rounded-lg bg-white/5 p-2">
          <div className="text-slate-400">Aankomst</div>
          <div className="text-sm font-semibold text-white">
            {arrivalTime ? time(arrivalTime) : "–"}
            {typeof arrivalPercent === "number" ? ` · ${arrivalPercent}%` : ""}
          </div>
        </div>
        <div className="rounded-lg bg-white/5 p-2">
          <div className="text-slate-400">Verbruik</div>
          <div className="text-sm font-semibold text-emerald-300">
            {totalKWh !== null ? `${totalKWh.toFixed(0)} kWh` : "–"}
            {k100 ? (
              <span className="text-[11px] font-normal text-slate-400">
                {" "}
                · {k100.toFixed(1)}/100km
              </span>
            ) : null}
          </div>
        </div>
        <div className="rounded-lg bg-white/5 p-2">
          <div className="text-slate-400">Actieradius nu</div>
          <div className="text-sm font-semibold text-blue-300">
            {fullRange !== null ? `${fullRange} km` : "–"}
            <span className="text-[11px] font-normal text-slate-400"> bij 100%</span>
          </div>
        </div>
        <div className="rounded-lg bg-white/5 p-2">
          <div className="text-slate-400">Laden</div>
          <div className="text-sm font-semibold text-white">
            {stops.length} stop{stops.length === 1 ? "" : "s"} · {dur(totalChargeMin)}
          </div>
        </div>
        <div className="rounded-lg bg-white/5 p-2">
          <div className="text-slate-400">Kosten</div>
          <div className="text-sm font-semibold text-white">
            {allCostsKnown ? money(totalCost) : "onbekend"}
          </div>
        </div>
      </div>
      <div className="mt-2 rounded-lg border border-white/10 bg-black/10 p-2 text-[11px]">
        <div className="mb-1 font-semibold text-slate-300">Kostenraming van alle laadstops</div>
        <div className="flex justify-between gap-3">
          <span className="text-slate-400">Elektriciteit laden</span>
          <strong className="text-white">
            {chargingCostsKnown ? money(totalChargingCost) : "gedeeltelijk bekend"}
          </strong>
        </div>
        <div className="flex justify-between gap-3">
          <span className="text-slate-400">Parkeren</span>
          <strong className="text-white">
            {parkingCostsKnown ? money(totalParkingCost) : "tarief onbekend"}
          </strong>
        </div>
        <div className="mt-1 flex justify-between gap-3 border-t border-white/10 pt-1">
          <span className="font-semibold text-slate-300">Totaal geschat</span>
          <strong className="text-emerald-300">
            {allCostsKnown ? money(totalCost) : "niet volledig bekend"}
          </strong>
        </div>
        {!allCostsKnown && (
          <p className="mt-1 text-[10px] text-amber-300">
            Niet alle laad- of parkeertarieven zijn bekend. De uiteindelijke kosten kunnen afwijken.
          </p>
        )}
      </div>
      {whatIf && (
        <div className="mt-2">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            Wat als je 5% meer of minder vertrekt?
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded-lg bg-white/5 p-2">
              <div className="text-slate-400">5% minder accu</div>
              <div className="font-semibold text-white">
                {whatIf.minus5.reachable
                  ? `${whatIf.minus5.arrivalPercent}% aankomst · ${whatIf.minus5.stops} stops`
                  : "Route niet haalbaar"}
              </div>
            </div>
            <div className="rounded-lg bg-white/5 p-2">
              <div className="text-slate-400">5% meer accu</div>
              <div className="font-semibold text-white">
                {whatIf.plus5.reachable
                  ? `${whatIf.plus5.arrivalPercent}% aankomst · ${whatIf.plus5.stops} stops`
                  : "Route niet haalbaar"}
              </div>
            </div>
          </div>
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-300">
        {totalClimb && (
          <span className="flex items-center gap-1">
            <Mountain size={11} />↑ {totalClimb.up} m · ↓ {totalClimb.down} m (dalen = terugwinnen)
          </span>
        )}
        {weather && (
          <span className="flex items-center gap-1">
            <Thermometer size={11} />
            {Math.round(weather.tempC)}°C
          </span>
        )}
        {weather && (
          <span className="flex items-center gap-1">
            <Wind size={11} />
            {Math.round(weather.windMs * 3.6)} km/u
            {typeof weather.headwindMs === "number" && weather.headwindMs > 1 ? " tegenwind" : ""}
          </span>
        )}
        {weather && (weather.precipitationMm > 0 || weather.snowfallCm > 0) && (
          <span className="flex items-center gap-1">
            <CloudRain size={11} />
            {weather.snowfallCm > 0
              ? `${weather.snowfallCm} cm sneeuw`
              : `${weather.precipitationMm.toFixed(1)} mm regen`}
          </span>
        )}
        {weather && weather.fogFraction > 0.1 && (
          <span>🌫️ mist op {Math.round(weather.fogFraction * 100)}%</span>
        )}
        {liveTraffic ? (
          <span
            className={`flex items-center gap-1 ${(route.trafficDelayMin ?? 0) >= 20 ? "text-red-400" : (route.trafficDelayMin ?? 0) > 0 ? "text-amber-400" : "text-emerald-400"}`}
          >
            <Car size={11} />
            {(route.trafficDelayMin ?? 0) > 0
              ? `+${route.trafficDelayMin} min files/werkzaamheden`
              : "Geen files"}
            {route.trafficSegments?.length
              ? ` · ${route.trafficSegments.length} knelpunt${route.trafficSegments.length === 1 ? "" : "en"}`
              : ""}
          </span>
        ) : (
          <span className="text-slate-500">Files/werkzaamheden: niet meegerekend</span>
        )}
      </div>
      {liveTraffic && (route.trafficSegments?.length ?? 0) > 0 && (
        <div className="mt-2 rounded-lg border border-amber-400/20 bg-amber-500/5 p-2 text-[11px]">
          <div className="mb-1 font-semibold text-slate-200">Verkeershinder op jouw route</div>
          <div className="space-y-1">
            {route.trafficSegments!.map((segment, index) => (
              <div
                key={`${segment.startIndex}-${segment.endIndex}-${index}`}
                className="flex items-center justify-between gap-3"
              >
                <span className="flex items-center gap-2 text-slate-300">
                  <span
                    className={`inline-block h-2.5 w-2.5 rounded-full ${segment.severity === "jam" ? "bg-red-500" : "bg-amber-400"}`}
                  />
                  {segment.severity === "jam" ? "File" : "Langzaam verkeer"} {index + 1}
                </span>
                <strong className="shrink-0 text-amber-200">
                  +{Math.max(1, Math.round(segment.delayMin ?? 1))} min
                </strong>
              </div>
            ))}
          </div>
          <div className="mt-1 text-[10px] text-slate-500">
            Gele lijn = langzaam verkeer · rode lijn = file. Tik op een lijn voor details.
          </div>
        </div>
      )}
    </div>
  );

  if (stops.length === 0) {
    return (
      <div className="space-y-2 px-4 py-4">
        {summary}
        {route && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-400">
            <Zap size={16} /> Geen laadstops nodig
          </div>
        )}
      </div>
    );
  }

  // Rijstukken: start → stop 1 → … → bestemming
  const legs: {
    fromLabel: string;
    toLabel: string;
    fromKm: number;
    toKm: number;
    fromPct: number;
    toPct: number;
  }[] = [];
  let prevKm = 0;
  let prevPct =
    stops[0].batteryBefore +
    Math.round(fullRange ? (stops[0].distanceFromStart / fullRange) * 100 : 0);
  let prevLabel = "Start";
  stops.forEach((s, i) => {
    legs.push({
      fromLabel: prevLabel,
      toLabel: `Stop ${i + 1}`,
      fromKm: prevKm,
      toKm: s.distanceFromStart,
      fromPct: Math.min(100, prevPct),
      toPct: s.batteryBefore,
    });
    prevKm = s.distanceFromStart;
    prevPct = s.batteryAfter;
    prevLabel = `Stop ${i + 1}`;
  });
  legs.push({
    fromLabel: prevLabel,
    toLabel: "Bestemming",
    fromKm: prevKm,
    toKm: total,
    fromPct: prevPct,
    toPct: arrivalPercent ?? 0,
  });
  const legEl = (i: number) => {
    const l = legs[i];
    const ferrySegments = (route?.ferrySegments ?? [])
      .filter((segment) => segment.routeKm > l.fromKm + 0.05 && segment.routeKm < l.toKm - 0.05)
      .sort((a, b) => a.routeKm - b.routeKm);
    const renderLeg = (
      key: string,
      fromLabel: string,
      toLabel: string,
      fromKm: number,
      toKm: number,
      fromPct: number,
      toPct: number,
    ) => {
      const km = Math.max(0, toKm - fromKm);
      const midpoint = (fromKm + toKm) / 2;
      return (
        <LegRow
          key={key}
          fromLabel={fromLabel}
          toLabel={toLabel}
          km={km}
          kWh={k100 ? (km / 100) * k100 : null}
          rangeKm={
            fullRange ? Math.max(0, Math.round(((fromPct - toPct) / 100) * fullRange)) : null
          }
          from={Math.round(fromPct)}
          to={Math.round(toPct)}
          climbInfo={climb(elevation, total, fromKm, toKm)}
          temperatureC={
            weather?.temperatureSegments?.length
              ? weather.temperatureSegments.reduce((best, point) =>
                  Math.abs(point.km - midpoint) < Math.abs(best.km - midpoint) ? point : best,
                ).tempC
              : (weather?.tempC ?? null)
          }
          segmentWeather={
            weather?.weatherSegments?.length
              ? weather.weatherSegments.reduce((best, point) =>
                  Math.abs(point.km - midpoint) < Math.abs(best.km - midpoint) ? point : best,
                )
              : null
          }
        />
      );
    };
    if (!ferrySegments.length)
      return renderLeg(`leg-${i}`, l.fromLabel, l.toLabel, l.fromKm, l.toKm, l.fromPct, l.toPct);
    const items: React.ReactNode[] = [];
    let cursorKm = l.fromKm;
    let cursorPct = l.fromPct;
    let cursorLabel = l.fromLabel;
    ferrySegments.forEach((segment, ferryIndex) => {
      const ratio = l.toKm > l.fromKm ? (segment.routeKm - l.fromKm) / (l.toKm - l.fromKm) : 0;
      const ferryPct = l.fromPct + (l.toPct - l.fromPct) * Math.max(0, Math.min(1, ratio));
      const ferryLabel = `VEERBOOT · ${segment.label || "Overtocht"}`;
      items.push(
        renderLeg(
          `leg-${i}-to-ferry-${ferryIndex}`,
          cursorLabel,
          ferryLabel,
          cursorKm,
          segment.routeKm,
          cursorPct,
          ferryPct,
        ),
      );
      items.push(
        <div
          key={`ferry-${i}-${ferryIndex}`}
          className="rounded-xl border border-sky-400/40 bg-sky-950/35 px-3 py-2 text-[11px] text-slate-100"
        >
          <div className="flex items-center gap-2 font-bold text-sky-200">⛴️ {ferryLabel}</div>
          {ferrySchedule && (
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-slate-300">
              <span>
                {ferrySchedule.departurePort} → {ferrySchedule.arrivalPort}
              </span>
              <span>Wachten {dur(ferrySchedule.waitMinutes)}</span>
              <span>Vaartijd {dur(ferrySchedule.sailingMinutes)}</span>
              <span>{time(ferrySchedule.departure)} vertrek</span>
              <span>{ferrySchedule.operator}</span>
            </div>
          )}
          {ferrySchedule?.priceFromEuro != null && (
            <div className="mt-1 text-slate-300">
              Indicatieve vanafprijs: € {ferrySchedule.priceFromEuro.toFixed(2).replace(".", ",")} ·
              geen gepersonaliseerd autotarief.
            </div>
          )}
          {ferrySchedule?.priceFromEuro == null && (
            <div className="mt-1 text-amber-200">
              Voertuigprijs niet beschikbaar via de huidige prijsbron.
            </div>
          )}
          <div className="mt-1 text-sky-100">
            Accu blijft tijdens de overtocht ongeveer {Math.round(ferryPct)}%.
          </div>
        </div>,
      );
      cursorKm = segment.routeKm;
      cursorPct = ferryPct;
      cursorLabel = ferryLabel;
    });
    items.push(
      renderLeg(
        `leg-${i}-after-ferry`,
        cursorLabel,
        l.toLabel,
        cursorKm,
        l.toKm,
        cursorPct,
        l.toPct,
      ),
    );
    return (
      <div key={`leg-group-${i}`} className="space-y-2">
        {items}
      </div>
    );
  };

  return (
    <div className="space-y-2 px-4 pb-5 pt-4">
      {summary}
      <h3 className="pt-1 text-xs font-semibold uppercase tracking-wider text-slate-400">
        Laadstops & rijstukken
      </h3>
      {stops.map((stop, idx) => {
        const maxSpeedKw = ccsBlocked
          ? (v2SpeedKw(stop.charger) ?? 0)
          : parseMaxSpeed(
              stop.charger.stallTypes,
              stop.charger.maxSpeedKw,
              stop.charger.chargerConfigs,
            );
        const eta =
          typeof stop.etaMinFromStart === "number"
            ? new Date(start.getTime() + stop.etaMinFromStart * 60000)
            : null;
        const park = parkingCost(stop, eta ?? undefined, eurRates);
        const charge = chargingCost(stop, eta ?? undefined);
        const activePrice = activePricePerKwh(stop, eta ?? undefined);
        const costEstimate = eta
          ? estimateChargingCost(stop, eta, modelName, packKWh ?? undefined, carMaxKwOverride)
          : null;
        const availabilityForecast = eta
          ? getTrafficForecastAt(
              stop.charger.trafficForecast,
              eta,
              stop.charger.province,
              holidayMode,
              winterSportsMode && isSnowRegion(stop.charger),
            )
          : null;
        const openStalls = eta ? getOpenStalls(stop.charger, eta) : 0;
        const estimatedFreeStalls = availabilityForecast
          ? Math.max(
              0,
              Math.min(openStalls, Math.round(openStalls * (1 - availabilityForecast.level / 100))),
            )
          : null;
        return (
          <div key={idx} className="space-y-2">
            {legEl(idx)}
            <div className="relative rounded-2xl border border-white/10 bg-slate-800/60 px-3 py-3 shadow-md transition-all hover:border-blue-500/40 animate-fade-in">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <div data-no-translate className="text-sm font-semibold text-white">
                        {stop.charger.name}
                      </div>
                    </div>
                  </div>
                  {showTrailer &&
                    (() => {
                      const trailerSpaces =
                        stop.charger.construction?.trailerFriendlyStalls ??
                        stop.charger.trailerFriendlyStalls ??
                        (stop.charger.trailerFriendly ? 1 : 0);
                      const trailerFriendly = trailerSpaces > 0;
                      return (
                        <div
                          className={`mt-2 inline-flex items-center rounded-lg border px-3 py-2 text-xs font-semibold ${trailerFriendly ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "border-red-500/30 bg-red-500/10 text-red-300"}`}
                        >
                          {trailerFriendly ? "Aanhangervriendelijk" : "Niet Aanhangervriendelijk"}
                        </div>
                      );
                    })()}
                  {eta && (
                    <div className="mt-0.5 text-[11px] text-blue-300">
                      Aankomst ± {time(eta)} · vertrek ±{" "}
                      {time(new Date(eta.getTime() + stop.chargeDurationMin * 60000))}
                    </div>
                  )}
                  {cheapestStopIndex === idx && knownStopCosts.length > 1 && (
                    <div className="mt-1 inline-flex rounded-md bg-emerald-500/10 px-2 py-1 text-[10px] font-semibold text-emerald-300">
                      Goedkoopste berekende laadstop incl. parkeren
                    </div>
                  )}
                  {eta &&
                    (() => {
                      const chargerTemp = weather?.temperatureSegments?.length
                        ? weather.temperatureSegments.reduce((best, point) =>
                            Math.abs(point.km - stop.distanceFromStart) <
                            Math.abs(best.km - stop.distanceFromStart)
                              ? point
                              : best,
                          ).tempC
                        : (weather?.tempC ?? null);
                      const preheat = batteryPreheatMinutes(chargerTemp);
                      return (
                        <div className="mt-1 text-[10px] text-cyan-300">
                          ❄ Accu-voorverwarming:{" "}
                          {preheat == null
                            ? "temperatuurverwachting niet beschikbaar; Tesla bepaalt de benodigde tijd automatisch."
                            : `bij ongeveer ${Math.round(chargerTemp!)}°C kan Tesla circa ${preheat} min voor aankomst beginnen.`}{" "}
                          Navigeren naar de Supercharger activeert de automatische voorverwarming.
                        </div>
                      );
                    })()}
                </div>
                {requireAccessibleStalls &&
                  (() => {
                    const charger = stop.charger as typeof stop.charger & {
                      wheelchairAccessible?: unknown;
                      wheelchair_accessible?: unknown;
                    };
                    const construction = charger.construction as
                      | (typeof charger.construction & {
                          wheelchair_accessible?: unknown;
                          wheelchairAccessible?: unknown;
                        })
                      | undefined;
                    const isEnabled = (value: unknown) =>
                      value === true ||
                      value === 1 ||
                      (typeof value === "string" &&
                        ["true", "1", "yes"].includes(value.trim().toLowerCase()));
                    const hasAccessibleStall =
                      isEnabled(construction?.wheelchairAccessible) ||
                      isEnabled(construction?.wheelchair_accessible) ||
                      isEnabled(charger.wheelchairAccessible) ||
                      isEnabled(charger.wheelchair_accessible);
                    return hasAccessibleStall ? (
                      <span
                        className="absolute right-3 top-3 z-10 inline-flex items-center justify-center rounded-md border border-emerald-400/40 bg-emerald-950 px-2 py-1 text-2xl leading-none text-emerald-300 shadow-lg"
                        title="Invalidenplek aanwezig"
                        aria-label="Invalidenplek aanwezig"
                      >
                        ♿
                      </span>
                    ) : null;
                  })()}
                <span className="rounded-md bg-blue-600/20 px-2 py-0.5 text-[10px] font-semibold text-blue-300">
                  Stop {idx + 1}
                </span>
              </div>
              <div className="mt-2 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-2.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
                  Waarschijnlijk vrije Superchargers bij aankomst
                </div>
                {estimatedFreeStalls !== null ? (
                  <div className="mt-0.5 flex items-baseline gap-2">
                    <span className="text-3xl font-extrabold leading-none tabular-nums text-emerald-200">
                      {estimatedFreeStalls}
                    </span>
                    <span className="text-sm font-medium text-emerald-100">
                      van {openStalls} bruikbare laadplekken vrij
                    </span>
                  </div>
                ) : (
                  <div className="mt-0.5 text-sm font-semibold text-amber-200">
                    Geen betrouwbare drukteprognose beschikbaar
                  </div>
                )}
                <div className="mt-1 text-[10px] text-slate-400">
                  Schatting op basis van de verwachte drukte rond {eta ? time(eta) : "aankomst"};
                  geen live bezettingsmeting.
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                <span className="flex items-center gap-1">
                  <MapPin size={11} />
                  {stop.distanceFromStart} km vanaf vertrek
                </span>
                <span className="flex items-center gap-1 rounded-md bg-amber-500/10 px-1.5 py-0.5 text-amber-300">
                  <BatteryCharging size={11} />
                  {stop.batteryBefore}% → {stop.batteryAfter}%
                </span>
                <span className="flex items-center gap-1 text-green-400">
                  <Clock size={11} />
                  {dur(stop.chargeDurationMin)}
                </span>
                {maxSpeedKw > 0 && stop.charger.totalStalls ? (
                  <span className="flex items-center gap-1 text-blue-400">
                    <Gauge size={11} />
                    {maxSpeedKw} kW{ccsBlocked ? " (V2)" : ""}
                  </span>
                ) : null}
                {typeof stop.energyChargedKWh === "number" && (
                  <span className="text-emerald-300">+{stop.energyChargedKWh} kWh</span>
                )}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg border border-white/10 bg-black/10 p-2 text-[11px]">
                <div>
                  <span className="text-slate-500">Locatie</span>
                  <div className="font-medium text-slate-200">
                    {[stop.charger.city, stop.charger.province, stop.charger.country]
                      .filter(Boolean)
                      .join(", ") || "Niet opgegeven"}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Exploitant</span>
                  <div className="font-medium text-slate-200">
                    {stop.charger.construction?.operatorName?.trim() || "Tesla"}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Aantal laadplekken</span>
                  <div className="font-medium text-slate-200">
                    {typeof stop.charger.totalStalls === "number"
                      ? stop.charger.totalStalls
                      : "Onbekend"}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Versie / vermogen</span>
                  <div className="font-medium text-slate-200">
                    {(stop.charger.versions ?? []).join(", ") || "Versie onbekend"}
                    {maxSpeedKw > 0 ? ` · max. ${maxSpeedKw} kW` : ""}
                  </div>
                </div>
                <div className="col-span-2">
                  <span className="text-slate-500">Aansluitingen</span>
                  <div className="font-medium text-slate-200">
                    {(stop.charger.connectors ?? []).join(" · ") ||
                      stop.charger.stallTypes ||
                      "Niet opgegeven"}
                  </div>
                </div>
                {stop.charger.siteAmenities?.length ? (
                  <div className="col-span-2">
                    <span className="text-slate-500">Voorzieningen op locatie</span>
                    <div className="font-medium text-slate-200">
                      {stop.charger.siteAmenities.join(" · ")}
                    </div>
                  </div>
                ) : null}
                {stop.charger.inParkingGarage ? (
                  <div className="col-span-2 text-amber-300">In parkeergarage</div>
                ) : null}
                {stop.charger.notes ? (
                  <div className="col-span-2">
                    <span className="text-slate-500">Opmerking</span>
                    <div className="text-slate-300">{stop.charger.notes}</div>
                  </div>
                ) : null}
              </div>

              <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
                {costEstimate?.type === "minute" && (
                  <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 text-emerald-300">
                    {money(costEstimate.amount, costEstimate.currency)} · per minuut (
                    {Math.round(costEstimate.initialPowerKw ?? 0)} kW start)
                  </span>
                )}
                {costEstimate?.type === "kwh" && (
                  <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 text-emerald-300">
                    {money(costEstimate.amount, costEstimate.currency)}
                  </span>
                )}
                {!costEstimate && activePrice !== null && (
                  <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 text-emerald-300">
                    {money(activePrice, stop.charger.priceCurrency)}/kWh
                    {charge !== null ? ` · ${money(charge, "EUR")}` : ""}
                  </span>
                )}
                {stop.charger.parkingFee && (
                  <span className="rounded-md bg-orange-500/10 px-2 py-0.5 text-orange-300">
                    🅿️ {park === 0 ? "nu gratis" : park !== null ? money(park) : "parkeergeld"}
                  </span>
                )}
              </div>
              <div className="mt-2 rounded-lg border border-white/10 bg-black/10 p-2 text-[11px] space-y-1">
                <div className="font-semibold text-slate-300">Kosten van deze laadstop</div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-400">Bijgeladen</span>
                  <strong className="text-white">
                    {typeof stop.energyChargedKWh === "number"
                      ? `${stop.energyChargedKWh.toFixed(1)} kWh`
                      : "onbekend"}
                  </strong>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-400">Laadtarief</span>
                  <strong className="text-white">
                    {costEstimate?.type === "minute"
                      ? stopCosts[idx].originalCharge !== null &&
                        stopCosts[idx].originalCharge !== undefined &&
                        stopCosts[idx].charge !== null
                        ? `${money(stopCosts[idx].originalCharge, stopCosts[idx].chargeCurrency)} totaal · per minuut`
                        : "omrekening ophalen"
                      : activePrice !== null
                        ? `${money(activePrice, stop.charger.priceCurrency)} /kWh`
                        : allChargers.some(
                              (charger) =>
                                (charger.country ?? "")
                                  .trim()
                                  .normalize("NFKC")
                                  .toLocaleLowerCase("nl-NL") ===
                                  (stop.charger.country ?? "")
                                    .trim()
                                    .normalize("NFKC")
                                    .toLocaleLowerCase("nl-NL") &&
                                (typeof charger.pricePerKwh === "number" ||
                                  (charger.priceBlocks ?? []).some(
                                    (block) =>
                                      block.type !== "power" &&
                                      typeof block.pricePerKwh === "number",
                                  )),
                            )
                          ? "Onbekend"
                          : "Niet Beschikbaar Voor Dit Land"}
                  </strong>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-400">Elektriciteit</span>
                  <strong className="text-white">
                    {stopCosts[idx].originalCharge !== null &&
                    stopCosts[idx].originalCharge !== undefined &&
                    stopCosts[idx].charge !== null
                      ? `${money(stopCosts[idx].originalCharge, stopCosts[idx].chargeCurrency)}`
                      : "omrekening naar EUR ophalen"}
                  </strong>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-400">Parkeren</span>
                  <strong className="text-white">
                    {!stop.charger.parkingFee
                      ? "Geen parkeerkosten"
                      : park !== null
                        ? money(park)
                        : "tarief onbekend"}
                  </strong>
                </div>
                <div className="flex justify-between gap-3 border-t border-white/10 pt-1">
                  <span className="font-semibold text-slate-300">Totaal stop</span>
                  <strong className="text-emerald-300">
                    {stopCosts[idx].known
                      ? money((stopCosts[idx].charge ?? 0) + (stopCosts[idx].parking ?? 0))
                      : "niet volledig bekend"}
                  </strong>
                </div>
              </div>
              <details className="mt-3 rounded-lg border border-white/10 bg-black/10 px-2 py-2">
                <summary className="cursor-pointer text-[11px] font-medium text-slate-300">
                  Laadcurve bekijken · {modelName}
                </summary>
                <div className="mt-2">
                  <div className="mb-2 flex items-center justify-between text-[10px] text-slate-500">
                    <span>Geschat laadvermogen per accupercentage</span>
                    <span>
                      Max. {Math.round(Math.min(maxSpeedKw || 150, carMaxKwOverride || 250))} kW
                    </span>
                  </div>
                  <div className="grid grid-cols-6 gap-1 sm:grid-cols-11">
                    {getChargeCurvePoints(modelName, maxSpeedKw || 150, carMaxKwOverride).map(
                      (point) => (
                        <div
                          key={point.percent}
                          className="flex min-w-0 flex-col items-center justify-end gap-1"
                        >
                          <span className="text-[9px] tabular-nums text-slate-300">
                            {Math.round(point.kw)}
                          </span>
                          <div className="flex h-12 w-full items-end rounded-sm bg-white/5">
                            <div
                              className="w-full rounded-sm bg-sky-500/80"
                              style={{ height: `${Math.max(3, (point.kw / 250) * 48)}px` }}
                            />
                          </div>
                          <span className="text-[9px] tabular-nums text-slate-500">
                            {point.percent}%
                          </span>
                        </div>
                      ),
                    )}
                  </div>
                  <p className="mt-2 text-[10px] text-slate-500">
                    De curve is begrensd op zowel het maximale vermogen van de auto als dat van deze
                    Supercharger. Dit is een schatting; temperatuur en accupreconditionering kunnen
                    de werkelijke curve beïnvloeden.
                  </p>
                </div>
              </details>
              {onRemoveCharger && !stop.forced && (
                <button
                  onClick={() => onRemoveCharger(idx)}
                  className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-300 transition-colors hover:bg-red-500/20"
                >
                  <Ban size={14} /> Ik laad hier liever niet
                </button>
              )}
            </div>
          </div>
        );
      })}
      {legEl(legs.length - 1)}
      <div className="flex items-center gap-2 px-1 text-[11px] text-slate-400">
        <Flag size={11} /> Bestemming
        {typeof arrivalPercent === "number" ? ` met ± ${arrivalPercent}%` : ""}
      </div>
    </div>
  );
}
