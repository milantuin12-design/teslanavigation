import {
  ArrowUp,
  ArrowLeft,
  ArrowRight,
  RotateCcw,
  Merge,
  Flag,
  Zap,
  MapPin,
  X,
  Compass,
  Navigation as NavIcon,
  Clock,
  ChevronRight,
  LocateFixed,
  AlertTriangle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { ChargingStop } from "@/lib/tesla-types";
import { formatNavigationDistance } from "@/lib/navigation-utils";

interface RouteStep {
  distance: number;
  duration: number;
  instruction: string;
  name: string;
  maneuver: { type: string; modifier?: string; exit?: number; location: [number, number] };
}
interface NavigationPanelProps {
  steps: RouteStep[];
  currentStepIndex: number;
  distanceToNextManeuver: number | null;
  nextChargingStop: {
    stop: ChargingStop;
    kmFromHere: number;
    etaMin: number;
    arrivalPercent: number;
  } | null;
  destination: { kmFromHere: number; etaMin: number; arrivalPercent: number } | null;
  destinationName?: string | null;
  rangeWarning: string | null;
  currentBattery: number;
  currentConsumptionKWh100: number;
  onConsumptionSubmit: (value: number) => void;
  estimatedBattery: number | null;
  onBatteryChange: (pct: number) => void;
  onStop: () => void;
  headingUp: boolean;
  onToggleHeadingUp: () => void;
  routeChangedStops: ChargingStop[] | null;
  currentSpeedKmh: number | null;
  totalDistanceKm: number;
  hasGps: boolean;
  gpsError: boolean;
  trafficNotice?: string | null;
  trafficDelayMin?: number;
  trafficIncidents?: Array<{
    id: string;
    category: number;
    description: string;
    road: string;
    from: string;
    to: string;
    startTime: string | null;
    endTime: string | null;
    delayMin: number | null;
    lengthKm: number;
    timeValidity: "present" | "future";
    probability: string;
  }>;
}

function formatKm(km: number): string {
  return formatNavigationDistance(km * 1000);
}
function formatMin(min: number): string {
  const hours = Math.floor(min / 60);
  const minutes = Math.round(min % 60);
  return hours > 0 ? `${hours}u ${minutes}m` : `${minutes} min`;
}
function arrivalClock(min: number): string {
  return new Date(Date.now() + Math.max(0, min) * 60000).toLocaleTimeString("nl-NL", {
    hour: "2-digit",
    minute: "2-digit",
  });
}
function getManeuverIcon(type: string, modifier?: string, size = 48): React.ReactNode {
  const cls = "text-white";
  switch (type) {
    case "turn":
      if (modifier?.includes("left"))
        return <ArrowLeft size={size} strokeWidth={2.8} className={cls} />;
      if (modifier?.includes("right"))
        return <ArrowRight size={size} strokeWidth={2.8} className={cls} />;
      if (modifier === "uturn") return <RotateCcw size={size} strokeWidth={2.8} className={cls} />;
      return <ArrowUp size={size} strokeWidth={2.8} className={cls} />;
    case "merge":
      return <Merge size={size} strokeWidth={2.8} className={cls} />;
    case "roundabout":
      return <RotateCcw size={size} strokeWidth={2.8} className={cls} />;
    case "arrive":
      return <Flag size={size} className="text-emerald-300" />;
    case "depart":
      return <Flag size={size} className="text-sky-300" />;
    case "fork":
      if (modifier === "left") return <ArrowLeft size={size} strokeWidth={2.8} className={cls} />;
      if (modifier === "right") return <ArrowRight size={size} strokeWidth={2.8} className={cls} />;
      return <ArrowUp size={size} strokeWidth={2.8} className={cls} />;
    default:
      return <ArrowUp size={size} strokeWidth={2.8} className={cls} />;
  }
}
function getManeuverText(
  type: string,
  modifier?: string,
  name?: string,
  exit?: number,
  instruction?: string,
): string {
  // Gebruik de volledige routerinstructie waar die beschikbaar is. Bij rotondes
  // tonen we altijd het expliciete afslagnummer uit de manoeuvredata.
  if (type !== "roundabout" && instruction?.trim()) return instruction.trim();
  switch (type) {
    case "turn":
      return `Sla ${modifier?.includes("left") ? "linksaf" : modifier?.includes("right") ? "rechtsaf" : modifier === "uturn" ? "om" : "rechtdoor"}${name ? ` op ${name}` : ""}`;
    case "new name":
      return name ? `Volg de weg ${name}` : "Blijf op de huidige weg";
    case "continue":
      return name ? `Blijf op ${name}` : "Rijd rechtdoor";
    case "merge":
      return `Voeg in${name ? ` op ${name}` : ""}`;
    case "roundabout":
      return Number.isInteger(exit) && (exit ?? 0) > 0
        ? `Neem de ${exit}e afslag op de rotonde${name ? ` richting ${name}` : ""}`
        : instruction?.trim() || `Neem de afslag op de rotonde${name ? ` richting ${name}` : ""}`;
    case "arrive":
      return "Bestemming bereikt";
    case "depart":
      return `Vertrek${name ? ` via ${name}` : ""}`;
    case "fork":
      return `Houd ${modifier === "left" ? "links" : modifier === "right" ? "rechts" : "rechtdoor"} aan${name ? ` richting ${name}` : ""}`;
    default:
      return name ? `Volg ${name}` : "Rijd rechtdoor";
  }
}

export default function NavigationPanel({
  steps,
  currentStepIndex,
  distanceToNextManeuver,
  nextChargingStop,
  destination,
  destinationName,
  currentBattery,
  currentConsumptionKWh100,
  onConsumptionSubmit,
  estimatedBattery,
  onBatteryChange,
  onStop,
  headingUp,
  rangeWarning,
  onToggleHeadingUp,
  routeChangedStops,
  currentSpeedKmh,
  hasGps,
  gpsError,
  trafficIncidents,
}: NavigationPanelProps) {
  const [editingBattery, setEditingBattery] = useState(false);
  const [batteryDraft, setBatteryDraft] = useState(currentBattery);
  const [consumptionPromptOpen, setConsumptionPromptOpen] = useState(false);
  const [consumptionDraft, setConsumptionDraft] = useState(
    String(Math.round(currentConsumptionKWh100 * 10) / 10),
  );
  const [consumptionPromptCycle, setConsumptionPromptCycle] = useState(0);
  const [trafficItemIndex, setTrafficItemIndex] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(
      () => {
        setConsumptionDraft(String(Math.round(currentConsumptionKWh100 * 10) / 10));
        setConsumptionPromptOpen(true);
      },
      45 * 60 * 1000,
    );
    return () => window.clearTimeout(timer);
  }, [consumptionPromptCycle]);
  const finishConsumptionPrompt = (save: boolean) => {
    const value = Number(consumptionDraft.replace(",", "."));
    if (save && Number.isFinite(value) && value >= 5 && value <= 80) onConsumptionSubmit(value);
    setConsumptionPromptOpen(false);
    setConsumptionPromptCycle((cycle) => cycle + 1);
  };
  const incidentKey = (trafficIncidents ?? []).map((incident) => incident.id).join("|");
  const trafficItemCount = trafficIncidents?.length ?? 0;
  useEffect(() => {
    setTrafficItemIndex(0);
    if (trafficItemCount === 0) return;
    const timer = window.setInterval(() => {
      setTrafficItemIndex((current) => (current + 1) % trafficItemCount);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [trafficItemCount, incidentKey]);
  const currentStep = steps[currentStepIndex];
  const nextStep = steps[currentStepIndex + 1];
  const liveDistance = distanceToNextManeuver ?? currentStep?.distance ?? 0;
  const destinationTitle =
    [destinationName, steps[steps.length - 1]?.name]
      .map((value) => value?.trim())
      .find((value) => !!value && !/^(eindbestemming|bestemming|destination)$/i.test(value)) ??
    "Bestemming";

  return (
    <div className="pointer-events-none fixed inset-0 z-[6000] flex flex-col justify-between p-2 pt-[max(6px,env(safe-area-inset-top))] pb-[max(6px,env(safe-area-inset-bottom))] sm:p-3">
      <div className="pointer-events-auto mx-auto w-full max-w-[390px] space-y-1">
        <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[#07111f]/75 px-3 py-1.5 text-white shadow-[0_12px_40px_rgba(0,0,0,.38)] backdrop-blur-2xl">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-400/15 text-cyan-300">
              <NavIcon size={19} />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-black tracking-[.18em]">TESLANAVIGATION</div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[10px] font-semibold text-slate-300">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${hasGps ? "bg-emerald-400 shadow-[0_0_9px_#34d399]" : gpsError ? "bg-rose-400" : "bg-amber-400 animate-pulse"}`}
                />
                {hasGps
                  ? "GPS-positie actief"
                  : gpsError
                    ? "Locatietoegang vereist"
                    : "GPS-positie zoeken…"}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="rounded-lg bg-white/[.07] px-2 py-1 text-right">
              <div className="text-[9px] font-bold uppercase tracking-widest text-slate-400">
                Snelheid
              </div>
              <div className="text-base font-black leading-none tabular-nums">
                {currentSpeedKmh == null ? "—" : currentSpeedKmh}
                <span className="ml-1 text-[9px] font-semibold text-slate-400">km/u</span>
              </div>
            </div>
            <button
              onClick={onToggleHeadingUp}
              aria-label={headingUp ? "Schakel naar noord boven" : "Schakel naar rijrichting boven"}
              title={headingUp ? "Schakel naar noord boven" : "Schakel naar rijrichting boven"}
              className={`flex h-9 w-9 items-center justify-center rounded-lg border ${headingUp ? "border-cyan-300/40 bg-cyan-400/15 text-cyan-200" : "border-white/10 bg-white/[.06] text-slate-100"}`}
            >
              <Compass size={18} />
            </button>
            <button
              onClick={onStop}
              title="Navigatie stoppen"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-rose-400/20 bg-rose-500/15 text-rose-200"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-white/15 bg-gradient-to-br from-[#102b50]/85 via-[#0a1c35]/85 to-[#07111f]/85 text-white shadow-[0_10px_30px_rgba(0,0,0,.38)] backdrop-blur-2xl">
          <div className="flex items-center justify-between gap-3 px-2.5 pt-1.5 sm:px-3">
            <div className="text-[9px] font-extrabold uppercase tracking-[.18em] text-cyan-200/80">
              Volgende manoeuvre
            </div>
            <div className="max-w-[55%] truncate rounded-full border border-white/10 bg-white/[.07] px-2 py-0.5 text-[9px] font-semibold text-slate-200">
              {currentStep?.name || "Route volgen"}
            </div>
          </div>
          <div className="flex items-center gap-3 px-2.5 pb-2 pt-1 sm:gap-3 sm:px-3 sm:pb-2">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-cyan-200/20 bg-cyan-300/10 shadow-inner sm:h-10 sm:w-10">
              {currentStep ? (
                getManeuverIcon(currentStep.maneuver.type, currentStep.maneuver.modifier, 25)
              ) : (
                <LocateFixed size={25} />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[22px] font-black leading-none tracking-[-.04em] sm:text-[24px]">
                {formatNavigationDistance(liveDistance)}
              </div>
              <div className="mt-1 text-sm font-bold leading-tight sm:text-base">
                {currentStep
                  ? getManeuverText(
                      currentStep.maneuver.type,
                      currentStep.maneuver.modifier,
                      currentStep.name,
                      currentStep.maneuver.exit,
                      currentStep.instruction,
                    )
                  : "Volg de route"}
              </div>
              {nextStep && (
                <div className="mt-1 flex items-center gap-1 text-[10px] text-slate-300">
                  <ChevronRight size={13} className="text-cyan-300" /> Daarna:{" "}
                  {getManeuverText(
                    nextStep.maneuver.type,
                    nextStep.maneuver.modifier,
                    nextStep.name,
                    nextStep.maneuver.exit,
                    nextStep.instruction,
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
        {routeChangedStops && (
          <div className="rounded-2xl border border-amber-300/30 bg-amber-400/95 px-4 py-3 text-slate-950 shadow-xl">
            <div className="text-sm font-black">Route automatisch aangepast</div>
            <div className="mt-1 text-xs">
              {routeChangedStops.length
                ? routeChangedStops
                    .map(
                      (stop, i) =>
                        `${i + 1}. ${stop.charger.name} · laden tot ${stop.batteryAfter}%`,
                    )
                    .join(" • ")
                : "Je hebt geen laadstops meer nodig."}
            </div>
          </div>
        )}
      </div>

      {trafficItemCount > 0 && (
        <div className="pointer-events-auto absolute right-2 top-[42%] z-20 w-[min(280px,calc(100%-1rem))]">
          {trafficItemIndex >= 0 &&
            trafficItemIndex < trafficItemCount &&
            (() => {
              const incident = trafficIncidents?.[trafficItemIndex];
              if (!incident) return null;
              const dateTime = (value: string | null) =>
                value
                  ? new Date(value).toLocaleString("nl-NL", {
                      day: "2-digit",
                      month: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    })
                  : null;
              const start = dateTime(incident.startTime);
              const end = dateTime(incident.endTime);
              const kind =
                incident.category === 9
                  ? "Wegwerkzaamheden"
                  : incident.category === 6
                    ? "File"
                    : incident.category === 7
                      ? "Rijstrook afgesloten"
                      : incident.category === 8
                        ? "Weg afgesloten"
                        : "Ongeval";
              return (
                <div
                  role="status"
                  aria-live="polite"
                  className="rounded-xl border border-amber-300/35 bg-amber-500/95 px-3 py-2 text-slate-950 shadow-xl"
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-black">
                    <span className="flex items-center gap-2">
                      <AlertTriangle size={15} />
                      Op je route · {incident.timeValidity === "future" ? "Gepland · " : ""}
                      {kind}
                    </span>
                    {incident.delayMin !== null && <span>+{incident.delayMin} min</span>}
                  </div>
                  <div className="mt-1 text-[11px] font-semibold">
                    {incident.description}
                    {incident.road ? " · " + incident.road : ""}
                  </div>
                  {(incident.from || incident.to) && (
                    <div className="text-[10px]">
                      {incident.from}
                      {incident.from && incident.to ? " → " : ""}
                      {incident.to}
                    </div>
                  )}
                  <div className="mt-0.5 text-[9px]">
                    {incident.timeValidity === "future"
                      ? "Start: " + (start ?? "onbekend")
                      : start
                        ? "Sinds: " + start
                        : "Starttijd onbekend"}
                    {end ? " · Verwacht einde: " + end : ""}
                  </div>
                  {trafficItemCount > 1 && (
                    <div className="mt-1 text-right text-[9px] font-semibold opacity-70">
                      Melding {trafficItemIndex + 1} van {trafficItemCount} · wisselt elke 8
                      seconden
                    </div>
                  )}
                </div>
              );
            })()}
        </div>
      )}
      <div className="pointer-events-auto mx-auto w-full max-w-[390px] space-y-1.5">
        {rangeWarning && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-amber-300/40 bg-amber-500/95 px-3 py-2 text-slate-950 shadow-xl"
          >
            <AlertTriangle size={18} className="mt-0.5 shrink-0" />
            <div className="text-xs font-semibold leading-snug">{rangeWarning}</div>
          </div>
        )}
        {destination && (
          <div className="rounded-xl border border-white/10 bg-[#07111f]/75 px-3 py-2 text-white shadow-[0_12px_35px_rgba(0,0,0,.32)] backdrop-blur-xl">
            <div className="truncate text-sm font-bold">{destinationTitle}</div>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-slate-300">
              <span>
                <Clock size={11} className="mr-1 inline" />
                {arrivalClock(destination.etaMin)}
              </span>
              <span>{formatMin(destination.etaMin)}</span>
              <span>
                <MapPin size={11} className="mr-1 inline" />
                {formatKm(destination.kmFromHere)}
              </span>
              {!nextChargingStop && (
                <span className="font-bold text-emerald-300">
                  Batterij bij aankomst ~{Math.round(destination.arrivalPercent)}%
                </span>
              )}
            </div>
          </div>
        )}
        {nextChargingStop && (
          <div className="rounded-xl border border-amber-300/25 bg-gradient-to-br from-[#182a3b]/95 via-[#0b1b2b]/95 to-[#07111f]/95 px-2.5 py-2 text-white shadow-[0_10px_30px_rgba(0,0,0,.38)] backdrop-blur-2xl">
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-400/15 text-amber-300">
                <Zap size={19} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[10px] font-extrabold uppercase tracking-[.18em] text-amber-300">
                  Volgende Supercharger
                </div>
                <div className="truncate text-sm font-black">
                  {nextChargingStop.stop.charger.name}
                </div>
                <div className="mt-0.5 text-[11px] font-semibold text-slate-200">
                  <MapPin size={11} className="mr-1 inline" />
                  {formatKm(nextChargingStop.kmFromHere)}{" "}
                  <Clock size={11} className="mx-1 inline" />
                  {formatMin(nextChargingStop.etaMin)}
                </div>
              </div>
              <ChevronRight size={21} className="shrink-0 text-slate-400" />
            </div>
            <div className="mt-2 flex items-center justify-between border-t border-white/10 pt-2">
              <div>
                <div className="text-[9px] font-bold uppercase tracking-[.16em] text-slate-400">
                  Batterij bij aankomst
                </div>
                <div
                  className={`mt-0.5 text-2xl font-black leading-none tabular-nums ${nextChargingStop.arrivalPercent < 5 ? "text-rose-400" : "text-emerald-300"}`}
                >
                  ~{Math.round(nextChargingStop.arrivalPercent)}%
                </div>
              </div>
              <div className="text-right">
                <div className="text-[9px] text-slate-400">Batterij bij vertrek</div>
                {editingBattery ? (
                  <div className="mt-1 flex items-center gap-1">
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={batteryDraft}
                      onChange={(e) => setBatteryDraft(parseInt(e.target.value) || 0)}
                      className="w-14 rounded-lg border border-white/15 bg-slate-900 px-2 py-1 text-sm"
                      autoFocus
                    />
                    <button
                      onClick={() => {
                        onBatteryChange(Math.max(1, Math.min(100, batteryDraft)));
                        setEditingBattery(false);
                      }}
                      className="rounded-lg bg-emerald-400 px-2 py-1 text-[10px] font-bold text-slate-950"
                    >
                      OK
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => {
                      setBatteryDraft(currentBattery);
                      setEditingBattery(true);
                    }}
                    className="mt-0.5 text-sm font-black text-white"
                  >
                    {currentBattery}%{" "}
                    <span className="text-[10px] font-medium text-slate-400">aanpassen</span>
                  </button>
                )}
                {estimatedBattery !== null && (
                  <div className="mt-0.5 text-[10px] text-emerald-300">
                    Nu verwacht ~{Math.round(estimatedBattery)}%
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      {consumptionPromptOpen && (
        <div
          role="dialog"
          aria-modal="false"
          aria-label="Actueel verbruik bijwerken"
          className="pointer-events-auto absolute bottom-[max(112px,calc(env(safe-area-inset-bottom)+108px))] left-3 right-3 mx-auto max-w-[390px] rounded-2xl border border-cyan-300/35 bg-[#071827]/95 p-3 text-white shadow-2xl backdrop-blur-xl"
        >
          <div className="text-sm font-black">Hoeveel verbruik je momenteel?</div>
          <p className="mt-1 text-[11px] leading-snug text-slate-300">
            Vul je actuele gemiddelde verbruik in kWh/100 km in. Ik pas de resterende
            accuverwachting hierop aan.
          </p>
          <div className="mt-2 flex items-center gap-2">
            <input
              aria-label="Verbruik in kWh per 100 kilometer"
              type="number"
              min="5"
              max="80"
              step="0.1"
              inputMode="decimal"
              value={consumptionDraft}
              onChange={(event) => setConsumptionDraft(event.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-white/15 bg-slate-900 px-3 py-2 text-base font-bold text-white outline-none focus:border-cyan-300"
            />
            <span className="shrink-0 text-xs text-slate-300">kWh/100 km</span>
            <button
              type="button"
              onClick={() => finishConsumptionPrompt(true)}
              disabled={
                !Number.isFinite(Number(consumptionDraft.replace(",", "."))) ||
                Number(consumptionDraft.replace(",", ".")) < 5 ||
                Number(consumptionDraft.replace(",", ".")) > 80
              }
              className="rounded-lg bg-cyan-400 px-3 py-2 text-xs font-black text-slate-950 disabled:opacity-40"
            >
              Opslaan
            </button>
          </div>
          <button
            type="button"
            onClick={() => finishConsumptionPrompt(false)}
            className="mt-2 w-full rounded-lg border border-white/10 bg-white/[.06] px-3 py-2 text-xs font-semibold text-slate-200"
          >
            Overslaan · vraag over 45 minuten opnieuw
          </button>
        </div>
      )}
    </div>
  );
}
