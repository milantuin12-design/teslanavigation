import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { getSystemCurrency } from "@/lib/admin.functions";

type CurrencyContextValue = {
  currency: string;
  rates: Record<string, number>;
  convert: (amount: number, sourceCurrency?: string | null) => number | null;
  format: (amount: number, sourceCurrency?: string | null, fractionDigits?: number) => string | null;
};
const CurrencyContext = createContext<CurrencyContextValue>({
  currency: "EUR", rates: { EUR: 1 },
  convert: (amount, source) => (source || "EUR").toUpperCase() === "EUR" ? amount : null,
  format: (amount, source, digits = 2) => {
    const code = (source || "EUR").toUpperCase();
    try { return new Intl.NumberFormat("nl-NL", { style: "currency", currency: code, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(amount); }
    catch { return amount.toFixed(digits) + " " + code; }
  },
});

export function SystemCurrencyProvider({ children }: { children: ReactNode }) {
  const [currency, setCurrency] = useState("EUR");
  const [rates, setRates] = useState<Record<string, number>>({ EUR: 1 });
  useEffect(() => {
    let active = true;
    const loadCurrency = async () => {
      try {
        const result = await getSystemCurrency();
        if (active && /^[A-Z]{3}$/.test(result.currency)) setCurrency(result.currency);
      } catch (error) {
        console.error("[TeslaNavigation] Standaardvaluta ophalen mislukt:", error);
      }
    };
    void loadCurrency();
    const changed = (event: Event) => {
      const code = (event as CustomEvent<{ currency?: string }>).detail?.currency;
      if (code && /^[A-Z]{3}$/.test(code)) setCurrency(code);
      else void loadCurrency();
    };
    window.addEventListener("tn-system-currency-updated", changed);
    return () => { active = false; window.removeEventListener("tn-system-currency-updated", changed); };
  }, []);
  useEffect(() => {
    let active = true;
    fetch("https://api.frankfurter.app/latest?from=EUR", { cache: "no-store" })
      .then((response) => { if (!response.ok) throw new Error("Wisselkoersen niet beschikbaar"); return response.json(); })
      .then((data: { rates?: Record<string, number> }) => {
        if (active && data.rates) setRates({ EUR: 1, ...data.rates });
      })
      .catch((error) => console.error("[TeslaNavigation] Wisselkoersen ophalen mislukt:", error));
    return () => { active = false; };
  }, []);
  const convert = useCallback((amount: number, sourceCurrency?: string | null) => {
    if (!Number.isFinite(amount)) return null;
    if (amount === 0) return 0;
    const source = (sourceCurrency || "EUR").trim().toUpperCase();
    if (source === currency) return amount;
    const sourceRate = rates[source] ?? (source === "EUR" ? 1 : undefined);
    const targetRate = rates[currency] ?? (currency === "EUR" ? 1 : undefined);
    if (!sourceRate || !targetRate || sourceRate <= 0 || targetRate <= 0) return null;
    return amount / sourceRate * targetRate;
  }, [currency, rates]);
  const format = useCallback((amount: number, sourceCurrency?: string | null, fractionDigits = 2) => {
    const converted = convert(amount, sourceCurrency);
    if (converted === null) return null;
    try {
      return new Intl.NumberFormat("nl-NL", { style: "currency", currency, minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits }).format(converted);
    } catch { return converted.toFixed(fractionDigits) + " " + currency; }
  }, [convert, currency]);
  const value = useMemo(() => ({ currency, rates, convert, format }), [currency, rates, convert, format]);
  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
}
export function useSystemCurrency() { return useContext(CurrencyContext); }
