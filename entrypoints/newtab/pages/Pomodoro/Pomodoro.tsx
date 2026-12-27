"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useAuth } from "@/lib/AuthContext";
import { userStorageKey } from "@/lib/userStorage";
import {
  type PomodoroMode,
  type PomodoroState,
  DEFAULT_WORK_TIME,
  DEFAULT_REST_TIME,
  INACTIVE_POMODORO,
  arePomodorosEqual,
  getTimeLeft,
  getTotalTime,
  isSessionComplete,
  advanceSession,
  startSession,
  pauseSession,
  stopSession,
  resetSession,
  setWorkTime as engineSetWorkTime,
  setRestTime as engineSetRestTime,
  loadPomodoro,
  savePomodoro,
  onPomodoroChange,
} from "@/lib/pomodoro";

const CIRCUMFERENCE = 2 * Math.PI * 15.9155;
const MIN_WORK_MINUTES = 1;
const MAX_WORK_MINUTES = 120;
const MIN_REST_MINUTES = 1;
const MAX_REST_MINUTES = 60;

interface Session {
  id: string;
  date: string;
  workDuration: number;
  restDuration: number;
  completedAt: string;
  type: "work" | "rest";
}

function createSessionId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function parseStoredSeconds(raw: string | null, minSec: number, maxSec: number): number | null {
  if (!raw) return null;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return null;
  return Math.max(minSec, Math.min(maxSec, Math.round(parsed)));
}

function parseStoredHistory(raw: string | null): Session[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeSetItem(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage quota / access errors
  }
}

function playCompletionChime(completedMode: PomodoroMode): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = completedMode === "focus" ? [523.25, 659.25] : [659.25, 523.25];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + i * 0.14);
      gain.gain.setValueAtTime(0.0001, now + i * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.08, now + i * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.14 + 0.4);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.14);
      osc.stop(now + i * 0.14 + 0.42);
    });
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 900);
  } catch {
    // ignore audio playback restrictions
  }
}

