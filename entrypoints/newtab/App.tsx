"use client";

import { useState, useEffect, useMemo } from "react";
import Home from './pages/Home/Home';
import Pomodoro from './pages/Pomodoro/Pomodoro';
import WeeklyGoal from './pages/WeeklyGoal/WeeklyGoal';
import FocusMode from './pages/FocusMode/FocusMode';
import Tools from './pages/Tools/Tools';
import Settings from './pages/Settings/Settings';
import Calendar from './pages/Calendar/Calendar';
import HabitTracker from './pages/HabitTracker/HabitTracker';
import Navbar from '@/components/Navbar';
import PageTransition from '@/components/PageTransition';
import FloatingCircle from '@/components/FloatingCircle';
import {
  SettingsProvider,
  useSettings,
  type AppFontFamily,
  type AppFontSize,
} from '@/lib/SettingsContext';
import { AuthProvider, useAuth } from '@/lib/AuthContext';
import { AuthScreen, RegisterScreen } from './pages/Onboarding/Onboarding';
import Onboarding from './pages/Onboarding/Onboarding';
import { supabase } from '@/lib/supabase';
import { userStorageKey } from '@/lib/userStorage';
import defaultWallpaperOne from '@/assets/default wallpapers/wallhaven-d6q21o.jpg';
import defaultWallpaperTwo from '@/assets/default wallpapers/wallhaven-l87z7l.jpg';
import defaultWallpaperThree from '@/assets/default wallpapers/wallhaven-yqxzqx.jpg';
import './style.css';

type Page = "home" | "pomodoro" | "weekly-goal" | "focus" | "tools" | "settings" | "calendar" | "habit-tracker";

const DEFAULT_WALLPAPERS: Record<string, string> = {
  "default-d6q21o": defaultWallpaperOne,
  "default-l87z7l": defaultWallpaperTwo,
  "default-yqxzqx": defaultWallpaperThree,
};

function getFontFamilyStack(fontFamily: AppFontFamily): string {
  switch (fontFamily) {
    case "System":
      return 'system-ui, -apple-system, "Segoe UI", sans-serif';
    case "Serif":
      return 'Georgia, "Times New Roman", serif';
    case "Mono":
      return 'ui-monospace, "Cascadia Code", Consolas, monospace';
    case "Inter":
    default:
      return '"Inter", system-ui, sans-serif';
  }
}

function getFontScale(fontSize: AppFontSize): string {
  switch (fontSize) {
    case "Small":
      return "0.92";
    case "Large":
      return "1.08";
    case "Medium":
    default:
      return "1";
  }
}

