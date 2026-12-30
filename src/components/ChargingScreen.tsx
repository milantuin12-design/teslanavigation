import { useEffect, useState } from "react";
import { BatteryCharging, X, Play, Edit3, MapPin, Zap } from "lucide-react";
import { ChargingStop } from "@/lib/tesla-types";
import { calculateChargeDuration, effectiveChargeSpeedKw, parseMaxSpeed } from "@/lib/tesla-utils";
import { teslaBatteryKWh } from "@/lib/tesla-types";

interface ChargingScreenProps {
  stop: ChargingStop;
  modelName: string;
  batteryCapacityKWhOverride?: number;
  carMaxKwOverride?: number;
  currentBattery: number;
  onDone: (finalBatteryPercent: number) => void;
  onSkip: () => void;
}

export default function ChargingScreen({
  stop,
  modelName,
  batteryCapacityKWhOverride,
  carMaxKwOverride,
  currentBattery,
  onDone,
  onSkip,
}: ChargingScreenProps) {
  const [targetPercent, setTargetPercent] = useState(stop.batteryAfter);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState(stop.batteryAfter);
  const [chargingStartedAt, setChargingStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState<number>(Date.now());

  const rawKw = parseMaxSpeed(
    stop.charger.stallTypes,
    stop.charger.maxSpeedKw,
    stop.charger.chargerConfigs,
  );
  const speedKw = effectiveChargeSpeedKw(rawKw, modelName, carMaxKwOverride);
  const capacityKWh = batteryCapacityKWhOverride || teslaBatteryKWh[modelName] || 79;
  const totalMin = Math.max(
    1,
    calculateChargeDuration(currentBattery, targetPercent, capacityKWh, speedKw),
  );

  useEffect(() => {
    if (chargingStartedAt === null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [chargingStartedAt]);

  const elapsedMs = chargingStartedAt === null ? 0 : now - chargingStartedAt;
  const remainingMs = Math.max(0, totalMin * 60_000 - elapsedMs);
  const remainingMin = Math.ceil(remainingMs / 60_000);
  const progress = chargingStartedAt === null ? 0 : Math.min(1, elapsedMs / (totalMin * 60_000));
  const currentEstimated =
    chargingStartedAt === null
      ? currentBattery
      : Math.min(
          targetPercent,
          Math.round(currentBattery + (targetPercent - currentBattery) * progress),
        );
  const dayKeys = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
  const todayHours =
    stop.charger.openingHours?.mode === "24_7"
      ? "24/7 open"
      : stop.charger.openingHours?.days?.[dayKeys[new Date().getDay()]]
        ? stop.charger.openingHours.days[dayKeys[new Date().getDay()]].closed
          ? "Gesloten"
          : stop.charger.openingHours.days[dayKeys[new Date().getDay()]].open +
            "–" +
            stop.charger.openingHours.days[dayKeys[new Date().getDay()]].close
        : stop.charger.openingTime && stop.charger.closingTime
          ? stop.charger.openingTime + "–" + stop.charger.closingTime
          : "Onbekend";
  const trailerInfo =
    typeof stop.charger.trailerFriendlyStalls === "number"
      ? stop.charger.trailerFriendlyStalls + " trailerplekken"
      : stop.charger.trailerFriendly === true
        ? "Ja"
        : "Niet bevestigd";
  const wheelchairInfo =
    stop.charger.construction?.wheelchairAccessible === true ? "Ja" : "Niet bevestigd";

  const applyEdit = () => {
    const val = Math.max(currentBattery + 1, Math.min(100, editValue));
    setTargetPercent(val);
    if (chargingStartedAt !== null) {
      setChargingStartedAt(Date.now());
      setNow(Date.now());
    }
    setEditing(false);
  };

  return (
    <div className="absolute inset-0 z-[2000] flex items-center justify-center bg-slate-900/95 backdrop-blur-md p-4">
      <div className="w-full max-w-md max-h-[92vh] overflow-y-auto bg-slate-800 border border-slate-700 rounded-2xl p-6 shadow-2xl">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <BatteryCharging className="text-amber-400" size={24} />
            <h2 className="text-lg font-bold text-white">Aangekomen bij Supercharger</h2>
          </div>
          <button
            onClick={() => onDone(currentEstimated)}
            className="text-slate-400 hover:text-white"
            title="Sluiten"
          >
            <X size={22} />
          </button>
        </div>

        <div className="mb-1 truncate text-base font-semibold text-white">{stop.charger.name}</div>
        <div className="mb-3 flex items-center gap-1 text-xs text-slate-400">
          <MapPin size={12} />
          {[stop.charger.city, stop.charger.province, stop.charger.country]
            .filter(Boolean)
            .join(", ") || "Locatie onbekend"}
        </div>
        <div className="mb-4 grid grid-cols-2 gap-2">
          {[
            [
              "Laadpunten",
              typeof stop.charger.totalStalls === "number"
                ? String(stop.charger.totalStalls)
                : "Onbekend",
            ],
            ["Maximaal vermogen", speedKw > 0 ? String(speedKw) + " kW" : "Onbekend"],
            [
              "Aansluitingen",
              stop.charger.connectors?.join(", ") || stop.charger.stallTypes || "Onbekend",
            ],
            [
              "Laadtarief",
              stop.charger.pricePerKwh === 0
                ? "GRATIS"
                : typeof stop.charger.pricePerKwh === "number"
                  ? stop.charger.pricePerKwh.toLocaleString("nl-NL") +
                    " " +
                    (stop.charger.priceCurrency || "EUR") +
                    "/kWh"
                  : "Onbekend",
            ],
            ["Openingstijden vandaag", todayHours],
            ["Generatie", stop.charger.versions?.join(", ") || "Onbekend"],
            ["Rolstoeltoegankelijk", wheelchairInfo],
            ["Trailerplekken", trailerInfo],
            ["Status", stop.charger.status || "Onbekend"],
            ["Aankomstaccu", Math.round(currentBattery) + "%"],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg border border-slate-700 bg-slate-900/70 p-2">
              <div className="text-[10px] text-slate-400">{label}</div>
              <div className="mt-0.5 break-words text-sm font-semibold text-white">{value}</div>
            </div>
          ))}
        </div>
        {stop.charger.siteAmenities?.length ? (
          <div className="mb-3 rounded-lg border border-slate-700 bg-slate-900/70 p-2 text-xs text-slate-300">
            <strong className="text-white">Voorzieningen:</strong>{" "}
            {stop.charger.siteAmenities.join(", ")}
          </div>
        ) : null}
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-amber-500/20 bg-amber-500/10 p-2 text-xs text-amber-100">
          <Zap size={14} className="shrink-0 text-amber-300" />
          Controleer de laadgegevens. De laadtijd hieronder is een schatting; de werkelijke snelheid
          hangt af van accu en laadpaal.
        </div>

        <div className="text-center mb-5">
          <div className="text-6xl font-bold text-white tabular-nums">
            {remainingMin}
            <span className="text-2xl font-medium text-slate-400 ml-2">min</span>
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {chargingStartedAt === null ? "geschatte laadtijd" : "resterend"} (totaal {totalMin}{" "}
            min)
          </div>
        </div>

        <div className="mb-5">
          <div className="flex justify-between text-xs text-slate-400 mb-1.5">
            <span>{currentBattery}%</span>
            <span className="font-semibold text-amber-300">Doel {targetPercent}%</span>
          </div>
          <div className="h-3 bg-slate-700 rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-amber-500 to-green-400 transition-all"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
          <div className="text-center text-2xl font-bold text-green-400 mt-2 tabular-nums">
            ≈ {currentEstimated}%
          </div>
        </div>

        {editing ? (
          <div className="flex items-center gap-2 mb-3">
            <input
              type="number"
              min={currentBattery + 1}
              max={100}
              value={editValue}
              onChange={(e) => setEditValue(parseInt(e.target.value) || currentBattery + 1)}
              className="flex-1 bg-slate-900 border border-slate-600 rounded-lg px-3 py-2 text-white"
              autoFocus
            />
            <button
              onClick={applyEdit}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-sm font-semibold"
            >
              Toepassen
            </button>
            <button
              onClick={() => setEditing(false)}
              className="px-3 py-2 bg-slate-700 hover:bg-slate-600 text-white rounded-lg text-sm"
            >
              X
            </button>
          </div>
        ) : (
          <button
            onClick={() => {
              setEditValue(targetPercent);
              setEditing(true);
            }}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-700 hover:bg-slate-600 text-white rounded-lg text-sm font-medium mb-2"
          >
            <Edit3 size={14} /> Doelpercentage aanpassen
          </button>
        )}

        {chargingStartedAt === null && targetPercent > currentBattery && (
          <button
            onClick={() => {
              setNow(Date.now());
              setChargingStartedAt(Date.now());
            }}
            className="mb-2 w-full flex items-center justify-center gap-2 px-4 py-3 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg text-base font-semibold"
          >
            <BatteryCharging size={17} /> Laden starten
          </button>
        )}
        <button
          onClick={() => onDone(chargingStartedAt === null ? currentBattery : currentEstimated)}
          className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-green-600 hover:bg-green-500 text-white rounded-lg text-base font-semibold"
        >
          <Play size={16} /> Verder met route
        </button>
        <button
          onClick={onSkip}
          className="w-full mt-2 text-xs text-slate-400 hover:text-slate-200"
        >
          Overslaan zonder wijziging
        </button>
      </div>
    </div>
  );
}