function clampMinutes(raw: string, min: number, max: number, fallback: number): number {
  const num = Number(raw);
  if (!raw.trim() || !Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export default function Pomodoro() {
  const { user } = useAuth();

  const [state, setState] = useState<PomodoroState>(INACTIVE_POMODORO);
  const [hydrated, setHydrated] = useState(false);
  const [loadedUserId, setLoadedUserId] = useState<string | null>(null);
  const [now, setNow] = useState<number>(Date.now());
  const [todayDate, setTodayDate] = useState<string>(() => new Date().toLocaleDateString());
  const [showTimeEdit, setShowTimeEdit] = useState(false);
  const [workDraft, setWorkDraft] = useState(String(DEFAULT_WORK_TIME / 60));
  const [restDraft, setRestDraft] = useState(String(DEFAULT_REST_TIME / 60));
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory] = useState<Session[]>([]);

  const editPopupRef = useRef<HTMLDivElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const stateRef = useRef<PomodoroState>(state);
  stateRef.current = state;
  const hydratedRef = useRef(false);
  hydratedRef.current = hydrated;
  const lastPersistedRef = useRef<PomodoroState | null>(null);
  const userModifiedRef = useRef(false);
  const prevUserIdRef = useRef<string | null>(null);
  const userPrefsRef = useRef<{ workTime: number | null; restTime: number | null }>({
    workTime: null,
    restTime: null,
  });
  const completedEndsAtRef = useRef<number>(0);

  const workTime = state.workTime;
  const restTime = state.restTime;
  const isRunning = state.running;
  const isWorkSession = state.mode === "focus";
  const timeLeft = getTimeLeft(state, now);
  const currentTotalTime = getTotalTime(state);
  const ringProgress =
    currentTotalTime > 0
      ? Math.max(0, Math.min(1, (currentTotalTime - timeLeft) / currentTotalTime)) * CIRCUMFERENCE
      : 0;

  // Derive today's completed focus sessions from persisted history so the count
  // survives reloads, resets cleanly on user switch, and rolls over at midnight.
  const sessionsCompleted = useMemo(
    () => history.filter((session) => session.type === "work" && session.date === todayDate).length,
    [history, todayDate]
  );

  // Refresh todayDate on midnight roll
  useEffect(() => {
    const id = window.setInterval(() => {
      const current = new Date().toLocaleDateString();
      setTodayDate((prev) => (prev !== current ? current : prev));
    }, 60000);
    return () => window.clearInterval(id);
  }, []);

  // Hydrate global pomodoro state (restores an in-progress session across tabs/pages)
  // and react to updates made in other tabs without echo loops.
  useEffect(() => {
    let cancelled = false;
    loadPomodoro().then((loaded) => {
      if (cancelled) return;
      if (!userModifiedRef.current) {
        const { workTime: storedWork, restTime: storedRest } = userPrefsRef.current;
        const next =
          !loaded.active && !loaded.running && (storedWork !== null || storedRest !== null)
            ? (() => {
                const nextWork = storedWork ?? loaded.workTime;
                const nextRest = storedRest ?? loaded.restTime;
                return {
                  ...loaded,
                  mode: "focus" as const,
                  workTime: nextWork,
                  restTime: nextRest,
                  sessionEndsAt: 0,
                  pausedTimeLeft: nextWork,
                };
              })()
            : loaded;
        lastPersistedRef.current = next;
        setState(next);
        setNow(Date.now());
      }
      setHydrated(true);
    });

    const unsubscribe = onPomodoroChange((remote) => {
      if (cancelled) return;
      if (arePomodorosEqual(remote, stateRef.current)) return;
      if (remote.sessionEndsAt !== stateRef.current.sessionEndsAt) {
        completedEndsAtRef.current = 0;
      }
      lastPersistedRef.current = remote;
      setState(remote);
      setNow(Date.now());
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  // Load per-user duration + history settings (for the edit popup / history view)
  useEffect(() => {
    const nextUserId = user?.id ?? null;
    if (prevUserIdRef.current !== null && prevUserIdRef.current !== nextUserId) {
      userModifiedRef.current = false;
    }
    prevUserIdRef.current = nextUserId;

    setShowTimeEdit(false);

    if (!user) {
      userPrefsRef.current = { workTime: null, restTime: null };
      setHistory([]);
      setLoadedUserId(null);
      return;
    }

    const storedWork = parseStoredSeconds(
      localStorage.getItem(userStorageKey(user.id, "pomodoro_work_time")),
      MIN_WORK_MINUTES * 60,
      MAX_WORK_MINUTES * 60
    );
    const storedRest = parseStoredSeconds(
      localStorage.getItem(userStorageKey(user.id, "pomodoro_rest_time")),
      MIN_REST_MINUTES * 60,
      MAX_REST_MINUTES * 60
    );
    const storedHistory = parseStoredHistory(
      localStorage.getItem(userStorageKey(user.id, "pomodoro_history"))
    );

    userPrefsRef.current = { workTime: storedWork, restTime: storedRest };
    setHistory(storedHistory);
    setLoadedUserId(user.id);

    if (hydratedRef.current && !userModifiedRef.current) {
      const nextWork = storedWork ?? DEFAULT_WORK_TIME;
      const nextRest = storedRest ?? DEFAULT_REST_TIME;
      setState((prev) => {
        if (prev.active || prev.running) return prev;
        const next: PomodoroState = {
          ...prev,
          mode: "focus",
          workTime: nextWork,
          restTime: nextRest,
          sessionEndsAt: 0,
          pausedTimeLeft: nextWork,
        };
        lastPersistedRef.current = next;
        return next;
      });
    }
  }, [user?.id]);

  // Persist per-user history only after this user's data has loaded
  useEffect(() => {
    if (!user || loadedUserId !== user.id) return;
    safeSetItem(userStorageKey(user.id, "pomodoro_history"), JSON.stringify(history));
  }, [history, user?.id, loadedUserId]);

  // Persist global pomodoro state (drives the floating circle in every tab & page).
  // Guarded so mounting never clobbers an active session before loadPomodoro() resolves.
  useEffect(() => {
    if (!hydrated || state === lastPersistedRef.current) return;
    lastPersistedRef.current = state;
    void savePomodoro(state);
  }, [state, hydrated]);

  // --------------------------------------------------
  // Tick: re-render while running and auto-advance modes.
  // The countdown is timestamp based (see lib/pomodoro) so
  // it stays accurate even when this page is in the background.
  // --------------------------------------------------

  const handleSessionComplete = useCallback(() => {
    const current = stateRef.current;
    if (!current.running || current.sessionEndsAt <= 0) return;
    if (completedEndsAtRef.current === current.sessionEndsAt) return;
    completedEndsAtRef.current = current.sessionEndsAt;

    const completedMode = current.mode;
    const finishedAt = new Date();
    const finishedDate = finishedAt.toLocaleDateString();

    playCompletionChime(completedMode);
    setTodayDate(finishedDate);

    setHistory((prev) => {
      const session: Session = {
        id: createSessionId(),
        date: finishedDate,
        workDuration: completedMode === "focus" ? current.workTime : 0,
        restDuration: completedMode === "rest" ? current.restTime : 0,
        completedAt: finishedAt.toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
        type: completedMode === "focus" ? "work" : "rest",
      };

      return [session, ...prev].slice(0, 50);
    });

    userModifiedRef.current = true;
    setState((prev) => advanceSession(prev));
    setNow(Date.now());
  }, []);

  useEffect(() => {
    if (!isRunning) return;

    const tick = () => {
      const current = stateRef.current;
      if (isSessionComplete(current)) {
        handleSessionComplete();
      } else {
        setNow(Date.now());
      }
    };

    const id = window.setInterval(tick, 250);
    const handleVisibilityChange = () => {
      if (!document.hidden) tick();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isRunning, handleSessionComplete]);

  // --------------------------------------------------
  // Commit duration edits
  // --------------------------------------------------

  const commitDurations = useCallback(
    (rawWork: string, rawRest: string) => {
      const current = stateRef.current;
      const nextWorkMinutes = clampMinutes(
        rawWork,
        MIN_WORK_MINUTES,
        MAX_WORK_MINUTES,
        Math.round(current.workTime / 60)
      );
      const nextRestMinutes = clampMinutes(
        rawRest,
        MIN_REST_MINUTES,
        MAX_REST_MINUTES,
        Math.round(current.restTime / 60)
      );
      const nextWorkSeconds = nextWorkMinutes * 60;
      const nextRestSeconds = nextRestMinutes * 60;

      setWorkDraft(String(nextWorkMinutes));
      setRestDraft(String(nextRestMinutes));

      if (nextWorkSeconds === current.workTime && nextRestSeconds === current.restTime) {
        return;
      }

      userModifiedRef.current = true;
      userPrefsRef.current = { workTime: nextWorkSeconds, restTime: nextRestSeconds };
      if (user) {
        safeSetItem(userStorageKey(user.id, "pomodoro_work_time"), nextWorkSeconds.toString());
        safeSetItem(userStorageKey(user.id, "pomodoro_rest_time"), nextRestSeconds.toString());
      }

      setState((prev) => {
        let next = engineSetWorkTime(prev, nextWorkSeconds);
        next = engineSetRestTime(next, nextRestSeconds);
        if (!prev.running) {
          const targetSeconds = prev.mode === "focus" ? nextWorkSeconds : nextRestSeconds;
          next.pausedTimeLeft = prev.active
            ? Math.min(prev.pausedTimeLeft, targetSeconds)
            : targetSeconds;
          next.sessionEndsAt = 0;
        }
        return next;
      });
      setNow(Date.now());
    },
    [user]
  );

  const commitAndCloseRef = useRef<() => void>(() => {});
  commitAndCloseRef.current = () => {
    commitDurations(workDraft, restDraft);
    setShowTimeEdit(false);
  };

  // --------------------------------------------------
  // Close edit popup when clicking outside (commits drafts)
  // --------------------------------------------------

  useEffect(() => {
    if (!showTimeEdit) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (editPopupRef.current && !editPopupRef.current.contains(event.target as Node)) {
        commitAndCloseRef.current();
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [showTimeEdit]);

  // --------------------------------------------------
  // Format time
  // --------------------------------------------------

  const formatTime = useCallback((seconds: number) => {
    const safe = Math.max(0, Math.round(seconds));
    const mins = Math.floor(safe / 60)
      .toString()
      .padStart(2, "0");

    const secs = (safe % 60).toString().padStart(2, "0");

    return `${mins}:${secs}`;
  }, []);

  // --------------------------------------------------
  // Start / Pause / Reset / Stop
  // --------------------------------------------------

  const handleStartPause = useCallback(() => {
    const current = stateRef.current;
    const nowRef = Date.now();
    userModifiedRef.current = true;
    completedEndsAtRef.current = 0;

    if (current.running) {
      setState(pauseSession(current, nowRef));
    } else {
      setState(startSession(current));
    }
    setNow(nowRef);
  }, []);

  const handleReset = useCallback(() => {
    userModifiedRef.current = true;
    completedEndsAtRef.current = 0;
    setState(resetSession(stateRef.current));
    setNow(Date.now());
  }, []);

  const handleStop = useCallback(() => {
    userModifiedRef.current = true;
    completedEndsAtRef.current = 0;
    setState(stopSession(stateRef.current));
    setNow(Date.now());
  }, []);

  // --------------------------------------------------
  // Edit popover handlers
  // --------------------------------------------------

  const toggleTimeEdit = () => {
    if (!showTimeEdit) {
      setWorkDraft(String(Math.round(workTime / 60)));
      setRestDraft(String(Math.round(restTime / 60)));
    }
    setShowTimeEdit((prev) => !prev);
  };

  const handleDoneEdit = () => {
    commitDurations(workDraft, restDraft);
    setShowTimeEdit(false);
    editButtonRef.current?.focus();
  };

  const handleCancelEdit = () => {
    setShowTimeEdit(false);
    editButtonRef.current?.focus();
  };

  const handlePopoverInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleDoneEdit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      handleCancelEdit();
    }
  };

  const clearHistory = () => {
    setHistory([]);
  };

  const handleHistoryClose = () => {
    setShowHistory(false);
  };

  return (
    <div className="page-shell page-shell--centered text-on-background font-body-main relative items-center justify-center">
      <main className="page-main flex-1 flex flex-col justify-center items-center relative z-10">
        <div className="workspace-surface workspace-narrow pomodoro-panel w-full p-4 sm:p-6 md:p-8 flex flex-col items-center">
          {/* Header */}
          <div className="pomodoro-header w-full flex justify-between items-center mb-6">
            <h1 className="page-title text-text-primary">Pomodoro</h1>

            {showHistory ? (
              <button
                type="button"
                onClick={handleHistoryClose}
                className="pomodoro-header-btn icon-button border border-border-subtle text-text-secondary hover:bg-surface-container-low hover:text-primary active:scale-95 transition-colors"
                aria-label="Back to timer"
              >
                <span className="material-symbols-outlined icon-action">arrow_back</span>
              </button>
            ) : (
              <div className="relative flex items-center gap-2" ref={editPopupRef}>
                {/* Edit */}
                <button
                  ref={editButtonRef}
                  type="button"
                  onClick={toggleTimeEdit}
                  className={`pomodoro-header-btn icon-button border text-text-secondary hover:bg-surface-container-low hover:text-primary active:scale-95 transition-colors ${
                    showTimeEdit
                      ? "border-primary-container bg-surface-container-low text-primary"
                      : "border-border-subtle"
                  }`}
                  aria-expanded={showTimeEdit}
                  aria-haspopup="dialog"
                  aria-label="Edit timer durations"
                >
                  <span className="material-symbols-outlined icon-action" aria-hidden="true">
                    edit
                  </span>
                </button>

                {showTimeEdit && (
                  <div
                    role="dialog"
                    aria-label="Edit timer durations"
                    className="pomodoro-edit-popover absolute right-0 top-full mt-2 z-30 w-60 bg-surface-white border border-border-subtle rounded-xl shadow-lg p-4 animate-fade-in"
                  >
                    <div className="flex items-center justify-between mb-3 pb-2 border-b border-border-subtle">
                      <span className="font-section-title text-section-title text-text-primary">
                        Durations
                      </span>
                      <button
                        type="button"
                        onClick={handleDoneEdit}
                        className="font-label-secondary text-label-secondary font-medium text-primary hover:underline"
                      >
                        Done
                      </button>
                    </div>

                    <div className="space-y-3">
                      {/* Work */}
                      <div className="flex items-center justify-between gap-3">
                        <label
                          htmlFor="pomodoro-work-input"
                          className="font-label-secondary text-label-secondary text-text-secondary whitespace-nowrap"
                        >
                          Focus
                        </label>

                        <div className="flex items-center gap-1.5 w-24">
                          <input
                            id="pomodoro-work-input"
                            type="number"
                            min={MIN_WORK_MINUTES}
                            max={MAX_WORK_MINUTES}
                            value={workDraft}
                            onChange={(e) => setWorkDraft(e.target.value)}
                            onKeyDown={handlePopoverInputKeyDown}
                            className="w-full form-control bg-surface-secondary border border-border-subtle rounded-lg px-2.5 py-1.5 text-center tabular-nums font-body-main text-body-main text-on-surface appearance-none focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary"
                            autoFocus
                          />
                          <span className="font-caption-metadata text-caption-metadata text-text-muted">
                            min
                          </span>
                        </div>
                      </div>

                      {/* Rest */}
                      <div className="flex items-center justify-between gap-3">
                        <label
                          htmlFor="pomodoro-rest-input"
                          className="font-label-secondary text-label-secondary text-text-secondary whitespace-nowrap"
                        >
                          Break
                        </label>

                        <div className="flex items-center gap-1.5 w-24">
                          <input
                            id="pomodoro-rest-input"
                            type="number"
                            min={MIN_REST_MINUTES}
                            max={MAX_REST_MINUTES}
                            value={restDraft}
                            onChange={(e) => setRestDraft(e.target.value)}
                            onKeyDown={handlePopoverInputKeyDown}
                            className="w-full form-control bg-surface-secondary border border-border-subtle rounded-lg px-2.5 py-1.5 text-center tabular-nums font-body-main text-body-main text-on-surface appearance-none focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary"
                          />
                          <span className="font-caption-metadata text-caption-metadata text-text-muted">
                            min
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* History */}
                <button
                  type="button"
                  onClick={() => {
                    setShowTimeEdit(false);
                    setShowHistory(true);
                  }}
                  className="pomodoro-history-btn border border-border-subtle rounded-full text-text-secondary hover:bg-surface-container-low hover:text-primary active:scale-95 font-label-secondary text-label-secondary transition-colors flex items-center gap-1.5"
                >
                  <span className="material-symbols-outlined icon-inline" aria-hidden="true">
                    history
                  </span>
                  <span>History</span>
                </button>
              </div>
            )}
          </div>

          {/* Timer */}
          {!showHistory && (
            <div className="pomodoro-body flex-1 min-h-0 w-full flex flex-col items-center justify-center">
              {/* Ring */}
              <div className="pomodoro-ring relative aspect-square flex items-center justify-center">
                <svg
                  className="circular-chart absolute inset-0 w-full h-full"
                  viewBox="0 0 36 36"
                  aria-hidden="true"
                >
                  <path
                    className="circle-bg"
                    d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                  />

                  <path
                    className={`circle ${
                      isWorkSession ? "stroke-primary-container" : "stroke-tertiary-container"
                    }`}
                    d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                    style={{
                      strokeDasharray: `${ringProgress} ${CIRCUMFERENCE}`,
                      opacity: ringProgress > 0 ? 1 : 0,
                    }}
                  />
                </svg>

                <div className="flex flex-col items-center justify-center text-center z-10 px-4">
                  <span className="font-display-timer text-display-timer text-text-primary tabular-nums">
                    {formatTime(timeLeft)}
                  </span>

                  <span className="font-body-main text-body-main text-text-secondary mt-2">
                    {isWorkSession ? "Focus Time" : "Break Time"}
                  </span>

                  <div className="flex items-center gap-2 mt-2.5">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        isWorkSession ? "bg-primary" : "bg-tertiary"
                      }`}
                    />

                    <span className="font-label-secondary text-label-secondary text-text-secondary">
                      {sessionsCompleted} sessions today
                    </span>
                  </div>
                </div>
              </div>

              {/* Controls */}
              <div className="pomodoro-controls">
                {/* Stop */}
                <button
                  type="button"
                  onClick={handleStop}
                  aria-label="Stop timer"
                  disabled={!state.active && !isRunning && timeLeft === currentTotalTime}
                  className={`pomodoro-control-btn pomodoro-stop-btn icon-button border border-error text-error hover:bg-error/10 active:scale-95 ${
                    isRunning ? "is-expanded" : ""
                  }`}
                >
                  <span
                    className="material-symbols-outlined icon-action"
                    style={{ fontVariationSettings: "'FILL' 1" }}
                  >
                    stop
                  </span>

                  <span className="pomodoro-btn-label font-section-title text-section-title">
                    Stop
                  </span>
                </button>

                {/* Start / Pause */}
                <button
                  type="button"
                  onClick={handleStartPause}
                  aria-label={isRunning ? "Pause timer" : "Start timer"}
                  className={`pomodoro-primary-btn button-prominent bg-secondary-container text-on-secondary-container font-section-title text-section-title hover:bg-primary-fixed active:scale-95 border border-secondary-fixed-dim ${
                    isRunning ? "is-running" : "is-idle"
                  }`}
                >
                  <span
                    className="material-symbols-outlined icon-action"
                    aria-hidden="true"
                    style={{ fontVariationSettings: "'FILL' 1" }}
                  >
                    {isRunning ? "pause" : "play_arrow"}
                  </span>

                  <span className="pomodoro-btn-label">{isRunning ? "Pause" : "Start"}</span>
                </button>

                {/* Reset */}
                <button
                  type="button"
                  onClick={handleReset}
                  aria-label="Reset timer"
                  className="pomodoro-control-btn pomodoro-reset-btn icon-button border border-border-subtle text-text-secondary hover:bg-surface-container-low active:scale-95"
                >
                  <span className="material-symbols-outlined icon-action">restart_alt</span>
                </button>
              </div>
            </div>
          )}

          {/* History */}
          {showHistory && (
            <div className="pomodoro-history-view w-full flex flex-col animate-fade-in">
              <div className="flex justify-between items-center mb-4">
                <h3 className="section-heading text-text-primary">Session History</h3>

                {history.length > 0 && (
                  <button
                    type="button"
                    onClick={clearHistory}
                    className="text-error hover:underline font-label-secondary text-label-secondary"
                  >
                    Clear All
                  </button>
                )}
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto space-y-2">
                {history.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-full text-text-muted">
                    <span className="material-symbols-outlined text-6xl mb-4">history</span>

                    <div className="font-body-main text-body-main text-text-secondary">
                      No sessions completed yet
                    </div>

                    <div className="font-caption-metadata text-caption-metadata text-text-muted mt-1">
                      Complete a focus session to see it here
                    </div>
                  </div>
                ) : (
                  history.map((session) => (
                    <div
                      key={session.id}
                      className="flex items-center justify-between p-3 bg-surface-white rounded-lg border border-border-subtle hover:bg-surface-container-low transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`w-10 h-10 rounded-full flex items-center justify-center text-sm font-medium flex-shrink-0 ${
                            session.type === "work"
                              ? "bg-primary-container text-primary"
                              : "bg-tertiary-container text-tertiary"
                          }`}
                        >
                          <span
                            className="material-symbols-outlined"
                            style={{ fontVariationSettings: "'FILL' 1" }}
                          >
                            {session.type === "work" ? "psychology" : "coffee"}
                          </span>
                        </span>

                        <div className="min-w-0">
                          <div className="font-body-main text-body-main text-text-primary truncate">
                            {session.type === "work" ? "Focus Session" : "Break"}
                          </div>

                          <div className="font-caption-metadata text-caption-metadata text-text-muted">
                            {session.date} at {session.completedAt}
                          </div>
                        </div>
                      </div>

                      <div className="text-right ml-4 flex-shrink-0">
                        <div className="font-body-main text-body-main text-text-primary">
                          {formatTime(
                            session.type === "work" ? session.workDuration : session.restDuration
                          )}
                        </div>

                        <div className="font-caption-metadata text-caption-metadata text-text-muted">
                          {session.type === "work" ? "work" : "rest"}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
