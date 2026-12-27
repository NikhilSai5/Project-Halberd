"use client";

import { createContext, useContext, useState, useEffect, useRef, type ReactNode } from "react";
import { browser } from "wxt/browser";
import { useAuth } from "@/lib/AuthContext";
import { userStorageKey } from "@/lib/userStorage";
import {
  createGoogleTask,
  createGoogleTaskList,
  deleteGoogleTask,
  deleteGoogleTaskList,
  getGoogleConnection,
  listGoogleTasks,
  listGoogleTaskLists,
  refreshSharedGoogleSession,
  updateGoogleTask,
  updateGoogleTaskList,
} from "@/lib/googleIntegrations";
import {
  getWallpapers,
  addWallpaperToDB,
  removeWallpaperFromDB,
  clearAllWallpapersFromDB,
  getWeeklyGoals,
  addWeeklyGoalToDB,
  removeWeeklyGoalFromDB,
  getSlideshowImages,
  setSlideshowImagesInDB,
  clearSlideshowImagesFromDB,
  getProductiveSessions,
  addProductiveSessionToDB,
  updateProductiveSessionInDB,
  removeProductiveSessionFromDB,
  clearProductiveSessionsFromDB,
  setHabitsInDB,
} from '@/lib/db';
import {
  DEFAULT_AUTO_TRACKING_CONFIG,
  type AutoTrackingConfig,
  type ProductiveSession,
  type WeeklyGoal as SharedWeeklyGoal,
} from '@/lib/weeklyGoalTypes';

export interface TodoItem {
  id: string;
  text: string;
  completed: boolean;
  googleTaskId?: string;
  googleTaskUpdatedAt?: string;
}

export interface TodoGroup {
  id: string;
  name: string;
  todos: TodoItem[];
  googleTaskListId?: string;
  googleTaskListUpdatedAt?: string;
}

export interface Habit {
  id: string;
  name: string;
  emoji: string;
  color: string;
  tracking: Record<string, "done" | "missed" | "upcoming">;
}

export interface WallpaperFile {
  id: string;
  name: string;
  preview: string;
}

export interface SlideshowSettings {
  enabled: boolean;
  interval: string;
  folderName: string | null;
  images: string[];
}

export type AppTheme = "light" | "dark";
export type AppFontFamily = "Inter" | "System" | "Serif" | "Mono";
export type AppFontSize = "Small" | "Medium" | "Large";
export type NavbarPosition = "bottom-center" | "left" | "right";

export interface AppearanceSettings {
  theme: AppTheme;
  accentColor: string;
  fontFamily: AppFontFamily;
  fontSize: AppFontSize;
  panelBlur: number;
  panelOpacity: number;
}

export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  theme: "light",
  accentColor: "#486551",
  fontFamily: "Inter",
  fontSize: "Medium",
  panelBlur: 16,
  panelOpacity: 95,
};

const DEFAULT_NAVBAR_POSITION: NavbarPosition = "bottom-center";
const DEFAULT_LIVE_WALLPAPER = false;

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isAppTheme(value: unknown): value is AppTheme {
  return value === "light" || value === "dark";
}

function isAppFontFamily(value: unknown): value is AppFontFamily {
  return value === "Inter" || value === "System" || value === "Serif" || value === "Mono";
}

function isAppFontSize(value: unknown): value is AppFontSize {
  return value === "Small" || value === "Medium" || value === "Large";
}

function isNavbarPosition(value: unknown): value is NavbarPosition {
  return value === "bottom-center" || value === "left" || value === "right";
}

function normalizeHexColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  const shortMatch = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/.exec(trimmed);
  if (shortMatch) {
    return `#${shortMatch[1]}${shortMatch[1]}${shortMatch[2]}${shortMatch[2]}${shortMatch[3]}${shortMatch[3]}`.toLowerCase();
  }
  return null;
}

function sanitizeAppearance(
  raw: unknown,
  base: AppearanceSettings = DEFAULT_APPEARANCE_SETTINGS
): AppearanceSettings {
  if (!raw || typeof raw !== "object") return { ...base };
  const input = raw as Record<string, unknown>;
  const validAccent = normalizeHexColor(input.accentColor);
  return {
    theme: isAppTheme(input.theme) ? input.theme : base.theme,
    accentColor: validAccent ?? base.accentColor,
    fontFamily: isAppFontFamily(input.fontFamily) ? input.fontFamily : base.fontFamily,
    fontSize: isAppFontSize(input.fontSize) ? input.fontSize : base.fontSize,
    panelBlur:
      typeof input.panelBlur === "number" && Number.isFinite(input.panelBlur)
        ? Math.min(32, Math.max(0, input.panelBlur))
        : base.panelBlur,
    panelOpacity:
      typeof input.panelOpacity === "number" && Number.isFinite(input.panelOpacity)
        ? Math.min(100, Math.max(60, input.panelOpacity))
        : base.panelOpacity,
  };
}

