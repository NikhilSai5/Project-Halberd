"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useAuth } from "@/lib/AuthContext";
import { userStorageKey } from "@/lib/userStorage";
import {
  type FocusModeState,
  DEFAULT_FOCUS_TIME,
  INACTIVE_FOCUS_MODE,
  areFocusModesEqual,
  getTimeLeft,
  isSessionComplete,
  startSession,
  pauseSession,
  stopSession,
  resetSession,
  completeSession,
  setDuration as engineSetDuration,
  loadFocusMode,
  saveFocusMode,
  onFocusModeChange,
} from "@/lib/focusMode";

const MAX_FOCUS_TIME = 99 * 60 + 59; // 99:59 matches MM:SS 5-char input
const DEFAULT_TASK_NAME = "Build Halberd";

interface Session {
  id: string;
  date: string;
  duration: number;
  completedAt: string;
  taskName: string;
  completed: boolean;
}

function createSessionId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function parseStoredDuration(raw: string | null): number | null {
  if (!raw) return null;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return null;
  return Math.min(MAX_FOCUS_TIME, Math.round(parsed));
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

function playCompletionChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [523.25, 659.25];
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

export default function FocusMode() {
  const { user } = useAuth();

  const [state, setState] = useState<FocusModeState>(INACTIVE_FOCUS_MODE);
  const [hydrated, setHydrated] = useState(false);
  const [loadedUserId, setLoadedUserId] = useState<string | null>(null);
  const [now, setNow] = useState<number>(Date.now());
  const [showHistory, setShowHistory] = useState(false);
  const [isEditingTimer, setIsEditingTimer] = useState(false);
  const [editTimerValue, setEditTimerValue] = useState("");
  const [taskName, setTaskName] = useState(DEFAULT_TASK_NAME);
  const [history, setHistory] = useState<Session[]>([]);

  const timerInputRef = useRef<HTMLInputElement>(null);
  const stateRef = useRef<FocusModeState>(state);
  stateRef.current = state;
  const taskNameRef = useRef(taskName);
  taskNameRef.current = taskName;
  const hydratedRef = useRef(false);
  hydratedRef.current = hydrated;
  const lastPersistedRef = useRef<FocusModeState | null>(null);
  const userModifiedRef = useRef(false);
  const prevUserIdRef = useRef<string | null>(null);
  const userFocusTimeRef = useRef<number | null>(null);
  const completedEndsAtRef = useRef<number>(0);
  const cancelEditRef = useRef(false);
  const submittedEditRef = useRef(false);

  const focusTime = state.duration;
  const isRunning = state.running;
  const timeLeft = getTimeLeft(state, now);

  // Hydrate global focus mode state (restores an in-progress session across tabs/pages)
  // and react to updates made in other tabs without echo loops.
  useEffect(() => {
    let cancelled = false;
    loadFocusMode().then((loaded) => {
      if (cancelled) return;
      if (!userModifiedRef.current) {
        const storedDuration = userFocusTimeRef.current;
        const next =
          !loaded.active && !loaded.running && storedDuration !== null
            ? {
                ...loaded,
                duration: storedDuration,
                pausedTimeLeft: storedDuration,
                sessionEndsAt: 0,
              }
            : loaded;
        lastPersistedRef.current = next;
        setState(next);
        setNow(Date.now());
      }
      setHydrated(true);
    });

    const unsubscribe = onFocusModeChange((remote) => {
      if (cancelled) return;
      if (areFocusModesEqual(remote, stateRef.current)) return;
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

  // Load per-user duration, task name, and history settings.
  useEffect(() => {
    const nextUserId = user?.id ?? null;
    if (prevUserIdRef.current !== null && prevUserIdRef.current !== nextUserId) {
      userModifiedRef.current = false;
    }
    prevUserIdRef.current = nextUserId;

    if (!user) {
      userFocusTimeRef.current = null;
      setHistory([]);
      setTaskName(DEFAULT_TASK_NAME);
      setLoadedUserId(null);
      return;
    }

    const storedTime = parseStoredDuration(
      localStorage.getItem(userStorageKey(user.id, "focus_time"))
    );
    const storedHistory = parseStoredHistory(
      localStorage.getItem(userStorageKey(user.id, "focus_history"))
    );
    const storedTask = localStorage.getItem(userStorageKey(user.id, "focus_task_name"));

    userFocusTimeRef.current = storedTime;
    setHistory(storedHistory);
    setTaskName(storedTask !== null ? storedTask : DEFAULT_TASK_NAME);
    setLoadedUserId(user.id);

    if (hydratedRef.current && !userModifiedRef.current) {
      const nextTime = storedTime ?? DEFAULT_FOCUS_TIME;
      setState((prev) => {
        if (prev.active || prev.running) return prev;
        const next: FocusModeState = {
          ...prev,
          duration: nextTime,
          pausedTimeLeft: nextTime,
          sessionEndsAt: 0,
        };
        lastPersistedRef.current = next;
        return next;
      });
    }
  }, [user?.id]);

  // Persist per-user history only after this user's data has loaded
  useEffect(() => {
    if (!user || loadedUserId !== user.id) return;
    safeSetItem(userStorageKey(user.id, "focus_history"), JSON.stringify(history));
  }, [history, user?.id, loadedUserId]);

  // Persist per-user task name only after this user's data has loaded
  useEffect(() => {
    if (!user || loadedUserId !== user.id) return;
    safeSetItem(userStorageKey(user.id, "focus_task_name"), taskName);
  }, [taskName, user?.id, loadedUserId]);

  // Persist global focus mode state (drives the floating circle in every tab & page).
  // Guarded so mounting never clobbers an active session before loadFocusMode() resolves.
  useEffect(() => {
    if (!hydrated || state === lastPersistedRef.current) return;
    lastPersistedRef.current = state;
    void saveFocusMode(state);
  }, [state, hydrated]);

  // Focus & select timer input when entering edit mode
  useEffect(() => {
    if (isEditingTimer) {
      timerInputRef.current?.focus();
      timerInputRef.current?.select();
    }
  }, [isEditingTimer]);

  const formatTime = useCallback((seconds: number) => {
    const safe = Math.max(0, Math.round(seconds));
    const mins = Math.floor(safe / 60).toString().padStart(2, "0");
    const secs = (safe % 60).toString().padStart(2, "0");
    return `${mins}:${secs}`;
  }, []);

  const openTimerEdit = useCallback(() => {
    if (isRunning) return;
    cancelEditRef.current = false;
    submittedEditRef.current = false;
    setEditTimerValue(formatTime(timeLeft));
    setIsEditingTimer(true);
  }, [isRunning, timeLeft, formatTime]);

  const handleTimerDoubleClick = useCallback(() => {
    openTimerEdit();
  }, [openTimerEdit]);

  const handleTimerButtonKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if ((e.key === "Enter" || e.key === " ") && !isRunning) {
        e.preventDefault();
        openTimerEdit();
      }
    },
    [isRunning, openTimerEdit]
  );

  const handleTimerEditSubmit = useCallback(() => {
    if (cancelEditRef.current || submittedEditRef.current) {
      cancelEditRef.current = false;
      return;
    }
    submittedEditRef.current = true;

    const match = editTimerValue.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (match && match[1] !== undefined && match[2] !== undefined) {
      const mins = parseInt(match[1], 10);
      const secs = parseInt(match[2], 10);
      if (Number.isFinite(mins) && Number.isFinite(secs) && secs < 60) {
        const totalSeconds = mins * 60 + secs;
        if (totalSeconds >= 1 && totalSeconds <= MAX_FOCUS_TIME) {
          userModifiedRef.current = true;
          completedEndsAtRef.current = 0;
          userFocusTimeRef.current = totalSeconds;
          if (user) {
            safeSetItem(userStorageKey(user.id, "focus_time"), totalSeconds.toString());
          }
          setState((prev) => {
            const next = engineSetDuration(prev, totalSeconds);
            if (!prev.running) {
              next.pausedTimeLeft = totalSeconds;
              next.sessionEndsAt = 0;
            }
            return next;
          });
          setNow(Date.now());
        }
      }
    }
    setIsEditingTimer(false);
  }, [editTimerValue, user]);

  const handleTimerEditChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    if (/^[\d:]*$/.test(value)) {
      setEditTimerValue(value);
    }
  }, []);

  const handleTimerEditKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleTimerEditSubmit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        cancelEditRef.current = true;
        setIsEditingTimer(false);
      }
    },
    [handleTimerEditSubmit]
  );

  const handleTimerEditBlur = useCallback(() => {
    handleTimerEditSubmit();
  }, [handleTimerEditSubmit]);

  const handleSessionComplete = useCallback(() => {
    const current = stateRef.current;
    if (!current.running || current.sessionEndsAt <= 0) return;
    if (completedEndsAtRef.current === current.sessionEndsAt) return;
    completedEndsAtRef.current = current.sessionEndsAt;

    playCompletionChime();

    const finishedAt = new Date();
    const session: Session = {
      id: createSessionId(),
      date: finishedAt.toLocaleDateString(),
      duration: current.duration,
      completedAt: finishedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      taskName: taskNameRef.current.trim() || "Focus Session",
      completed: true,
    };

    userModifiedRef.current = true;
    setHistory((prev) => [session, ...prev].slice(0, 50));
    setState(completeSession(current));
    setNow(Date.now());
  }, []);

  // Tick: re-render while running and auto-complete when the session ends.
  // The countdown is timestamp based (see lib/focusMode) so it stays accurate
  // even when this page is in the background.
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

  const handleStartPause = useCallback(() => {
    const current = stateRef.current;
    const nowMs = Date.now();
    userModifiedRef.current = true;
    completedEndsAtRef.current = 0;
    if (current.running) {
      setState(pauseSession(current, nowMs));
    } else {
      setState(startSession(current));
    }
    setNow(nowMs);
  }, []);

  const handleStop = useCallback(() => {
    const current = stateRef.current;
    const nowMs = Date.now();
    const left = getTimeLeft(current, nowMs);
    const elapsed = current.duration - left;
    if ((current.active || current.running) && elapsed > 0) {
      const finishedAt = new Date();
      const session: Session = {
        id: createSessionId(),
        date: finishedAt.toLocaleDateString(),
        duration: elapsed,
        completedAt: finishedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        taskName: taskNameRef.current.trim() || "Focus Session",
        completed: left === 0,
      };
      setHistory((prev) => [session, ...prev].slice(0, 50));
    }
    userModifiedRef.current = true;
    completedEndsAtRef.current = 0;
    setState(stopSession(current));
    setNow(nowMs);
  }, []);

  const handleReset = useCallback(() => {
    userModifiedRef.current = true;
    completedEndsAtRef.current = 0;
    setState(resetSession(stateRef.current));
    setNow(Date.now());
  }, []);

  const clearHistory = () => {
    setHistory([]);
  };

  const handleHistoryClose = () => {
    setShowHistory(false);
  };

  return (
    <div className="page-shell page-shell--centered text-text-primary font-body-main relative overflow-x-hidden antialiased">
      <main className="page-main flex-grow flex items-center justify-center">
        <article className="workspace-surface workspace-narrow focus-card w-full p-4 sm:p-6 md:p-8 relative flex flex-col text-center items-center">
          <header className="focus-header w-full flex justify-between items-center mb-6">
            <h1 className="page-title text-text-primary">Focus Mode</h1>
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
              <button
                type="button"
                onClick={() => setShowHistory(true)}
                className="pomodoro-history-btn border border-border-subtle rounded-full text-text-secondary hover:bg-surface-container-low hover:text-primary active:scale-95 font-label-secondary text-label-secondary transition-colors flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined icon-inline" aria-hidden="true">history</span>
                <span>History</span>
              </button>
            )}
          </header>

          {!showHistory && (
            <div className="focus-content flex flex-col items-center justify-center w-full flex-1 min-h-0">
              <div className="focus-center flex flex-col items-center justify-center w-full">
                <div className="focus-icon-badge flex items-center justify-center rounded-full bg-surface-container-low border border-border-subtle">
                  <span className="material-symbols-outlined focus-icon" aria-hidden="true" data-icon="target">center_focus_strong</span>
                </div>

                <div className="focus-task w-full">
                  <input
                    type="text"
                    value={taskName}
                    onChange={(e) => setTaskName(e.target.value)}
                    aria-label="Focus task name"
                    className="focus-task-input text-primary text-center bg-transparent w-full max-w-sm mx-auto placeholder:text-text-muted"
                    placeholder="What are you focusing on?"
                  />
                </div>

                <div className="focus-timer w-full">
                  {isEditingTimer ? (
                    <input
                      ref={timerInputRef}
                      type="text"
                      inputMode="numeric"
                      value={editTimerValue}
                      onChange={handleTimerEditChange}
                      onKeyDown={handleTimerEditKeyDown}
                      onBlur={handleTimerEditBlur}
                      onDoubleClick={(e) => e.stopPropagation()}
                      aria-label="Edit focus duration (MM:SS)"
                      className="focus-timer-value focus-timer-input font-display-timer text-text-primary tabular-nums text-center bg-transparent border-b-2 border-primary-container focus:outline-none focus:border-primary"
                      maxLength={5}
                    />
                  ) : (
                    <button
                      type="button"
                      className="focus-timer-value font-display-timer text-text-primary tabular-nums cursor-pointer hover:opacity-80 transition-opacity bg-transparent border-none p-0"
                      onDoubleClick={handleTimerDoubleClick}
                      onKeyDown={handleTimerButtonKeyDown}
                      aria-label={`${formatTime(timeLeft)}. ${isRunning ? "Timer running" : "Double-click or press Enter to edit duration"}`}
                      title="Double-click to edit duration"
                    >
                      {formatTime(timeLeft)}
                    </button>
                  )}
                  <span className="focus-timer-hint font-label-secondary text-label-secondary text-text-muted">
                    {isRunning
                      ? "In progress"
                      : isEditingTimer
                        ? "Enter MM:SS and press Enter"
                        : "Double-click timer to edit"}
                  </span>
                </div>
              </div>

              <div className="pomodoro-controls w-full">
                <button
                  type="button"
                  onClick={handleStop}
                  aria-label="Stop timer"
                  disabled={!state.active && !isRunning && timeLeft === focusTime}
                  className={`pomodoro-control-btn pomodoro-stop-btn icon-button border border-error text-error hover:bg-error/10 active:scale-95 ${
                    isRunning ? "is-expanded" : ""
                  }`}
                >
                  <span className="material-symbols-outlined icon-action" style={{ fontVariationSettings: "'FILL' 1" }}>stop</span>
                  <span className="pomodoro-btn-label font-section-title text-section-title">
                    Stop
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handleStartPause}
                  aria-label={isRunning ? "Pause timer" : "Start timer"}
                  className={`pomodoro-primary-btn button-prominent bg-secondary-container text-on-secondary-container font-section-title text-section-title hover:bg-primary-fixed active:scale-95 border border-secondary-fixed-dim ${
                    isRunning ? "is-running" : "is-idle"
                  }`}
                >
                  <span className="material-symbols-outlined icon-action" aria-hidden="true" style={{ fontVariationSettings: "'FILL' 1" }}>
                    {isRunning ? "pause" : "play_arrow"}
                  </span>
                  <span className="pomodoro-btn-label">
                    {isRunning ? "Pause" : "Start"}
                  </span>
                </button>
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

          {showHistory && (
            <div className="pomodoro-history-view w-full flex flex-col text-left animate-fade-in">
              <div className="flex justify-between items-center mb-4">
                <h3 className="section-heading text-text-primary">Focus History</h3>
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
                    <div className="font-body-main text-body-main text-text-secondary">No focus sessions yet</div>
                    <div className="font-caption-metadata text-caption-metadata text-text-muted mt-1">Complete a focus session to see it here</div>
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
                            session.completed
                              ? "bg-primary-container text-primary"
                              : "bg-surface-container-high text-text-secondary"
                          }`}
                        >
                          <span className="material-symbols-outlined" style={{ fontVariationSettings: "'FILL' 1" }}>
                            {session.completed ? "check_circle" : "cancel"}
                          </span>
                        </span>
                        <div className="min-w-0">
                          <div className="font-body-main text-body-main text-text-primary truncate">{session.taskName}</div>
                          <div className="font-caption-metadata text-caption-metadata text-text-muted">{session.date} at {session.completedAt}</div>
                        </div>
                      </div>
                      <div className="text-right ml-4 flex-shrink-0">
                        <div className="font-body-main text-body-main text-text-primary">{formatTime(session.duration)}</div>
                        <div className="font-caption-metadata text-caption-metadata text-text-muted">{session.completed ? "completed" : "interrupted"}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </article>
      </main>
    </div>
  );
}
