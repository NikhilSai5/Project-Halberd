"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { browser } from "wxt/browser";
import {
  useSettings,
  type WallpaperFile,
  type AppFontFamily,
  type AppFontSize,
  type NavbarPosition,
  type Habit,
  type TodoGroup,
  type AppearanceSettings,
} from '@/lib/SettingsContext';
import { useAuth } from '@/lib/AuthContext';
import { supabase } from '@/lib/supabase';
import { connectGoogle, getGoogleConnection, listGoogleTasks, removeGoogleConnection, updateGoogleTask, type GoogleTask } from '@/lib/googleIntegrations';
import { loadNotificationSettings, saveNotificationSettings, type CalendarNotificationSettings } from '@/lib/calendarNotifications';
import { userStorageKey } from '@/lib/userStorage';
import defaultWallpaperOne from '@/assets/default wallpapers/wallhaven-d6q21o.jpg';
import defaultWallpaperTwo from '@/assets/default wallpapers/wallhaven-l87z7l.jpg';
import defaultWallpaperThree from '@/assets/default wallpapers/wallhaven-yqxzqx.jpg';

const navItems = [
  { icon: "wallpaper", label: "Wallpaper", id: "wallpaper" },
  { icon: "palette", label: "Appearance", id: "appearance" },
  { icon: "dashboard", label: "Layout", id: "layout" },
  { icon: "fitness_center", label: "Habit Tracker", id: "habit-tracker" },
  { icon: "check_circle", label: "Productivity", id: "productivity" },
  // { icon: "flag", label: "Goals", id: "goals" },
  { icon: "link", label: "Connections", id: "connections" },
  { icon: "extension", label: "Extension", id: "extension" },
  { icon: "person", label: "Profile", id: "profile" },
  
];

const accentColors = [
  { color: "#486551", label: "Primary" },
  { color: "#E38C9D", label: "Pink" },
  { color: "#B69BCB", label: "Purple" },
  { color: "#E8A65D", label: "Orange" },
  { color: "#add6fa", label: "Blue", border: true },
];

const defaultWallpapers: WallpaperFile[] = [
  { id: "default-d6q21o", name: "Quiet horizon", preview: defaultWallpaperOne },
  { id: "default-l87z7l", name: "Morning light", preview: defaultWallpaperTwo },
  { id: "default-yqxzqx", name: "Deep blue", preview: defaultWallpaperThree },
];

const EMOJIS = ["📚", "💪", "🇯🇵", "🚫", "🧘", "🏃", "💧", "🥗", "🌙", "☀️", "🎯", "📝", "🎨", "🎵", "🌱", "✨"];
const HABIT_COLORS = ["#94c7a4", "#6bb3d6", "#d6a66b", "#d66b6b", "#b36bd6", "#6bd6b3", "#d68b6b", "#6bd68b", "#8b6bd6", "#d66bd6", "#6bd6d6", "#d6d66b"];

const formatLocalDate = (date: Date): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const parseLocalDate = (dateStr: string): Date => {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (y && m && d) {
    return new Date(y, m - 1, d);
  }
  return new Date(dateStr);
};

const createId = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;

const getStreakCount = (tracking: Record<string, "done" | "missed" | "upcoming">): number => {
  let streak = 0;
  const today = new Date();
  for (let i = 0; i < 365; i++) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const status = tracking[formatLocalDate(d)];
    if (status === "done") {
      streak++;
    } else if (i === 0 && (status === "upcoming" || status === undefined)) {
      // Today not logged yet does not break yesterday's streak.
      continue;
    } else {
      break;
    }
  }
  return streak;
};

const getBestStreak = (tracking: Record<string, "done" | "missed" | "upcoming">): number => {
  const doneDates = Object.entries(tracking)
    .filter(([, status]) => status === "done")
    .map(([dateStr]) => dateStr)
    .sort();
  if (doneDates.length === 0) return 0;

  let best = 1;
  let current = 1;
  for (let i = 1; i < doneDates.length; i++) {
    const prev = parseLocalDate(doneDates[i - 1]!);
    const curr = parseLocalDate(doneDates[i]!);
    const diffDays = Math.round(
      (new Date(curr.getFullYear(), curr.getMonth(), curr.getDate()).getTime() -
        new Date(prev.getFullYear(), prev.getMonth(), prev.getDate()).getTime()) /
        (24 * 60 * 60 * 1000)
    );
    if (diffDays === 1) {
      current++;
      if (current > best) best = current;
    } else if (diffDays > 1) {
      current = 1;
    }
  }
  return best;
};

const getTrackedDaysCount = (tracking: Record<string, "done" | "missed" | "upcoming">): number =>
  Object.values(tracking).filter((s) => s === "done" || s === "missed").length;

const getCompletionRate = (tracking: Record<string, "done" | "missed" | "upcoming">): number => {
  const total = getTrackedDaysCount(tracking);
  if (total === 0) return 0;
  const done = Object.values(tracking).filter((s) => s === "done").length;
  return Math.round((done / total) * 100);
};

const getExtensionVersion = (): string => {
  try {
    const version = browser.runtime?.getManifest?.()?.version;
    return typeof version === "string" && version.trim() ? version.trim() : "0.0.0";
  } catch {
    return "0.0.0";
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const isValidHabitStatus = (value: unknown): value is "done" | "missed" | "upcoming" =>
  value === "done" || value === "missed" || value === "upcoming";

const isValidTodoGroups = (value: unknown): value is TodoGroup[] => {
  if (!Array.isArray(value)) return false;
  return value.every((group) => {
    if (!isRecord(group)) return false;
    if (typeof group.id !== "string" || typeof group.name !== "string" || !Array.isArray(group.todos)) {
      return false;
    }
    return group.todos.every((todo) => {
      if (!isRecord(todo)) return false;
      return (
        typeof todo.id === "string" &&
        typeof todo.text === "string" &&
        typeof todo.completed === "boolean"
      );
    });
  });
};

const isValidHabits = (value: unknown): value is Habit[] => {
  if (!Array.isArray(value)) return false;
  return value.every((habit) => {
    if (!isRecord(habit)) return false;
    if (
      typeof habit.id !== "string" ||
      typeof habit.name !== "string" ||
      typeof habit.emoji !== "string" ||
      typeof habit.color !== "string" ||
      !isRecord(habit.tracking)
    ) {
      return false;
    }
    return Object.values(habit.tracking).every(isValidHabitStatus);
  });
};

const isValidNavbarPosition = (value: unknown): value is NavbarPosition =>
  value === "bottom-center" || value === "left" || value === "right";

const isValidFontFamily = (value: unknown): value is AppFontFamily =>
  value === "Inter" || value === "System" || value === "Serif" || value === "Mono";

const isValidFontSize = (value: unknown): value is AppFontSize =>
  value === "Small" || value === "Medium" || value === "Large";

const readStoredPlan = (userId?: string): string | null => {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(userStorageKey(userId, "halberd_onboarding_preferences"));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed) || typeof parsed.plan !== "string") return null;
    const trimmed = parsed.plan.trim();
    if (!trimmed) return null;
    return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  } catch {
    return null;
  }
};

const readLocalProfileOverride = (userId?: string): { name?: string; phone?: string } => {
  if (!userId) return {};
  try {
    const raw = localStorage.getItem(userStorageKey(userId, "halberd_profile_override"));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return {};
    return {
      name: typeof parsed.name === "string" ? parsed.name : undefined,
      phone: typeof parsed.phone === "string" ? parsed.phone : undefined,
    };
  } catch {
    return {};
  }
};

interface WeeklyGoal {
  id: string;
  name: string;
  targetHours: number;
  startDate: string;
  endDate: string;
  sessions: { timeRange: string; description: string }[];
  completed: boolean;
}

export interface SettingsProps {
  onClose?: () => void;
}

