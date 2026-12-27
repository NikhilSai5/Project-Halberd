"use client";

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useAuth } from "@/lib/AuthContext";
import {
  createGoogleEvent,
  getGoogleConnection,
  listGoogleEvents,
  updateGoogleEvent,
  deleteGoogleEvent,
  type GoogleEvent,
} from "@/lib/googleIntegrations";

type ViewMode = "day" | "week" | "month";

interface CalendarEvent {
  id: string;
  title: string;
  startHour: number;
  startMinute: number;
  endHour: number;
  endMinute: number;
  variant: EventVariant;
  icon?: string;
  /** 0=Sun, 1=Mon, ... 6=Sat — used for disconnected sample events */
  dayOfWeek?: number;
  /** 1-based day of month — used for disconnected sample events */
  dayOfMonth?: number;
  startDate?: string;
  /** Inclusive YYYY-MM-DD end date for multi-day or cross-midnight events */
  endDate?: string;
  allDay?: boolean;
  description?: string;
  location?: string;
  google?: boolean;
  googleUrl?: string;
}

type EventVariant = "standard" | "review" | "break" | "deepWork";

interface EventForm {
  title: string;
  date: string;
  endDate: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  description: string;
  location: string;
}

interface StatusMessage {
  text: string;
  tone: "info" | "error";
}

interface PositionedEvent {
  event: CalendarEvent;
  displayStartMin: number;
  displayEndMin: number;
  column: number;
  totalColumns: number;
}

const defaultEvents: CalendarEvent[] = [
  { id: "1", title: "Team Standup", startHour: 9, startMinute: 0, endHour: 9, endMinute: 30, variant: "standard", dayOfWeek: 1, dayOfMonth: 25 },
  { id: "2", title: "Design Review", startHour: 10, startMinute: 30, endHour: 11, endMinute: 30, variant: "review", dayOfWeek: 1, dayOfMonth: 25 },
  { id: "3", title: "Lunch Break", startHour: 12, startMinute: 0, endHour: 13, endMinute: 0, variant: "break", icon: "restaurant", dayOfWeek: 1, dayOfMonth: 25 },
  { id: "4", title: "Deep Work", startHour: 14, startMinute: 0, endHour: 15, endMinute: 30, variant: "deepWork", icon: "psychology", dayOfWeek: 1, dayOfMonth: 25 },
  { id: "5", title: "Sprint Planning", startHour: 9, startMinute: 0, endHour: 10, endMinute: 0, variant: "review", dayOfWeek: 2, dayOfMonth: 26 },
  { id: "6", title: "Code Review", startHour: 11, startMinute: 0, endHour: 12, endMinute: 0, variant: "standard", dayOfWeek: 3, dayOfMonth: 27 },
  { id: "7", title: "1:1 Meeting", startHour: 14, startMinute: 0, endHour: 14, endMinute: 30, variant: "standard", dayOfWeek: 3, dayOfMonth: 27 },
  { id: "8", title: "Deep Work", startHour: 10, startMinute: 0, endHour: 12, endMinute: 0, variant: "deepWork", icon: "psychology", dayOfWeek: 4, dayOfMonth: 28 },
  { id: "9", title: "Retro", startHour: 15, startMinute: 0, endHour: 16, endMinute: 0, variant: "review", dayOfWeek: 5, dayOfMonth: 29 },
  { id: "10", title: "Lunch Break", startHour: 12, startMinute: 0, endHour: 13, endMinute: 0, variant: "break", icon: "restaurant", dayOfWeek: 2, dayOfMonth: 26 },
];

const CALENDAR_CACHE_KEY = "halberd.calendar.cache";
const DAY_LABELS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const HOUR_START = 0;
const HOURS_COUNT = 24;
const MINUTES_IN_DAY = 24 * 60;
const MIN_EVENT_HEIGHT_PX = 24;
const MIN_COMPACT_EVENT_HEIGHT_PX = 20;

const eventStyles: Record<EventVariant, { containerClass: string; titleClass: string; centered: boolean; showTime: boolean }> = {
  standard: {
    containerClass: "calendar-event--green",
    titleClass: "calendar-event-title calendar-event-title--green",
    centered: false,
    showTime: false,
  },
  review: {
    containerClass: "calendar-event--blue",
    titleClass: "calendar-event-title calendar-event-title--blue",
    centered: false,
    showTime: true,
  },
  break: {
    containerClass: "calendar-event--neutral",
    titleClass: "calendar-event-title calendar-event-title--neutral",
    centered: true,
    showTime: false,
  },
  deepWork: {
    containerClass: "calendar-event--purple",
    titleClass: "calendar-event-title calendar-event-title--purple",
    centered: false,
    showTime: false,
  },
};

