import { useMemo } from "react";
import { Check, ChevronDown, X } from "lucide-react";

export interface MultiSelectOption {
  value: string;
  label: string;
}

interface Props {
  label: string;
  options: MultiSelectOption[];
  value: string[];
  onChange: (value: string[]) => void;
  allLabel?: string;
  className?: string;
}

export default function MultiSelectFilter({
  label,
  options,
  value,
  onChange,
  allLabel,
  className = "",
}: Props) {
  const selectedLabels = useMemo(
    () => options.filter((option) => value.includes(option.value)).map((option) => option.label),
    [options, value],
  );
  const toggle = (optionValue: string) => {
    onChange(
      value.includes(optionValue)
        ? value.filter((item) => item !== optionValue)
        : [...value, optionValue],
    );
  };
  return (
    <details className={`relative min-w-0 ${className}`}>
      <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-2 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-2 text-xs text-white [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 truncate">
          {label}:{" "}
          {value.length === 0
            ? (allLabel ?? "Alles")
            : value.length === 1
              ? selectedLabels[0]
              : `${value.length} geselecteerd`}
        </span>
        <ChevronDown size={14} className="shrink-0 text-slate-400" />
      </summary>
      <div className="absolute left-0 top-full z-50 mt-1 max-h-64 min-w-full w-max max-w-[min(22rem,90vw)] overflow-y-auto rounded-lg border border-slate-600 bg-slate-900 p-2 shadow-2xl">
        <div className="mb-2 flex items-center justify-between gap-3 border-b border-slate-700 pb-2">
          <span className="text-[11px] font-semibold text-slate-300">{label}</span>
          {value.length > 0 && (
            <button
              type="button"
              onClick={() => onChange([])}
              className="flex items-center gap-1 text-[10px] text-cyan-300 hover:text-white"
            >
              <X size={12} /> Wissen
            </button>
          )}
        </div>
        <div className="space-y-0.5">
          {options.map((option) => {
            const checked = value.includes(option.value);
            return (
              <label
                key={option.value}
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
              >
                <span
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${checked ? "border-cyan-400 bg-cyan-500 text-slate-950" : "border-slate-500"}`}
                >
                  {checked && <Check size={12} />}
                </span>
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={checked}
                  onChange={() => toggle(option.value)}
                />
                <span>{option.label}</span>
              </label>
            );
          })}
          {options.length === 0 && (
            <p className="px-2 py-2 text-xs text-slate-500">Geen opties beschikbaar</p>
          )}
        </div>
      </div>
    </details>
  );
}