export default function Settings({ onClose }: SettingsProps) {
  const { user, signOut } = useAuth();
  const [activeNav, setActiveNav] = useState("wallpaper");
  const extensionVersion = getExtensionVersion();

  // Wallpaper, appearance, layout, and workspace state from context
  const { 
    appearance,
    updateAppearance,
    navbarPosition,
    setNavbarPosition,
    liveWallpaper,
    setLiveWallpaper,
    resetPreferences,
    wallpapers, 
    addWallpaper, 
    removeWallpaper, 
    clearAllWallpapers,
    activeWallpaper,
    setActiveWallpaper,
    wallpaperBlur,
    setWallpaperBlur,
    wallpaperDarkness,
    setWallpaperDarkness,
    slideshowSettings,
    setSlideshowSettings,
    setSlideshowFolder,
    clearSlideshowFolder,
    nextSlideshowImage,
    todoGroups,
    setTodoGroups,
    addTodoGroup, 
    updateTodoGroupName, 
    deleteTodoGroup, 
    addTodoToGroup, 
    updateTodo, 
    deleteTodo,
    showTodoListInHome,
    setShowTodoListInHome,
    showCompletedTasks,
    setShowCompletedTasks,
    weeklyGoals,
    addWeeklyGoal,
    updateWeeklyGoal,
    deleteWeeklyGoal,
    toggleWeeklyGoalComplete,
    habits,
    setHabits,
    addHabit,
    updateHabit,
    deleteHabit,
    toggleHabitDate,
  } = useSettings();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const importBackupInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const [wallpaperMessage, setWallpaperMessage] = useState<{ type: "error" | "info"; text: string } | null>(null);
  const [slideshowMessage, setSlideshowMessage] = useState<{ type: "error" | "info"; text: string } | null>(null);
  const [confirmClearWallpapers, setConfirmClearWallpapers] = useState(false);
  const [confirmResetPrefs, setConfirmResetPrefs] = useState(false);
  const [preferencesFeedback, setPreferencesFeedback] = useState<string | null>(null);
  const [dataMessage, setDataMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  // Profile state
  const [localProfile, setLocalProfile] = useState<{ name?: string; phone?: string }>(() =>
    readLocalProfileOverride(user?.id)
  );
  const [storedPlan, setStoredPlan] = useState<string | null>(() => readStoredPlan(user?.id));
  const [editingProfile, setEditingProfile] = useState(false);
  const [profileNameInput, setProfileNameInput] = useState("");
  const [profilePhoneInput, setProfilePhoneInput] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMessage, setProfileMessage] = useState<{ type: "success" | "error" | "info"; text: string } | null>(null);

  useEffect(() => {
    setLocalProfile(readLocalProfileOverride(user?.id));
    setStoredPlan(readStoredPlan(user?.id));
    setEditingProfile(false);
    setProfileMessage(null);
  }, [user?.id]);

  /*
   * React does not render the boolean webkitdirectory prop as a DOM
   * attribute, which makes the picker open in normal file mode. Set
   * the attributes via callback ref so every mount (including after
   * toggling slideshow on or switching tabs) allows picking folders.
   */
  const setFolderInputNode = useCallback((node: HTMLInputElement | null) => {
    folderInputRef.current = node;
    if (node) {
      node.setAttribute("webkitdirectory", "");
      node.setAttribute("directory", "");
    }
  }, []);

  // Productivity & Connections state
  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string>>(new Set());
  const [showNewGroupDialog, setShowNewGroupDialog] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [connectionBusy, setConnectionBusy] = useState<"calendar" | "tasks" | null>(null);
  const [refreshingTasks, setRefreshingTasks] = useState(false);
  const [connectionMessage, setConnectionMessage] = useState<string | null>(null);
  const [connectionMessageType, setConnectionMessageType] = useState<"success" | "error">("success");
  const [googleTasks, setGoogleTasks] = useState<GoogleTask[]>([]);
  const [connections, setConnections] = useState(() => getGoogleConnection(user?.id));
  const [notificationSettings, setNotificationSettingsLocal] = useState<CalendarNotificationSettings>({
    enabled: false,
    minutesBefore: 10,
  });
  const [minutesBeforeInput, setMinutesBeforeInput] = useState("10");
  const [notificationError, setNotificationError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadNotificationSettings()
      .then((settings) => {
        if (cancelled) return;
        setNotificationSettingsLocal(settings);
        setMinutesBeforeInput(String(settings.minutesBefore));
      })
      .catch(() => {
        if (!cancelled) setNotificationError("Unable to load notification settings.");
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  useEffect(() => {
    if (!showNewGroupDialog) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowNewGroupDialog(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [showNewGroupDialog]);

  const updateNotificationSettings = (updates: Partial<CalendarNotificationSettings>) => {
    setNotificationError(null);
    const next = { ...notificationSettings, ...updates };
    setNotificationSettingsLocal(next);
    if (updates.minutesBefore !== undefined) {
      setMinutesBeforeInput(String(next.minutesBefore));
    }
    void saveNotificationSettings(next).catch(() => {
      setNotificationError("Failed to save notification settings. Please try again.");
    });
  };

  const commitMinutesBefore = () => {
    const parsed = Number(minutesBeforeInput.trim());
    if (!minutesBeforeInput.trim() || !Number.isFinite(parsed)) {
      setMinutesBeforeInput(String(notificationSettings.minutesBefore));
      return;
    }
    const clamped = Math.min(240, Math.max(1, Math.round(parsed)));
    setMinutesBeforeInput(String(clamped));
    if (clamped !== notificationSettings.minutesBefore) {
      updateNotificationSettings({ minutesBefore: clamped });
    }
  };

  useEffect(() => {
    let cancelled = false;
    const nextConnections = getGoogleConnection(user?.id);
    setConnections(nextConnections);
    if (user?.id && nextConnections.tasks) {
      void listGoogleTasks(user.id)
        .then((tasks) => {
          if (!cancelled) setGoogleTasks(tasks);
        })
        .catch(() => {
          if (!cancelled) setGoogleTasks([]);
        });
    } else {
      setGoogleTasks([]);
    }
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const handleSignOut = async () => {
    setSigningOut(true);
    setSignOutError(null);
    try {
      await signOut();
    } catch (error) {
      setSignOutError(error instanceof Error ? error.message : "Unable to sign out. Please try again.");
    } finally {
      setSigningOut(false);
    }
  };

  const connectService = async (service: "calendar" | "tasks") => {
    if (!user) return;
    setConnectionBusy(service);
    setConnectionMessage(null);
    try {
      await connectGoogle(user.id, service);
      setConnections(getGoogleConnection(user.id));
      if (service === "calendar") {
        window.dispatchEvent(new Event("halberd-google-calendar-connected"));
      }
      if (service === "tasks") {
        window.dispatchEvent(new Event("halberd-google-tasks-connected"));
        try {
          setGoogleTasks(await listGoogleTasks(user.id));
        } catch {
          setConnectionMessageType("error");
          setConnectionMessage("Google Tasks connected, but tasks could not be loaded.");
          return;
        }
      }
      setConnectionMessageType("success");
      setConnectionMessage(`${service === "calendar" ? "Google Calendar" : "Google Tasks"} connected.`);
    } catch (error) {
      setConnectionMessageType("error");
      setConnectionMessage(error instanceof Error ? error.message : "Unable to connect Google.");
    } finally {
      setConnectionBusy(null);
    }
  };

  const removeService = async (service: "calendar" | "tasks") => {
    if (!user) return;
    setConnectionBusy(service);
    setConnectionMessage(null);
    try {
      await removeGoogleConnection(user.id, service);
      setConnections(getGoogleConnection(user.id));
      if (service === "calendar") {
        window.dispatchEvent(new Event("halberd-google-calendar-disconnected"));
      }
      if (service === "tasks") {
        setGoogleTasks([]);
        window.dispatchEvent(new Event("halberd-google-tasks-disconnected"));
      }
      setConnectionMessageType("success");
      setConnectionMessage(`${service === "calendar" ? "Google Calendar" : "Google Tasks"} disconnected.`);
    } catch (error) {
      setConnectionMessageType("error");
      setConnectionMessage(error instanceof Error ? error.message : "Unable to remove the Google connection.");
    } finally {
      setConnectionBusy(null);
    }
  };

  const refreshGoogleTasks = async () => {
    if (!user || !connections.tasks) return;
    setRefreshingTasks(true);
    setConnectionMessage(null);
    try {
      const tasks = await listGoogleTasks(user.id);
      setGoogleTasks(tasks);
      setConnectionMessageType("success");
      setConnectionMessage(`Google Tasks refreshed (${tasks.length} task${tasks.length !== 1 ? "s" : ""}).`);
    } catch (error) {
      setConnectionMessageType("error");
      setConnectionMessage(error instanceof Error ? error.message : "Unable to refresh Google Tasks.");
    } finally {
      setRefreshingTasks(false);
    }
  };

  const toggleGoogleTask = async (task: GoogleTask) => {
    if (!user) return;
    const next = { ...task, status: task.status === "completed" ? "needsAction" : "completed" } as GoogleTask;
    setGoogleTasks((items) => items.map((item) => item.id === task.id && item.listId === task.listId ? next : item));
    try {
      await updateGoogleTask(user.id, next);
    } catch (error) {
      setGoogleTasks((items) => items.map((item) => item.id === task.id && item.listId === task.listId ? task : item));
      setConnectionMessageType("error");
      setConnectionMessage(error instanceof Error ? error.message : "Unable to update the Google task.");
    }
  };

  const toggleGroupExpand = (groupId: string) => {
    setExpandedGroupIds(prev => {
      const next = new Set(prev);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  };

  const [showAddGoalForm, setShowAddGoalForm] = useState(false);
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null);
  const [newGoalName, setNewGoalName] = useState("");
  const [newGoalTargetHours, setNewGoalTargetHours] = useState(10);
  const [newGoalStartDate, setNewGoalStartDate] = useState<string>(() => formatLocalDate(new Date()));

  // Habit Tracker state
  const [expandedHabitIds, setExpandedHabitIds] = useState<Set<string>>(new Set());
  const [showAddHabit, setShowAddHabit] = useState(false);
  const [newHabitName, setNewHabitName] = useState("");
  const [newHabitEmoji, setNewHabitEmoji] = useState("📚");
  const [newHabitColor, setNewHabitColor] = useState("#94c7a4");
  const [editingHabitId, setEditingHabitId] = useState<string | null>(null);
  const [editHabitName, setEditHabitName] = useState("");
  const [editHabitEmoji, setEditHabitEmoji] = useState("");
  const [editHabitColor, setEditHabitColor] = useState("#94c7a4");

  const toggleHabitExpand = (id: string) => {
    setExpandedHabitIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const handleAddHabit = () => {
    if (!newHabitName.trim()) return;
    const tracking: Record<string, "done" | "missed" | "upcoming"> = {};
    addHabit({ name: newHabitName.trim(), emoji: newHabitEmoji, color: newHabitColor, tracking });
    setNewHabitName("");
    setNewHabitEmoji("📚");
    setNewHabitColor("#94c7a4");
    setShowAddHabit(false);
  };

  const handleEditHabit = (id: string) => {
    if (!editHabitName.trim()) return;
    updateHabit(id, { name: editHabitName.trim(), emoji: editHabitEmoji, color: editHabitColor });
    setEditingHabitId(null);
  };

  const startEditHabit = (habit: { id: string; name: string; emoji: string; color: string }) => {
    setEditingHabitId(habit.id);
    setEditHabitName(habit.name);
    setEditHabitEmoji(habit.emoji);
    setEditHabitColor(habit.color || "#94c7a4");
    setExpandedHabitIds((prev) => {
      const next = new Set(prev);
      next.add(habit.id);
      return next;
    });
  };

  const handleDeleteHabit = (id: string) => {
    deleteHabit(id);
    if (editingHabitId === id) setEditingHabitId(null);
    setExpandedHabitIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const cancelAddHabit = () => {
    setShowAddHabit(false);
    setNewHabitName("");
    setNewHabitEmoji("📚");
    setNewHabitColor("#94c7a4");
  };

  const switchNav = (id: string) => {
    setActiveNav(id);
    setConfirmClearWallpapers(false);
    setConfirmResetPrefs(false);
    setPreferencesFeedback(null);
    setDataMessage(null);
    setSignOutError(null);
    if (id !== "profile") {
      setEditingProfile(false);
      setProfileMessage(null);
    }
  };

  const handleConfirmResetPreferences = () => {
    resetPreferences();
    setConfirmResetPrefs(false);
    setPreferencesFeedback("Preferences reset to defaults.");
  };

  const handleExportBackup = () => {
    setDataMessage(null);
    try {
      let onboardingPreferences: unknown = null;
      if (user) {
        const rawOnboarding = localStorage.getItem(userStorageKey(user.id, "halberd_onboarding_preferences"));
        if (rawOnboarding) {
          try {
            onboardingPreferences = JSON.parse(rawOnboarding);
          } catch {
            onboardingPreferences = null;
          }
        }
      }
      const payload = {
        schema: "halberd-backup",
        version: 1,
        exportedAt: new Date().toISOString(),
        appVersion: extensionVersion,
        preferences: {
          appearance,
          navbarPosition,
          liveWallpaper,
          wallpaperBlur,
          wallpaperDarkness,
          showTodoListInHome,
          showCompletedTasks,
          activeWallpaper,
        },
        habits,
        todoGroups,
        localSettings: {
          notificationSettings,
          onboardingPreferences,
        },
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `halberd-backup-${formatLocalDate(new Date())}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setDataMessage({ type: "success", text: "Backup exported as JSON." });
    } catch (error) {
      setDataMessage({
        type: "error",
        text: error instanceof Error ? `Export failed: ${error.message}` : "Unable to export backup.",
      });
    }
  };

  const handleImportBackupFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setDataMessage(null);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        if (typeof reader.result !== "string") {
          setDataMessage({ type: "error", text: "Could not read backup file." });
          return;
        }
        const parsed = JSON.parse(reader.result) as unknown;
        if (!isRecord(parsed)) {
          setDataMessage({ type: "error", text: "Invalid backup format: expected a JSON object." });
          return;
        }

        // Validate all sections before applying any state mutation (atomic import).
        let nextAppearancePatch: Partial<AppearanceSettings> | null = null;
        let nextNavbarPosition: NavbarPosition | undefined;
        let nextLiveWallpaper: boolean | undefined;
        let nextWallpaperBlur: number | undefined;
        let nextWallpaperDarkness: number | undefined;
        let nextShowTodoListInHome: boolean | undefined;
        let nextShowCompletedTasks: boolean | undefined;
        let nextActiveWallpaper: string | null | undefined;
        let nextHabits: Habit[] | undefined;
        let nextTodoGroups: TodoGroup[] | undefined;
        let nextNotifications: CalendarNotificationSettings | undefined;
        let nextOnboardingPrefs: Record<string, unknown> | undefined;

        if (parsed.habits !== undefined) {
          if (!isValidHabits(parsed.habits)) {
            setDataMessage({ type: "error", text: "Invalid habits data in backup file." });
            return;
          }
          nextHabits = parsed.habits;
        }

        if (parsed.todoGroups !== undefined) {
          if (!isValidTodoGroups(parsed.todoGroups)) {
            setDataMessage({ type: "error", text: "Invalid todo groups data in backup file." });
            return;
          }
          nextTodoGroups = parsed.todoGroups;
        }

        if (isRecord(parsed.preferences)) {
          const prefs = parsed.preferences;
          if (isRecord(prefs.appearance)) {
            const rawAppearance = prefs.appearance;
            const patch: Partial<AppearanceSettings> = {};
            if (rawAppearance.theme === "light" || rawAppearance.theme === "dark") {
              patch.theme = rawAppearance.theme;
            }
            if (typeof rawAppearance.accentColor === "string" && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(rawAppearance.accentColor.trim())) {
              patch.accentColor = rawAppearance.accentColor.trim();
            }
            if (isValidFontFamily(rawAppearance.fontFamily)) {
              patch.fontFamily = rawAppearance.fontFamily;
            }
            if (isValidFontSize(rawAppearance.fontSize)) {
              patch.fontSize = rawAppearance.fontSize;
            }
            if (typeof rawAppearance.panelBlur === "number" && Number.isFinite(rawAppearance.panelBlur)) {
              patch.panelBlur = rawAppearance.panelBlur;
            }
            if (typeof rawAppearance.panelOpacity === "number" && Number.isFinite(rawAppearance.panelOpacity)) {
              patch.panelOpacity = rawAppearance.panelOpacity;
            }
            if (Object.keys(patch).length > 0) {
              nextAppearancePatch = patch;
            }
          }
          if (isValidNavbarPosition(prefs.navbarPosition)) {
            nextNavbarPosition = prefs.navbarPosition;
          }
          if (typeof prefs.liveWallpaper === "boolean") {
            nextLiveWallpaper = prefs.liveWallpaper;
          }
          if (typeof prefs.wallpaperBlur === "number" && Number.isFinite(prefs.wallpaperBlur)) {
            nextWallpaperBlur = Math.min(24, Math.max(0, Math.round(prefs.wallpaperBlur)));
          }
          if (typeof prefs.wallpaperDarkness === "number" && Number.isFinite(prefs.wallpaperDarkness)) {
            nextWallpaperDarkness = Math.min(70, Math.max(0, Math.round(prefs.wallpaperDarkness)));
          }
          if (typeof prefs.showTodoListInHome === "boolean") {
            nextShowTodoListInHome = prefs.showTodoListInHome;
          }
          if (typeof prefs.showCompletedTasks === "boolean") {
            nextShowCompletedTasks = prefs.showCompletedTasks;
          }
          if (prefs.activeWallpaper === null || typeof prefs.activeWallpaper === "string") {
            nextActiveWallpaper = prefs.activeWallpaper;
          }
        }

        if (isRecord(parsed.localSettings)) {
          const notif = parsed.localSettings.notificationSettings;
          if (isRecord(notif) && typeof notif.enabled === "boolean" && typeof notif.minutesBefore === "number" && Number.isFinite(notif.minutesBefore)) {
            nextNotifications = {
              enabled: notif.enabled,
              minutesBefore: Math.min(240, Math.max(1, Math.round(notif.minutesBefore))),
            };
          }
          const onboarding = parsed.localSettings.onboardingPreferences;
          if (user && isRecord(onboarding)) {
            nextOnboardingPrefs = onboarding;
          }
        }

        const restored: string[] = [];

        if (nextAppearancePatch) {
          updateAppearance(nextAppearancePatch);
          restored.push("appearance");
        }
        if (nextNavbarPosition !== undefined) {
          setNavbarPosition(nextNavbarPosition);
          restored.push("layout");
        }
        if (nextLiveWallpaper !== undefined) {
          setLiveWallpaper(nextLiveWallpaper);
          restored.push("live wallpaper");
        }
        if (nextWallpaperBlur !== undefined) {
          setWallpaperBlur(nextWallpaperBlur);
        }
        if (nextWallpaperDarkness !== undefined) {
          setWallpaperDarkness(nextWallpaperDarkness);
        }
        if (nextShowTodoListInHome !== undefined) {
          setShowTodoListInHome(nextShowTodoListInHome);
        }
        if (nextShowCompletedTasks !== undefined) {
          setShowCompletedTasks(nextShowCompletedTasks);
        }
        if (nextActiveWallpaper !== undefined) {
          setActiveWallpaper(nextActiveWallpaper);
        }
        if (nextHabits !== undefined) {
          setHabits(nextHabits);
          restored.push(`${nextHabits.length} habit${nextHabits.length !== 1 ? "s" : ""}`);
        }
        if (nextTodoGroups !== undefined) {
          setTodoGroups(nextTodoGroups);
          restored.push(`${nextTodoGroups.length} todo group${nextTodoGroups.length !== 1 ? "s" : ""}`);
        }
        if (nextNotifications !== undefined) {
          updateNotificationSettings(nextNotifications);
          restored.push("notifications");
        }
        if (user && nextOnboardingPrefs !== undefined) {
          localStorage.setItem(userStorageKey(user.id, "halberd_onboarding_preferences"), JSON.stringify(nextOnboardingPrefs));
          setStoredPlan(readStoredPlan(user.id));
        }

        if (restored.length === 0) {
          setDataMessage({ type: "error", text: "No recognizable Halberd backup data found in that file." });
          return;
        }
        setDataMessage({ type: "success", text: `Restored ${restored.join(", ")}.` });
      } catch {
        setDataMessage({ type: "error", text: "Invalid JSON file. Please select a valid Halberd backup." });
      }
    };
    reader.onerror = () => {
      setDataMessage({ type: "error", text: "Failed to read the selected backup file." });
    };
    reader.readAsText(file);
  };

  const handleRestartOnboarding = () => {
    if (user) {
      localStorage.removeItem(userStorageKey(user.id, "halberd_onboarding_complete"));
    }
    window.dispatchEvent(new Event("halberd-restart-onboarding"));
    setDataMessage({ type: "success", text: "Restarting onboarding..." });
  };

  const displayName =
    localProfile.name?.trim() ||
    (typeof user?.user_metadata?.name === "string" && user.user_metadata.name.trim()) ||
    (typeof user?.user_metadata?.full_name === "string" && user.user_metadata.full_name.trim()) ||
    "";

  const displayPhone =
    localProfile.phone !== undefined
      ? localProfile.phone.trim()
      : (typeof user?.user_metadata?.phone === "string" && user.user_metadata.phone.trim()) || "";

  const startEditingProfile = () => {
    setProfileNameInput(displayName);
    setProfilePhoneInput(displayPhone);
    setProfileMessage(null);
    setEditingProfile(true);
  };

  const cancelEditingProfile = () => {
    setEditingProfile(false);
    setProfileMessage(null);
  };

  const saveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = profileNameInput.trim();
    const trimmedPhone = profilePhoneInput.trim();

    if (!trimmedName) {
      setProfileMessage({ type: "error", text: "Please enter your name." });
      return;
    }
    if (trimmedName.length > 80) {
      setProfileMessage({ type: "error", text: "Name must be 80 characters or fewer." });
      return;
    }
    if (trimmedPhone && (trimmedPhone.length > 32 || !/^[+\d\s\-()]+$/.test(trimmedPhone))) {
      setProfileMessage({ type: "error", text: "Please enter a valid phone number." });
      return;
    }

    setProfileSaving(true);
    setProfileMessage(null);
    try {
      if (supabase && user) {
        const { error: profileError } = await supabase
          .from("profiles")
          .upsert({ id: user.id, name: trimmedName, phone: trimmedPhone });
        if (profileError) throw new Error(profileError.message);

        const { error: authUpdateError } = await supabase.auth.updateUser({
          data: { name: trimmedName, phone: trimmedPhone },
        });
        if (authUpdateError) throw new Error(authUpdateError.message);

        const nextLocal = { name: trimmedName, phone: trimmedPhone };
        localStorage.setItem(userStorageKey(user.id, "halberd_profile_override"), JSON.stringify(nextLocal));
        setLocalProfile(nextLocal);
        setEditingProfile(false);
        setProfileMessage({ type: "success", text: "Profile updated." });
      } else if (user) {
        const nextLocal = { name: trimmedName, phone: trimmedPhone };
        localStorage.setItem(userStorageKey(user.id, "halberd_profile_override"), JSON.stringify(nextLocal));
        setLocalProfile(nextLocal);
        setEditingProfile(false);
        setProfileMessage({ type: "info", text: "Saved locally (Supabase is not configured)." });
      } else {
        setProfileMessage({ type: "error", text: "You must be signed in to update your profile." });
      }
    } catch (error) {
      setProfileMessage({
        type: "error",
        text: error instanceof Error ? error.message : "Unable to update profile. Please try again.",
      });
    } finally {
      setProfileSaving(false);
    }
  };

  // Handle file upload for wallpapers
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const selected = Array.from(files);
    const imageFiles = selected.filter((file) => file.type.startsWith("image/"));
    const skippedCount = selected.length - imageFiles.length;

    if (imageFiles.length === 0) {
      setWallpaperMessage({ type: "error", text: "Please select valid image files." });
      if (e.target) e.target.value = "";
      return;
    }

    setWallpaperMessage(
      skippedCount > 0
        ? { type: "info", text: `Skipped ${skippedCount} non-image file${skippedCount !== 1 ? "s" : ""}.` }
        : null
    );

    imageFiles.forEach((file) => {
      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          const result = event.target?.result;
          if (typeof result === "string") {
            const newWallpaper: WallpaperFile = {
              id: createId(),
              name: file.name,
              preview: result,
            };
            addWallpaper(newWallpaper);
          }
        } catch (err) {
          console.error("Failed to add wallpaper:", err);
          setWallpaperMessage({ type: "error", text: `Failed to add "${file.name}".` });
        }
      };
      reader.onerror = () => {
        console.error("FileReader error:", reader.error);
        setWallpaperMessage({ type: "error", text: `Failed to read "${file.name}".` });
      };
      reader.readAsDataURL(file);
    });

    // Reset input value to allow re-uploading same file
    if (e.target) e.target.value = "";
  };

  const confirmNewGroup = () => {
    const name = newGroupName.trim();
    if (!name) return;
    addTodoGroup(name);
    setNewGroupName("");
    setShowNewGroupDialog(false);
  };

  const selectDefaultWallpaper = (wallpaper: WallpaperFile) => {
    setActiveWallpaper(wallpaper.id);
    if (user) localStorage.setItem(userStorageKey(user.id, "activeWallpaper"), JSON.stringify(wallpaper.id));
  };

  // Handle folder selection for slideshow
  const handleFolderSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const imageFiles = Array.from(files).filter((file) => file.type.startsWith("image/"));
    if (imageFiles.length === 0) {
      setSlideshowMessage({ type: "error", text: "No supported image files were found in that folder." });
      if (e.target) e.target.value = "";
      return;
    }

    setSlideshowMessage(null);
    // Folder name comes from the shared root of the selected paths
    const firstPath = imageFiles[0]?.webkitRelativePath || "";
    const folderName = firstPath.split("/")[0] || "Selected Folder";

    const readPromises = imageFiles.map(
      (file) =>
        new Promise<{ name: string; data: string }>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = (event) => {
            const result = event.target?.result;
            if (typeof result === "string") {
              resolve({ name: file.name, data: result });
            } else {
              reject(new Error(`Failed to read ${file.name}`));
            }
          };
          reader.onerror = () => reject(reader.error ?? new Error(`Failed to read ${file.name}`));
          reader.readAsDataURL(file);
        })
    );

    void Promise.allSettled(readPromises).then((results) => {
      const images = results
        .filter((result): result is PromiseFulfilledResult<{ name: string; data: string }> => result.status === "fulfilled")
        .map((result) => result.value);
      const failedCount = results.length - images.length;

      if (images.length === 0) {
        setSlideshowMessage({ type: "error", text: "Could not read any images from the selected folder." });
        return;
      }

      // Slideshow images stay separate from normal wallpapers
      setSlideshowFolder(folderName, images);
      if (failedCount > 0) {
        setSlideshowMessage({
          type: "info",
          text: `Loaded ${images.length} image${images.length !== 1 ? "s" : ""}. ${failedCount} file${failedCount !== 1 ? "s" : ""} could not be read.`,
        });
      }
    });

    // Reset input value
    if (e.target) e.target.value = "";
  };

  // Goals functions
  const handleAddWeeklyGoal = () => {
    if (!newGoalName.trim()) return;
    const fallbackDate = formatLocalDate(new Date());
    const startDate = newGoalStartDate || fallbackDate;
    const startLocal = parseLocalDate(startDate);
    const endLocal = new Date(startLocal.getFullYear(), startLocal.getMonth(), startLocal.getDate() + 6);
    const safeTargetHours = Number.isFinite(newGoalTargetHours) ? Math.min(100, Math.max(1, newGoalTargetHours)) : 10;
    const goalData: Omit<WeeklyGoal, "id"> = {
      name: newGoalName.trim(),
      targetHours: safeTargetHours,
      startDate,
      endDate: formatLocalDate(endLocal),
      sessions: [],
      completed: false,
    };
    if (editingGoalId) {
      updateWeeklyGoal(editingGoalId, goalData);
      setEditingGoalId(null);
    } else {
      addWeeklyGoal(goalData);
    }
    setShowAddGoalForm(false);
    setNewGoalName("");
    setNewGoalTargetHours(10);
    setNewGoalStartDate(fallbackDate);
  };

  const startEditGoal = (goal: WeeklyGoal) => {
    setEditingGoalId(goal.id);
    setNewGoalName(goal.name);
    setNewGoalTargetHours(goal.targetHours);
    setNewGoalStartDate(goal.startDate);
    setShowAddGoalForm(true);
  };

  const cancelEdit = () => {
    setEditingGoalId(null);
    setShowAddGoalForm(false);
    setNewGoalName("");
    setNewGoalTargetHours(10);
    setNewGoalStartDate(formatLocalDate(new Date()));
  };

  const formatDate = (dateStr: string) => {
    const date = parseLocalDate(dateStr);
    if (Number.isNaN(date.getTime())) return dateStr;
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  };

  const calculateTotalTime = (sessions: { timeRange: string; description: string }[]) => {
    // Simple calculation for demo
    return `${sessions.length * 2}h ${sessions.length * 30}m`;
  };

  return (
    <div className="page-shell page-shell--centered text-on-surface flex flex-col font-body-main antialiased selection:bg-secondary-container selection:text-on-secondary-container">
      <header className="w-full top-0 px-[20px] pt-[20px]"> </header>
      <main className="page-main flex-grow flex items-center justify-center relative z-10">
        
        <div className="workspace-surface workspace-settings settings-panel w-full flex flex-col md:flex-row overflow-hidden relative">
          <div className="settings-mobile-header md:hidden">
            <h1 className="section-heading text-on-surface">Settings</h1>
            {onClose ? (
              <button
                type="button"
                aria-label="Close settings"
                title="Close settings"
                onClick={onClose}
                className="icon-button text-text-secondary hover:text-on-surface transition-colors"
              >
                <span className="material-symbols-outlined icon-action" aria-hidden="true">close</span>
              </button>
            ) : (
              <button
                type="button"
                aria-disabled="true"
                aria-label="Close settings unavailable"
                title="Closing settings is not available in this view"
                onClick={(event) => event.preventDefault()}
                className="control-unavailable icon-button"
              >
                <span className="material-symbols-outlined icon-action" aria-hidden="true">close</span>
              </button>
            )}
          </div>
          <nav className="settings-mobile-nav md:hidden" aria-label="Settings sections">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => switchNav(item.id)}
                aria-current={activeNav === item.id ? "page" : undefined}
                className={`settings-mobile-nav-item label-copy ${
                  activeNav === item.id
                    ? "settings-mobile-nav-item--active"
                    : "settings-mobile-nav-item--inactive"
                }`}
              >
                <span className="material-symbols-outlined text-[16px]" aria-hidden="true">{item.icon}</span>
                {item.label}
              </button>
            ))}
          </nav>
          <aside className="settings-sidebar hidden md:flex">
            <div className="settings-sidebar-inner">
              <h2 className="section-heading text-text-primary">Settings</h2>
              <nav className="settings-nav" aria-label="Settings sections">
                {navItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => switchNav(item.id)}
                    aria-current={activeNav === item.id ? "page" : undefined}
                    className={`settings-nav-item text-body-main ${
                      activeNav === item.id
                        ? "settings-nav-item--active"
                        : "settings-nav-item--inactive"
                    }`}
                  >
                    <span className="material-symbols-outlined settings-nav-icon" aria-hidden="true">{item.icon}</span>
                    {item.label}
                  </button>
                ))}
              </nav>
            </div>
          </aside>
          <section className="settings-content">
            <div className="settings-content-inner">
              {onClose && (
                <div className="hidden md:flex justify-end mb-2">
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close settings"
                    title="Close settings"
                    className="icon-button text-text-secondary hover:text-on-surface hover:bg-surface-container rounded-full p-1.5 transition-colors"
                  >
                    <span className="material-symbols-outlined icon-action" aria-hidden="true">close</span>
                  </button>
                </div>
              )}
              {/* Appearance Tab */}
              {activeNav === "appearance" && (
                <>
                  <div className="hidden md:flex items-center justify-between gap-4 settings-page-heading">
                    <h3 className="page-title text-on-surface">Appearance</h3>
                    <span className="label-copy text-primary inline-flex items-center gap-1.5 shrink-0">
                      <span className="material-symbols-outlined text-[15px]" style={{ fontVariationSettings: "'FILL' 1" }} aria-hidden="true">check_circle</span>
                      Applied live
                    </span>
                  </div>
                  <div className="settings-sections">
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Theme</h4>
                      <div className="settings-theme-options">
                        <label className="settings-theme-option group">
                          <input
                            type="radio"
                            name="theme"
                            value="light"
                            checked={appearance.theme === "light"}
                            onChange={() => updateAppearance({ theme: "light" })}
                            className="peer sr-only"
                          />
                          <div className="settings-theme-preview settings-theme-preview--light peer-checked:border-primary group-hover:border-outline-variant">
                            <div className="w-16 h-12 bg-surface-container-low rounded shadow-sm border border-border-subtle flex flex-col gap-2 p-2">
                              <div className="w-full h-2 bg-surface-container-highest rounded" />
                              <div className="w-2/3 h-2 bg-surface-container-highest rounded" />
                            </div>
                          </div>
                          <span className="block mt-2 label-copy text-center text-text-secondary peer-checked:text-primary peer-checked:font-medium">Light</span>
                        </label>
                        <label className="settings-theme-option group">
                          <input
                            type="radio"
                            name="theme"
                            value="dark"
                            checked={appearance.theme === "dark"}
                            onChange={() => updateAppearance({ theme: "dark" })}
                            className="peer sr-only"
                          />
                          <div className="settings-theme-preview settings-theme-preview--dark peer-checked:border-primary group-hover:border-outline-variant">
                            <div className="w-16 h-12 bg-[#3f4140] rounded shadow-sm border border-[#4a4c4b] flex flex-col gap-2 p-2">
                              <div className="w-full h-2 bg-[#555756] rounded" />
                              <div className="w-2/3 h-2 bg-[#555756] rounded" />
                            </div>
                          </div>
                          <span className="block mt-2 label-copy text-center text-text-secondary peer-checked:text-primary peer-checked:font-medium">Dark</span>
                        </label>
                      </div>
                    </div>
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Accent Color</h4>
                      <p className="label-copy text-text-secondary">Used for primary actions, active states, and focus rings.</p>
                      <div className="settings-accent-options">
                        {accentColors.map((accent) => {
                          const isSelected = appearance.accentColor.toLowerCase() === accent.color.toLowerCase();
                          return (
                            <button
                              key={accent.color}
                              type="button"
                              aria-label={`${accent.label} accent color`}
                              aria-pressed={isSelected}
                              title={accent.label}
                              onClick={() => updateAppearance({ accentColor: accent.color })}
                              className={`settings-accent-swatch flex items-center justify-center ${isSelected ? "settings-accent-swatch--selected" : ""} ${accent.border ? "settings-accent-swatch--bordered" : ""}`}
                              style={{ backgroundColor: accent.color }}
                            >
                              {isSelected && (
                                <span
                                  className="material-symbols-outlined text-[16px]"
                                  style={{
                                    color: accent.color.toLowerCase() === "#add6fa" || accent.color.toLowerCase() === "#e8a65d" ? "#1c1f1d" : "#ffffff",
                                    fontVariationSettings: "'FILL' 1",
                                  }}
                                  aria-hidden="true"
                                >
                                  check
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Typography</h4>
                      <div className="settings-typography-grid">
                        <div className="settings-field">
                          <label htmlFor="settings-font-family" className="font-label-secondary text-label-secondary text-text-secondary">Font Family</label>
                          <div className="settings-select-wrap">
                            <select
                              id="settings-font-family"
                              value={appearance.fontFamily}
                              onChange={(e) => updateAppearance({ fontFamily: e.target.value as AppFontFamily })}
                              className="form-control settings-select bg-transparent font-body-main text-body-main text-on-surface appearance-none"
                            >
                              <option value="Inter">Inter</option>
                              <option value="System">System</option>
                              <option value="Serif">Serif</option>
                              <option value="Mono">Mono</option>
                            </select>
                            <span className="material-symbols-outlined icon-action absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary pointer-events-none" aria-hidden="true">expand_more</span>
                          </div>
                        </div>
                        <div className="settings-field">
                          <label htmlFor="settings-font-size" className="font-label-secondary text-label-secondary text-text-secondary">Font Size</label>
                          <div className="settings-select-wrap">
                            <select
                              id="settings-font-size"
                              value={appearance.fontSize}
                              onChange={(e) => updateAppearance({ fontSize: e.target.value as AppFontSize })}
                              className="form-control settings-select bg-transparent font-body-main text-body-main text-on-surface appearance-none"
                            >
                              <option value="Small">Small</option>
                              <option value="Medium">Medium</option>
                              <option value="Large">Large</option>
                            </select>
                            <span className="material-symbols-outlined icon-action absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary pointer-events-none" aria-hidden="true">expand_more</span>
                          </div>
                        </div>
                      </div>
                    </div>
                    <div className="settings-section settings-effects-section">
                      <h4 className="section-heading text-text-primary">Interface Effects</h4>
                      <p className="label-copy text-text-secondary">Applies immediately to translucent panels and surfaces.</p>
                      <div className="settings-slider-group">
                        <div className="flex justify-between items-center">
                          <label htmlFor="appearance-blur-slider" className="font-body-main text-body-main text-on-surface">Panel Blur</label>
                          <span className="font-label-secondary text-label-secondary text-text-secondary">{appearance.panelBlur}px</span>
                        </div>
                        <input
                          id="appearance-blur-slider"
                          type="range"
                          min={0}
                          max={32}
                          value={appearance.panelBlur}
                          onChange={(e) => updateAppearance({ panelBlur: Number(e.target.value) })}
                          className="settings-slider w-full bg-surface-container-high rounded-full appearance-none cursor-pointer accent-primary"
                        />
                      </div>
                      <div className="settings-slider-group">
                        <div className="flex justify-between items-center">
                          <label htmlFor="appearance-opacity-slider" className="font-body-main text-body-main text-on-surface">Panel Opacity</label>
                          <span className="font-label-secondary text-label-secondary text-text-secondary">{appearance.panelOpacity}%</span>
                        </div>
                        <input
                          id="appearance-opacity-slider"
                          type="range"
                          min={60}
                          max={100}
                          value={appearance.panelOpacity}
                          onChange={(e) => updateAppearance({ panelOpacity: Number(e.target.value) })}
                          className="settings-slider w-full bg-surface-container-high rounded-full appearance-none cursor-pointer accent-primary"
                        />
                      </div>
                    </div>
                    <div className="settings-section">
                      <div className="flex items-center justify-between gap-4 flex-wrap">
                        <div>
                          <h4 className="section-heading text-text-primary">Reset Preferences</h4>
                          <p className="label-copy text-text-secondary">Restore default theme, accent, typography, effects, and layout without deleting your data.</p>
                        </div>
                        {confirmResetPrefs ? (
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setConfirmResetPrefs(false)}
                              className="button-compact button-secondary font-label-secondary text-label-secondary"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={handleConfirmResetPreferences}
                              className="button-compact border border-error bg-error/10 text-error font-label-secondary text-label-secondary hover:bg-error/20"
                            >
                              Confirm Reset
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setPreferencesFeedback(null);
                              setConfirmResetPrefs(true);
                            }}
                            className="button-regular button-regular--outlined font-label-secondary text-label-secondary shrink-0"
                          >
                            Reset to defaults
                          </button>
                        )}
                      </div>
                      {preferencesFeedback && (
                        <p className="label-copy text-primary mt-2" role="status">{preferencesFeedback}</p>
                      )}
                    </div>
                  </div>
                </>
              )}

              {/* Wallpaper Tab */}
              {activeNav === "wallpaper" && (
                <>
                  <h3 className="page-title text-on-surface settings-page-heading hidden md:block">Wallpaper</h3>
                  <div className="settings-sections space-y-section-gap">
                    {/* Default Wallpapers */}
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Default Wallpapers</h4>
                      <p className="label-copy text-text-secondary">
                        Choose a backdrop for every new tab.
                        {slideshowSettings.enabled && slideshowSettings.images.length > 0 && " Slideshow is currently active and overrides this selection."}
                      </p>
                      <div className="wallpaper-preview-grid">
                        {defaultWallpapers.map((wallpaper) => (
                          <button
                            key={wallpaper.id}
                            type="button"
                            className={`relative aspect-square rounded-lg overflow-hidden border-2 transition-all ${activeWallpaper === wallpaper.id ? "border-primary" : "border-border-subtle"} bg-surface-container-low cursor-pointer`}
                            onClick={() => selectDefaultWallpaper(wallpaper)}
                            aria-label={`Use ${wallpaper.name} wallpaper`}
                            aria-pressed={activeWallpaper === wallpaper.id}
                          >
                            <img src={wallpaper.preview} alt={wallpaper.name} className="w-full h-full object-cover" />
                            <span className="wallpaper-name-overlay">{wallpaper.name}</span>
                            {activeWallpaper === wallpaper.id && (
                              <span
                                className="absolute top-2 right-2 material-symbols-outlined text-white text-[20px] drop-shadow"
                                style={{ fontVariationSettings: "'FILL' 1" }}
                                aria-hidden="true"
                              >
                                check_circle
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Upload Your Own Wallpapers */}
                    <div className="settings-section">
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="section-heading text-text-primary">Upload Your Own</h4>
                        {wallpapers.length > 0 && (
                          confirmClearWallpapers ? (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setConfirmClearWallpapers(false)}
                                className="button-compact button-secondary font-label-secondary text-label-secondary"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  clearAllWallpapers();
                                  setConfirmClearWallpapers(false);
                                }}
                                className="button-compact border border-error bg-error/10 text-error font-label-secondary text-label-secondary hover:bg-error/20"
                              >
                                Confirm Clear
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmClearWallpapers(true)}
                              className="button-regular button-regular--outlined font-section-title text-section-title text-error border border-error text-sm px-3 py-1.5 hover:bg-error/10"
                            >
                              Clear All
                            </button>
                          )
                        )}
                      </div>
                      <div className="space-y-4">
                        <div className="relative">
                          <input
                            ref={fileInputRef}
                            type="file"
                            accept="image/*"
                            multiple
                            onChange={handleFileUpload}
                            className="sr-only"
                            aria-label="Upload wallpaper images"
                          />
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="w-20 h-20 rounded-xl border-2 border-border-subtle bg-surface-container-low hover:border-primary hover:bg-surface-container transition-all flex flex-col items-center justify-center gap-2"
                          >
                            <span className="material-symbols-outlined text-3xl text-text-muted" aria-hidden="true">cloud_upload</span>
                            <span className="label-copy text-text-secondary">Upload</span>
                          </button>
                        </div>
                        {wallpaperMessage && (
                          <p
                            className={`label-copy ${wallpaperMessage.type === "error" ? "text-error" : "text-text-secondary"}`}
                            role={wallpaperMessage.type === "error" ? "alert" : "status"}
                          >
                            {wallpaperMessage.text}
                          </p>
                        )}
                        {wallpapers.length > 0 && (
                          <>
                            <div className="flex items-center justify-between text-sm text-text-secondary">
                              <span>{wallpapers.length} image{wallpapers.length !== 1 ? "s" : ""} uploaded</span>
                            </div>
                            <div className="wallpaper-preview-grid">
                              {wallpapers.map((wp) => (
                                <div
                                  key={wp.id}
                                  className={`wallpaper-preview-card ${activeWallpaper === wp.id ? "border-primary" : "border-border-subtle"}`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => setActiveWallpaper(wp.id)}
                                    aria-label={`Use ${wp.name} wallpaper`}
                                    aria-pressed={activeWallpaper === wp.id}
                                    className="w-full h-full block cursor-pointer relative group"
                                  >
                                    <img src={wp.preview} alt={wp.name} className="w-full h-full object-cover" />
                                    <div className="absolute inset-0 bg-black/30 flex items-center justify-center opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity">
                                      <span className="material-symbols-outlined text-white text-3xl" aria-hidden="true">
                                        {activeWallpaper === wp.id ? "check_circle" : "check_circle_outline"}
                                      </span>
                                    </div>
                                    {activeWallpaper === wp.id && (
                                      <span
                                        className="absolute top-2 left-2 material-symbols-outlined text-white text-[20px] drop-shadow"
                                        style={{ fontVariationSettings: "'FILL' 1" }}
                                        aria-hidden="true"
                                      >
                                        check_circle
                                      </span>
                                    )}
                                    <span className="wallpaper-name-overlay">{wp.name}</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => removeWallpaper(wp.id)}
                                    className="wallpaper-remove-btn"
                                    aria-label={`Remove ${wp.name}`}
                                  >
                                    <span className="material-symbols-outlined" aria-hidden="true">close</span>
                                  </button>
                                </div>
                              ))}
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Background Adjustments</h4>
                      <div className="settings-slider-group">
                        <div className="flex justify-between items-center">
                          <label htmlFor="wallpaper-blur-slider" className="font-body-main text-body-main text-on-surface">Background Blur</label>
                          <span className="font-label-secondary text-label-secondary text-text-secondary">{wallpaperBlur}px</span>
                        </div>
                        <input
                          id="wallpaper-blur-slider"
                          type="range"
                          min="0"
                          max="24"
                          value={wallpaperBlur}
                          onChange={(e) => setWallpaperBlur(Number(e.target.value))}
                          className="settings-slider w-full bg-surface-container-high rounded-full appearance-none cursor-pointer accent-primary"
                        />
                      </div>
                      <div className="settings-slider-group">
                        <div className="flex justify-between items-center">
                          <label htmlFor="wallpaper-darkness-slider" className="font-body-main text-body-main text-on-surface">Background Darkness</label>
                          <span className="font-label-secondary text-label-secondary text-text-secondary">{wallpaperDarkness}%</span>
                        </div>
                        <input
                          id="wallpaper-darkness-slider"
                          type="range"
                          min="0"
                          max="70"
                          value={wallpaperDarkness}
                          onChange={(e) => setWallpaperDarkness(Number(e.target.value))}
                          className="settings-slider w-full bg-surface-container-high rounded-full appearance-none cursor-pointer accent-primary"
                        />
                      </div>
                    </div>

                    {/* Slideshow */}
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Slideshow</h4>
                      <div className="space-y-4">
                        <div className="flex items-center justify-between">
                          <div>
                            <div className="font-body-main text-body-main text-on-surface">Enable Slideshow</div>
                            <div className="label-copy text-text-secondary">Automatically rotate through your selected folder</div>
                          </div>
                          <button
                            role="switch"
                            aria-checked={slideshowSettings.enabled}
                            onClick={() => setSlideshowSettings({ enabled: !slideshowSettings.enabled })}
                            className={`settings-toggle relative w-11 h-6 rounded-full transition-colors ${
                              slideshowSettings.enabled ? "bg-primary" : "bg-surface-container-high"
                            }`}
                            aria-label="Toggle slideshow"
                          >
                            <span
                              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-surface-white shadow-md transition-transform ${
                                slideshowSettings.enabled ? "translate-x-full" : "translate-x-0"
                              }`}
                            />
                          </button>
                        </div>
                        {slideshowSettings.enabled && (
                          <div className="space-y-4 ml-4 sm:ml-14 border-l-2 border-border-subtle pl-4">
                            <div className="settings-field">
                              <label htmlFor="slideshow-interval-select" className="font-label-secondary text-label-secondary text-text-secondary">Interval</label>
                              <div className="settings-select-wrap">
                                <select
                                  id="slideshow-interval-select"
                                  value={slideshowSettings.interval}
                                  onChange={(e) => setSlideshowSettings({ interval: e.target.value })}
                                  className="form-control settings-select bg-transparent font-body-main text-body-main text-on-surface appearance-none"
                                  disabled={!slideshowSettings.enabled}
                                >
                                  <option value="15min">Every 15 minutes</option>
                                  <option value="30min">Every 30 minutes</option>
                                  <option value="1hr">Every hour</option>
                                  <option value="6hr">Every 6 hours</option>
                                  <option value="12hr">Every 12 hours</option>
                                  <option value="24hr">Every 24 hours</option>
                                </select>
                                <span className="material-symbols-outlined icon-action absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary pointer-events-none" aria-hidden="true">expand_more</span>
                              </div>
                            </div>
                            
                            {/* Folder Selection for Slideshow */}
                            <div className="settings-field">
                              <label className="font-label-secondary text-label-secondary text-text-secondary">Slideshow Folder</label>
                              <div className="space-y-2">
                                <input
                                  ref={setFolderInputNode}
                                  type="file"
                                  multiple
                                  onChange={handleFolderSelect}
                                  className="sr-only"
                                  aria-label="Select folder for slideshow"
                                />
                                {slideshowSettings.folderName ? (
                                  <div className="flex items-center justify-between gap-3 bg-surface-container-low border border-border-subtle rounded-lg px-3 py-2">
                                    <div className="flex items-center gap-2 min-w-0">
                                      <span className="material-symbols-outlined text-[20px] text-primary" aria-hidden="true">folder_open</span>
                                      <div className="min-w-0">
                                        <div className="font-body-main text-body-main text-on-surface truncate">
                                          {slideshowSettings.folderName}
                                        </div>
                                        <div className="label-copy text-text-secondary">
                                          {slideshowSettings.images.length} image{slideshowSettings.images.length !== 1 ? "s" : ""} found
                                        </div>
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        clearSlideshowFolder();
                                        setSlideshowMessage(null);
                                      }}
                                      className="text-text-muted hover:text-error transition-colors p-1 rounded-full shrink-0"
                                      aria-label="Remove slideshow folder"
                                    >
                                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">close</span>
                                    </button>
                                  </div>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => folderInputRef.current?.click()}
                                      className="button-regular button-regular--outlined border border-border-subtle font-section-title text-section-title group w-full justify-start hover:bg-surface-container"
                                    >
                                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">folder_open</span>
                                      Select Folder for Slideshow
                                    </button>
                                    <div className="label-copy text-text-muted">Select a folder containing images for the slideshow</div>
                                  </>
                                )}
                                {slideshowMessage && (
                                  <p
                                    className={`label-copy ${slideshowMessage.type === "error" ? "text-error" : "text-text-secondary"}`}
                                    role={slideshowMessage.type === "error" ? "alert" : "status"}
                                  >
                                    {slideshowMessage.text}
                                  </p>
                                )}
                              </div>
                            </div>

                            {/* Skip to the next slideshow image immediately */}
                            {slideshowSettings.folderName && slideshowSettings.images.length > 0 && (
                              <div className="settings-field">
                                <label className="font-label-secondary text-label-secondary text-text-secondary">Preview</label>
                                <button
                                  type="button"
                                  onClick={nextSlideshowImage}
                                  className="button-regular button-secondary font-section-title text-section-title w-full justify-start"
                                >
                                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">skip_next</span>
                                  Show Next Wallpaper Now
                                </button>
                                <div className="label-copy text-text-muted">Instantly switch to the next image in the folder</div>
                              </div>
                            )}

                            {slideshowSettings.enabled && !slideshowSettings.folderName && (
                              <div className="settings-info-banner bg-warning-container/20 border border-warning-container/30 rounded-lg p-4">
                                <div className="flex items-start gap-3">
                                  <span className="material-symbols-outlined text-warning text-[20px] mt-0.5" aria-hidden="true">warning</span>
                                  <div className="flex-1">
                                    <div className="font-body-main text-body-main text-on-surface">No Folder Selected</div>
                                    <div className="label-copy text-text-secondary mt-1">Select a folder to use the slideshow feature. Your normal wallpaper is used until then.</div>
                                  </div>
                                </div>
                              </div>
                            )}

                            {slideshowSettings.enabled && slideshowSettings.folderName && slideshowSettings.images.length === 0 && (
                              <div className="settings-info-banner bg-warning-container/20 border border-warning-container/30 rounded-lg p-4">
                                <div className="flex items-start gap-3">
                                  <span className="material-symbols-outlined text-warning text-[20px] mt-0.5" aria-hidden="true">warning</span>
                                  <div className="flex-1">
                                    <div className="font-body-main text-body-main text-on-surface">No Images Loaded</div>
                                    <div className="label-copy text-text-secondary mt-1">Remove and re-select a folder with images to enable slideshow rotation. Your normal wallpaper is used until then.</div>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Live Wallpaper */}
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Live Wallpaper</h4>
                      <div className="flex items-center justify-between gap-4">
                        <div>
                          <div className="font-body-main text-body-main text-on-surface">Enable Live Wallpaper</div>
                          <div className="label-copy text-text-secondary">Calm animated ambient gradient over your backdrop</div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={liveWallpaper}
                          onClick={() => setLiveWallpaper(!liveWallpaper)}
                          className={`settings-toggle relative w-11 h-6 rounded-full transition-colors shrink-0 ${
                            liveWallpaper ? "bg-primary" : "bg-surface-container-high"
                          }`}
                          aria-label="Toggle live wallpaper"
                        >
                          <span
                            className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-surface-white shadow-md transition-transform ${
                              liveWallpaper ? "translate-x-full" : "translate-x-0"
                            }`}
                          />
                        </button>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* Layout Tab */}
              {activeNav === "layout" && (
                <>
                  <div className="hidden md:flex items-center justify-between gap-4 settings-page-heading">
                    <h3 className="page-title text-on-surface">Layout</h3>
                    <span className="label-copy text-primary inline-flex items-center gap-1.5 shrink-0">
                      <span className="material-symbols-outlined text-[15px]" style={{ fontVariationSettings: "'FILL' 1" }} aria-hidden="true">check_circle</span>
                      Applied live
                    </span>
                  </div>
                  <div className="settings-sections space-y-section-gap">
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Navbar Location</h4>
                      <div className="label-copy text-text-secondary mb-4">Choose where the navigation bar sits across your workspace.</div>
                      <div className="space-y-3">
                        {[
                          { value: "bottom-center", label: "Bottom Center", desc: "Default dock at bottom center" },
                          { value: "left", label: "Left Sidebar", desc: "Vertical sidebar on the left" },
                          { value: "right", label: "Right Sidebar", desc: "Vertical sidebar on the right" },
                        ].map((option) => (
                          <label
                            key={option.value}
                            className={`flex items-center gap-4 p-4 rounded-lg border-2 transition-all cursor-pointer group relative ${
                              navbarPosition === option.value
                                ? "border-primary bg-primary/5"
                                : "border-border-subtle hover:border-outline-variant"
                            }`}
                          >
                            <input
                              type="radio"
                              name="navbarLocation"
                              value={option.value}
                              checked={navbarPosition === option.value}
                              onChange={(e) => setNavbarPosition(e.target.value as NavbarPosition)}
                              className="peer sr-only"
                            />
                            <div className="flex-1">
                              <div className={`font-body-main text-body-main ${navbarPosition === option.value ? "text-primary font-medium" : "text-on-surface"}`}>{option.label}</div>
                              <div className="label-copy text-text-secondary">{option.desc}</div>
                            </div>
                            <div className={`w-6 h-6 rounded-full border-2 transition-all ${
                              navbarPosition === option.value ? "border-primary bg-primary/10" : "border-border-subtle"
                            }`}>
                              {navbarPosition === option.value && (
                                <span className="material-symbols-outlined text-primary text-[18px] flex items-center justify-center w-full h-full" style={{ fontVariationSettings: "'FILL' 1" }} aria-hidden="true">check</span>
                              )}
                            </div>
                          </label>
                        ))}
                      </div>
                    </div>

                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Home Widgets</h4>
                      <div className="space-y-4">
                        <div className="flex items-center justify-between gap-4">
                          <div>
                            <div className="font-body-main text-body-main text-on-surface">Show Todo List in Home</div>
                            <div className="label-copy text-text-secondary">Display the todo list on the home page</div>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={showTodoListInHome}
                            onClick={() => setShowTodoListInHome(!showTodoListInHome)}
                            className={`settings-toggle relative w-11 h-6 rounded-full transition-colors shrink-0 ${
                              showTodoListInHome ? "bg-primary" : "bg-surface-container-high"
                            }`}
                            aria-label="Toggle show todo list in home"
                          >
                            <span
                              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-surface-white shadow-md transition-transform ${
                                showTodoListInHome ? "translate-x-full" : "translate-x-0"
                              }`}
                            />
                          </button>
                        </div>
                        <div className="flex items-center justify-between gap-4">
                          <div>
                            <div className="font-body-main text-body-main text-on-surface">Show Completed Tasks</div>
                            <div className="label-copy text-text-secondary">Display completed tasks in todo lists</div>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={showCompletedTasks}
                            onClick={() => setShowCompletedTasks(!showCompletedTasks)}
                            className={`settings-toggle relative w-11 h-6 rounded-full transition-colors shrink-0 ${
                              showCompletedTasks ? "bg-primary" : "bg-surface-container-high"
                            }`}
                            aria-label="Toggle show completed tasks"
                          >
                            <span
                              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-surface-white shadow-md transition-transform ${
                                showCompletedTasks ? "translate-x-full" : "translate-x-0"
                              }`}
                            />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* Productivity Tab */}
              {activeNav === "productivity" && (
                <>
                  <h3 className="page-title text-on-surface settings-page-heading hidden md:block">Productivity</h3>
                  <div className="settings-sections space-y-section-gap">
                    {/* Todo Groups */}
                    <div className="settings-section">
                      <div className="flex items-center justify-between mb-4">
                        <h4 className="section-heading text-text-primary">Todo Groups</h4>
                        <button onClick={() => { setNewGroupName(""); setShowNewGroupDialog(true); }} className="button-regular font-section-title text-section-title group">
                          <span className="material-symbols-outlined text-[18px] group-hover:rotate-90 transition-transform duration-300" style={{ fontVariationSettings: "'FILL' 1" }}>add</span>
                          Add Group
                        </button>
                      </div>
                      <div className="space-y-4">
                        {todoGroups.map((group) => {
                          const isExpanded = expandedGroupIds.has(group.id);
                          return (
                            <div key={group.id} className="todo-group bg-surface-container-low rounded-xl border border-border-subtle px-4 py-1">
                              <div className="flex items-center gap-3">
                                <input
                                  type="text"
                                  value={group.name}
                                  onChange={(e) => updateTodoGroupName(group.id, e.target.value)}
                                  className="flex-1 bg-transparent border-none focus:outline-none font-body-main text-body-main text-on-surface placeholder:text-text-muted"
                                  placeholder="Group name"
                                  aria-label="Todo group name"
                                />
                                <button
                                  type="button"
                                  onClick={() => toggleGroupExpand(group.id)}
                                  className="icon-button text-text-secondary hover:text-primary transition-colors p-1 rounded-full hover:bg-surface-container"
                                  aria-expanded={isExpanded}
                                  aria-label={isExpanded ? `Collapse ${group.name}` : `Expand ${group.name}`}
                                >
                                  <span className={`material-symbols-outlined text-[16px] transition-transform duration-200 ${isExpanded ? "rotate-180" : ""}`} aria-hidden="true">expand_more</span>
                                </button>
                                {todoGroups.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => deleteTodoGroup(group.id)}
                                    className="icon-button text-text-muted hover:text-error transition-colors p-1 rounded-full hover:bg-surface-container"
                                    aria-label={`Delete ${group.name}`}
                                  >
                                    <span className="material-symbols-outlined text-[16px]" aria-hidden="true">delete</span>
                                  </button>
                                )}
                              </div>
                              {isExpanded && (
                                <div className="pb-2">
                                  <div className="space-y-2 mt-2 pt-2 border-t border-border-subtle">
                                    {group.todos.map((todo) => (
                                      <div key={todo.id} className="group flex items-center gap-2">
                                        <input
                                          type="checkbox"
                                          checked={todo.completed}
                                          onChange={(e) => updateTodo(group.id, todo.id, { completed: e.target.checked })}
                                          className="w-4 h-4 accent-primary shrink-0"
                                          aria-label={`Mark ${todo.text || "task"} as ${todo.completed ? "incomplete" : "complete"}`}
                                        />
                                        <input
                                          type="text"
                                          value={todo.text}
                                          onChange={(e) => updateTodo(group.id, todo.id, { text: e.target.value })}
                                          className="flex-1 min-w-0 bg-transparent border-none focus:outline-none font-body-main text-body-main text-on-surface placeholder:text-text-muted"
                                          placeholder="Add a task..."
                                          aria-label="Task text"
                                        />
                                        <button
                                          type="button"
                                          onClick={() => deleteTodo(group.id, todo.id)}
                                          className="icon-button text-text-muted hover:text-error transition-all p-1 rounded-full hover:bg-surface-container opacity-60 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 focus-visible:opacity-100 shrink-0"
                                          aria-label={`Delete ${todo.text || "task"}`}
                                        >
                                          <span className="material-symbols-outlined text-[18px]" aria-hidden="true">close</span>
                                        </button>
                                      </div>
                                    ))}
                                    <button
                                      type="button"
                                      onClick={() => addTodoToGroup(group.id)}
                                      className="w-full text-left py-2 text-text-secondary hover:text-primary transition-colors font-body-main text-body-main flex items-center gap-2"
                                    >
                                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">add</span>
                                      Add task
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Todo Display Options */}
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Display Options</h4>
                      <div className="space-y-4">
                        <div className="flex items-center justify-between">
                          <div>
                            <div className="font-body-main text-body-main text-on-surface">Show Completed Tasks</div>
                            <div className="label-copy text-text-secondary">Display completed tasks in todo lists</div>
                          </div>
                          <button
                            role="switch"
                            aria-checked={showCompletedTasks}
                            onClick={() => setShowCompletedTasks(!showCompletedTasks)}
                            className={`settings-toggle relative w-11 h-6 rounded-full transition-colors ${
                              showCompletedTasks ? "bg-primary" : "bg-surface-container-high"
                            }`}
                            aria-label="Toggle show completed tasks"
                          >
                            <span
                              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-surface-white shadow-md transition-transform ${
                                showCompletedTasks ? "translate-x-full" : "translate-x-0"
                              }`}
                            />
                          </button>
                        </div>
                        <div className="flex items-center justify-between">
                          <div>
                            <div className="font-body-main text-body-main text-on-surface">Show Todo List in Home</div>
                            <div className="label-copy text-text-secondary">Display the todo list on the home page</div>
                          </div>
                          <button
                            role="switch"
                            aria-checked={showTodoListInHome}
                            onClick={() => setShowTodoListInHome(!showTodoListInHome)}
                            className={`settings-toggle relative w-11 h-6 rounded-full transition-colors ${
                              showTodoListInHome ? "bg-primary" : "bg-surface-container-high"
                            }`}
                            aria-label="Toggle show todo list in home"
                          >
                            <span
                              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-surface-white shadow-md transition-transform ${
                                showTodoListInHome ? "translate-x-full" : "translate-x-0"
                              }`}
                            />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* Goals Tab */}
              {activeNav === "goals" && (
                <>
                  <h3 className="page-title text-on-surface settings-page-heading hidden md:block">Goals</h3>
                  <div className="settings-sections space-y-section-gap">
                    {/* Add New Weekly Goal Form */}
                    {showAddGoalForm ? (
                      <div className="settings-section bg-primary-container/20 border border-primary-container rounded-xl p-6">
                        <h4 className="section-heading text-text-primary mb-4">{editingGoalId ? "Edit Weekly Goal" : "Add New Weekly Goal"}</h4>
                        <div className="space-y-4 max-w-md">
                          <div className="settings-field">
                            <label htmlFor="goal-name-input" className="font-label-secondary text-label-secondary text-text-secondary">Goal Name</label>
                            <input
                              id="goal-name-input"
                              type="text"
                              value={newGoalName}
                              onChange={(e) => setNewGoalName(e.target.value)}
                              className="form-control w-full bg-transparent border border-border-subtle rounded-lg px-3 py-2 font-body-main text-body-main text-on-surface focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary"
                              placeholder="e.g., Learn TypeScript"
                              autoFocus
                            />
                          </div>
                          <div className="settings-field">
                            <label htmlFor="goal-hours-input" className="font-label-secondary text-label-secondary text-text-secondary">Target Hours</label>
                            <input
                              id="goal-hours-input"
                              type="number"
                              value={newGoalTargetHours}
                              onChange={(e) => setNewGoalTargetHours(Number(e.target.value))}
                              min="1"
                              max="100"
                              className="form-control w-full bg-transparent border border-border-subtle rounded-lg px-3 py-2 font-body-main text-body-main text-on-surface focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary"
                            />
                          </div>
                          <div className="settings-field">
                            <label htmlFor="goal-start-date-input" className="font-label-secondary text-label-secondary text-text-secondary">Start Date</label>
                            <input
                              id="goal-start-date-input"
                              type="date"
                              value={newGoalStartDate}
                              onChange={(e) => setNewGoalStartDate(e.target.value)}
                              className="form-control w-full bg-transparent border border-border-subtle rounded-lg px-3 py-2 font-body-main text-body-main text-on-surface focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary"
                            />
                          </div>
                          <div className="flex gap-3 pt-2">
                            <button
                              type="button"
                              onClick={handleAddWeeklyGoal}
                              disabled={!newGoalName.trim()}
                              className="button-regular font-section-title text-section-title flex-1 disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              {editingGoalId ? "Update Goal" : "Save Goal"}
                            </button>
                            <button
                              type="button"
                              onClick={cancelEdit}
                              className="button-regular button-regular--outlined font-section-title text-section-title flex-1"
                            >
                              {editingGoalId ? "Cancel Edit" : "Cancel"}
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="settings-section mb-4">
                        <button
                          onClick={() => setShowAddGoalForm(true)}
                          className="button-regular font-section-title text-section-title group w-full"
                        >
                          <span className="material-symbols-outlined text-[18px] group-hover:rotate-90 transition-transform duration-300" style={{ fontVariationSettings: "'FILL' 1" }}>add</span>
                          Add New Weekly Goal
                        </button>
                      </div>
                    )}

                    {/* Active Weekly Goals */}
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary mb-4">Active Weekly Goals</h4>
                      <div className="space-y-4">
                        {weeklyGoals.filter(g => !g.completed).map((goal) => (
                          <div key={goal.id} className="bg-surface-container-low rounded-xl border border-border-subtle p-4">
                            <div className="flex items-start justify-between gap-4 mb-3">
                              <div className="flex-1 min-w-0">
                                <div className="font-body-main text-body-main text-on-surface font-medium">{goal.name}</div>
                                <div className="label-copy text-text-secondary mt-0.5">{formatDate(goal.startDate)} - {formatDate(goal.endDate)}</div>
                              </div>
                              <div className="flex items-center gap-2">
                                <button
                                  onClick={() => startEditGoal(goal)}
                                  className="icon-button text-text-muted hover:text-primary transition-colors p-1 rounded-full hover:bg-surface-container"
                                  aria-label={`Edit ${goal.name}`}
                                >
                                  <span className="material-symbols-outlined text-[20px]" aria-hidden="true">edit</span>
                                </button>
                                <button
                                  onClick={() => toggleWeeklyGoalComplete(goal.id)}
                                  className="button-regular button-regular--outlined font-section-title text-section-title text-primary border-primary text-sm px-3 py-1.5"
                                >
                                  Mark Complete
                                </button>
                                <button
                                  onClick={() => deleteWeeklyGoal(goal.id)}
                                  className="icon-button text-text-muted hover:text-error transition-colors p-1 rounded-full hover:bg-surface-container"
                                  aria-label={`Delete ${goal.name}`}
                                >
                                  <span className="material-symbols-outlined text-[20px]" aria-hidden="true">delete</span>
                                </button>
                              </div>
                            </div>
                            <div className="flex items-center gap-4 text-sm">
                              <div className="flex-1">
                                <div className="label-copy text-text-secondary">Target: {goal.targetHours}h</div>
                                <div className="label-copy text-text-secondary">Time Spent: {calculateTotalTime(goal.sessions)}</div>
                              </div>
                              <div className="w-32">
                                <div className="h-2 bg-surface-container-high rounded-full overflow-hidden">
                                  <div
                                    className="h-full bg-primary rounded-full transition-all"
                                    style={{ width: `${goal.targetHours > 0 ? Math.min((goal.sessions.length * 2.5) / goal.targetHours * 100, 100) : 0}%` }}
                                  />
                                </div>
                              </div>
                            </div>
                            {goal.sessions.length > 0 && (
                              <div className="mt-3 space-y-2 border-t border-border-subtle pt-3">
                                <div className="label-copy text-text-secondary uppercase tracking-wider">Sessions</div>
                                <div className="space-y-1">
                                  {goal.sessions.map((session, index) => (
                                    <div key={index} className="flex items-center gap-2 text-sm text-text-secondary">
                                      <span className="font-mono text-text-muted">{session.timeRange}</span>
                                      <span>{session.description}</span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        ))}
                        {weeklyGoals.filter(g => !g.completed).length === 0 && (
                          <div className="text-center py-8 text-text-muted">
                            <span className="material-symbols-outlined text-4xl mb-2 block">flag</span>
                            No active weekly goals. Create one to get started!
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Past Weekly Goals */}
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary mb-4">Past Weekly Goals</h4>
                      <div className="space-y-3">
                        {weeklyGoals.filter(g => g.completed).map((goal) => (
                          <div key={goal.id} className="bg-surface-container-low rounded-xl border border-border-subtle p-4 opacity-75">
                            <div className="flex items-center justify-between gap-4">
                              <div className="flex-1 min-w-0">
                                <div className="font-body-main text-body-main text-on-surface font-medium line-through">{goal.name}</div>
                                <div className="label-copy text-text-secondary mt-0.5">{formatDate(goal.startDate)} - {formatDate(goal.endDate)} · {calculateTotalTime(goal.sessions)} · {goal.targetHours}h target</div>
                              </div>
                              <button
                                onClick={() => toggleWeeklyGoalComplete(goal.id)}
                                className="button-regular button-regular--outlined font-section-title text-section-title text-primary border-primary text-sm px-3 py-1.5"
                              >
                                Restore
                              </button>
                            </div>
                          </div>
                        ))}
                        {weeklyGoals.filter(g => g.completed).length === 0 && (
                          <div className="text-center py-8 text-text-muted">
                            <span className="material-symbols-outlined text-4xl mb-2 block">history</span>
                            No completed weekly goals yet.
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* Extension Tab (formerly About) */}
              {activeNav === "extension" && (
                <>
                  <h3 className="page-title text-on-surface settings-page-heading hidden md:block">Extension</h3>
                  <div className="settings-sections space-y-section-gap">
                    {/* App Info */}
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">About Halberd</h4>
                      <div className="flex items-start gap-4">
                        <div className="w-16 h-16 rounded-xl bg-primary-container flex items-center justify-center flex-shrink-0">
                          <span className="material-symbols-outlined text-primary text-4xl">target</span>
                        </div>
                        <div className="flex-1">
                          <div className="font-headline-page text-headline-page font-medium text-on-surface">Halberd</div>
                          <div className="label-copy text-text-secondary mt-1">Version {extensionVersion}</div>
                          <div className="body-copy text-text-primary mt-2">A productivity-focused new tab extension for Chrome. Built to help you focus, track habits, manage goals, and stay organized.</div>
                        </div>
                      </div>
                    </div>

                    {/* Data & Actions */}
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Data &amp; Actions</h4>
                      <input
                        ref={importBackupInputRef}
                        type="file"
                        accept="application/json,.json"
                        onChange={handleImportBackupFile}
                        className="sr-only"
                        aria-label="Import Halberd backup JSON file"
                      />
                      <div className="space-y-3">
                        <button
                          type="button"
                          onClick={handleExportBackup}
                          className="w-full text-left flex items-center gap-3 p-3 rounded-lg bg-surface-container-low border border-border-subtle hover:border-primary hover:bg-surface-container transition-colors"
                        >
                          <span className="material-symbols-outlined text-primary text-[22px] shrink-0" aria-hidden="true">download</span>
                          <div className="flex-1 min-w-0">
                            <div className="font-body-main text-body-main text-on-surface font-medium">Export Backup (JSON)</div>
                            <div className="label-copy text-text-secondary">Download your preferences, habits, and todo groups</div>
                          </div>
                          <span className="material-symbols-outlined text-text-muted text-[18px] shrink-0" aria-hidden="true">chevron_right</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => importBackupInputRef.current?.click()}
                          className="w-full text-left flex items-center gap-3 p-3 rounded-lg bg-surface-container-low border border-border-subtle hover:border-primary hover:bg-surface-container transition-colors"
                        >
                          <span className="material-symbols-outlined text-primary text-[22px] shrink-0" aria-hidden="true">upload</span>
                          <div className="flex-1 min-w-0">
                            <div className="font-body-main text-body-main text-on-surface font-medium">Import Backup (JSON)</div>
                            <div className="label-copy text-text-secondary">Safely restore a previously exported backup file</div>
                          </div>
                          <span className="material-symbols-outlined text-text-muted text-[18px] shrink-0" aria-hidden="true">chevron_right</span>
                        </button>

                        <button
                          type="button"
                          onClick={handleRestartOnboarding}
                          className="w-full text-left flex items-center gap-3 p-3 rounded-lg bg-surface-container-low border border-border-subtle hover:border-primary hover:bg-surface-container transition-colors"
                        >
                          <span className="material-symbols-outlined text-primary text-[22px] shrink-0" aria-hidden="true">replay</span>
                          <div className="flex-1 min-w-0">
                            <div className="font-body-main text-body-main text-on-surface font-medium">Restart Onboarding</div>
                            <div className="label-copy text-text-secondary">Re-run the initial setup walkthrough anytime</div>
                          </div>
                          <span className="material-symbols-outlined text-text-muted text-[18px] shrink-0" aria-hidden="true">chevron_right</span>
                        </button>

                        <div className="flex items-center justify-between gap-3 p-3 rounded-lg bg-surface-container-low border border-border-subtle flex-wrap">
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <span className="material-symbols-outlined text-text-secondary text-[22px] shrink-0" aria-hidden="true">restart_alt</span>
                            <div className="min-w-0">
                              <div className="font-body-main text-body-main text-on-surface font-medium">Reset Preferences</div>
                              <div className="label-copy text-text-secondary">Resets appearance, layout, and effects only — keeps habits, todos, and goals</div>
                            </div>
                          </div>
                          {confirmResetPrefs ? (
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => setConfirmResetPrefs(false)}
                                className="button-compact button-secondary font-label-secondary text-label-secondary"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  resetPreferences();
                                  setConfirmResetPrefs(false);
                                  setDataMessage({ type: "success", text: "Preferences reset to defaults." });
                                }}
                                className="button-compact border border-error bg-error/10 text-error font-label-secondary text-label-secondary hover:bg-error/20"
                              >
                                Confirm Reset
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setDataMessage(null);
                                setConfirmResetPrefs(true);
                              }}
                              className="button-compact button-regular--outlined font-label-secondary text-label-secondary shrink-0"
                            >
                              Reset
                            </button>
                          )}
                        </div>
                      </div>
                      {dataMessage && (
                        <p
                          className={`label-copy mt-3 ${dataMessage.type === "error" ? "text-error" : "text-primary"}`}
                          role={dataMessage.type === "error" ? "alert" : "status"}
                        >
                          {dataMessage.text}
                        </p>
                      )}
                    </div>

                    {/* Credits */}
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Credits</h4>
                      <div className="space-y-3 text-sm">
                        <div className="flex justify-between text-text-secondary">
                          <span>WXT (Web Extension Tools)</span>
                          <span className="font-medium text-on-surface">Framework</span>
                        </div>
                        <div className="flex justify-between text-text-secondary">
                          <span>React 19</span>
                          <span className="font-medium text-on-surface">UI Library</span>
                        </div>
                        <div className="flex justify-between text-text-secondary">
                          <span>Tailwind CSS</span>
                          <span className="font-medium text-on-surface">Styling</span>
                        </div>
                        <div className="flex justify-between text-text-secondary">
                          <span>TypeScript</span>
                          <span className="font-medium text-on-surface">Type Safety</span>
                        </div>
                        <div className="flex justify-between text-text-secondary">
                          <span>Supabase</span>
                          <span className="font-medium text-on-surface">Backend</span>
                        </div>
                        <div className="flex justify-between text-text-secondary">
                          <span>IndexedDB (idb)</span>
                          <span className="font-medium text-on-surface">Local Storage</span>
                        </div>
                        <div className="flex justify-between text-text-secondary">
                          <span>Material Symbols</span>
                          <span className="font-medium text-on-surface">Icons</span>
                        </div>
                        <div className="flex justify-between text-text-secondary">
                          <span>Inter Font</span>
                          <span className="font-medium text-on-surface">Typography</span>
                        </div>
                      </div>
                    </div>

                    {/* Legal */}
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Legal</h4>
                      <div className="space-y-2 text-sm text-text-secondary">
                        <div>Licensed under the MIT License</div>
                        <div>Copyright © 2026 Halberd Contributors</div>
                      </div>
                    </div>

                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Account</h4>
                      <button
                        type="button"
                        disabled={signingOut}
                        onClick={() => void handleSignOut()}
                        className="button-regular button-regular--outlined font-section-title text-section-title text-error border border-error w-full justify-center hover:bg-error/10 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <span className="material-symbols-outlined text-[18px]" aria-hidden="true">logout</span>
                        {signingOut ? "Signing out..." : "Sign out"}
                      </button>
                      {signOutError && (
                        <p className="label-copy text-error" role="alert">{signOutError}</p>
                      )}
                    </div>
                  </div>
                </>
              )}

              {activeNav === "connections" && (
                <>
                  <h3 className="page-title text-on-surface settings-page-heading hidden md:block">Connections</h3>
                  <div className="settings-sections space-y-section-gap">
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Integrations</h4>
                      <div className="space-y-3">
                        <div className="flex items-center gap-4 p-4 rounded-xl bg-surface-container-low border border-border-subtle">
                          <div className="w-10 h-10 rounded-lg bg-surface-white border border-border-subtle flex items-center justify-center flex-shrink-0">
                            <span className="material-symbols-outlined text-[20px] text-text-secondary">calendar_today</span>
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="font-body-main text-body-main text-on-surface font-medium">Google Calendar</div>
                            <div className="label-copy text-text-secondary">Sync your events and schedule</div>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <button type="button" onClick={() => void connectService("calendar")} disabled={connectionBusy !== null} className="button-regular button-primary font-label-secondary text-label-secondary disabled:opacity-50">
                              {connectionBusy === "calendar" ? "Connecting..." : connections.calendar ? "Reconnect" : "Connect"}
                            </button>
                            {connections.calendar && <button type="button" onClick={() => void removeService("calendar")} disabled={connectionBusy !== null} className="button-regular button-regular--outlined font-label-secondary text-label-secondary text-error border-error disabled:opacity-50">Remove</button>}
                          </div>
                        </div>
                        <div className="flex items-center gap-4 p-4 rounded-xl bg-surface-container-low border border-border-subtle">
                          <div className="w-10 h-10 rounded-lg bg-surface-white border border-border-subtle flex items-center justify-center flex-shrink-0">
                            <span className="material-symbols-outlined text-[20px] text-text-secondary">check_circle</span>
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="font-body-main text-body-main text-on-surface font-medium">Google Tasks</div>
                            <div className="label-copy text-text-secondary">Manage your tasks and to-dos</div>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <button type="button" onClick={() => void connectService("tasks")} disabled={connectionBusy !== null} className="button-regular button-primary font-label-secondary text-label-secondary disabled:opacity-50">
                              {connectionBusy === "tasks" ? "Connecting..." : connections.tasks ? "Reconnect" : "Connect"}
                            </button>
                            {connections.tasks && <button type="button" onClick={() => void removeService("tasks")} disabled={connectionBusy !== null} className="button-regular button-regular--outlined font-label-secondary text-label-secondary text-error border-error disabled:opacity-50">Remove</button>}
                          </div>
                        </div>
                        {connectionMessage && (
                          <p
                            className={`label-copy ${connectionMessageType === "error" ? "text-error" : "text-text-secondary"}`}
                            role={connectionMessageType === "error" ? "alert" : "status"}
                          >
                            {connectionMessage}
                          </p>
                        )}
                        {connections.tasks && (
                          <div className="rounded-xl border border-border-subtle p-4 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <div className="section-heading text-text-primary">Google Tasks</div>
                              <button
                                type="button"
                                onClick={() => void refreshGoogleTasks()}
                                disabled={refreshingTasks || connectionBusy !== null}
                                className="button-compact button-regular--outlined font-label-secondary text-label-secondary inline-flex items-center gap-1 disabled:opacity-50"
                                aria-label="Refresh Google Tasks"
                              >
                                <span
                                  className={`material-symbols-outlined text-[16px] ${refreshingTasks ? "animate-spin" : ""}`}
                                  aria-hidden="true"
                                >
                                  refresh
                                </span>
                                {refreshingTasks ? "Refreshing..." : "Refresh"}
                              </button>
                            </div>
                            {googleTasks.length === 0 ? (
                              <p className="label-copy text-text-secondary">
                                {refreshingTasks ? "Loading tasks..." : "No tasks found in Google Tasks."}
                              </p>
                            ) : (
                              googleTasks.map((task) => (
                                <label key={`${task.listId}-${task.id}`} className="flex items-center gap-3 text-sm text-text-primary">
                                  <input type="checkbox" checked={task.status === "completed"} onChange={() => void toggleGoogleTask(task)} />
                                  <span className={task.status === "completed" ? "line-through text-text-muted" : ""}>{task.title}</span>
                                </label>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Calendar Notifications */}
                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Calendar Notifications</h4>
                      <div className="space-y-4">
                        <div className="flex items-center justify-between">
                          <div>
                            <div className="font-body-main text-body-main text-on-surface">Event Reminders</div>
                            <div className="label-copy text-text-secondary">Show upcoming Google Calendar events on the floating circle</div>
                          </div>
                          <button
                            role="switch"
                            aria-checked={notificationSettings.enabled}
                            onClick={() => updateNotificationSettings({ enabled: !notificationSettings.enabled })}
                            className={`settings-toggle relative w-11 h-6 rounded-full transition-colors ${
                              notificationSettings.enabled ? "bg-primary" : "bg-surface-container-high"
                            }`}
                            aria-label="Toggle calendar notifications"
                          >
                            <span
                              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-surface-white shadow-md transition-transform ${
                                notificationSettings.enabled ? "translate-x-full" : "translate-x-0"
                              }`}
                            />
                          </button>
                        </div>
                        {!connections.calendar && (
                          <div className="settings-info-banner bg-warning-container/20 border border-warning-container/30 rounded-lg p-4">
                            <div className="flex items-start gap-3">
                              <span className="material-symbols-outlined text-warning text-[20px] mt-0.5" aria-hidden="true">info</span>
                              <div className="flex-1">
                                <div className="font-body-main text-body-main text-on-surface">Google Calendar not connected</div>
                                <div className="label-copy text-text-secondary mt-1">Connect Google Calendar above to receive event reminders.</div>
                              </div>
                            </div>
                          </div>
                        )}
                        {notificationError && (
                          <p className="label-copy text-error" role="alert">{notificationError}</p>
                        )}
                        {notificationSettings.enabled && (
                          <div className="space-y-4 ml-4 sm:ml-14 border-l-2 border-border-subtle pl-4">
                            <div className="settings-field">
                              <label htmlFor="calendar-minutes-before" className="font-label-secondary text-label-secondary text-text-secondary">
                                Remind me
                              </label>
                              <div className="flex items-center gap-2 flex-wrap">
                                <input
                                  id="calendar-minutes-before"
                                  type="number"
                                  min={1}
                                  max={240}
                                  value={minutesBeforeInput}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    setMinutesBeforeInput(raw);
                                    const parsed = Number(raw);
                                    if (raw.trim() && Number.isInteger(parsed) && parsed >= 1 && parsed <= 240) {
                                      updateNotificationSettings({ minutesBefore: parsed });
                                    }
                                  }}
                                  onBlur={commitMinutesBefore}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.currentTarget.blur();
                                    }
                                  }}
                                  className="form-control w-24 bg-transparent font-body-main text-body-main text-on-surface border border-border-subtle rounded-lg px-3 py-2 focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary"
                                />
                                <span className="font-body-main text-body-main text-on-surface">minutes before the event</span>
                              </div>
                              <div className="label-copy text-text-muted mt-1">The reminder appears on the floating circle in your new tab and other tabs.</div>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              )}

              {activeNav === "profile" && (
                <>
                  <h3 className="page-title text-on-surface settings-page-heading hidden md:block">Profile</h3>
                  <div className="settings-sections space-y-section-gap">
                    <div className="settings-section">
                      <div className="flex items-center justify-between gap-4 flex-wrap">
                        <div className="profile-heading">
                          <div className="profile-avatar">
                            {displayName.charAt(0).toUpperCase() || user?.email?.charAt(0).toUpperCase() || "H"}
                          </div>
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <h4 className="section-heading text-text-primary">Your account</h4>
                              {storedPlan && (
                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-primary-container text-primary border border-primary/20">
                                  {storedPlan}
                                </span>
                              )}
                            </div>
                            <p className="label-copy text-text-secondary">
                              {supabase ? "Signed in and synced with Halberd" : "Signed in locally (offline mode)"}
                            </p>
                          </div>
                        </div>
                        {!editingProfile && (
                          <button
                            type="button"
                            onClick={startEditingProfile}
                            className="button-compact button-regular--outlined font-label-secondary text-label-secondary inline-flex items-center gap-1.5"
                          >
                            <span className="material-symbols-outlined text-[16px]" aria-hidden="true">edit</span>
                            Edit
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="settings-section">
                      {editingProfile ? (
                        <form onSubmit={(event) => void saveProfile(event)} className="space-y-4">
                          <div className="settings-field">
                            <label htmlFor="profile-name-input" className="font-label-secondary text-label-secondary text-text-secondary">Name</label>
                            <input
                              id="profile-name-input"
                              type="text"
                              value={profileNameInput}
                              onChange={(e) => setProfileNameInput(e.target.value)}
                              maxLength={80}
                              autoFocus
                              placeholder="Your name"
                              className="form-control w-full bg-transparent border border-border-subtle rounded-lg px-3 py-2 font-body-main text-body-main text-on-surface focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary"
                            />
                          </div>
                          <div className="settings-field">
                            <label htmlFor="profile-phone-input" className="font-label-secondary text-label-secondary text-text-secondary">Phone</label>
                            <input
                              id="profile-phone-input"
                              type="tel"
                              value={profilePhoneInput}
                              onChange={(e) => setProfilePhoneInput(e.target.value)}
                              maxLength={32}
                              placeholder="Optional phone number"
                              className="form-control w-full bg-transparent border border-border-subtle rounded-lg px-3 py-2 font-body-main text-body-main text-on-surface focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary"
                            />
                          </div>
                          <div className="profile-detail-row">
                            <span className="label-copy text-text-secondary">Email</span>
                            <span className="body-copy text-text-primary profile-detail-value">{user?.email || "Not available"}</span>
                          </div>
                          {profileMessage && (
                            <p
                              className={`label-copy ${profileMessage.type === "error" ? "text-error" : profileMessage.type === "success" ? "text-primary" : "text-text-secondary"}`}
                              role={profileMessage.type === "error" ? "alert" : "status"}
                            >
                              {profileMessage.text}
                            </p>
                          )}
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="submit"
                              disabled={profileSaving}
                              className="button-regular button-primary font-label-secondary text-label-secondary disabled:opacity-50"
                            >
                              {profileSaving ? "Saving..." : "Save"}
                            </button>
                            <button
                              type="button"
                              disabled={profileSaving}
                              onClick={cancelEditingProfile}
                              className="button-regular button-regular--outlined font-label-secondary text-label-secondary disabled:opacity-50"
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      ) : (
                        <>
                          <div className="profile-detail-row">
                            <span className="label-copy text-text-secondary">Name</span>
                            <span className="body-copy text-text-primary">{displayName || "Not provided"}</span>
                          </div>
                          <div className="profile-detail-row">
                            <span className="label-copy text-text-secondary">Email</span>
                            <span className="body-copy text-text-primary profile-detail-value">{user?.email || "Not available"}</span>
                          </div>
                          <div className="profile-detail-row">
                            <span className="label-copy text-text-secondary">Phone</span>
                            <span className="body-copy text-text-primary">{displayPhone || "Not provided"}</span>
                          </div>
                          {storedPlan && (
                            <div className="profile-detail-row">
                              <span className="label-copy text-text-secondary">Plan</span>
                              <span className="body-copy text-text-primary">{storedPlan}</span>
                            </div>
                          )}
                          <div className="profile-detail-row">
                            <span className="label-copy text-text-secondary">Member since</span>
                            <span className="body-copy text-text-primary">
                              {(() => {
                                if (!user?.created_at) return "Not available";
                                const created = new Date(user.created_at);
                                return Number.isNaN(created.getTime())
                                  ? "Not available"
                                  : created.toLocaleDateString("en-US", { month: "long", year: "numeric" });
                              })()}
                            </span>
                          </div>
                          {profileMessage && (
                            <p
                              className={`label-copy mt-3 ${profileMessage.type === "error" ? "text-error" : profileMessage.type === "success" ? "text-primary" : "text-text-secondary"}`}
                              role={profileMessage.type === "error" ? "alert" : "status"}
                            >
                              {profileMessage.text}
                            </p>
                          )}
                        </>
                      )}
                    </div>

                    <div className="settings-section">
                      <h4 className="section-heading text-text-primary">Session</h4>
                      <p className="label-copy text-text-secondary">Sign out of Halberd on this browser.</p>
                      <button
                        type="button"
                        disabled={signingOut}
                        onClick={() => void handleSignOut()}
                        className="button-regular button-regular--outlined font-section-title text-section-title text-error border border-error w-full justify-center hover:bg-error/10 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <span className="material-symbols-outlined text-[18px]" aria-hidden="true">logout</span>
                        {signingOut ? "Logging out..." : "Log out"}
                      </button>
                      {signOutError && (
                        <p className="label-copy text-error" role="alert">{signOutError}</p>
                      )}
                    </div>
                  </div>
                </>
              )}

              {activeNav === "habit-tracker" && (
                <>
                  <h3 className="page-title text-on-surface settings-page-heading hidden md:block">Habit Tracker</h3>
                  <div className="settings-sections space-y-section-gap">
                    <div className="settings-section">
                      <div className="flex items-center justify-between mb-4">
                        <h4 className="section-heading text-text-primary">Your Habits</h4>
                        <button
                          type="button"
                          onClick={() => setShowAddHabit(true)}
                          className="button-regular font-section-title text-section-title group"
                        >
                          <span className="material-symbols-outlined text-[18px] group-hover:rotate-90 transition-transform duration-300" style={{ fontVariationSettings: "'FILL' 1" }} aria-hidden="true">add</span>
                          Add Habit
                        </button>
                      </div>

                      {/* Add habit form */}
                      {showAddHabit && (
                        <div className="mb-4 p-4 rounded-xl border border-border-subtle bg-surface-container-low animate-fade-in">
                          <div className="space-y-3">
                            <input
                              type="text"
                              value={newHabitName}
                              onChange={(e) => setNewHabitName(e.target.value)}
                              placeholder="Habit name..."
                              aria-label="New habit name"
                              className="w-full bg-surface-white border border-border-subtle rounded-lg px-3 py-2 text-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary"
                              autoFocus
                              onKeyDown={(e) => { if (e.key === "Enter") handleAddHabit(); if (e.key === "Escape") cancelAddHabit(); }}
                            />
                            <div role="group" aria-label="Choose habit emoji">
                              <span className="text-xs font-medium text-text-secondary mb-1.5 block">Emoji</span>
                              <div className="flex flex-wrap gap-1.5">
                                {EMOJIS.map((emoji) => (
                                  <button
                                    key={emoji}
                                    type="button"
                                    aria-label={`Select emoji ${emoji}`}
                                    aria-pressed={newHabitEmoji === emoji}
                                    onClick={() => setNewHabitEmoji(emoji)}
                                    className={`w-8 h-8 rounded-lg flex items-center justify-center text-base transition-all duration-150 ${newHabitEmoji === emoji ? "bg-primary-container ring-2 ring-primary scale-110" : "bg-surface-white border border-border-subtle hover:bg-surface-container"}`}
                                  >
                                    {emoji}
                                  </button>
                                ))}
                              </div>
                            </div>
                            <div role="group" aria-label="Choose habit color">
                              <span className="text-xs font-medium text-text-secondary mb-1.5 block">Color</span>
                              <div className="flex flex-wrap gap-1.5">
                                {HABIT_COLORS.map((color) => (
                                  <button
                                    key={color}
                                    type="button"
                                    aria-label={`Select color ${color}`}
                                    aria-pressed={newHabitColor === color}
                                    onClick={() => setNewHabitColor(color)}
                                    className="w-7 h-7 rounded-full transition-all duration-150 flex items-center justify-center"
                                    style={{
                                      backgroundColor: color,
                                      outline: newHabitColor === color ? `2px solid ${color}` : "2px solid transparent",
                                      outlineOffset: "2px",
                                      transform: newHabitColor === color ? "scale(1.15)" : "scale(1)",
                                    }}
                                  >
                                    {newHabitColor === color && (
                                      <span className="material-symbols-outlined text-white text-[14px]" style={{ fontVariationSettings: "'FILL' 1" }} aria-hidden="true">check</span>
                                    )}
                                  </button>
                                ))}
                              </div>
                            </div>
                            <div className="flex gap-2 pt-1">
                              <button type="button" onClick={cancelAddHabit} className="button-regular button-secondary font-label-secondary text-label-secondary">Cancel</button>
                              <button type="button" onClick={handleAddHabit} disabled={!newHabitName.trim()} className="button-regular button-primary font-label-secondary text-label-secondary disabled:opacity-40 disabled:cursor-not-allowed">Create</button>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Habits list */}
                      <div className="space-y-3">
                        {habits.length === 0 && !showAddHabit && (
                          <div className="text-center py-8 text-text-secondary text-sm">
                            No habits yet. Click "Add Habit" to get started.
                          </div>
                        )}
                        {habits.map((habit) => {
                          const isExpanded = expandedHabitIds.has(habit.id);
                          const isEditing = editingHabitId === habit.id;
                          const habitColor = habit.color || "#94c7a4";
                          const streak = getStreakCount(habit.tracking);
                          const bestStreak = getBestStreak(habit.tracking);
                          const completion = getCompletionRate(habit.tracking);
                          const totalTracked = getTrackedDaysCount(habit.tracking);
                          return (
                            <div key={habit.id} className="rounded-xl border border-border-subtle bg-surface-container-low overflow-hidden transition-all duration-200">
                              {/* Habit row */}
                              <div className="flex items-center gap-3 px-4 py-3">
                                <div
                                  className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0 text-lg"
                                  style={{ backgroundColor: `${habitColor}20`, border: `1px solid ${habitColor}40` }}
                                >
                                  {habit.emoji}
                                </div>
                                <div className="flex-1 min-w-0">
                                  {isEditing ? (
                                    <input
                                      type="text"
                                      value={editHabitName}
                                      onChange={(e) => setEditHabitName(e.target.value)}
                                      aria-label="Edit habit name"
                                      className="w-full bg-surface-white border border-border-subtle rounded-md px-2 py-1 text-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                                      autoFocus
                                      onKeyDown={(e) => { if (e.key === "Enter") handleEditHabit(habit.id); if (e.key === "Escape") setEditingHabitId(null); }}
                                    />
                                  ) : (
                                    <div className="font-body-main text-body-main text-on-surface font-medium truncate">{habit.name}</div>
                                  )}
                                  <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                                    <span className="text-xs text-text-secondary">{streak} day streak</span>
                                    {totalTracked > 0 && (
                                      <>
                                        <span className="text-text-muted text-xs">·</span>
                                        <span className="text-xs text-text-secondary">{completion}% completion</span>
                                      </>
                                    )}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => toggleHabitExpand(habit.id)}
                                  className="icon-button text-text-secondary hover:text-primary transition-colors p-1 rounded-full hover:bg-surface-container"
                                  aria-expanded={isExpanded}
                                  aria-label={isExpanded ? `Collapse ${habit.name}` : `Expand ${habit.name}`}
                                >
                                  <span className={`material-symbols-outlined text-[16px] transition-transform duration-200 ${isExpanded ? "rotate-180" : ""}`} aria-hidden="true">expand_more</span>
                                </button>
                                {!isEditing && (
                                  <button
                                    type="button"
                                    onClick={() => startEditHabit(habit)}
                                    className="icon-button text-text-muted hover:text-primary transition-colors p-1 rounded-full hover:bg-surface-container"
                                    aria-label={`Edit ${habit.name}`}
                                  >
                                    <span className="material-symbols-outlined text-[16px]" aria-hidden="true">edit</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleDeleteHabit(habit.id)}
                                  className="icon-button text-text-muted hover:text-error transition-colors p-1 rounded-full hover:bg-surface-container"
                                  aria-label={`Delete ${habit.name}`}
                                >
                                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">delete</span>
                                </button>
                              </div>

                              {/* Expanded details */}
                              {isExpanded && (
                                <div
                                  className="border-t px-4 py-3 space-y-3"
                                  style={{ borderColor: 'var(--border-subtle, #E9E9E5)' }}
                                >
                                  {isEditing ? (
                                    <>
                                      <div role="group" aria-label="Edit habit emoji">
                                        <span className="text-xs font-medium text-text-secondary mb-1.5 block">Emoji</span>
                                        <div className="flex flex-wrap gap-1.5">
                                          {EMOJIS.map((emoji) => (
                                            <button
                                              key={emoji}
                                              type="button"
                                              aria-label={`Select emoji ${emoji}`}
                                              aria-pressed={editHabitEmoji === emoji}
                                              onClick={() => setEditHabitEmoji(emoji)}
                                              className={`w-8 h-8 rounded-lg flex items-center justify-center text-base transition-all duration-150 ${editHabitEmoji === emoji ? "bg-primary-container ring-2 ring-primary scale-110" : "bg-surface-white border border-border-subtle hover:bg-surface-container"}`}
                                            >
                                              {emoji}
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                      <div role="group" aria-label="Edit habit color">
                                        <span className="text-xs font-medium text-text-secondary mb-1.5 block">Color</span>
                                        <div className="flex flex-wrap gap-1.5">
                                          {HABIT_COLORS.map((color) => (
                                            <button
                                              key={color}
                                              type="button"
                                              aria-label={`Select color ${color}`}
                                              aria-pressed={editHabitColor === color}
                                              onClick={() => setEditHabitColor(color)}
                                              className="w-7 h-7 rounded-full transition-all duration-150 flex items-center justify-center"
                                              style={{
                                                backgroundColor: color,
                                                outline: editHabitColor === color ? `2px solid ${color}` : "2px solid transparent",
                                                outlineOffset: "2px",
                                                transform: editHabitColor === color ? "scale(1.15)" : "scale(1)",
                                              }}
                                            >
                                              {editHabitColor === color && (
                                                <span className="material-symbols-outlined text-white text-[14px]" style={{ fontVariationSettings: "'FILL' 1" }} aria-hidden="true">check</span>
                                              )}
                                            </button>
                                          ))}
                                        </div>
                                      </div>
                                      <div className="flex gap-2 pt-1">
                                        <button type="button" onClick={() => setEditingHabitId(null)} className="button-regular button-secondary font-label-secondary text-label-secondary text-xs">Cancel</button>
                                        <button type="button" onClick={() => handleEditHabit(habit.id)} disabled={!editHabitName.trim()} className="button-regular button-primary font-label-secondary text-label-secondary text-xs disabled:opacity-40 disabled:cursor-not-allowed">Save</button>
                                      </div>
                                    </>
                                  ) : (
                                    <div className="space-y-2">
                                      <div className="flex items-center justify-between text-sm">
                                        <span className="text-text-secondary">Color</span>
                                        <div className="flex items-center gap-2">
                                          <div className="w-4 h-4 rounded-full" style={{ backgroundColor: habitColor }} />
                                          <span className="text-on-surface font-medium">{habitColor}</span>
                                        </div>
                                      </div>
                                      <div className="flex items-center justify-between text-sm">
                                        <span className="text-text-secondary">Total tracked days</span>
                                        <span className="text-on-surface font-medium">{totalTracked}</span>
                                      </div>
                                      <div className="flex items-center justify-between text-sm">
                                        <span className="text-text-secondary">Best streak</span>
                                        <span className="text-on-surface font-medium">{bestStreak} day{bestStreak !== 1 ? "s" : ""}</span>
                                      </div>
                                      {/* Last 35 days tracking grid */}
                                      <div>
                                        <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                                          <span className="text-text-secondary text-sm">Last 35 days</span>
                                          <span className="label-copy text-text-muted">Click a day to toggle</span>
                                        </div>
                                        {(() => {
                                          const dates: Date[] = [];
                                          const today = new Date();
                                          for (let i = -34; i <= 0; i++) {
                                            dates.push(new Date(today.getFullYear(), today.getMonth(), today.getDate() + i));
                                          }
                                          const weekdayHeaders = dates.slice(0, 7).map((d) =>
                                            d.toLocaleDateString("en-US", { weekday: "narrow" })
                                          );
                                          return (
                                            <div className="space-y-1.5">
                                              <div className="grid gap-1.5 w-max" style={{ gridTemplateColumns: 'repeat(7, 22px)' }} aria-hidden="true">
                                                {weekdayHeaders.map((dayLabel, idx) => (
                                                  <span key={idx} className="text-[10px] font-medium text-text-muted text-center">{dayLabel}</span>
                                                ))}
                                              </div>
                                              <div className="grid gap-1.5 w-max" style={{ gridTemplateColumns: 'repeat(7, 22px)' }}>
                                                {dates.map((d) => {
                                                  const dateStr = formatLocalDate(d);
                                                  const status = habit.tracking[dateStr] || "upcoming";
                                                  const label = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
                                                  const statusLabel = status === "done" ? "done" : status === "missed" ? "missed" : "unmarked";
                                                  return (
                                                    <button
                                                      key={dateStr}
                                                      type="button"
                                                      onClick={() => toggleHabitDate(habit.id, dateStr)}
                                                      className="transition-transform duration-150 hover:scale-110 flex items-center justify-center rounded-full"
                                                      style={{
                                                        width: '22px',
                                                        height: '22px',
                                                        border: status === "done"
                                                          ? `2px solid ${habitColor}`
                                                          : status === "missed"
                                                            ? '2px solid #d66b6b'
                                                            : '2px solid #aeb3b0',
                                                        backgroundColor: status === "done"
                                                          ? habitColor
                                                          : status === "missed"
                                                            ? '#d66b6b20'
                                                            : 'transparent',
                                                      }}
                                                      aria-label={`${habit.name} on ${label}: ${statusLabel}. Click to cycle status.`}
                                                      aria-pressed={status === "done"}
                                                      title={`${label}: ${statusLabel}`}
                                                    >
                                                      {status === "missed" && (
                                                        <span className="text-[10px] leading-none text-[#ba1a1a] font-bold" aria-hidden="true">×</span>
                                                      )}
                                                    </button>
                                                  );
                                                })}
                                              </div>
                                              <div className="flex items-center gap-3 pt-1 text-[11px] text-text-muted">
                                                <span className="inline-flex items-center gap-1">
                                                  <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ backgroundColor: habitColor }} aria-hidden="true" />
                                                  Done
                                                </span>
                                                <span className="inline-flex items-center gap-1">
                                                  <span className="w-2.5 h-2.5 rounded-full inline-block border border-[#d66b6b] bg-[#d66b6b20]" aria-hidden="true" />
                                                  Missed
                                                </span>
                                                <span className="inline-flex items-center gap-1">
                                                  <span className="w-2.5 h-2.5 rounded-full inline-block border border-[#aeb3b0]" aria-hidden="true" />
                                                  Unmarked
                                                </span>
                                              </div>
                                            </div>
                                          );
                                        })()}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          </section>
        </div>
      </main>
      {showNewGroupDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowNewGroupDialog(false); }}>
          <form onSubmit={(event) => { event.preventDefault(); confirmNewGroup(); }} className="w-full max-w-sm rounded-xl bg-surface-white border border-border-subtle p-6 shadow-xl" role="dialog" aria-modal="true" aria-labelledby="new-group-title">
            <h2 id="new-group-title" className="section-heading text-text-primary">Create todo group</h2>
            <p className="label-copy text-text-secondary mt-1">This name will also be used for the Google Tasks list when syncing is enabled.</p>
            <label className="block mt-5">
              <span className="label-copy text-text-secondary">Group name</span>
              <input autoFocus value={newGroupName} onChange={(event) => setNewGroupName(event.target.value)} placeholder="e.g. Work" className="mt-2 w-full rounded-lg border border-border-subtle bg-surface-container-low px-3 py-2 text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30" />
            </label>
            <div className="flex justify-end gap-2 mt-6">
              <button type="button" onClick={() => setShowNewGroupDialog(false)} className="button-regular button-regular--outlined font-label-secondary text-label-secondary">Cancel</button>
              <button type="submit" disabled={!newGroupName.trim()} className="button-regular button-primary font-label-secondary text-label-secondary disabled:opacity-40 disabled:cursor-not-allowed">Confirm</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
