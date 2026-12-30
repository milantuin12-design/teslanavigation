import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronDown,
  Megaphone,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { listSiteUpdates } from "@/lib/admin.functions";
import type { SiteUpdate } from "@/lib/tesla-types";

const importanceStyle: Record<string, { label: string; className: string; icon: typeof Zap }> = {
  critical: {
    label: "Belangrijk",
    className: "border-red-400/30 bg-red-500/10 text-red-300",
    icon: Zap,
  },
  high: {
    label: "Nieuw",
    className: "border-amber-400/30 bg-amber-500/10 text-amber-200",
    icon: Sparkles,
  },
  normal: {
    label: "Update",
    className: "border-blue-400/30 bg-blue-500/10 text-blue-200",
    icon: Megaphone,
  },
  low: {
    label: "Info",
    className: "border-slate-400/20 bg-slate-500/10 text-slate-300",
    icon: CalendarDays,
  },
};

/** Toont nieuwe productupdates als een overzichtelijke, visuele release-popup. */
export default function SiteUpdatesPopup() {
  const [dismissed, setDismissed] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const hasShownForPageLoad = useRef(false);
  const { data } = useQuery({
    queryKey: ["site-updates"],
    queryFn: () => listSiteUpdates(),
    staleTime: 60_000,
  });

  const updates: SiteUpdate[] = (data ?? []).filter((u) => u.visible).slice(0, 5);

  // Toon het updatevenster bij iedere nieuwe app-start, ook als de gebruiker
  // het bij een eerdere sessie al heeft gesloten.
  useEffect(() => {
    if (data === undefined || hasShownForPageLoad.current) return;
    hasShownForPageLoad.current = true;
    if (updates.length === 0) return;
    setExpandedId(updates[0].id);
    setDismissed(false);
  }, [data, updates]);

  const close = () => {
    // Alleen sluiten voor deze app-sessie; bij de volgende start verschijnt het weer.
    setDismissed(true);
  };

  if (dismissed || updates.length === 0) return null;

  return (
    <div className="fixed inset-0 z-[2000] flex items-center justify-center overflow-y-auto bg-slate-950/75 px-3 py-6 backdrop-blur-md animate-fade-in">
      <div className="relative my-auto w-full max-w-xl overflow-hidden rounded-3xl border border-white/10 bg-[#0b1220] shadow-[0_30px_100px_rgba(0,0,0,0.65)] animate-rise-in">
        <div className="relative overflow-hidden border-b border-white/10 bg-gradient-to-br from-blue-600/30 via-indigo-600/15 to-slate-900 px-5 pb-5 pt-6 sm:px-7">
          <div className="pointer-events-none absolute -right-10 -top-16 h-48 w-48 rounded-full bg-blue-500/20 blur-3xl" />
          <div className="relative flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <span className="grid h-12 w-12 place-items-center rounded-2xl border border-blue-300/20 bg-blue-400/15 text-blue-200 shadow-lg shadow-blue-950/30">
                <Megaphone size={23} />
              </span>
              <div>
                <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-blue-200/80">
                  <Sparkles size={12} /> TeslaNavigation changelog
                </div>
                <h2 className="mt-1 text-xl font-bold tracking-tight text-white sm:text-2xl">
                  Wat is er nieuw?
                </h2>
                <p className="mt-1 text-xs text-slate-300">
                  De nieuwste verbeteringen en toevoegingen op een rij
                </p>
              </div>
            </div>
            <button
              onClick={close}
              aria-label="Sluiten"
              className="rounded-xl border border-white/10 bg-white/5 p-2 text-slate-300 transition hover:bg-white/10 hover:text-white"
            >
              <X size={18} />
            </button>
          </div>
          <div className="relative mt-5 flex items-center gap-2 text-[11px] text-slate-300">
            <span className="rounded-full border border-blue-300/20 bg-blue-400/10 px-2.5 py-1 font-semibold text-blue-100">
              {updates.length} {updates.length === 1 ? "update" : "updates"}
            </span>
            <span>•</span>
            <span>Blijf op de hoogte van TeslaNavigation</span>
          </div>
        </div>

        <div className="max-h-[55vh] space-y-2 overflow-y-auto p-4 sm:p-5">
          {updates.map((u, index) => {
            const open = expandedId === u.id;
            const style = importanceStyle[u.importance] ?? importanceStyle.normal;
            const Icon = style.icon;
            return (
              <article
                key={u.id}
                className={`overflow-hidden rounded-2xl border transition-all ${open ? "border-blue-400/30 bg-slate-800/80 shadow-lg shadow-blue-950/20" : "border-white/[0.07] bg-slate-900/70 hover:border-white/15 hover:bg-slate-800/70"}`}
              >
                <button
                  onClick={() => setExpandedId(open ? null : u.id)}
                  aria-expanded={open}
                  className="flex w-full items-center gap-3 p-3.5 text-left sm:p-4"
                >
                  <span
                    className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl border ${style.className}`}
                  >
                    <Icon size={17} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-semibold text-white">{u.title}</span>
                      {index === 0 && (
                        <span className="rounded-full bg-blue-500/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-blue-200">
                          Laatste
                        </span>
                      )}
                    </span>
                    <span className="mt-1 flex items-center gap-2 text-[10px] text-slate-400">
                      <span className={`rounded-full border px-1.5 py-0.5 ${style.className}`}>
                        {style.label}
                      </span>
                      <span>
                        {new Date(u.publishedAt).toLocaleDateString("nl-NL", {
                          day: "numeric",
                          month: "long",
                          year: "numeric",
                        })}
                      </span>
                    </span>
                  </span>
                  <ChevronDown
                    size={17}
                    className={`shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`}
                  />
                </button>
                {open && (
                  <div className="animate-fade-in px-4 pb-4 pl-[4.25rem]">
                    {u.body && (
                      <p className="whitespace-pre-line text-xs leading-6 text-slate-300">
                        {u.body}
                      </p>
                    )}
                    {u.imageUrl && (
                      <img
                        src={u.imageUrl}
                        alt={u.title}
                        loading="lazy"
                        className="mt-3 max-h-56 w-full rounded-xl border border-white/10 object-cover"
                      />
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>

        <div className="flex flex-col-reverse gap-3 border-t border-white/10 bg-slate-950/60 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p className="text-center text-[10px] text-slate-500 sm:text-left">
            Er komen regelmatig nieuwe verbeteringen bij
          </p>
          <button
            onClick={close}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-blue-950/40 transition hover:brightness-110 active:scale-[0.98]"
          >
            <Check size={16} /> Begrepen <ArrowUpRight size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