export type { AutoTrackingConfig, ProductiveSession } from '@/lib/weeklyGoalTypes';
export type WeeklyGoal = SharedWeeklyGoal;

interface SettingsContextType {
  showTodoListInHome: boolean;
  setShowTodoListInHome: (value: boolean) => void;
  showCompletedTasks: boolean;
  setShowCompletedTasks: (value: boolean) => void;
  appearance: AppearanceSettings;
  updateAppearance: (updates: Partial<AppearanceSettings>) => void;
  navbarPosition: NavbarPosition;
  setNavbarPosition: (position: NavbarPosition) => void;
  liveWallpaper: boolean;
  setLiveWallpaper: (enabled: boolean) => void;
  resetPreferences: () => void;
  todoGroups: TodoGroup[];
  setTodoGroups: (groups: TodoGroup[]) => void;
  addTodoGroup: (name?: string) => void;
  updateTodoGroupName: (groupId: string, name: string) => void;
  deleteTodoGroup: (groupId: string) => void;
  addTodoToGroup: (groupId: string, text?: string) => void;
  updateTodo: (groupId: string, todoId: string, updates: Partial<TodoItem>) => void;
  deleteTodo: (groupId: string, todoId: string) => void;
  reorderTodos: (groupId: string, fromIndex: number, toIndex: number) => void;
  habits: Habit[];
  setHabits: (habits: Habit[]) => void;
  addHabit: (habit: Omit<Habit, "id">) => void;
  updateHabit: (habitId: string, updates: Partial<Habit>) => void;
  deleteHabit: (habitId: string) => void;
  toggleHabitDate: (habitId: string, date: string) => void;
  markHabitDone: (habitId: string, date: string) => void;
  wallpapers: WallpaperFile[];
  setWallpapers: (wallpapers: WallpaperFile[]) => void;
  addWallpaper: (wallpaper: WallpaperFile) => void;
  removeWallpaper: (id: string) => void;
  clearAllWallpapers: () => void;
  activeWallpaper: string | null;
  setActiveWallpaper: (id: string | null) => void;
  wallpaperBlur: number;
  setWallpaperBlur: (value: number) => void;
  wallpaperDarkness: number;
  setWallpaperDarkness: (value: number) => void;
  slideshowSettings: SlideshowSettings;
  setSlideshowSettings: (settings: Partial<SlideshowSettings> | ((prev: SlideshowSettings) => SlideshowSettings)) => void;
  setSlideshowFolder: (folderName: string, images: { name: string; data: string }[]) => void;
  clearSlideshowFolder: () => void;
  slideshowIndex: number;
  setSlideshowIndex: (value: number | ((prev: number) => number)) => void;
  nextSlideshowImage: () => void;
  weeklyGoals: WeeklyGoal[];
  setWeeklyGoals: (goals: WeeklyGoal[]) => void;
  addWeeklyGoal: (goal: Omit<WeeklyGoal, "id">) => void;
  updateWeeklyGoal: (goalId: string, updates: Partial<WeeklyGoal>) => void;
  deleteWeeklyGoal: (goalId: string) => void;
  toggleWeeklyGoalComplete: (goalId: string) => void;
  productiveSessions: ProductiveSession[];
  refreshProductiveSessions: (weeklyGoalId?: string) => Promise<void>;
  addProductiveSession: (session: ProductiveSession) => Promise<void>;
  updateProductiveSession: (id: string, updates: Partial<Omit<ProductiveSession, "id">>) => Promise<void>;
  deleteProductiveSession: (id: string) => Promise<void>;
  clearProductiveSessions: (weeklyGoalId?: string) => Promise<void>;
}

export const SettingsContext = createContext<SettingsContextType | undefined>(undefined);

const DEFAULT_GROUPS: TodoGroup[] = [
  { id: "1", name: "Personal", todos: [] },
];

const LEGACY_DEFAULT_HABITS: Record<string, string> = {
  "1": "Read 20 minutes",
  "2": "Morning workout",
  "3": "Japanese practice",
  "4": "No sugar",
};

function isLegacyDefaultHabit(habit: { id?: string; name?: string }): boolean {
  return Boolean(
    habit.id &&
    habit.id in LEGACY_DEFAULT_HABITS &&
    habit.name === LEGACY_DEFAULT_HABITS[habit.id]
  );
}

const DEFAULT_HABITS: Habit[] = [];