const getDateInputValue = (date: Date): string => {
  const year = date.getFullYear();
  const month = (date.getMonth() + 1).toString().padStart(2, "0");
  const day = date.getDate().toString().padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const getTimeInputValue = (hour: number, minute: number): string => {
  const safeHour = Math.min(23, Math.max(0, hour));
  const safeMinute = Math.min(59, Math.max(0, minute));
  return `${safeHour.toString().padStart(2, "0")}:${safeMinute.toString().padStart(2, "0")}`;
};

const parseLocalDateStr = (dateStr: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const d = new Date(year, month, day);
  if (d.getFullYear() !== year || d.getMonth() !== month || d.getDate() !== day) return null;
  return d;
};

const addDaysToDateStr = (dateStr: string, days: number): string => {
  const d = parseLocalDateStr(dateStr);
  if (!d) return dateStr;
  d.setDate(d.getDate() + days);
  return getDateInputValue(d);
};

function getCalendarCacheKey(userId: string, monthKey: string): string {
  return `${CALENDAR_CACHE_KEY}.${userId}.${monthKey}`;
}

function readCalendarCache(userId: string, monthKey: string): CalendarEvent[] | null {
  try {
    const raw = localStorage.getItem(getCalendarCacheKey(userId, monthKey));
    if (!raw) return null;
    const cached = JSON.parse(raw) as { events?: CalendarEvent[] };
    return Array.isArray(cached.events) ? cached.events : null;
  } catch {
    return null;
  }
}

function writeCalendarCache(userId: string, monthKey: string, events: CalendarEvent[]): void {
  try {
    localStorage.setItem(
      getCalendarCacheKey(userId, monthKey),
      JSON.stringify({ cachedAt: Date.now(), events }),
    );
  } catch {
    // A full or unavailable cache should never block calendar sync.
  }
}

function eventOverlapsMonth(event: CalendarEvent, monthKey: string): boolean {
  if (!event.startDate) return false;
  const startMonth = event.startDate.slice(0, 7);
  const endMonth = (event.endDate ?? event.startDate).slice(0, 7);
  return startMonth <= monthKey && endMonth >= monthKey;
}

function mergeMonthEvents(
  existing: CalendarEvent[],
  monthKey: string,
  incoming: CalendarEvent[],
): CalendarEvent[] {
  const incomingIds = new Set(incoming.map((event) => event.id));
  const retained = existing.filter((item) => {
    if (!item.google) return false;
    if (incomingIds.has(item.id)) return false;
    // Drop events that belonged strictly to this month so deleted remote events disappear.
    if (item.startDate?.startsWith(monthKey) && (!item.endDate || item.endDate.startsWith(monthKey))) {
      return false;
    }
    return true;
  });
  return [...retained, ...incoming];
}

function toCalendarEvent(event: GoogleEvent): CalendarEvent | null {
  if (event.start.date && !event.start.dateTime) {
    const startDate = event.start.date;
    if (!parseLocalDateStr(startDate)) return null;
    // Google Calendar all-day end.date is exclusive.
    const rawEndDate = event.end.date;
    let endDate = startDate;
    if (rawEndDate && parseLocalDateStr(rawEndDate)) {
      const inclusiveEnd = addDaysToDateStr(rawEndDate, -1);
      endDate = inclusiveEnd >= startDate ? inclusiveEnd : startDate;
    }
    return {
      id: event.id,
      title: event.summary || "Untitled event",
      startHour: 0,
      startMinute: 0,
      endHour: 24,
      endMinute: 0,
      variant: "standard",
      startDate,
      endDate,
      allDay: true,
      description: event.description,
      location: event.location,
      google: true,
      googleUrl: event.htmlLink,
    };
  }

  if (!event.start.dateTime) return null;
  const start = new Date(event.start.dateTime);
  if (Number.isNaN(start.getTime())) return null;

  const end = event.end.dateTime
    ? new Date(event.end.dateTime)
    : new Date(start.getTime() + 60 * 60 * 1000);
  const validEnd = Number.isNaN(end.getTime()) || end <= start
    ? new Date(start.getTime() + 30 * 60 * 1000)
    : end;

  const startDate = getDateInputValue(start);
  let endDate = getDateInputValue(validEnd);
  let endHour = validEnd.getHours();
  let endMinute = validEnd.getMinutes();

  // An event ending at exact 00:00 finishes at the end of the previous day.
  if (endDate > startDate && endHour === 0 && endMinute === 0) {
    endDate = addDaysToDateStr(endDate, -1);
    endHour = 24;
    endMinute = 0;
  }

  return {
    id: event.id,
    title: event.summary || "Untitled event",
    startHour: start.getHours(),
    startMinute: start.getMinutes(),
    endHour,
    endMinute,
    variant: "standard",
    startDate,
    endDate,
    allDay: false,
    description: event.description,
    location: event.location,
    google: true,
    googleUrl: event.htmlLink,
  };
}

const getTop = (hour: number, minute: number) => {
  const hoursFromStart = hour + minute / 60 - HOUR_START;
  return hoursFromStart * 60;
};

const getHeightFromMinutes = (startMin: number, endMin: number, compact = false) => {
  return Math.max(compact ? MIN_COMPACT_EVENT_HEIGHT_PX : MIN_EVENT_HEIGHT_PX, endMin - startMin);
};

const formatTime = (hour: number, minute: number) => {
  const normalizedHour = hour % 24;
  const h = normalizedHour % 12 || 12;
  const m = minute.toString().padStart(2, "0");
  const ampm = normalizedHour >= 12 ? "PM" : "AM";
  return `${h}:${m} ${ampm}`;
};

const getMonthDays = (year: number, month: number) => {
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: { day: number; date: Date; currentMonth: boolean }[] = [];
  const prevMonthDays = new Date(year, month, 0).getDate();
  for (let i = firstDay - 1; i >= 0; i--) {
    const day = prevMonthDays - i;
    cells.push({ day, date: new Date(year, month - 1, day), currentMonth: false });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ day: d, date: new Date(year, month, d), currentMonth: true });
  }
  const remaining = 42 - cells.length;
  for (let d = 1; d <= remaining; d++) {
    cells.push({ day: d, date: new Date(year, month + 1, d), currentMonth: false });
  }
  return cells;
};

const getWeekStart = (date: Date) => {
  const d = new Date(date);
  const day = d.getDay();
  d.setDate(d.getDate() - day);
  d.setHours(0, 0, 0, 0);
  return d;
};

const isSameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

const getInitialEventForm = (date: Date): EventForm => {
  const dateStr = getDateInputValue(date);
  return {
    title: "",
    date: dateStr,
    endDate: dateStr,
    startTime: "09:00",
    endTime: "10:00",
    allDay: false,
    description: "",
    location: "",
  };
};

const getSpannedMonthKeys = (startDate?: string, endDate?: string): string[] => {
  if (!startDate) return [];
  const start = parseLocalDateStr(startDate);
  if (!start) return [];
  const end = endDate ? parseLocalDateStr(endDate) : start;
  const effectiveEnd = end && end >= start ? end : start;
  const keys: string[] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
  const last = new Date(effectiveEnd.getFullYear(), effectiveEnd.getMonth(), 1);
  while (cursor <= last && keys.length < 120) {
    keys.push(getDateInputValue(cursor).slice(0, 7));
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return keys;
};

const getFormFromEvent = (event: CalendarEvent): EventForm => {
  const dateStr = event.startDate ?? getDateInputValue(new Date());
  const rawEndDate = event.endDate ?? dateStr;
  // Timed events ending at exact 24:00 finish at 00:00 on the following day.
  const endsAtNextMidnight = !event.allDay && event.endHour >= 24;
  const endDate = endsAtNextMidnight ? addDaysToDateStr(rawEndDate, 1) : rawEndDate;
  const endTime = event.allDay
    ? "10:00"
    : endsAtNextMidnight
      ? "00:00"
      : getTimeInputValue(event.endHour, event.endMinute);

  return {
    title: event.title,
    date: dateStr,
    endDate: endDate >= dateStr ? endDate : dateStr,
    startTime: event.allDay ? "09:00" : getTimeInputValue(event.startHour, event.startMinute),
    endTime,
    allDay: Boolean(event.allDay),
    description: event.description ?? "",
    location: event.location ?? "",
  };
};

const getMonthRange = (date: Date) => {
  const start = new Date(date.getFullYear(), date.getMonth(), 1);
  const end = new Date(date.getFullYear(), date.getMonth() + 1, 1);
  return {
    key: getDateInputValue(start).slice(0, 7),
    timeMin: start.toISOString(),
    timeMax: end.toISOString(),
  };
};

const getMonthRangeFromKey = (monthKey: string) => {
  const [yearStr, monthStr] = monthKey.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr) - 1;
  const start = new Date(year, month, 1);
  const end = new Date(year, month + 1, 1);
  return {
    key: monthKey,
    timeMin: start.toISOString(),
    timeMax: end.toISOString(),
  };
};

