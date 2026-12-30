import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { signOut } from "@/lib/auth.functions";
import { getMyAccountSettings, getMyUnreadAdminMessageCount } from "@/lib/account.functions";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  User as UserIcon,
  LogOut,
  Shield,
  BookmarkCheck,
  LogIn,
  MessageSquare,
  Settings,
} from "lucide-react";
import { AccountSettingsDialog } from "@/components/AccountSettingsDialog";

type AccountUser = {
  id: string;
  email: string;
  display_name: string | null;
  gender?: string | null;
  is_admin: boolean;
};

export function AccountMenu() {
  const [user, setUser] = useState<AccountUser | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [profileGreeting, setProfileGreeting] = useState("");
  const [profileColor, setProfileColor] = useState("#e82127");
  const [profileImage, setProfileImage] = useState<string | null>(null);
  const [unreadAdminMessages, setUnreadAdminMessages] = useState(0);

  useEffect(() => {
    let active = true;
    // Read the same Worker session endpoint used by the login screen.
    // This keeps the account menu and admin visibility on one cookie/session path.
    void fetch("/api/auth/me", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as AccountUser;
      })
      .then((value) => {
        if (active) setUser(value);
      })
      .catch(() => {
        if (active) setUser(null);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    const refreshUnread = () => {
      void getMyUnreadAdminMessageCount()
        .then((count) => {
          if (active) setUnreadAdminMessages(count);
        })
        .catch(() => {});
    };
    refreshUnread();
    const timer = window.setInterval(refreshUnread, 12000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    let active = true;
    void getMyAccountSettings()
      .then((data) => {
        if (!active) return;
        setProfileGreeting(data.preferences?.greeting ?? "");
        setProfileColor(data.preferences?.profile_color ?? "#e82127");
        setProfileImage(data.preferences?.profile_image_url ?? null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [settingsOpen]);

  if (!user) {
    return (
      <Link to="/auth">
        <Button
          size="sm"
          variant="outline"
          className="bg-slate-800 border-slate-700 hover:bg-slate-700"
        >
          <LogIn className="w-4 h-4 mr-1" /> Inloggen
        </Button>
      </Link>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          className="bg-slate-800 border-slate-700 hover:bg-slate-700"
        >
          <span
            className="mr-1 inline-flex h-5 w-5 items-center justify-center overflow-hidden rounded-full text-white"
            style={{ backgroundColor: profileColor }}
          >
            {profileImage ? (
              <img src={profileImage} alt="" className="h-full w-full object-cover" />
            ) : (
              <UserIcon className="h-3 w-3" />
            )}
          </span>{" "}
          {user.display_name?.trim() || user.email.split("@")[0]}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="bg-slate-800 border-slate-700 text-white">
        {profileGreeting.trim() && (
          <div className="px-2 py-2 text-xs text-slate-300">{profileGreeting}</div>
        )}
        <DropdownMenuItem onSelect={() => setSettingsOpen(true)}>
          <Settings className="w-4 h-4 mr-2" /> Accountinstellingen
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => window.location.assign("/mijn-routes")}>
          <BookmarkCheck className="w-4 h-4 mr-2" /> Mijn routes
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => window.location.assign("/mijn-meldingen")}>
          <MessageSquare className="w-4 h-4 mr-2" /> Chat met admin{" "}
          {unreadAdminMessages > 0 && (
            <span
              className="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-xs font-bold text-white"
              aria-label="Ongelezen chatberichten"
            >
              !
            </span>
          )}
        </DropdownMenuItem>
        {user.is_admin && (
          <>
            <DropdownMenuItem asChild>
              <Link to="/admin">
                <Shield className="w-4 h-4 mr-2" /> Admin
              </Link>
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator className="bg-slate-700" />
        <DropdownMenuItem
          onClick={async () => {
            await signOut();
            window.location.assign("/");
          }}
        >
          <LogOut className="w-4 h-4 mr-2" /> Uitloggen
        </DropdownMenuItem>
      </DropdownMenuContent>
      <AccountSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        isAdmin={!!user.is_admin}
        onSaved={(displayName, gender) => {
          setUser((old) => (old ? { ...old, display_name: displayName, gender } : old));
          window.dispatchEvent(
            new CustomEvent("tn-profile-updated", {
              detail: { display_name: displayName, gender },
            }),
          );
        }}
      />
    </DropdownMenu>
  );
}