export function SettingsProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [showTodoListInHome, setShowTodoListInHome] = useState(false);
  const [showCompletedTasks, setShowCompletedTasks] = useState(true);
  const [appearance, setAppearance] = useState<AppearanceSettings>(DEFAULT_APPEARANCE_SETTINGS);
  const [navbarPosition, setNavbarPositionState] = useState<NavbarPosition>(DEFAULT_NAVBAR_POSITION);
  const [liveWallpaper, setLiveWallpaperState] = useState<boolean>(DEFAULT_LIVE_WALLPAPER);
  const [todoGroups, setTodoGroups] = useState<TodoGroup[]>(DEFAULT_GROUPS);
  const [habits, setHabits] = useState<Habit[]>(DEFAULT_HABITS);
  const [wallpapers, setWallpapers] = useState<WallpaperFile[]>([]);
  const [activeWallpaper, setActiveWallpaper] = useState<string | null>(null);
  const [wallpaperBlur, setWallpaperBlur] = useState(0);
  const [wallpaperDarkness, setWallpaperDarkness] = useState(0);
  const [slideshowSettings, setSlideshowSettingsState] = useState<SlideshowSettings>({
    enabled: false,
    interval: "30min",
    folderName: null,
    images: [],
  });
  const [weeklyGoals, setWeeklyGoals] = useState<WeeklyGoal[]>([]);
  const [productiveSessions, setProductiveSessions] = useState<ProductiveSession[]>([]);
  const todoGroupsRef = useRef(todoGroups);
  const syncingGoogleTasks = useRef(false);
  const deletedGoogleTaskIds = useRef(new Set<string>());
  const deletedGoogleTaskListIds = useRef(new Set<string>());
  todoGroupsRef.current = todoGroups;

  const setSlideshowSettings = (settings: Partial<SlideshowSettings> | ((prev: SlideshowSettings) => SlideshowSettings)) => {
    setSlideshowSettingsState(prev =>
      typeof settings === 'function' ? settings(prev) : { ...prev, ...settings }
    );
  };

  /*
   * Slideshow folder images are kept completely separate from the
   * normal wallpapers: they live in their own IndexedDB store and
   * only replace the whole folder at once.
   */
  const setSlideshowFolder = (folderName: string, images: { name: string; data: string }[]) => {
    setSlideshowSettingsState(prev => ({
      ...prev,
      folderName,
      images: images.map((image) => image.data),
    }));

    setSlideshowImagesInDB(
      images.map((image, index) => ({
        id: `${index}-${image.name}`,
        name: image.name,
        data: image.data,
      }))
    ).catch(() => { });
  };

  const clearSlideshowFolder = () => {
    setSlideshowSettingsState(prev => ({
      ...prev,
      folderName: null,
      images: [],
    }));

    clearSlideshowImagesFromDB().catch(() => { });
  };

  const [slideshowIndex, setSlideshowIndex] = useState(0);

  const nextSlideshowImage = () => {
    setSlideshowIndex(prev =>
      slideshowSettings.images.length > 0
        ? (prev + 1) % slideshowSettings.images.length
        : 0
    );
  };

  const [initialized, setInitialized] = useState(false);

  const updateAppearance = (updates: Partial<AppearanceSettings>) => {
    setAppearance((prev) => sanitizeAppearance(updates, prev));
  };

  const setNavbarPosition = (position: NavbarPosition) => {
    if (!isNavbarPosition(position)) return;
    setNavbarPositionState(position);
  };

  const setLiveWallpaper = (enabled: boolean) => {
    setLiveWallpaperState(Boolean(enabled));
  };

  const resetPreferences = () => {
    setAppearance({ ...DEFAULT_APPEARANCE_SETTINGS });
    setNavbarPositionState(DEFAULT_NAVBAR_POSITION);
    setLiveWallpaperState(DEFAULT_LIVE_WALLPAPER);
    setWallpaperBlur(0);
    setWallpaperDarkness(0);
    setShowTodoListInHome(false);
    setShowCompletedTasks(true);
  };

  useEffect(() => {
    setInitialized(false);
    setShowTodoListInHome(false);
    setShowCompletedTasks(true);
    setAppearance({ ...DEFAULT_APPEARANCE_SETTINGS });
    setNavbarPositionState(DEFAULT_NAVBAR_POSITION);
    setLiveWallpaperState(DEFAULT_LIVE_WALLPAPER);
    setTodoGroups(DEFAULT_GROUPS);
    setHabits(DEFAULT_HABITS);
    setWallpapers([]);
    setActiveWallpaper(null);
    setWallpaperBlur(0);
    setWallpaperDarkness(0);
    setSlideshowSettingsState({ enabled: false, interval: "30min", folderName: null, images: [] });
    setWeeklyGoals([]);
    setProductiveSessions([]);
  }, [user?.id]);

  useEffect(() => {
    if (!user) return;
    const storedShowTodo = localStorage.getItem(userStorageKey(user.id, "showTodoListInHome"));
    if (storedShowTodo !== null) {
      try {
        const parsed = JSON.parse(storedShowTodo);
        if (typeof parsed === "boolean") {
          setShowTodoListInHome(parsed);
        }
      } catch {
        // ignore parse errors
      }
    }

    const storedShowCompleted = localStorage.getItem(userStorageKey(user.id, "showCompletedTasks"));
    if (storedShowCompleted !== null) {
      try {
        const parsed = JSON.parse(storedShowCompleted);
        if (typeof parsed === "boolean") {
          setShowCompletedTasks(parsed);
        }
      } catch {
        // ignore parse errors
      }
    }

    const storedAppearance = localStorage.getItem(userStorageKey(user.id, "appearance"));
    if (storedAppearance !== null) {
      try {
        setAppearance(sanitizeAppearance(JSON.parse(storedAppearance), DEFAULT_APPEARANCE_SETTINGS));
      } catch {
        // ignore parse errors
      }
    }

    const storedNavbarPosition = localStorage.getItem(userStorageKey(user.id, "navbarPosition"));
    if (storedNavbarPosition !== null) {
      try {
        const parsed = JSON.parse(storedNavbarPosition);
        if (isNavbarPosition(parsed)) {
          setNavbarPositionState(parsed);
        }
      } catch {
        if (isNavbarPosition(storedNavbarPosition)) {
          setNavbarPositionState(storedNavbarPosition);
        }
      }
    }

    const storedLiveWallpaper = localStorage.getItem(userStorageKey(user.id, "liveWallpaper"));
    if (storedLiveWallpaper !== null) {
      try {
        const parsed = JSON.parse(storedLiveWallpaper);
        if (typeof parsed === "boolean") {
          setLiveWallpaperState(parsed);
        }
      } catch {
        // ignore parse errors
      }
    }

    const storedGroups = localStorage.getItem(userStorageKey(user.id, "todoGroups"));
    if (storedGroups !== null) {
      try {
        const parsed = JSON.parse(storedGroups);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setTodoGroups(parsed);
        }
      } catch {
        // ignore parse errors
      }
    }

    const storedHabits = localStorage.getItem(userStorageKey(user.id, "habits"));
    if (storedHabits !== null) {
      try {
        const parsed = JSON.parse(storedHabits);
        if (Array.isArray(parsed)) {
          // Migrate old habit format (weeklyProgress/monthlyData) to new format (tracking)
          // and drop previously auto-seeded default habits.
          const migrated = parsed
            .filter((h: any) => h && !isLegacyDefaultHabit(h))
            .map((h: any) => {
              if (h.tracking) {
                // Already new format, ensure color exists
                if (!h.color) {
                  return { ...h, color: "#94c7a4" };
                }
                return h;
              }
              const tracking: Record<string, "done" | "missed" | "upcoming"> = {};
              const today = new Date();
              // weeklyProgress: last 7 days
              if (Array.isArray(h.weeklyProgress)) {
                for (let i = 6; i >= 0; i--) {
                  const date = new Date(today);
                  date.setDate(date.getDate() - i);
                  const dateStr = formatLocalDate(date);
                  tracking[dateStr] = h.weeklyProgress[6 - i] || "upcoming";
                }
              }
              // monthlyData: last 35 days
              if (Array.isArray(h.monthlyData)) {
                for (let i = 34; i >= 0; i--) {
                  const date = new Date(today);
                  date.setDate(date.getDate() - i);
                  const dateStr = formatLocalDate(date);
                  if (!tracking[dateStr]) {
                    tracking[dateStr] = h.monthlyData[34 - i] || "upcoming";
                  }
                }
              }
              // Fill any missing dates with "upcoming"
              for (let i = 34; i >= 0; i--) {
                const date = new Date(today);
                date.setDate(date.getDate() - i);
                const dateStr = formatLocalDate(date);
                if (!tracking[dateStr]) tracking[dateStr] = "upcoming";
              }
              return { ...h, tracking, color: h.color || "#94c7a4" };
            });
          setHabits(migrated);
        }
      } catch {
        // ignore parse errors
      }
    }
    setInitialized(true);
  }, [user?.id]);

  useEffect(() => {
    if (!user) return;
    // Wallpaper image data belongs in IndexedDB; remove older oversized localStorage data.
    try {
      localStorage.removeItem(userStorageKey(user.id, "wallpapers"));
    } catch {
      // Ignore storage cleanup failures.
    }
    const storedActiveWallpaper = localStorage.getItem(userStorageKey(user.id, "activeWallpaper"));
    if (storedActiveWallpaper !== null) {
      try {
        setActiveWallpaper(JSON.parse(storedActiveWallpaper));
      } catch {
        setActiveWallpaper(storedActiveWallpaper);
      }
    }
    const storedWallpaperBlur = localStorage.getItem(userStorageKey(user.id, "wallpaperBlur"));
    if (storedWallpaperBlur !== null) setWallpaperBlur(Number(storedWallpaperBlur) || 0);
    const storedWallpaperDarkness = localStorage.getItem(userStorageKey(user.id, "wallpaperDarkness"));
    if (storedWallpaperDarkness !== null) setWallpaperDarkness(Number(storedWallpaperDarkness) || 0);

    const storedSlideshow = localStorage.getItem(userStorageKey(user.id, "slideshowSettings"));
    if (storedSlideshow !== null) {
      try {
        const parsed = JSON.parse(storedSlideshow);
        if (parsed && typeof parsed === "object") {
          setSlideshowSettings(prev => ({ ...prev, ...parsed }));
        }
      } catch {
        // ignore parse errors
      }
    }

    // Load wallpapers from IndexedDB
    getWallpapers().then((wps) => {
      if (wps.length > 0) {
        setWallpapers(wps);
      }
    }).catch(() => { });

    // Load weekly goals from IndexedDB
    getWeeklyGoals().then((goals) => {
      if (goals.length > 0) {
        setWeeklyGoals(goals);
      }
    }).catch(() => { });

    // Load slideshow folder images from IndexedDB
    getSlideshowImages().then((images) => {
      if (images.length > 0) {
        setSlideshowSettingsState(prev => ({
          ...prev,
          images: images.map((image) => image.data),
        }));
      }
    }).catch(() => { });

    getProductiveSessions().then(setProductiveSessions).catch(() => { });

    // Listen to habit updates from external tabs
    const handleStorageChange = (
      changes: Record<string, { oldValue?: any; newValue?: any }>,
      areaName?: string
    ) => {
      if ((!areaName || areaName === "local") && changes["halberd_habits"]?.newValue) {
        const newHabits = changes["halberd_habits"].newValue as Habit[];
        if (Array.isArray(newHabits)) {
          setHabits(newHabits.filter((h) => h && !isLegacyDefaultHabit(h)));
        }
      }
    };

    try {
      if (browser?.storage?.onChanged) {
        browser.storage.onChanged.addListener(handleStorageChange);
      }
    } catch { }

    setInitialized(true);

    return () => {
      try {
        if (browser?.storage?.onChanged) {
          browser.storage.onChanged.removeListener(handleStorageChange);
        }
      } catch { }
    };
  }, [user?.id]);

  useEffect(() => {
    if (!initialized || !user) return;
    localStorage.setItem(userStorageKey(user.id, "showTodoListInHome"), JSON.stringify(showTodoListInHome));
  }, [showTodoListInHome, initialized, user?.id]);

  useEffect(() => {
    if (!initialized || !user) return;
    localStorage.setItem(userStorageKey(user.id, "showCompletedTasks"), JSON.stringify(showCompletedTasks));
  }, [showCompletedTasks, initialized, user?.id]);

  useEffect(() => {
    if (!initialized || !user) return;
    localStorage.setItem(userStorageKey(user.id, "appearance"), JSON.stringify(appearance));
  }, [appearance, initialized, user?.id]);

  useEffect(() => {
    if (!initialized || !user) return;
    localStorage.setItem(userStorageKey(user.id, "navbarPosition"), JSON.stringify(navbarPosition));
  }, [navbarPosition, initialized, user?.id]);

  useEffect(() => {
    if (!initialized || !user) return;
    localStorage.setItem(userStorageKey(user.id, "liveWallpaper"), JSON.stringify(liveWallpaper));
  }, [liveWallpaper, initialized, user?.id]);

  useEffect(() => {
    if (!initialized || !user) return;
    localStorage.setItem(userStorageKey(user.id, "todoGroups"), JSON.stringify(todoGroups));
    try {
      if (browser?.storage?.local) {
        browser.storage.local.set({ halberd_todo_groups: todoGroups }).catch(() => { });
      }
    } catch { }
  }, [todoGroups, initialized, user?.id]);

  // Todo data stays local-first. When Tasks is connected, this merge makes each
  // Halberd group correspond to a Google task list and each todo to a task.
  useEffect(() => {
    if (!initialized || !user || !getGoogleConnection(user.id).tasks || syncingGoogleTasks.current) return;
    let cancelled = false;
    const sync = async () => {
      syncingGoogleTasks.current = true;
      try {
        const [remoteLists, remoteTasks] = await Promise.all([
          listGoogleTaskLists(user.id),
          listGoogleTasks(user.id),
        ]);
        const localGroups = todoGroupsRef.current;
        const usedLists = new Set<string>();
        const syncedGroups: TodoGroup[] = [];

        for (const group of localGroups) {
          let remoteList = remoteLists.find((list) => list.id === group.googleTaskListId);
          if (!remoteList) remoteList = remoteLists.find((list) => !usedLists.has(list.id) && list.title === group.name);
          if (!remoteList) remoteList = await createGoogleTaskList(user.id, group.name);
          usedLists.add(remoteList.id);

          let syncedList = remoteList;
          if (remoteList.title !== group.name) {
            syncedList = await updateGoogleTaskList(user.id, { ...remoteList, title: group.name });
          }

          const listTasks = remoteTasks.filter((task) => task.listId === syncedList.id && !deletedGoogleTaskIds.current.has(task.id));
          const usedTasks = new Set<string>();
          const syncedTodos: TodoItem[] = [];
          for (const todo of group.todos) {
            let remoteTask = listTasks.find((task) => task.id === todo.googleTaskId);
            if (!remoteTask && !todo.googleTaskId) remoteTask = listTasks.find((task) => !usedTasks.has(task.id) && task.title === todo.text);
            if (remoteTask) {
              usedTasks.add(remoteTask.id);
              const remoteIsNewer = Boolean(todo.googleTaskUpdatedAt && remoteTask.updated && Date.parse(remoteTask.updated) > Date.parse(todo.googleTaskUpdatedAt));
              const syncedTask = remoteIsNewer
                ? remoteTask
                : remoteTask.title !== todo.text || remoteTask.status !== (todo.completed ? "completed" : "needsAction")
                  ? await updateGoogleTask(user.id, { ...remoteTask, title: todo.text, status: todo.completed ? "completed" : "needsAction" })
                  : remoteTask;
              syncedTodos.push({ ...todo, text: syncedTask.title, completed: syncedTask.status === "completed", googleTaskId: syncedTask.id, googleTaskUpdatedAt: syncedTask.updated });
            } else if (todo.googleTaskId) {
              // The task was deleted in Google Tasks; mirror that deletion locally.
            } else {
              const created = await createGoogleTask(user.id, syncedList.id, { title: todo.text || "Untitled task", status: todo.completed ? "completed" : "needsAction" });
              syncedTodos.push({ ...todo, text: created.title, googleTaskId: created.id, googleTaskUpdatedAt: created.updated });
            }
          }

          for (const task of listTasks) {
            if (!usedTasks.has(task.id)) {
              syncedTodos.push({ id: `google-${task.id}`, text: task.title, completed: task.status === "completed", googleTaskId: task.id, googleTaskUpdatedAt: task.updated });
            }
          }
          syncedGroups.push({ ...group, name: syncedList.title, todos: syncedTodos, googleTaskListId: syncedList.id, googleTaskListUpdatedAt: syncedList.updated });
        }

        for (const remoteList of remoteLists) {
          if (usedLists.has(remoteList.id) || deletedGoogleTaskListIds.current.has(remoteList.id)) continue;
          const todos = remoteTasks.filter((task) => task.listId === remoteList.id && !deletedGoogleTaskIds.current.has(task.id)).map((task) => ({ id: `google-${task.id}`, text: task.title, completed: task.status === "completed", googleTaskId: task.id, googleTaskUpdatedAt: task.updated }));
          syncedGroups.push({ id: `google-list-${remoteList.id}`, name: remoteList.title, todos, googleTaskListId: remoteList.id, googleTaskListUpdatedAt: remoteList.updated });
        }

        if (!cancelled && JSON.stringify(syncedGroups) !== JSON.stringify(todoGroupsRef.current)) setTodoGroups(syncedGroups);
      } catch {
        // A local todo list must continue working when Google is unavailable.
      } finally {
        syncingGoogleTasks.current = false;
      }
    };
    void sync();
    return () => { cancelled = true; };
  }, [todoGroups, initialized, user?.id]);

  // Mirror Google tokens/connections into browser.storage.local so content
  // scripts (floating circle on other tabs) can read them.
  useEffect(() => {
    if (!user?.id) return;
    const connection = getGoogleConnection(user.id);
    if (connection.calendar || connection.tasks) {
      void refreshSharedGoogleSession(user.id);
    }
  }, [user?.id]);

  useEffect(() => {
    const handleTasksConnected = () => setTodoGroups((groups) => [...groups]);
    window.addEventListener("halberd-google-tasks-connected", handleTasksConnected);
    return () => window.removeEventListener("halberd-google-tasks-connected", handleTasksConnected);
  }, []);

  useEffect(() => {
    if (!initialized || !user || !getGoogleConnection(user.id).tasks) return;
    const interval = window.setInterval(() => setTodoGroups((groups) => [...groups]), 5 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [initialized, user?.id]);

  useEffect(() => {
    if (!initialized || !user) return;
    localStorage.setItem(userStorageKey(user.id, "habits"), JSON.stringify(habits));
    setHabitsInDB(habits).catch(() => { });
    try {
      if (browser?.storage?.local) {
        browser.storage.local.set({ halberd_habits: habits }).catch(() => { });
      }
    } catch { }
  }, [habits, initialized, user?.id]);

  useEffect(() => {
    if (!initialized || !user) return;
    wallpapers.forEach((wp) => {
      addWallpaperToDB(wp).catch(() => { });
    });
  }, [wallpapers, initialized, user?.id]);

  useEffect(() => {
    if (!initialized || !user) return;
    localStorage.setItem(userStorageKey(user.id, "activeWallpaper"), JSON.stringify(activeWallpaper));
  }, [activeWallpaper, initialized, user?.id]);

  useEffect(() => {
    if (!initialized || !user) return;
    localStorage.setItem(userStorageKey(user.id, "wallpaperBlur"), String(wallpaperBlur));
  }, [wallpaperBlur, initialized, user?.id]);

  useEffect(() => {
    if (!initialized || !user) return;
    localStorage.setItem(userStorageKey(user.id, "wallpaperDarkness"), String(wallpaperDarkness));
  }, [wallpaperDarkness, initialized, user?.id]);

  useEffect(() => {
    if (!initialized || !user) return;
    /*
     * Image data lives in IndexedDB (too large for localStorage),
     * so only the lightweight settings are persisted here.
     */
    const persistedSlideshowSettings = {
      enabled: slideshowSettings.enabled,
      interval: slideshowSettings.interval,
      folderName: slideshowSettings.folderName,
    };
    localStorage.setItem(userStorageKey(user.id, "slideshowSettings"), JSON.stringify(persistedSlideshowSettings));
  }, [slideshowSettings, initialized, user?.id]);

  useEffect(() => {
    if (!initialized) return;
    weeklyGoals.forEach((goal) => {
      addWeeklyGoalToDB(goal).catch(() => { });
    });
  }, [weeklyGoals, initialized]);

  const addTodoGroup = (name?: string) => {
    const newGroup: TodoGroup = {
      id: `${Date.now()}`,
      name: name || `Group ${todoGroups.length + 1}`,
      todos: [],
    };
    setTodoGroups((prev) => [...prev, newGroup]);
  };

  const updateTodoGroupName = (groupId: string, name: string) => {
    setTodoGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, name } : g))
    );
  };

  const deleteTodoGroup = (groupId: string) => {
    if (todoGroups.length <= 1) return;
    const group = todoGroups.find((item) => item.id === groupId);
    if (user && group?.googleTaskListId && getGoogleConnection(user.id).tasks) {
      deletedGoogleTaskListIds.current.add(group.googleTaskListId);
      void deleteGoogleTaskList(user.id, group.googleTaskListId);
    }
    setTodoGroups((prev) => prev.filter((g) => g.id !== groupId));
  };

  const addTodoToGroup = (groupId: string, text?: string) => {
    const newTodo: TodoItem = {
      id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      text: text || "",
      completed: false,
    };
    setTodoGroups((prev) =>
      prev.map((g) =>
        g.id === groupId ? { ...g, todos: [...g.todos, newTodo] } : g
      )
    );
  };

  const updateTodo = (groupId: string, todoId: string, updates: Partial<TodoItem>) => {
    setTodoGroups((prev) =>
      prev.map((g) =>
        g.id === groupId
          ? {
            ...g,
            todos: g.todos.map((t) =>
              t.id === todoId ? { ...t, ...updates } : t
            ),
          }
          : g
      )
    );
  };

  const deleteTodo = (groupId: string, todoId: string) => {
    const group = todoGroups.find((item) => item.id === groupId);
    const todo = group?.todos.find((item) => item.id === todoId);
    if (user && todo?.googleTaskId && group?.googleTaskListId && getGoogleConnection(user.id).tasks) {
      deletedGoogleTaskIds.current.add(todo.googleTaskId);
      void deleteGoogleTask(user.id, { id: todo.googleTaskId, listId: group.googleTaskListId, title: todo.text, status: todo.completed ? "completed" : "needsAction" });
    }
    setTodoGroups((prev) =>
      prev.map((g) =>
        g.id === groupId
          ? { ...g, todos: g.todos.filter((t) => t.id !== todoId) }
          : g
      )
    );
  };

  const reorderTodos = (groupId: string, fromIndex: number, toIndex: number) => {
    setTodoGroups((prev) =>
      prev.map((g) => {
        if (g.id !== groupId) return g;
        const todos = [...g.todos];
        const removed = todos.splice(fromIndex, 1)[0];
        if (!removed) return g;
        todos.splice(toIndex, 0, removed);
        return { ...g, todos };
      })
    );
  };

  const addHabit = (habit: Omit<Habit, "id">) => {
    const newHabit: Habit = {
      ...habit,
      color: habit.color || "#94c7a4",
      id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
    };
    setHabits((prev) => [...prev, newHabit]);
  };

  const updateHabit = (habitId: string, updates: Partial<Habit>) => {
    setHabits((prev) =>
      prev.map((h) => (h.id === habitId ? { ...h, ...updates } : h))
    );
  };

  const deleteHabit = (habitId: string) => {
    setHabits((prev) => prev.filter((h) => h.id !== habitId));
  };

  const toggleHabitDate = (habitId: string, date: string) => {
    setHabits((prev) =>
      prev.map((h) => {
        if (h.id !== habitId) return h;
        const current = h.tracking[date] || "upcoming";
        const next = current === "done" ? "missed" : current === "missed" ? "upcoming" : "done";
        return { ...h, tracking: { ...h.tracking, [date]: next } };
      })
    );
  };

  const markHabitDone = (habitId: string, date: string) => {
    setHabits((prev) => {
      const updated = prev.map((h) => {
        if (h.id !== habitId) return h;
        return { ...h, tracking: { ...h.tracking, [date]: "done" as const } };
      });
      try {
        if (browser?.storage?.local) {
          browser.storage.local.set({ halberd_habits: updated }).catch(() => { });
        }
      } catch { }
      return updated;
    });
  };

  const addWallpaper = (wallpaper: WallpaperFile) => {
    setWallpapers((prev) => {
      const existingIndex = prev.findIndex((wp) => wp.id === wallpaper.id);
      if (existingIndex !== -1) {
        const next = [...prev];
        next[existingIndex] = wallpaper;
        return next;
      }
      if (prev.length === 0) {
        setActiveWallpaper(wallpaper.id);
      }
      return [...prev, wallpaper];
    });
    addWallpaperToDB(wallpaper).catch(() => { });
  };

  const removeWallpaper = (id: string) => {
    setWallpapers((prev) => prev.filter((w) => w.id !== id));
    if (activeWallpaper === id) {
      setActiveWallpaper(null);
    }
    removeWallpaperFromDB(id).catch(() => { });
  };

  const clearAllWallpapers = () => {
    setWallpapers([]);
    setActiveWallpaper(null);
    clearAllWallpapersFromDB().catch(() => { });
  };

  const addWeeklyGoal = (goal: Omit<WeeklyGoal, "id">) => {
    const newGoal: WeeklyGoal = {
      ...goal,
      autoTracking: goal.autoTracking ?? { ...DEFAULT_AUTO_TRACKING_CONFIG },
      id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
    };
    setWeeklyGoals((prev) => [...prev, newGoal]);
    addWeeklyGoalToDB(newGoal).catch(() => { });
  };

  const updateWeeklyGoal = (goalId: string, updates: Partial<WeeklyGoal>) => {
    setWeeklyGoals((prev) =>
      prev.map((g) => (g.id === goalId ? { ...g, ...updates } : g))
    );
  };

  const deleteWeeklyGoal = (goalId: string) => {
    setWeeklyGoals((prev) => prev.filter((g) => g.id !== goalId));
    removeWeeklyGoalFromDB(goalId).catch(() => { });
  };

  const toggleWeeklyGoalComplete = (goalId: string) => {
    setWeeklyGoals((prev) =>
      prev.map((g) => (g.id === goalId ? { ...g, completed: !g.completed } : g))
    );
  };

  const refreshProductiveSessions = async (weeklyGoalId?: string) => {
    const sessions = await getProductiveSessions(weeklyGoalId ? { weeklyGoalId } : undefined);
    setProductiveSessions((current) => weeklyGoalId
      ? [...current.filter((session) => session.weeklyGoalId !== weeklyGoalId), ...sessions]
        .sort((a, b) => b.startTime - a.startTime)
      : sessions
    );
  };

  const addProductiveSession = async (session: ProductiveSession) => {
    await addProductiveSessionToDB(session);
    setProductiveSessions((prev) => [session, ...prev.filter((item) => item.id !== session.id)]);
  };

  const updateProductiveSession = async (
    id: string,
    updates: Partial<Omit<ProductiveSession, "id">>,
  ) => {
    await updateProductiveSessionInDB(id, updates);
    setProductiveSessions((prev) => prev.map((session) =>
      session.id === id ? { ...session, ...updates } : session
    ));
  };

  const deleteProductiveSession = async (id: string) => {
    await removeProductiveSessionFromDB(id);
    setProductiveSessions((prev) => prev.filter((session) => session.id !== id));
  };

  const clearProductiveSessions = async (weeklyGoalId?: string) => {
    await clearProductiveSessionsFromDB(weeklyGoalId);
    setProductiveSessions((prev) => weeklyGoalId
      ? prev.filter((session) => session.weeklyGoalId !== weeklyGoalId)
      : []
    );
  };

  return (
    <SettingsContext.Provider
      value={{
        showTodoListInHome,
        setShowTodoListInHome,
        showCompletedTasks,
        setShowCompletedTasks,
        appearance,
        updateAppearance,
        navbarPosition,
        setNavbarPosition,
        liveWallpaper,
        setLiveWallpaper,
        resetPreferences,
        todoGroups,
        setTodoGroups,
        addTodoGroup,
        updateTodoGroupName,
        deleteTodoGroup,
        addTodoToGroup,
        updateTodo,
        deleteTodo,
        reorderTodos,
        habits,
        setHabits,
        addHabit,
        updateHabit,
        deleteHabit,
        toggleHabitDate,
        markHabitDone,
        wallpapers,
        setWallpapers,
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
        slideshowIndex,
        setSlideshowIndex,
        nextSlideshowImage,
        weeklyGoals,
        setWeeklyGoals,
        addWeeklyGoal,
        updateWeeklyGoal,
        deleteWeeklyGoal,
        toggleWeeklyGoalComplete,
        productiveSessions,
        refreshProductiveSessions,
        addProductiveSession,
        updateProductiveSession,
        deleteProductiveSession,
        clearProductiveSessions,
      }}
    >
      {children}
    </SettingsContext.Provider>
  );
}

export function useSettings() {
  const context = useContext(SettingsContext);
  if (!context) {
    throw new Error("useSettings must be used within a SettingsProvider");
  }
  return context;
}
