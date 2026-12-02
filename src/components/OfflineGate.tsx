import { useState } from "react";

const NEW_SITE_URL = "https://teslanavigation.milantuin12.workers.dev/";
const REQUIRED_DEV_CLICKS = 5;

export default function OfflineGate({ onUnlock }: { onUnlock: () => void }) {
  const [devClicks, setDevClicks] = useState(0);

  const handleDevClick = () => {
    const next = devClicks + 1;
    if (next >= REQUIRED_DEV_CLICKS) {
      onUnlock();
    } else {
      setDevClicks(next);
    }
  };

  return (
    <main
      className="fixed inset-0 z-[9999] flex min-h-screen w-full flex-col items-center justify-center px-6 py-10 text-center"
      style={{ backgroundColor: "#000000", color: "#ffffff" }}
    >
      <div className="flex max-w-lg flex-col items-center gap-6">
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">
          Deze app is OFFLINE
        </h1>
        <p className="text-sm sm:text-base" style={{ color: "#a1a1aa" }}>
          Deze versie is niet meer actief. Ga naar de nieuwe site:
        </p>
        <a
          href={NEW_SITE_URL}
          rel="noopener noreferrer"
          className="inline-flex flex-col items-center gap-1 rounded-xl border px-6 py-4 transition-opacity hover:opacity-85"
          style={{ borderColor: "#27272a", backgroundColor: "#09090b", color: "#ffffff" }}
        >
          <span className="text-xs font-semibold uppercase tracking-widest" style={{ color: "#38bdf8" }}>
            NIEUWE SITE
          </span>
          <span className="break-all text-sm font-medium underline underline-offset-4 sm:text-base">
            {NEW_SITE_URL}
          </span>
        </a>
      </div>

      <button
        type="button"
        onClick={handleDevClick}
        className="fixed bottom-4 right-4 cursor-pointer select-none touch-manipulation px-3 py-2 text-xs font-mono tracking-widest transition-opacity hover:opacity-80"
        style={{ color: "#3f3f46", background: "transparent", border: "none" }}
        aria-label="DEV."
      >
        DEV.
      </button>
    </main>
  );
}