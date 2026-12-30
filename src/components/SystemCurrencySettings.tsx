import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { adminSetSystemCurrency, getSystemCurrency } from "@/lib/admin.functions";
import { toast } from "sonner";

const currencies = [
  ["EUR", "Euro"],
  ["USD", "Amerikaanse dollar"],
  ["GBP", "Britse pond"],
  ["NOK", "Noorse kroon"],
  ["SEK", "Zweedse kroon"],
  ["DKK", "Deense kroon"],
  ["CHF", "Zwitserse frank"],
  ["PLN", "Poolse złoty"],
  ["CZK", "Tsjechische kroon"],
  ["HUF", "Hongaarse forint"],
  ["ISK", "IJslandse kroon"],
  ["CAD", "Canadese dollar"],
  ["AUD", "Australische dollar"],
  ["JPY", "Japanse yen"],
  ["CNY", "Chinese yuan"],
  ["TRY", "Turkse lira"],
  ["RON", "Roemeense leu"],
  ["BGN", "Bulgaarse lev"],
  ["HRK", "Kroatische kuna"],
  ["AED", "VAE-dirham"],
  ["ZAR", "Zuid-Afrikaanse rand"],
] as const;

export default function SystemCurrencySettings({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [currency, setCurrency] = useState("EUR");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const getFn = useServerFn(getSystemCurrency);
  const saveFn = useServerFn(adminSetSystemCurrency);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    void getFn()
      .then((result) => {
        if (active) setCurrency(result.currency || "EUR");
      })
      .catch(() => toast.error("Standaardvaluta kon niet worden geladen."))
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, getFn]);
  const save = async () => {
    setSaving(true);
    try {
      const result = await saveFn({ data: { currency } });
      window.dispatchEvent(
        new CustomEvent("tn-system-currency-updated", { detail: { currency: result.currency } }),
      );
      toast.success(
        "Standaardgeldkoers opgeslagen. De website gebruikt voortaan " + result.currency + ".",
      );
      onOpenChange(false);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Opslaan van de standaardvaluta is mislukt.",
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md border-slate-700 bg-slate-950 text-white">
        <DialogHeader>
          <DialogTitle>Systeeminstellingen · Standaardgeldkoers</DialogTitle>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="system-currency">Valuta voor alle bedragen op de website</Label>
          <select
            id="system-currency"
            value={currency}
            disabled={loading || saving}
            onChange={(event) => setCurrency(event.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-sm text-white"
          >
            {currencies.map(([code, name]) => (
              <option key={code} value={code}>
                {code} — {name}
              </option>
            ))}
          </select>
          <p className="text-xs leading-5 text-slate-400">
            Alle laadprijzen, parkeerkosten, routekosten, tol, vignetten en veerbootkosten worden
            naar deze valuta omgerekend met de actuele beschikbare wisselkoers. Als een koers
            ontbreekt, wordt geen bedrag verzonnen.
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Annuleren
          </Button>
          <Button
            onClick={save}
            disabled={loading || saving}
            className="bg-red-600 hover:bg-red-700"
          >
            {saving ? "Opslaan…" : "Opslaan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