function parseHexColor(hex: string): [number, number, number] {
  const cleaned = hex.trim().replace(/^#/, "");
  const normalized = cleaned.length === 3
    ? cleaned.split("").map((c) => c + c).join("")
    : cleaned;
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    return [72, 101, 81]; // #486551 fallback
  }
  return [
    parseInt(normalized.slice(0, 2), 16),
    parseInt(normalized.slice(2, 4), 16),
    parseInt(normalized.slice(4, 6), 16),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const toLinear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function getContrastTextColor(rgb: [number, number, number]): string {
  const bgLum = relativeLuminance(rgb);
  const contrastWhite = (1.0 + 0.05) / (bgLum + 0.05);
  const darkLum = relativeLuminance([26, 28, 27]);
  const contrastDark = (bgLum + 0.05) / (darkLum + 0.05);
  return contrastDark > contrastWhite ? "#1a1c1b" : "#ffffff";
}

function getIntervalMs(interval: string): number {
  switch (interval) {
    case "15min": return 15 * 60 * 1000;
    case "30min": return 30 * 60 * 1000;
    case "1hr": return 60 * 60 * 1000;
    case "6hr": return 6 * 60 * 60 * 1000;
    case "12hr": return 12 * 60 * 60 * 1000;
    case "24hr": return 24 * 60 * 60 * 1000;
    default: return 30 * 60 * 1000;
  }
}

function AppContent() {
  const { user, loading } = useAuth();
  const [authView, setAuthView] = useState<"login" | "register">("login");
  const [onboarding, setOnboarding] = useState<boolean | null>(null);

  useEffect(() => {
    if (!user) {
      document.documentElement.classList.remove("dark");
      setOnboarding(null);
      return;
    }
    const completedKey = userStorageKey(user.id, "halberd_onboarding_complete");
    const pendingKey = userStorageKey(`registration:${user.email?.toLowerCase() ?? "unknown"}`, "halberd_pending_onboarding");
    if (localStorage.getItem(completedKey) === "true") {
      setOnboarding(false);
      return;
    }
    let cancelled = false;
    const checkOnboarding = async () => {
      if (supabase) {
        const { data } = await supabase
          .from("onboarding_preferences")
          .select("onboarding_completed")
          .eq("user_id", user.id)
          .maybeSingle();
        if (!cancelled && data?.onboarding_completed) {
          localStorage.setItem(completedKey, "true");
          setOnboarding(false);
          return;
        }
        // Any authenticated account without a completed record, including Google accounts,
        // goes through the same onboarding flow.
        if (!cancelled) setOnboarding(true);
        return;
      }
      if (!cancelled) setOnboarding(localStorage.getItem(pendingKey) === "true");
    };
    void checkOnboarding();
    return () => { cancelled = true; };
  }, [user]);

  useEffect(() => {
    const handleRestartOnboarding = () => {
      document.documentElement.classList.remove("dark");
      setOnboarding(true);
    };
    window.addEventListener("halberd-restart-onboarding", handleRestartOnboarding);
    return () => window.removeEventListener("halberd-restart-onboarding", handleRestartOnboarding);
  }, []);

  if (loading || (user && onboarding === null)) {
    return <div className="auth-loading"><span className="material-symbols-outlined">track_changes</span><span>Preparing your workspace...</span></div>;
  }
  if (!user) {
    return authView === "login"
      ? <AuthScreen onRegister={() => setAuthView("register")} />
      : <RegisterScreen onBack={() => setAuthView("login")} onContinue={() => setOnboarding(true)} />;
  }
  if (onboarding) return <Onboarding onComplete={() => setOnboarding(false)} />;
  return <AuthenticatedApp />;
}

function AuthenticatedApp() {
  const {
    appearance,
    navbarPosition,
    liveWallpaper,
    showTodoListInHome,
    wallpapers,
    activeWallpaper,
    wallpaperBlur,
    wallpaperDarkness,
    slideshowSettings,
    slideshowIndex,
    setSlideshowIndex,
  } = useSettings();
  const [currentPage, setCurrentPage] = useState<Page>("home");
  const [focusTrigger, setFocusTrigger] = useState<"center_focus_strong" | "analytics">("analytics");

  useEffect(() => {
    const root = document.documentElement;
    if (appearance.theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    return () => {
      root.classList.remove("dark");
    };
  }, [appearance.theme]);

  const handleNavClick = (icon: string) => {
    if (icon === "timer") {
      setCurrentPage("pomodoro");
    } else if (icon === "center_focus_strong") {
      setCurrentPage("home");
    } else if (icon === "emoji_events") {
      setCurrentPage("weekly-goal");
    } else if (icon === "analytics") {
      setFocusTrigger("analytics");
      setCurrentPage("focus");
    } else if (icon === "construction") {
      setCurrentPage("tools");
    } else if (icon === "settings") {
      setCurrentPage("settings");
    } else if (icon === "calendar_today") {
      setCurrentPage("calendar");
    } else if (icon === "checklist") {
      setCurrentPage("habit-tracker");
    }
  };

  const getActiveItem = () => {
    if (currentPage === "pomodoro") return "timer";
    if (currentPage === "weekly-goal") return "emoji_events";
    if (currentPage === "focus") return focusTrigger;
    if (currentPage === "tools") return "construction";
    if (currentPage === "settings") return "settings";
    if (currentPage === "calendar") return "calendar_today";
    if (currentPage === "habit-tracker") return "checklist";
    return "center_focus_strong";
  };

  const renderPage = (page: Page) => {
    switch (page) {
      case "home":
        return <Home showTodoList={showTodoListInHome} />;
      case "pomodoro":
        return <Pomodoro />;
      case "weekly-goal":
        return <WeeklyGoal />;
      case "focus":
        return <FocusMode />;
      case "tools":
        return <Tools onClose={() => setCurrentPage("home")} />;
      case "settings":
        return <Settings onClose={() => setCurrentPage("home")} />;
      case "calendar":
        return <Calendar />;
      case "habit-tracker":
        return <HabitTracker onClose={() => setCurrentPage("home")} />;
    }
  };

  // Slideshow effect: cycle through images when enabled
  useEffect(() => {
    if (!slideshowSettings.enabled || slideshowSettings.images.length === 0) {
      setSlideshowIndex(0);
      return;
    }

    const intervalMs = getIntervalMs(slideshowSettings.interval);
    const timer = setInterval(() => {
      setSlideshowIndex(prev => (prev + 1) % slideshowSettings.images.length);
    }, intervalMs);

    return () => clearInterval(timer);
  }, [slideshowSettings.enabled, slideshowSettings.interval, slideshowSettings.images.length]);

  // Determine current background image
  let backgroundImage: string | null = defaultWallpaperOne;
  if (slideshowSettings.enabled && slideshowSettings.images.length > 0) {
    backgroundImage = slideshowSettings.images[slideshowIndex] ?? null;
  } else if (activeWallpaper && DEFAULT_WALLPAPERS[activeWallpaper]) {
    backgroundImage = DEFAULT_WALLPAPERS[activeWallpaper]!;
  } else {
    const selectedWallpaper = wallpapers.find((wallpaper) => wallpaper.id === activeWallpaper);
    if (selectedWallpaper) {
      backgroundImage = selectedWallpaper.preview;
    }
  }

  const backgroundStyle = backgroundImage ? {
    backgroundImage: `url("${backgroundImage}")`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
  } : {};

  const accentTokens = useMemo(() => {
    const rgb = parseHexColor(appearance.accentColor);
    const [r, g, b] = rgb;
    const hex = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
    const softAlpha = appearance.theme === "dark" ? 0.24 : 0.14;
    const borderAlpha = appearance.theme === "dark" ? 0.56 : 0.45;
    return {
      accentPrimary: hex,
      accentRgb: `${r}, ${g}, ${b}`,
      accentPrimarySoft: `rgba(${r}, ${g}, ${b}, ${softAlpha})`,
      accentPrimaryBorder: `rgba(${r}, ${g}, ${b}, ${borderAlpha})`,
      accentOnPrimary: getContrastTextColor(rgb),
    };
  }, [appearance.accentColor, appearance.theme]);

  const effectsStyle = {
    "--wallpaper-blur": `${wallpaperBlur}px`,
    "--wallpaper-darkness": `${wallpaperDarkness / 100}`,
    "--accent-primary": accentTokens.accentPrimary,
    "--accent-rgb": accentTokens.accentRgb,
    "--accent-primary-soft": accentTokens.accentPrimarySoft,
    "--accent-primary-border": accentTokens.accentPrimaryBorder,
    "--accent-on-primary": accentTokens.accentOnPrimary,
    "--app-font-family": getFontFamilyStack(appearance.fontFamily),
    "--app-font-scale": getFontScale(appearance.fontSize),
    "--panel-blur": `${appearance.panelBlur}px`,
    "--panel-opacity": `${appearance.panelOpacity / 100}`,
  } as React.CSSProperties;

  return (
    <div
      className="app-shell"
      data-theme={appearance.theme}
      data-nav-position={navbarPosition}
      data-font-size={appearance.fontSize.toLowerCase()}
      style={effectsStyle}
    >
      <div className="wallpaper-image" style={backgroundStyle} aria-hidden="true" />
      {liveWallpaper && <div className="wallpaper-live" aria-hidden="true" />}
      <div className="wallpaper-effects" aria-hidden="true" />
      <div className="app-shell-content">
        <Navbar activeItem={getActiveItem()} onNavClick={handleNavClick} position={navbarPosition} />
        <PageTransition
          pageKey={currentPage}
          renderPage={renderPage}
          animateExitFor={(key) => key === "home"}
          animateEnterFor={(key) => key !== "home"}
        />
        <FloatingCircle />
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <SettingsProvider>
        <AppContent />
      </SettingsProvider>
    </AuthProvider>
  );
}