function layoutTimedEvents(dayEvents: CalendarEvent[], dateStr: string): PositionedEvent[] {
  const raw = dayEvents
    .filter((event) => !event.allDay)
    .map((event) => {
      const startsBefore = Boolean(event.startDate && event.startDate < dateStr);
      const endsAfter = Boolean(event.endDate && event.endDate > dateStr);
      const displayStartMin = startsBefore ? 0 : event.startHour * 60 + event.startMinute;
      const rawEndMin = endsAfter ? MINUTES_IN_DAY : event.endHour * 60 + event.endMinute;
      const displayEndMin = Math.min(MINUTES_IN_DAY, Math.max(displayStartMin + 15, rawEndMin));
      return { event, displayStartMin, displayEndMin };
    })
    .sort((a, b) => a.displayStartMin - b.displayStartMin || b.displayEndMin - a.displayEndMin);

  const positioned: PositionedEvent[] = [];
  let cluster: PositionedEvent[] = [];
  let clusterEnd = -1;
  let columnEnds: number[] = [];

  const finalizeCluster = () => {
    const totalColumns = Math.max(1, columnEnds.length);
    for (const item of cluster) {
      item.totalColumns = totalColumns;
    }
    cluster = [];
    columnEnds = [];
  };

  for (const item of raw) {
    if (cluster.length > 0 && item.displayStartMin >= clusterEnd) {
      finalizeCluster();
      clusterEnd = -1;
    }

    let colIndex = columnEnds.findIndex((endMin) => endMin <= item.displayStartMin);
    if (colIndex === -1) {
      colIndex = columnEnds.length;
      columnEnds.push(item.displayEndMin);
    } else {
      columnEnds[colIndex] = item.displayEndMin;
    }

    const entry: PositionedEvent = {
      event: item.event,
      displayStartMin: item.displayStartMin,
      displayEndMin: item.displayEndMin,
      column: colIndex,
      totalColumns: 1,
    };
    positioned.push(entry);
    cluster.push(entry);
    clusterEnd = Math.max(clusterEnd, item.displayEndMin);
  }

  if (cluster.length > 0) finalizeCluster();
  return positioned;
}

function GoogleEventButton({ event }: { event: CalendarEvent }) {
  if (!event.google) return null;

  const googleUrl = event.googleUrl || `https://calendar.google.com/calendar/u/0/r/eventedit/${encodeURIComponent(event.id)}`;
  return (
    <button
      type="button"
      className="calendar-event-expand"
      aria-label={`Open ${event.title} in Google Calendar`}
      title="Open in Google Calendar"
      onClick={(e) => {
        e.stopPropagation();
        window.open(googleUrl, "_blank", "noopener,noreferrer");
      }}
    >
      <span className="material-symbols-outlined" aria-hidden="true">open_in_new</span>
    </button>
  );
}

