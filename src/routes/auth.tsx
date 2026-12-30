import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import { signUp, resetPassword } from "@/lib/auth.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

export const Route = createFileRoute("/auth")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Inloggen — Tesla Routeplanner" },
      { name: "description", content: "Log in of maak een account om je routes op te slaan." },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [recoveryToken, setRecoveryToken] = useState("");
  const [newPassword, setNewPassword] = useState("");

  useEffect(() => {
    let active = true;
    const oauthError = new URLSearchParams(window.location.search).get("oauth_error");
    if (oauthError) {
      const messages: Record<string, string> = {
        google_not_configured:
          "Google-inloggen is nog niet ingesteld. De Google OAuth-sleutels ontbreken in Cloudflare.",
        google_state: "De Google-inlogsessie is verlopen of ongeldig. Probeer opnieuw.",
        google_cancelled: "Google-inloggen is geannuleerd.",
      };
      setAuthError(messages[oauthError] || oauthError);
    }
    void fetch("/api/auth/me", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as {
          id: string;
          email: string;
          display_name: string | null;
          is_admin: boolean;
        };
      })
      .then((user) => {
        if (!active || !user) return;
        window.location.assign("/");
      })
      .catch(() => {
        if (active)
          setAuthError(
            "De Cloudflare-inlogserver is nog niet beschikbaar. Probeer het later opnieuw.",
          );
      });
    return () => {
      active = false;
    };
  }, []);

  const onResetPassword = async () => {
    setBusy(true);
    setAuthError("");
    try {
      await resetPassword({
        data: { email: email.trim(), password: newPassword, token: recoveryToken },
      });
      toast.success("Wachtwoord gewijzigd. Je kunt nu inloggen.");
      setRecoveryOpen(false);
      setPassword("");
      setNewPassword("");
      setRecoveryToken("");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Wachtwoord herstellen mislukt.";
      setAuthError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setAuthError("");
    try {
      if (mode === "login") {
        // Authenticate through the Worker-owned same-origin endpoint. It
        // writes the __Host-tn-session cookie directly and returns a normal
        // JSON error for invalid credentials or database failures.
        const response = await fetch("/api/auth/login", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: email.trim(), password }),
        });
        const result = (await response.json().catch(() => null)) as { error?: string } | null;
        if (!response.ok)
          throw new Error(result?.error || "Inloggen mislukt (HTTP " + response.status + ").");
        toast.success("Ingelogd");
        window.location.assign("/");
      } else {
        await signUp({ data: { email: email.trim(), password } });
        toast.success("Account aangemaakt en ingelogd");
        window.location.assign("/");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Inloggen is mislukt.";
      setAuthError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-900 text-white flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-slate-800 rounded-xl p-6 shadow-xl">
        <div className="flex justify-between items-center mb-6">
          <h1 className="text-2xl font-bold">{mode === "login" ? "Inloggen" : "Registreren"}</h1>
          <Link to="/" className="text-sm text-slate-400 hover:text-white">
            ← Terug
          </Link>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            window.location.assign("/api/auth/google");
          }}
          className="mb-4 w-full border-slate-600 bg-white text-slate-900 hover:bg-slate-100"
        >
          <span className="mr-2 inline-flex h-5 w-5 items-center justify-center rounded-full bg-white font-bold text-blue-600">
            G
          </span>
          Doorgaan met Google
        </Button>
        <div className="mb-4 flex items-center gap-3 text-xs text-slate-500">
          <span className="h-px flex-1 bg-slate-700" />
          of met e-mail
          <span className="h-px flex-1 bg-slate-700" />
        </div>
        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <Label htmlFor="email">E-mail</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="bg-slate-700 border-slate-600"
            />
          </div>
          <div>
            <Label htmlFor="password">Wachtwoord</Label>
            <Input
              id="password"
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              required
              minLength={mode === "login" ? 1 : 10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="bg-slate-700 border-slate-600"
            />
          </div>
          <Button type="submit" disabled={busy} className="w-full bg-red-600 hover:bg-red-700">
            {busy ? "Bezig…" : mode === "login" ? "Inloggen" : "Account aanmaken"}
          </Button>
          {mode === "register" && (
            <p className="text-xs text-slate-400">Gebruik minimaal 10 tekens voor je wachtwoord.</p>
          )}
        </form>
        {authError && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-red-500/50 bg-red-950/50 p-3 text-sm text-red-200 break-words"
          >
            <strong>Inloggen mislukt</strong>
            <p className="mt-1">{authError}</p>
          </div>
        )}

        <div className="mt-3">
          <button
            type="button"
            className="text-sm text-red-400 hover:text-red-300"
            onClick={() => {
              setRecoveryOpen(!recoveryOpen);
              setAuthError("");
            }}
          >
            {recoveryOpen ? "Wachtwoordherstel sluiten" : "Wachtwoord vergeten?"}
          </button>
          {recoveryOpen && (
            <div className="mt-3 space-y-2 rounded-lg border border-slate-600 p-3">
              <p className="text-xs text-slate-300">
                Vul hierboven het e-mailadres van je account in. Gebruik hieronder de tijdelijke
                Cloudflare-beheerderscode die je zelf hebt ingesteld.
              </p>
              <Label htmlFor="recovery-token">Cloudflare-code</Label>
              <Input
                id="recovery-token"
                type="password"
                autoComplete="off"
                value={recoveryToken}
                onChange={(e) => setRecoveryToken(e.target.value)}
                className="bg-slate-700 border-slate-600"
              />
              <Label htmlFor="new-password">Nieuw wachtwoord (minimaal 10 tekens)</Label>
              <Input
                id="new-password"
                type="password"
                autoComplete="new-password"
                minLength={10}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="bg-slate-700 border-slate-600"
              />
              <Button
                type="button"
                onClick={onResetPassword}
                disabled={
                  busy || !email.trim() || recoveryToken.length < 32 || newPassword.length < 10
                }
                className="w-full bg-blue-600 hover:bg-blue-700"
              >
                Nieuw wachtwoord instellen
              </Button>
            </div>
          )}
        </div>
        <p className="text-center mt-6 text-sm text-slate-400">
          {mode === "login" ? "Nog geen account?" : "Al een account?"}{" "}
          <button
            type="button"
            className="text-red-400 hover:text-red-300"
            onClick={() => {
              setAuthError("");
              setMode(mode === "login" ? "register" : "login");
            }}
          >
            {mode === "login" ? "Registreren" : "Inloggen"}
          </button>
        </p>
      </div>
    </div>
  );
}
