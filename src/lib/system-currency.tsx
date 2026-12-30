import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { getSystemCurrency } from "@/lib/admin.functions";

type CurrencyContextValue = {
  currency: string;
  rates: Record<string, number>;
  convert: (amount: number, sourceCurrency?: string | null) => number | null;
  format: (
    amount: number,
    sourceCurrency?: string | null,
    fractionDigits?: number,
  ) => string | null;
};
const CurrencyContext = createContext<CurrencyContextValue>({
  currency: "EUR",
  rates: { EUR: 1 },
  convert: (amount, source) => ((source || "EUR").toUpperCase() === "EUR" ? amount : null),
  format: (amount, source, digits = 2) => {
    const code = (source || "EUR").toUpperCase();
    try {
      return new Intl.NumberFormat("nl-NL", {
        style: "currency",
        currency: code,
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }).format(amount);
    } catch {
      return amount.toFixed(digits) + " " + code;
    }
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
    return () => {
      active = false;
      window.removeEventListener("tn-system-currency-updated", changed);
    };
  }, []);
  useEffect(() => {
    let active = true;
    const loadRates = async () => {
      const merged: Record<string, number> = { EUR: 1 };
      let loaded = false;
      // Use two independent free rate sources. The backup fills currencies
      // that may be missing or temporarily unavailable at the primary source.
      const sources = [
        async () => {
          const response = await fetch("https://api.frankfurter.app/latest?from=EUR", {
            cache: "no-store",
          });
          if (!response.ok) throw new Error("Frankfurter HTTP " + response.status);
          const data = (await response.json()) as { rates?: Record<string, number> };
          if (!data.rates || typeof data.rates !== "object")
            throw new Error("Frankfurter returned no rates");
          Object.assign(merged, data.rates);
          loaded = true;
        },
        async () => {
          const response = await fetch("https://open.er-api.com/v6/latest/EUR", {
            cache: "no-store",
          });
          if (!response.ok) throw new Error("ExchangeRate-API HTTP " + response.status);
          const data = (await response.json()) as {
            result?: string;
            rates?: Record<string, number>;
          };
          if (data.result !== "success" || !data.rates || typeof data.rates !== "object")
            throw new Error("ExchangeRate-API returned no rates");
          for (const [code, rate] of Object.entries(data.rates)) {
            if (!(code in merged) && Number.isFinite(rate) && rate > 0) merged[code] = rate;
          }
          loaded = true;
        },
      ];
      const results = await Promise.allSettled(sources.map((source) => source()));
      if (active && loaded) setRates(merged);
      if (!loaded)
        console.error("[TeslaNavigation] Beide wisselkoersbronnen zijn niet beschikbaar:", results);
    };
    void loadRates();
    return () => {
      active = false;
    };
  }, []);
  const convert = useCallback(
    (amount: number, sourceCurrency?: string | null) => {
      if (!Number.isFinite(amount)) return null;
      if (amount === 0) return 0;
      const source = (sourceCurrency || "EUR").trim().toUpperCase();
      if (source === currency) return amount;
      const sourceRate = rates[source] ?? (source === "EUR" ? 1 : undefined);
      const targetRate = rates[currency] ?? (currency === "EUR" ? 1 : undefined);
      if (!sourceRate || !targetRate || sourceRate <= 0 || targetRate <= 0) return null;
      return (amount / sourceRate) * targetRate;
    },
    [currency, rates],
  );
  const format = useCallback(
    (amount: number, sourceCurrency?: string | null, fractionDigits = 2) => {
      const converted = convert(amount, sourceCurrency);
      if (converted === null) return null;
      try {
        return new Intl.NumberFormat("nl-NL", {
          style: "currency",
          currency,
          minimumFractionDigits: fractionDigits,
          maximumFractionDigits: fractionDigits,
        }).format(converted);
      } catch {
        return converted.toFixed(fractionDigits) + " " + currency;
      }
    },
    [convert, currency],
  );
  const value = useMemo(
    () => ({ currency, rates, convert, format }),
    [currency, rates, convert, format],
  );
  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
}
export function useCurrencyContext() {
  return useContext(CurrencyContext);
}

// Compatibility for components that still import the original hook name.
export function useSystemCurrency() {
  return useCurrencyContext();
}