export default function Calendar() {
  const { user } = useAuth();
  const [isCalendarConnected, setIsCalendarConnected] = useState(() => getGoogleConnection(user?.id).calendar);
  const [events, setEvents] = useState<CalendarEvent[]>(() => (getGoogleConnection(user?.id).calendar ? [] : defaultEvents));
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState<StatusMessage | null>(null);
  const [currentDate, setCurrentDate] = useState(() => new Date());
  const [now, setNow] = useState(() => new Date());
  const [view, setView] = useState<ViewMode>("day");
  const [eventDialogOpen, setEventDialogOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<CalendarEvent | null>(null);
  const [eventForm, setEventForm] = useState<EventForm>(() => getInitialEventForm(new Date()));
  const [eventFormError, setEventFormError] = useState<string | null>(null);
  const [savingEvent, setSavingEvent] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const calendarBodyRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLFormElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const loadedMonthsRef = useRef(new Set<string>());
  const syncingMonthsRef = useRef(new Set<string>());
  const loadedUserRef = useRef<string | undefined>(user?.id);
  const activeMonthKeyRef = useRef(getMonthRange(currentDate).key);
  const activeConnectedRef = useRef(isCalendarConnected);
  const syncCalendarRef = useRef<(force?: boolean) => Promise<void>>(async () => {});

  const activeMonthKey = getMonthRange(currentDate).key;
  activeMonthKeyRef.current = activeMonthKey;
  activeConnectedRef.current = isCalendarConnected;

  // Keep Google Calendar connection state reactive across Settings events, account switches & tabs.
  useEffect(() => {
    const resetDisconnectedState = () => {
      activeConnectedRef.current = false;
      loadedMonthsRef.current.clear();
      syncingMonthsRef.current.clear();
      setIsCalendarConnected(false);
      setSyncing(false);
      setSavingEvent(false);
      setMessage(null);
      setEventDialogOpen(false);
      setEditingEvent(null);
      setConfirmingDelete(false);
      setEvents(defaultEvents);
    };
    const refreshConnection = () => {
      const connected = getGoogleConnection(user?.id).calendar;
      if (!connected) {
        if (activeConnectedRef.current) {
          resetDisconnectedState();
        } else {
          setIsCalendarConnected(false);
        }
        return;
      }
      activeConnectedRef.current = true;
      setIsCalendarConnected(true);
    };
    const handleCalendarConnected = () => {
      const connected = getGoogleConnection(user?.id).calendar;
      if (!connected) {
        refreshConnection();
        return;
      }
      activeConnectedRef.current = true;
      loadedMonthsRef.current.clear();
      setIsCalendarConnected(true);
      void syncCalendarRef.current(true);
    };
    const handleCalendarDisconnected = () => {
      resetDisconnectedState();
    };
    refreshConnection();
    const handleStorage = (event: StorageEvent) => {
      if (!user?.id || event.key === `halberd.google.connections.${user.id}` || event.key === null) {
        refreshConnection();
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === "visible") refreshConnection();
    };
    window.addEventListener("storage", handleStorage);
    window.addEventListener("halberd-google-calendar-connected", handleCalendarConnected);
    window.addEventListener("halberd-google-calendar-disconnected", handleCalendarDisconnected);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener("halberd-google-calendar-connected", handleCalendarConnected);
      window.removeEventListener("halberd-google-calendar-disconnected", handleCalendarDisconnected);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [user?.id]);

  const persistLoadedMonthCaches = useCallback((userId: string, nextEvents: CalendarEvent[], extraMonthKeys: string[] = []) => {
    const monthsToUpdate = new Set<string>([...loadedMonthsRef.current, ...extraMonthKeys]);
    for (const monthKey of monthsToUpdate) {
      if (!loadedMonthsRef.current.has(monthKey) && readCalendarCache(userId, monthKey) === null) continue;
      const monthEvents = nextEvents.filter((item) => item.google && eventOverlapsMonth(item, monthKey));
      writeCalendarCache(userId, monthKey, monthEvents);
    }
  }, []);

  const syncCalendar = useCallback(async (force = false) => {
    const userId = user?.id;
    if (!userId || !getGoogleConnection(userId).calendar) return;
    const month = getMonthRangeFromKey(activeMonthKey);
    if (!force && loadedMonthsRef.current.has(month.key)) return;
    if (syncingMonthsRef.current.has(month.key)) return;

    syncingMonthsRef.current.add(month.key);
    setSyncing(true);
    setMessage(null);
    try {
      const googleEvents = await listGoogleEvents(userId, month);
      if (loadedUserRef.current !== userId || !activeConnectedRef.current) return;
      const syncedEvents = googleEvents
        .filter((event) => event.status !== "cancelled")
        .map(toCalendarEvent)
        .filter((event): event is CalendarEvent => event !== null);
      writeCalendarCache(userId, month.key, syncedEvents);
      setEvents((items) => mergeMonthEvents(items, month.key, syncedEvents));
      loadedMonthsRef.current.add(month.key);
      if (activeMonthKeyRef.current === month.key) {
        const count = syncedEvents.length;
        setMessage({
          text: `${count} Google Calendar ${count === 1 ? "event" : "events"} synced for this month.`,
          tone: "info",
        });
      }
    } catch (error) {
      if (loadedUserRef.current !== userId || !activeConnectedRef.current) return;
      if (activeMonthKeyRef.current === month.key) {
        setMessage({
          text: error instanceof Error ? error.message : "Unable to sync Google Calendar.",
          tone: "error",
        });
      }
    } finally {
      syncingMonthsRef.current.delete(month.key);
      if (loadedUserRef.current === userId) {
        setSyncing(activeConnectedRef.current && syncingMonthsRef.current.size > 0);
      }
    }
  }, [user?.id, activeMonthKey]);

  syncCalendarRef.current = syncCalendar;

  useEffect(() => {
    const userChanged = loadedUserRef.current !== user?.id;
    if (userChanged) {
      loadedMonthsRef.current.clear();
      syncingMonthsRef.current.clear();
      loadedUserRef.current = user?.id;
      setSyncing(false);
      setMessage(null);
      setEventDialogOpen(false);
      setEditingEvent(null);
      setConfirmingDelete(false);
      setEvents(isCalendarConnected ? [] : defaultEvents);
    }

    if (!user?.id || !isCalendarConnected) {
      loadedMonthsRef.current.clear();
      syncingMonthsRef.current.clear();
      setSyncing(false);
      setMessage(null);
      setEventDialogOpen(false);
      setEditingEvent(null);
      setConfirmingDelete(false);
      setEvents(defaultEvents);
      return;
    }

    if (!loadedMonthsRef.current.has(activeMonthKey)) {
      const cachedEvents = readCalendarCache(user.id, activeMonthKey);
      setEvents((items) => {
        const googleOnly = items.filter((item) => item.google);
        return cachedEvents ? mergeMonthEvents(googleOnly, activeMonthKey, cachedEvents) : googleOnly;
      });
    }

    void syncCalendar();
    const interval = window.setInterval(() => void syncCalendar(true), 5 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [user?.id, isCalendarConnected, activeMonthKey, syncCalendar]);

  const openCreateEventDialog = () => {
    lastFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditingEvent(null);
    setEventForm(getInitialEventForm(currentDate));
    setEventFormError(null);
    setConfirmingDelete(false);
    setEventDialogOpen(true);
  };

  const openEditEventDialog = (event: CalendarEvent) => {
    if (!event.google || !user) return;
    lastFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditingEvent(event);
    setEventForm(getFormFromEvent(event));
    setEventFormError(null);
    setConfirmingDelete(false);
    setEventDialogOpen(true);
  };

  const closeEventDialog = useCallback(() => {
    if (savingEvent) return;
    setEventDialogOpen(false);
    setEditingEvent(null);
    setEventFormError(null);
    setConfirmingDelete(false);
    const focusTarget = lastFocusedRef.current;
    lastFocusedRef.current = null;
    if (focusTarget && document.contains(focusTarget)) {
      window.setTimeout(() => focusTarget.focus(), 0);
    }
  }, [savingEvent]);

  // Escape dismissal and focus trap while the event modal is open.
  useEffect(() => {
    if (!eventDialogOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeEventDialog();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [eventDialogOpen, closeEventDialog]);

  const submitEvent = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingEvent) return;
    const userId = user?.id;
    if (!userId || !getGoogleConnection(userId).calendar) return;

    const title = eventForm.title.trim();
    if (!title || !eventForm.date) {
      setEventFormError("Add an event title and date.");
      return;
    }
    if (!parseLocalDateStr(eventForm.date)) {
      setEventFormError("Enter a valid date.");
      return;
    }

    let eventPayload: Omit<GoogleEvent, "id">;
    if (eventForm.allDay) {
      const endDate = eventForm.endDate || eventForm.date;
      if (!parseLocalDateStr(endDate)) {
        setEventFormError("Enter a valid end date.");
        return;
      }
      if (endDate < eventForm.date) {
        setEventFormError("The end date cannot be earlier than the start date.");
        return;
      }
      eventPayload = {
        summary: title,
        start: { date: eventForm.date },
        end: { date: addDaysToDateStr(endDate, 1) },
        description: eventForm.description.trim(),
        location: eventForm.location.trim(),
      };
    } else {
      const endDate = eventForm.endDate || eventForm.date;
      if (!parseLocalDateStr(endDate)) {
        setEventFormError("Enter a valid end date.");
        return;
      }
      if (!eventForm.startTime || !eventForm.endTime) {
        setEventFormError("Add a start time and end time.");
        return;
      }
      const start = new Date(`${eventForm.date}T${eventForm.startTime}`);
      const end = new Date(`${endDate}T${eventForm.endTime}`);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        setEventFormError("Enter a valid date and time.");
        return;
      }
      if (end <= start) {
        setEventFormError("The end date and time must be later than the start.");
        return;
      }
      eventPayload = {
        summary: title,
        start: { dateTime: start.toISOString() },
        end: { dateTime: end.toISOString() },
        description: eventForm.description.trim(),
        location: eventForm.location.trim(),
      };
    }

    setSavingEvent(true);
    setEventFormError(null);
    try {
      if (editingEvent) {
        const updated = await updateGoogleEvent(userId, editingEvent.id, eventPayload);
        if (loadedUserRef.current !== userId) return;
        const parsed = toCalendarEvent(updated) ?? {
          ...editingEvent,
          title,
          description: eventForm.description.trim() || undefined,
          location: eventForm.location.trim() || undefined,
        };
        setEvents((items) => {
          const next = items.map((item) => (item.id === editingEvent.id ? parsed : item));
          persistLoadedMonthCaches(userId, next, [
            ...getSpannedMonthKeys(editingEvent.startDate, editingEvent.endDate),
            ...getSpannedMonthKeys(parsed.startDate, parsed.endDate),
          ]);
          return next;
        });
        setMessage({ text: "Event updated in Google Calendar.", tone: "info" });
      } else {
        const createPayload: Omit<GoogleEvent, "id"> = {
          summary: eventPayload.summary,
          start: eventPayload.start,
          end: eventPayload.end,
          ...(eventPayload.description ? { description: eventPayload.description } : {}),
          ...(eventPayload.location ? { location: eventPayload.location } : {}),
        };
        const created = await createGoogleEvent(userId, createPayload);
        if (loadedUserRef.current !== userId) return;
        const parsed = toCalendarEvent(created);
        if (parsed) {
          setEvents((items) => {
            const next = [...items.filter((item) => item.id !== parsed.id), parsed];
            persistLoadedMonthCaches(userId, next, getSpannedMonthKeys(parsed.startDate, parsed.endDate));
            return next;
          });
        }
        setMessage({ text: "Event added to Google Calendar.", tone: "info" });
      }
      setEventDialogOpen(false);
      setEditingEvent(null);
      setConfirmingDelete(false);
      const focusTarget = lastFocusedRef.current;
      lastFocusedRef.current = null;
      if (focusTarget && document.contains(focusTarget)) {
        window.setTimeout(() => focusTarget.focus(), 0);
      }
    } catch (error) {
      if (loadedUserRef.current !== userId) return;
      setEventFormError(
        error instanceof Error
          ? error.message
          : editingEvent ? "Unable to update event." : "Unable to create event.",
      );
    } finally {
      if (loadedUserRef.current === userId) {
        setSavingEvent(false);
      }
    }
  };

  const deleteActiveEvent = async () => {
    if (!editingEvent || savingEvent) return;
    const userId = user?.id;
    if (!userId || !getGoogleConnection(userId).calendar) return;

    if (!confirmingDelete) {
      setConfirmingDelete(true);
      return;
    }

    setSavingEvent(true);
    setEventFormError(null);
    try {
      await deleteGoogleEvent(userId, editingEvent.id);
      if (loadedUserRef.current !== userId) return;
      setEvents((items) => {
        const next = items.filter((item) => item.id !== editingEvent.id);
        persistLoadedMonthCaches(userId, next, getSpannedMonthKeys(editingEvent.startDate, editingEvent.endDate));
        return next;
      });
      setEventDialogOpen(false);
      setEditingEvent(null);
      setConfirmingDelete(false);
      setMessage({ text: "Event deleted from Google Calendar.", tone: "info" });
      const focusTarget = lastFocusedRef.current;
      lastFocusedRef.current = null;
      if (focusTarget && document.contains(focusTarget)) {
        window.setTimeout(() => focusTarget.focus(), 0);
      }
    } catch (error) {
      if (loadedUserRef.current !== userId) return;
      setEventFormError(error instanceof Error ? error.message : "Unable to delete event.");
      setConfirmingDelete(false);
    } finally {
      if (loadedUserRef.current === userId) {
        setSavingEvent(false);
      }
    }
  };

  // Update clock only when the minute or calendar day actually rolls over.
  useEffect(() => {
    const updateClock = () => {
      const fresh = new Date();
      setNow((prev) => (
        prev.getMinutes() !== fresh.getMinutes()
        || prev.getHours() !== fresh.getHours()
        || prev.getDate() !== fresh.getDate()
        || prev.getMonth() !== fresh.getMonth()
        || prev.getFullYear() !== fresh.getFullYear()
          ? fresh
          : prev
      ));
    };
    const interval = window.setInterval(updateClock, 15000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    if (view === "month") return;
    const timer = window.setTimeout(() => {
      const el = calendarBodyRef.current;
      if (!el) return;
      const fresh = new Date();
      const top = getTop(fresh.getHours(), fresh.getMinutes());
      el.scrollTo({ top: Math.max(0, top - 120), behavior: "smooth" });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [view]);

  const formatToolbarDate = (date: Date, mode: ViewMode) => {
    if (mode === "month") {
      return date.toLocaleDateString("en-US", { month: "long", year: "numeric" }).toUpperCase();
    }
    if (mode === "week") {
      const weekStart = getWeekStart(date);
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekEnd.getDate() + 6);
      const sameYear = weekStart.getFullYear() === weekEnd.getFullYear();
      const startStr = weekStart.toLocaleDateString(
        "en-US",
        sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" },
      );
      const endStr = weekEnd.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
      return `${startStr} – ${endStr}`.toUpperCase();
    }
    return date.toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
    }).toUpperCase();
  };

  const goToToday = () => setCurrentDate(new Date());

  const goToPrev = () => {
    setCurrentDate((d) => {
      if (view === "month") return new Date(d.getFullYear(), d.getMonth() - 1, 1);
      const nd = new Date(d);
      nd.setDate(nd.getDate() - (view === "day" ? 1 : 7));
      return nd;
    });
  };

  const goToNext = () => {
    setCurrentDate((d) => {
      if (view === "month") return new Date(d.getFullYear(), d.getMonth() + 1, 1);
      const nd = new Date(d);
      nd.setDate(nd.getDate() + (view === "day" ? 1 : 7));
      return nd;
    });
  };

  const currentTimeTop = getTop(now.getHours(), now.getMinutes());
  const isViewingToday = isSameDay(currentDate, now);

  const monthCells = useMemo(
    () => getMonthDays(currentDate.getFullYear(), currentDate.getMonth()),
    [currentDate.getFullYear(), currentDate.getMonth()],
  );

  const weekDays = useMemo(() => {
    const start = getWeekStart(currentDate);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start);
      d.setDate(d.getDate() + i);
      return d;
    });
  }, [currentDate.getFullYear(), currentDate.getMonth(), currentDate.getDate()]);

  const todayWeekIndex = weekDays.findIndex((d) => isSameDay(d, now));

  const getEventsForDate = (date: Date) => {
    const dateStr = getDateInputValue(date);
    const dow = date.getDay();
    const dom = date.getDate();
    return events.filter((e) => {
      if (e.startDate) {
        const endDate = e.endDate ?? e.startDate;
        return dateStr >= e.startDate && dateStr <= endDate;
      }
      return e.dayOfWeek === dow && e.dayOfMonth === dom;
    });
  };

  const currentDateStr = getDateInputValue(currentDate);
  const currentDayEvents = getEventsForDate(currentDate);
  const currentDayAllDayEvents = currentDayEvents.filter((e) => e.allDay);
  const currentDayPositioned = layoutTimedEvents(currentDayEvents, currentDateStr);
  const hasWeekAllDayEvents = weekDays.some((d) => getEventsForDate(d).some((e) => e.allDay));

  const navLabel = view === "day" ? "Previous day" : view === "week" ? "Previous week" : "Previous month";
  const navLabelNext = view === "day" ? "Next day" : view === "week" ? "Next week" : "Next month";

  const renderEventBody = (event: CalendarEvent, compact: boolean) => {
    const eventStyle = eventStyles[event.variant];
    if (event.icon) {
      return (
        <div className={`${eventStyle.titleClass} flex items-center ${compact ? "gap-1" : "gap-2"}`}>
          <span className={`material-symbols-outlined icon-inline${compact ? " text-[14px]" : ""}`} aria-hidden="true">
            {event.icon}
          </span>
          <span className="truncate">{event.title}</span>
        </div>
      );
    }
    return (
      <>
        <div className={`${eventStyle.titleClass} truncate`}>{event.title}</div>
        {!compact && eventStyle.showTime && (
          <div className="calendar-event-meta font-caption-metadata text-caption-metadata mt-1">
            {formatTime(event.startHour, event.startMinute)} - {formatTime(event.endHour, event.endMinute)}
          </div>
        )}
      </>
    );
  };

  const renderTimedEventCard = (item: PositionedEvent, compact: boolean) => {
    const { event, displayStartMin, displayEndMin, column, totalColumns } = item;
    const eventStyle = eventStyles[event.variant];
    const widthPct = 100 / totalColumns;
    const leftPct = column * widthPct;
    const rightGap = compact ? 2 : 8;
    const leftGap = compact ? 2 : 6;
    const positionStyle: React.CSSProperties = {
      top: displayStartMin,
      height: getHeightFromMinutes(displayStartMin, displayEndMin, compact),
      left: `calc(${leftPct}% + ${leftGap}px)`,
      width: `calc(${widthPct}% - ${leftGap + rightGap}px)`,
    };

    return (
      <div
        key={event.id}
        className={`calendar-event${event.google ? " calendar-event--has-action" : ""}${compact ? " calendar-event--compact" : ""} absolute pointer-events-auto overflow-hidden ${eventStyle.containerClass} ${eventStyle.centered ? "calendar-event--centered" : ""}`}
        style={positionStyle}
      >
        {event.google ? (
          <button
            type="button"
            className={`calendar-event-trigger${eventStyle.centered ? " calendar-event-trigger--centered" : ""}`}
            onClick={() => openEditEventDialog(event)}
            title={`Edit "${event.title}"`}
          >
            {renderEventBody(event, compact)}
          </button>
        ) : (
          <div className={`calendar-event-content${eventStyle.centered ? " calendar-event-content--centered" : ""}`}>
            {renderEventBody(event, compact)}
          </div>
        )}
        <GoogleEventButton event={event} />
      </div>
    );
  };

  return (
    <div className="page-shell page-shell--centered flex flex-col items-center justify-center font-body-main text-text-primary antialiased relative overflow-hidden">
      <main className="workspace-surface workspace-container workspace-calendar calendar-panel w-full flex flex-col relative z-0 overflow-hidden">
        <header className="calendar-header border-b border-border-subtle bg-surface-white z-10">
          <h1 className="page-title text-text-primary">Calendar</h1>
          {message ? (
            <div
              className={`calendar-status label-copy${message.tone === "error" ? " calendar-status--error" : " text-text-secondary"}`}
              role={message.tone === "error" ? "alert" : "status"}
            >
              <span>{message.text}</span>
              <button
                type="button"
                className="calendar-status-dismiss"
                aria-label="Dismiss message"
                onClick={() => setMessage(null)}
              >
                <span className="material-symbols-outlined" aria-hidden="true">close</span>
              </button>
            </div>
          ) : !isCalendarConnected ? (
            <p className="label-copy text-text-muted">Connect Google Calendar in Settings to sync events</p>
          ) : null}
        </header>
        <div className="calendar-toolbar bg-surface-white border-b border-border-subtle z-10">
          <div className="flex items-center gap-4 min-w-0">
            <div className="calendar-date section-heading text-text-primary tracking-wide">
              {formatToolbarDate(currentDate, view)}
            </div>
          </div>
          <div className="calendar-actions">
            {isCalendarConnected && (
              <button
                type="button"
                onClick={() => void syncCalendar(true)}
                disabled={syncing}
                className="button-compact calendar-secondary-action bg-surface-container-low text-text-primary font-label-secondary text-label-secondary disabled:opacity-50"
              >
                {syncing ? "Syncing..." : "Sync"}
              </button>
            )}
            {isCalendarConnected && (
              <button
                type="button"
                onClick={openCreateEventDialog}
                className="button-compact button-primary font-label-secondary text-label-secondary"
              >
                + Event
              </button>
            )}
            <div className="calendar-view-switcher" role="group" aria-label="Calendar view">
              {(["day", "week", "month"] as ViewMode[]).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setView(v)}
                  aria-pressed={view === v}
                  className={`calendar-view-btn${view === v ? " calendar-view-btn--active" : ""}`}
                >
                  {v.charAt(0).toUpperCase() + v.slice(1)}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={goToToday}
              className="button-compact calendar-secondary-action bg-surface-container-low text-text-primary font-label-secondary text-label-secondary hover:bg-surface-container-high"
            >
              Today
            </button>
            <div className="calendar-day-actions">
              <button
                type="button"
                onClick={goToPrev}
                aria-label={navLabel}
                className="icon-button rounded-l text-text-muted hover:text-primary hover:bg-surface-container-low"
              >
                <span className="material-symbols-outlined icon-inline" aria-hidden="true">chevron_left</span>
              </button>
              <button
                type="button"
                onClick={goToNext}
                aria-label={navLabelNext}
                className="icon-button rounded-r text-text-muted hover:text-primary hover:bg-surface-container-low"
              >
                <span className="material-symbols-outlined icon-inline" aria-hidden="true">chevron_right</span>
              </button>
            </div>
          </div>
        </div>

        <div ref={calendarBodyRef} className="calendar-body relative bg-surface-white scroll-smooth">
          {/* ── Day View ── */}
          {view === "day" && (
            <>
              {currentDayAllDayEvents.length > 0 && (
                <div className="calendar-all-day-row">
                  <div className="calendar-all-day-label font-caption-metadata text-caption-metadata text-text-muted">
                    ALL DAY
                  </div>
                  <div className="calendar-all-day-events">
                    {currentDayAllDayEvents.map((event) => (
                      <div key={event.id} className="calendar-all-day-pill calendar-event--green">
                        <button
                          type="button"
                          className="calendar-all-day-trigger"
                          onClick={() => openEditEventDialog(event)}
                          title={`Edit "${event.title}"`}
                        >
                          <span className="truncate">{event.title}</span>
                        </button>
                        <GoogleEventButton event={event} />
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="calendar-grid relative px-6 pt-4 pb-8">
                <div className="relative w-full">
                  <div className="calendar-axis absolute top-0 left-[48px] right-0 bottom-0 border-l border-border-subtle pointer-events-none" />
                  {Array.from({ length: HOURS_COUNT }, (_, i) => HOUR_START + i).map((hour) => (
                    <div key={hour} className="calendar-time-row relative flex w-full">
                      <div className="calendar-hour-label pr-4 text-right flex-none">
                        <span className="font-caption-metadata text-caption-metadata text-text-muted">
                          {hour.toString().padStart(2, "0")}:00
                        </span>
                      </div>
                      <div className="calendar-hour-line flex-1 border-t border-border-subtle/50 relative" />
                    </div>
                  ))}
                  <div className="calendar-event-layer absolute top-0 left-[48px] right-0 bottom-0 pointer-events-none">
                    {currentDayPositioned.map((item) => renderTimedEventCard(item, false))}
                    {isViewingToday && (
                      <div
                        className="calendar-current-time absolute left-0 right-0 z-20 pointer-events-none flex items-center"
                        style={{ top: currentTimeTop }}
                      >
                        <div className="calendar-current-time-dot w-2 h-2 rounded-full bg-primary -ml-1" />
                        <div className="calendar-current-time-line flex-1 h-[2px] bg-primary" />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {/* ── Week View ── */}
          {view === "week" && (
            <div className="calendar-week relative">
              <div className="calendar-week-header sticky top-0 bg-surface-white z-10 border-b border-border-subtle/50">
                <div className="calendar-week-header-inner flex">
                  <div className="calendar-week-gutter flex-none" />
                  {weekDays.map((d, i) => {
                    const isToday = isSameDay(d, now);
                    return (
                      <div key={getDateInputValue(d)} className="calendar-week-col-header flex-1 text-center py-2">
                        <div className="font-caption-metadata text-caption-metadata text-text-muted tracking-wider">
                          {DAY_LABELS[i]}
                        </div>
                        <div className={`calendar-week-date mt-0.5 ${isToday ? "calendar-week-date--today" : ""}`}>
                          {d.getDate()}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {hasWeekAllDayEvents && (
                  <div className="calendar-week-header-inner flex border-t border-border-subtle/40 py-1">
                    <div className="calendar-week-gutter flex-none flex items-center justify-end pr-2 font-caption-metadata text-caption-metadata text-text-muted">
                      ALL
                    </div>
                    {weekDays.map((d) => {
                      const dayAllDay = getEventsForDate(d).filter((e) => e.allDay);
                      return (
                        <div key={getDateInputValue(d)} className="flex-1 min-w-0 px-0.5 flex flex-col gap-0.5">
                          {dayAllDay.map((event) => (
                            <button
                              key={event.id}
                              type="button"
                              className="calendar-week-all-day-pill truncate"
                              onClick={() => openEditEventDialog(event)}
                              title={event.title}
                            >
                              {event.title}
                            </button>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="calendar-week-grid relative px-0 pt-0 pb-8">
                <div className="relative w-full flex">
                  <div className="calendar-week-gutter flex-none w-12 relative">
                    {Array.from({ length: HOURS_COUNT }, (_, i) => HOUR_START + i).map((hour) => (
                      <div key={hour} className="calendar-week-hour-label relative h-[60px] pr-3 text-right flex items-start justify-end">
                        <span className={`font-caption-metadata text-caption-metadata text-text-muted leading-none ${hour === HOUR_START ? "mt-0.5" : "-mt-[6px]"}`}>
                          {hour.toString().padStart(2, "0")}:00
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="calendar-week-columns flex-1 relative">
                    {/* Hour lines spanning all columns */}
                    {Array.from({ length: HOURS_COUNT }, (_, i) => HOUR_START + i).map((hour) => (
                      <div
                        key={hour}
                        className="absolute left-0 right-0 border-t border-border-subtle/50"
                        style={{ top: (hour - HOUR_START) * 60 }}
                      />
                    ))}
                    {/* Column dividers */}
                    {Array.from({ length: 6 }, (_, i) => (
                      <div
                        key={i}
                        className="absolute top-0 bottom-0 border-l border-border-subtle/30"
                        style={{ left: `${((i + 1) / 7) * 100}%` }}
                      />
                    ))}
                    {/* Current time indicator on today's column when today is visible */}
                    {todayWeekIndex >= 0 && (
                      <div
                        className="calendar-current-time absolute z-20 pointer-events-none flex items-center"
                        style={{
                          top: currentTimeTop,
                          left: `${(todayWeekIndex / 7) * 100}%`,
                          width: `${100 / 7}%`,
                        }}
                      >
                        <div className="calendar-current-time-dot w-2 h-2 rounded-full bg-primary -ml-1" />
                        <div className="calendar-current-time-line flex-1 h-[2px] bg-primary" />
                      </div>
                    )}
                    {/* Events per day column */}
                    {weekDays.map((d, dayIdx) => {
                      const dayStr = getDateInputValue(d);
                      const positioned = layoutTimedEvents(getEventsForDate(d), dayStr);
                      return (
                        <div
                          key={dayStr}
                          className="absolute top-0 bottom-0"
                          style={{ left: `${(dayIdx / 7) * 100}%`, width: `${100 / 7}%` }}
                        >
                          {positioned.map((item) => renderTimedEventCard(item, true))}
                        </div>
                      );
                    })}
                    {/* Ghost hour cells for alignment */}
                    {Array.from({ length: HOURS_COUNT }, (_, i) => HOUR_START + i).map((hour) => (
                      <div key={hour} className="calendar-week-hour-row relative" style={{ height: 60 }} />
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ── Month View ── */}
          {view === "month" && (
            <div className="calendar-month px-4 pt-2 pb-4">
              <div className="calendar-month-header grid grid-cols-7 border-b border-border-subtle">
                {DAY_LABELS.map((label) => (
                  <div key={label} className="calendar-month-col-label py-2 text-center font-caption-metadata text-caption-metadata text-text-muted tracking-wider">
                    {label}
                  </div>
                ))}
              </div>
              <div className="calendar-month-grid grid grid-cols-7">
                {monthCells.map((cell) => {
                  const isToday = isSameDay(cell.date, now);
                  const cellEvents = getEventsForDate(cell.date);
                  const dateKey = getDateInputValue(cell.date);
                  return (
                    <div
                      key={dateKey}
                      className={`calendar-month-cell border-b border-r border-border-subtle/40 min-h-[80px] p-1 ${!cell.currentMonth ? "calendar-month-cell--other" : ""}`}
                    >
                      <div className={`calendar-month-day-number ${isToday ? "calendar-month-day-number--today" : ""} ${!cell.currentMonth ? "text-text-muted" : ""}`}>
                        {cell.day}
                      </div>
                      <div className="mt-0.5 flex flex-col gap-0.5">
                        {cellEvents.slice(0, 3).map((event) => {
                          const variantColor =
                            event.variant === "standard" ? "#486551" :
                            event.variant === "review" ? "#6c91ad" :
                            event.variant === "deepWork" ? "#9b7bb7" : "#a0a0a0";
                          return (
                            <div
                              key={event.id}
                              className={`calendar-month-event rounded px-1 py-0.5${event.google ? " calendar-month-event--interactive" : ""}`}
                              style={{ backgroundColor: `${variantColor}20`, color: variantColor, fontSize: "10px", lineHeight: "14px", fontWeight: 500 }}
                            >
                              {event.google ? (
                                <button
                                  type="button"
                                  className="calendar-month-event-trigger"
                                  onClick={() => openEditEventDialog(event)}
                                  title={`Edit "${event.title}"`}
                                >
                                  <span className="calendar-month-event-title">{event.title}</span>
                                </button>
                              ) : (
                                <span className="calendar-month-event-title">{event.title}</span>
                              )}
                              <GoogleEventButton event={event} />
                            </div>
                          );
                        })}
                        {cellEvents.length > 3 && (
                          <div className="text-text-muted" style={{ fontSize: "10px", lineHeight: "14px" }}>
                            +{cellEvents.length - 3} more
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </main>
      {eventDialogOpen && (
        <div
          className="calendar-dialog-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeEventDialog();
          }}
        >
          <form
            ref={dialogRef}
            className="calendar-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="calendar-dialog-title"
            noValidate
            onSubmit={(event) => void submitEvent(event)}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="calendar-dialog-header">
              <div>
                <p className="calendar-dialog-kicker">Google Calendar</p>
                <h2 id="calendar-dialog-title">{editingEvent ? "Edit event" : "Create event"}</h2>
              </div>
              <button
                type="button"
                className="calendar-dialog-close"
                onClick={closeEventDialog}
                aria-label="Close event dialog"
                disabled={savingEvent}
              >
                <span className="material-symbols-outlined" aria-hidden="true">close</span>
              </button>
            </div>

            <fieldset className="calendar-dialog-fieldset" disabled={savingEvent}>
              <div className="calendar-dialog-fields">
                <label className="calendar-dialog-field calendar-dialog-field--wide">
                  <span>Event title <b>*</b></span>
                  <input
                    type="text"
                    value={eventForm.title}
                    onChange={(event) => setEventForm((form) => ({ ...form, title: event.target.value }))}
                    placeholder="e.g. Product review"
                    autoFocus
                    required
                  />
                </label>

                {!editingEvent && (
                  <label className="calendar-dialog-checkbox calendar-dialog-field--wide">
                    <input
                      type="checkbox"
                      checked={eventForm.allDay}
                      onChange={(event) => setEventForm((form) => ({
                        ...form,
                        allDay: event.target.checked,
                        endDate: form.endDate || form.date,
                      }))}
                    />
                    <span>All-day event</span>
                  </label>
                )}

                {eventForm.allDay ? (
                  <>
                    <label className="calendar-dialog-field">
                      <span>Start date <b>*</b></span>
                      <input
                        type="date"
                        value={eventForm.date}
                        onChange={(event) => setEventForm((form) => ({
                          ...form,
                          date: event.target.value,
                          endDate: form.endDate < event.target.value ? event.target.value : form.endDate,
                        }))}
                        required
                      />
                    </label>
                    <label className="calendar-dialog-field">
                      <span>End date <b>*</b></span>
                      <input
                        type="date"
                        value={eventForm.endDate}
                        min={eventForm.date}
                        onChange={(event) => setEventForm((form) => ({ ...form, endDate: event.target.value }))}
                        required
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <label className="calendar-dialog-field">
                      <span>Start date <b>*</b></span>
                      <input
                        type="date"
                        value={eventForm.date}
                        onChange={(event) => setEventForm((form) => ({
                          ...form,
                          date: event.target.value,
                          endDate: form.endDate === form.date || form.endDate < event.target.value
                            ? event.target.value
                            : form.endDate,
                        }))}
                        required
                      />
                    </label>
                    <label className="calendar-dialog-field">
                      <span>End date <b>*</b></span>
                      <input
                        type="date"
                        value={eventForm.endDate}
                        min={eventForm.date}
                        onChange={(event) => setEventForm((form) => ({ ...form, endDate: event.target.value }))}
                        required
                      />
                    </label>
                    <label className="calendar-dialog-field">
                      <span>Start time <b>*</b></span>
                      <input
                        type="time"
                        value={eventForm.startTime}
                        onChange={(event) => setEventForm((form) => ({ ...form, startTime: event.target.value }))}
                        required
                      />
                    </label>
                    <label className="calendar-dialog-field">
                      <span>End time <b>*</b></span>
                      <input
                        type="time"
                        value={eventForm.endTime}
                        onChange={(event) => setEventForm((form) => ({ ...form, endTime: event.target.value }))}
                        required
                      />
                    </label>
                  </>
                )}

                <label className="calendar-dialog-field calendar-dialog-field--wide">
                  <span>Location <em>optional</em></span>
                  <input
                    type="text"
                    value={eventForm.location}
                    onChange={(event) => setEventForm((form) => ({ ...form, location: event.target.value }))}
                    placeholder="Add a room or meeting link"
                  />
                </label>
                <label className="calendar-dialog-field calendar-dialog-field--wide">
                  <span>Description <em>optional</em></span>
                  <textarea
                    value={eventForm.description}
                    onChange={(event) => setEventForm((form) => ({ ...form, description: event.target.value }))}
                    placeholder="Add notes for attendees"
                    rows={3}
                  />
                </label>
              </div>
            </fieldset>

            {eventFormError && <p className="calendar-dialog-error" role="alert">{eventFormError}</p>}
            <div className="calendar-dialog-actions">
              {editingEvent && (
                <button
                  type="button"
                  className={`button-compact calendar-dialog-delete${confirmingDelete ? " calendar-dialog-delete--confirm" : ""}`}
                  onClick={() => void deleteActiveEvent()}
                  disabled={savingEvent}
                >
                  {confirmingDelete ? "Confirm delete" : "Delete"}
                </button>
              )}
              <div className="calendar-dialog-actions-end">
                <button
                  type="button"
                  className="button-compact calendar-secondary-action bg-surface-container-low text-text-primary"
                  onClick={closeEventDialog}
                  disabled={savingEvent}
                >
                  Cancel
                </button>
                <button type="submit" className="button-compact button-primary" disabled={savingEvent}>
                  {savingEvent
                    ? editingEvent ? "Saving..." : "Adding..."
                    : editingEvent ? "Save changes" : "Add event"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
