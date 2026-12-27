"use client";

import { useState, useEffect, useMemo, useId } from "react";
import { useSettings, type Habit } from '@/lib/SettingsContext';
import AnimatedEmoji from '@/components/AnimatedEmoji';
import EmojiPicker, { SkinTonePickerLocation, Theme } from 'emoji-picker-react';
import type { EmojiClickData } from 'emoji-picker-react';

type HabitStatus = "done" | "missed" | "upcoming";

export const EMOJIS = [
  "📚", "💪", "🔥", "⚡", "💧", "🎯", "🏆", "✨",
  "🌱", "🥗", "🍎", "☕", "🧠", "⏰", "🚀", "✍️",
  "🎵", "☀️", "🌙", "👟", "🚫", "🎉"
];

export const HABIT_COLORS = [
  "#94c7a4", "#6bb3d6", "#d6a66b", "#d66b6b", "#b36bd6", "#6bd6b3",
  "#d68b6b", "#6bd68b", "#8b6bd6", "#d66bd6", "#6bd6d6", "#d6d66b"
];

const WEEKDAY_INITIALS = ["S", "M", "T", "W", "T", "F", "S"] as const;

function formatLocalDateStr(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseLocalDate(dateStr: string): Date {
  // Use local noon to avoid DST midnight transition quirks when stepping days.
  return new Date(`${dateStr}T12:00:00`);
}

function getTodayDateStr(): string {
  return formatLocalDateStr(new Date());
}

function getDateStrFrom(baseDateStr: string, offset: number): string {
  const date = parseLocalDate(baseDateStr);
  date.setDate(date.getDate() + offset);
  return formatLocalDateStr(date);
}

function getWeekdayInitial(dateStr: string): string {
  return WEEKDAY_INITIALS[parseLocalDate(dateStr).getDay()]!;
}

function getDayLabel(dateStr: string): string {
  return parseLocalDate(dateStr).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function getMonthDayLabel(dateStr: string): string {
  return parseLocalDate(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

function getStreakCount(tracking: Record<string, HabitStatus>, todayStr: string): number {
  let streak = 0;
  const baseDate = parseLocalDate(todayStr);
  for (let i = 0; ; i++) {
    const date = new Date(baseDate);
    date.setDate(baseDate.getDate() - i);
    const dateStr = formatLocalDateStr(date);
    const status = tracking[dateStr];
    if (status === "done") {
      streak++;
    } else if (i === 0 && (status === "upcoming" || status === undefined)) {
      // Today hasn't been logged yet; keep counting backward from yesterday.
      continue;
    } else {
      break;
    }
  }
  return streak;
}

function getStatusCircleStyle(
  status: HabitStatus,
  habitColor: string,
  upcomingBorder: string,
  isToday: boolean
): React.CSSProperties {
  return {
    borderColor:
      status === "done"
        ? habitColor
        : status === "missed"
          ? "#c9c9c9"
          : upcomingBorder,
    backgroundColor:
      status === "done"
        ? habitColor
        : status === "missed"
          ? "#f0f0f0"
          : "transparent",
    boxShadow: isToday ? "0 0 0 2px rgba(72, 101, 81, 0.2)" : undefined,
  };
}

export const EmojiPickerPanel = ({
  selected,
  onSelect,
}: {
  selected: string;
  onSelect: (emoji: string) => void;
}) => (
  <div>
    <div className="flex flex-wrap gap-2">
      {EMOJIS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          onClick={() => onSelect(emoji)}
          className={`w-10 h-10 rounded-full text-2xl flex items-center justify-center transition-all duration-200 ${
            selected === emoji
              ? "ring-2 ring-[#94c7a4] ring-offset-2 ring-offset-white scale-110 shadow-md"
              : "bg-white hover:bg-[#f5f5f5] border border-[#e5e5e5]"
          }`}
          aria-label={emoji}
          aria-pressed={selected === emoji}
        >
          <AnimatedEmoji emoji={emoji} size={22} />
        </button>
      ))}
    </div>
    <div className="mt-3 pt-3 border-t border-[#e5e5e5]">
      <p className="mb-2 text-[11px] font-medium text-[#999]" style={{ letterSpacing: '0.5px' }}>OR PICK ANY EMOJI</p>
      <div style={{ maxWidth: '350px' }}>
        <EmojiPicker
          onEmojiClick={(data: EmojiClickData) => onSelect(data.emoji)}
          theme={Theme.LIGHT}
          width="100%"
          height={350}
          lazyLoadEmojis
          skinTonePickerLocation={SkinTonePickerLocation.SEARCH}
        />
      </div>
    </div>
  </div>
);

export const ColorPicker = ({
  selected,
  onSelect,
}: {
  selected: string;
  onSelect: (color: string) => void;
}) => (
  <div className="flex flex-wrap gap-2">
    {HABIT_COLORS.map((color) => (
      <button
        key={color}
        type="button"
        onClick={() => onSelect(color)}
        className={`w-10 h-10 rounded-full flex items-center justify-center transition-all duration-200 ${
          selected === color
            ? "ring-2 ring-[#94c7a4] ring-offset-2 ring-offset-white scale-110 shadow-md"
            : "border-2 border-transparent hover:border-[#ccc]"
        }`}
        aria-label={color}
        aria-pressed={selected === color}
        style={{ backgroundColor: color }}
      >
        {selected === color && (
          <span
            className="material-symbols-outlined text-white text-[18px]"
            style={{
              fontVariationSettings: "'FILL' 1",
              textShadow: "0 1px 2px rgba(0, 0, 0, 0.35)",
            }}
            aria-hidden="true"
          >
            check
          </span>
        )}
      </button>
    ))}
  </div>
);

interface HabitTrackerProps {
  onClose?: () => void;
}

export default function HabitTracker({ onClose }: HabitTrackerProps = {}) {
  const { habits, addHabit, updateHabit, deleteHabit, toggleHabitDate } = useSettings();
  const [todayStr, setTodayStr] = useState<string>(getTodayDateStr);
  const [expandedHabit, setExpandedHabit] = useState<string | null>(null);
  const [closingHabit, setClosingHabit] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [showCreatePanel, setShowCreatePanel] = useState(false);
  const [newHabitName, setNewHabitName] = useState("");
  const [newHabitEmoji, setNewHabitEmoji] = useState("📚");
  const [newHabitColor, setNewHabitColor] = useState("#94c7a4");
  const [editingHabit, setEditingHabit] = useState<string | null>(null);
  const [editHabitName, setEditHabitName] = useState("");
  const [editHabitEmoji, setEditHabitEmoji] = useState("");
  const [editHabitColor, setEditHabitColor] = useState("#94c7a4");
  const formIdPrefix = useId();
  const nameInputId = `${formIdPrefix}-name`;
  const emojiLabelId = `${formIdPrefix}-emoji`;
  const colorLabelId = `${formIdPrefix}-color`;

  // Keep date columns and streaks accurate when a tab remains open past midnight.
  useEffect(() => {
    const checkDate = () => {
      const current = getTodayDateStr();
      setTodayStr((prev) => (prev !== current ? current : prev));
    };
    const interval = window.setInterval(checkDate, 60000);
    return () => window.clearInterval(interval);
  }, []);

  // Clear local UI state if a habit is deleted externally (e.g., from Settings or another tab).
  useEffect(() => {
    if (editingHabit && !habits.some((h) => h.id === editingHabit)) {
      setEditingHabit(null);
      setEditHabitName("");
      setEditHabitEmoji("");
      setEditHabitColor("#94c7a4");
    }
    if (expandedHabit && !habits.some((h) => h.id === expandedHabit)) {
      setExpandedHabit(null);
    }
    if (closingHabit && !habits.some((h) => h.id === closingHabit)) {
      setClosingHabit(null);
    }
    if (confirmDeleteId && !habits.some((h) => h.id === confirmDeleteId)) {
      setConfirmDeleteId(null);
    }
  }, [habits, editingHabit, expandedHabit, closingHabit, confirmDeleteId]);

  const weeklyDates = useMemo(() => {
    const dates: string[] = [];
    for (let i = -6; i <= 0; i++) {
      dates.push(getDateStrFrom(todayStr, i));
    }
    return dates;
  }, [todayStr]);

  const monthlyDates = useMemo(() => {
    const dates: string[] = [];
    for (let i = -34; i <= 0; i++) {
      dates.push(getDateStrFrom(todayStr, i));
    }
    return dates;
  }, [todayStr]);

  const monthlyStartOffset = useMemo(() => {
    const first = monthlyDates[0];
    return first ? parseLocalDate(first).getDay() : 0;
  }, [monthlyDates]);

  const toggleExpand = (id: string) => {
    setConfirmDeleteId(null);
    if (expandedHabit === id) {
      setClosingHabit(id);
      setExpandedHabit(null);
    } else {
      setClosingHabit(null);
      setExpandedHabit(id);
    }
  };

  const handleClosingAnimationEnd = (
    e: React.AnimationEvent<HTMLDivElement>,
    habitId: string
  ) => {
    if (e.target !== e.currentTarget || e.animationName !== "slide-up") return;
    setClosingHabit((prev) => (prev === habitId ? null : prev));
  };

  const handleOpenCreate = () => {
    setClosingHabit(null);
    setConfirmDeleteId(null);
    setEditingHabit(null);
    setShowCreatePanel(true);
  };

  const handleCreateHabit = () => {
    if (!newHabitName.trim()) return;
    const tracking: Record<string, HabitStatus> = {};
    for (let i = 34; i >= 0; i--) {
      tracking[getDateStrFrom(todayStr, -i)] = "upcoming";
    }

    addHabit({
      name: newHabitName.trim(),
      emoji: newHabitEmoji,
      color: newHabitColor,
      tracking,
    });

    setNewHabitName("");
    setNewHabitEmoji("📚");
    setNewHabitColor("#94c7a4");
    setShowCreatePanel(false);
  };

  const handleCancelCreate = () => {
    setNewHabitName("");
    setNewHabitEmoji("📚");
    setNewHabitColor("#94c7a4");
    setShowCreatePanel(false);
  };

  const startEditHabit = (habit: Habit) => {
    setClosingHabit(null);
    setConfirmDeleteId(null);
    setShowCreatePanel(false);
    setEditingHabit(habit.id);
    setEditHabitName(habit.name);
    setEditHabitEmoji(habit.emoji);
    setEditHabitColor(habit.color || "#94c7a4");
  };

  const handleEditHabit = () => {
    if (!editHabitName.trim() || !editingHabit) return;
    updateHabit(editingHabit, {
      name: editHabitName.trim(),
      emoji: editHabitEmoji,
      color: editHabitColor,
    });
    setEditingHabit(null);
    setEditHabitName("");
    setEditHabitEmoji("");
    setEditHabitColor("#94c7a4");
  };

  const handleCancelEdit = () => {
    setEditingHabit(null);
    setEditHabitName("");
    setEditHabitEmoji("");
    setEditHabitColor("#94c7a4");
  };

  const handleDeleteHabit = (habitId: string) => {
    deleteHabit(habitId);
    setConfirmDeleteId(null);
    if (expandedHabit === habitId) {
      setExpandedHabit(null);
    }
    if (closingHabit === habitId) {
      setClosingHabit(null);
    }
    if (editingHabit === habitId) {
      handleCancelEdit();
    }
  };

  const renderHabitForm = (
    name: string,
    setName: (v: string) => void,
    emoji: string,
    setEmoji: (v: string) => void,
    color: string,
    setColor: (v: string) => void,
    onSave: () => void,
    onCancel: () => void,
    saveLabel: string
  ) => (
    <div className="space-y-4 rounded-xl border border-[#e5e5e5] bg-[#fafafa] p-5 animate-fade-in">
      <div>
        <label
          htmlFor={nameInputId}
          className="block mb-2 text-[13px] font-medium text-[#555]"
          style={{ letterSpacing: '0.5px' }}
        >
          Habit Name
        </label>
        <input
          id={nameInputId}
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSave();
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancel();
            }
          }}
          placeholder="e.g., Read 20 minutes"
          className="w-full bg-white border border-[#e5e5e5] rounded-lg px-3 py-2 text-[14px] text-[#262626] focus:outline-none focus:ring-1 focus:ring-[#486551] focus:border-[#486551]"
          autoFocus
        />
      </div>
      <div>
        <span
          id={emojiLabelId}
          className="block mb-2 text-[13px] font-medium text-[#555]"
          style={{ letterSpacing: '0.5px' }}
        >
          Emoji
        </span>
        <div role="group" aria-labelledby={emojiLabelId}>
          <EmojiPickerPanel selected={emoji} onSelect={setEmoji} />
        </div>
      </div>
      <div>
        <span
          id={colorLabelId}
          className="block mb-2 text-[13px] font-medium text-[#555]"
          style={{ letterSpacing: '0.5px' }}
        >
          Color
        </span>
        <div role="group" aria-labelledby={colorLabelId}>
          <ColorPicker selected={color} onSelect={setColor} />
        </div>
      </div>
      <div className="flex gap-3 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 px-4 py-2.5 rounded-lg text-[14px] font-medium border border-[#e5e5e5] bg-white text-[#262626] hover:bg-[#f5f5f5] transition-colors"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={!name.trim()}
          className="flex-1 px-4 py-2.5 rounded-lg text-[14px] font-medium text-white bg-[#486551] hover:bg-[#3c5544] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {saveLabel}
        </button>
      </div>
    </div>
  );

  return (
    <div className="page-shell page-shell--centered font-body-main text-text-primary antialiased selection:bg-primary-container selection:text-on-primary-container relative overflow-hidden">
      <main className="page-main page-main--raised flex-1 flex flex-col items-center justify-center z-10">
        <div className="habit-tracker-card w-full flex flex-col overflow-hidden">
          {/* Header (stays pinned while content scrolls) */}
          <header className="habit-tracker-header flex items-center justify-between border-b border-[#e5e5e5] flex-shrink-0">
            <h1 style={{ fontSize: '15px', fontWeight: 600, letterSpacing: '1px', margin: 0, color: '#262626' }}>
              HABIT TRACKER
            </h1>
            {onClose ? (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close habit tracker"
                className="icon-button"
              >
                <span className="material-symbols-outlined icon-action" aria-hidden="true">close</span>
              </button>
            ) : (
              <button
                type="button"
                aria-disabled="true"
                aria-label="Close habit tracker unavailable"
                title="Closing habit tracker is not available yet"
                onClick={(event) => event.preventDefault()}
                className="control-unavailable icon-button"
              >
                <span className="material-symbols-outlined icon-action" aria-hidden="true">close</span>
              </button>
            )}
          </header>

          {/* Scrollable Content */}
          <div className="habit-tracker-body flex-1 min-h-0 overflow-y-auto scrollbar-hide">
            {editingHabit ? (
              <div className="animate-fade-in">
                <p style={{ fontSize: '13px', color: '#858585', fontWeight: 500, letterSpacing: '1px', margin: '0 0 17px' }}>
                  EDIT HABIT
                </p>
                {renderHabitForm(
                  editHabitName,
                  setEditHabitName,
                  editHabitEmoji,
                  setEditHabitEmoji,
                  editHabitColor,
                  setEditHabitColor,
                  handleEditHabit,
                  handleCancelEdit,
                  "Save"
                )}
              </div>
            ) : !showCreatePanel ? (
              <>
                <p style={{ fontSize: '13px', color: '#858585', fontWeight: 500, letterSpacing: '1px', margin: '0 0 14px' }}>
                  THIS WEEK
                </p>

                {habits.length === 0 ? (
                  <div className="text-center py-12" style={{ color: '#858585' }}>
                    <p style={{ fontSize: '14px' }}>No habits yet. Click &quot;Add habit&quot; to create one.</p>
                  </div>
                ) : (
                  <>
                    {/* Rolling 7-day weekday labels aligned to the dot grid */}
                    <div className="habit-tracker-week-header" aria-hidden="true">
                      <div />
                      <div className="habit-tracker-dots-grid text-center">
                        {weeklyDates.map((dateStr) => {
                          const isToday = dateStr === todayStr;
                          return (
                            <span
                              key={dateStr}
                              title={isToday ? `${getDayLabel(dateStr)} (today)` : getDayLabel(dateStr)}
                              style={{
                                fontSize: '12px',
                                fontWeight: isToday ? 600 : 500,
                                color: isToday ? '#262626' : '#777',
                              }}
                            >
                              {getWeekdayInitial(dateStr)}
                            </span>
                          );
                        })}
                      </div>
                      <div className="w-6" />
                    </div>

                    <div>
                      {habits.map((habit) => {
                        const isExpanded = expandedHabit === habit.id;
                        const isClosing = closingHabit === habit.id;
                        const isConfirmingDelete = confirmDeleteId === habit.id;
                        const habitColor = habit.color || "#94c7a4";
                        const panelId = `${formIdPrefix}-panel-${habit.id}`;
                        const streak = getStreakCount(habit.tracking, todayStr);

                        return (
                          <div key={habit.id} className="relative" style={{ borderBottom: '1px solid #e5e5e5' }}>
                            {/* Habit row */}
                            <div className="habit-tracker-row">
                              {/* Icon + Name */}
                              <div className="habit-tracker-info flex items-center flex-1 min-w-0">
                                <div
                                  className="habit-tracker-emoji flex-shrink-0 flex items-center justify-center overflow-hidden"
                                  style={{
                                    border: '1px solid #d8d8d8',
                                    borderRadius: '9px',
                                    fontSize: '23px',
                                    color: '#292929',
                                    backgroundColor: '#fafafa',
                                  }}
                                >
                                  <AnimatedEmoji key={habit.emoji} emoji={habit.emoji} size={25} />
                                </div>
                                <div className="min-w-0">
                                  <p className="truncate" style={{ fontSize: '14px', fontWeight: 500, color: '#292929', margin: '0 0 4px' }}>
                                    {habit.name}
                                  </p>
                                  <p style={{ fontSize: '13px', color: '#555', margin: 0 }}>
                                    {streak} day streak
                                  </p>
                                </div>
                              </div>

                              {/* Weekly dots */}
                              <div className="habit-tracker-dots-wrap">
                                <div className="habit-tracker-dots-grid items-center justify-items-center">
                                  {weeklyDates.map((dateStr) => {
                                    const status: HabitStatus = habit.tracking[dateStr] || "upcoming";
                                    const isToday = dateStr === todayStr;
                                    const labelDate = isToday ? `${getDayLabel(dateStr)} (today)` : getDayLabel(dateStr);
                                    return (
                                      <button
                                        key={dateStr}
                                        type="button"
                                        onClick={() => toggleHabitDate(habit.id, dateStr)}
                                        className="habit-tracker-dot-btn group"
                                        title={`${labelDate}: ${status}`}
                                        aria-label={`${habit.name}, ${labelDate}: ${status}`}
                                      >
                                        <span
                                          className="habit-tracker-day-label-mobile"
                                          style={{
                                            fontWeight: isToday ? 600 : 500,
                                            color: isToday ? '#262626' : '#777',
                                          }}
                                          aria-hidden="true"
                                        >
                                          {getWeekdayInitial(dateStr)}
                                        </span>
                                        <span
                                          className="habit-tracker-week-dot transition-transform duration-150 group-hover:scale-110"
                                          style={getStatusCircleStyle(status, habitColor, "#aeb3b0", isToday)}
                                          aria-hidden="true"
                                        />
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              {/* Chevron */}
                              <button
                                type="button"
                                onClick={() => toggleExpand(habit.id)}
                                onKeyDown={(e) => {
                                  if (e.key === "ArrowRight" && !isExpanded) {
                                    e.preventDefault();
                                    toggleExpand(habit.id);
                                  } else if (e.key === "ArrowLeft" && isExpanded) {
                                    e.preventDefault();
                                    toggleExpand(habit.id);
                                  }
                                }}
                                className="habit-tracker-chevron flex items-center justify-center w-6 h-6 flex-shrink-0 rounded-full transition-transform duration-300 ease-out"
                                style={{
                                  fontSize: '22px',
                                  fontWeight: 300,
                                  color: '#292929',
                                  transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
                                }}
                                aria-label={`${isExpanded ? "Collapse" : "Expand"} details for ${habit.name}`}
                                aria-expanded={isExpanded}
                                aria-controls={isExpanded || isClosing ? panelId : undefined}
                              >
                                <span aria-hidden="true">›</span>
                              </button>
                            </div>

                            {/* Expanded monthly dropdown */}
                            {(isExpanded || isClosing) && (
                              <div
                                id={panelId}
                                className={`${isClosing ? 'animate-slide-up' : 'animate-slide-down'} z-10`}
                                style={{ marginTop: '4px', marginBottom: '12px' }}
                                onAnimationEnd={(e) => handleClosingAnimationEnd(e, habit.id)}
                                role="region"
                                aria-label={`Monthly view for ${habit.name}`}
                              >
                                <div className="rounded-xl border border-[#e5e5e5] bg-white overflow-x-auto scrollbar-hide" style={{ borderRadius: '12px', padding: '14px 16px' }}>
                                  <div className="flex items-center justify-between gap-2 mb-3">
                                    <span style={{ fontSize: '11px', fontWeight: 600, letterSpacing: '1.5px', color: '#858585' }}>
                                      THIS MONTH
                                    </span>
                                    <div className="flex items-center gap-1">
                                      {isConfirmingDelete ? (
                                        <div
                                          className="flex items-center gap-1.5"
                                          onKeyDown={(e) => {
                                            if (e.key === "Escape") {
                                              e.preventDefault();
                                              setConfirmDeleteId(null);
                                            }
                                          }}
                                        >
                                          <span style={{ fontSize: '11px', color: '#707070' }}>Delete?</span>
                                          <button
                                            type="button"
                                            onClick={() => setConfirmDeleteId(null)}
                                            className="px-2 py-0.5 rounded text-[11px] font-medium text-[#555] hover:bg-[#f0f0f0] transition-colors"
                                          >
                                            Cancel
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => handleDeleteHabit(habit.id)}
                                            className="px-2 py-0.5 rounded text-[11px] font-medium text-white bg-[#ba1a1a] hover:bg-[#93000a] transition-colors"
                                            aria-label={`Confirm delete ${habit.name}`}
                                          >
                                            Delete
                                          </button>
                                        </div>
                                      ) : (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() => startEditHabit(habit)}
                                            className="p-1 rounded-md hover:bg-[#f0f0f0] transition-colors"
                                            aria-label={`Edit ${habit.name}`}
                                            title={`Edit ${habit.name}`}
                                          >
                                            <span className="material-symbols-outlined text-[16px] text-[#707070]" aria-hidden="true">edit</span>
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setConfirmDeleteId(habit.id)}
                                            className="p-1 rounded-md hover:bg-[#f0f0f0] transition-colors"
                                            aria-label={`Delete ${habit.name}`}
                                            title={`Delete ${habit.name}`}
                                          >
                                            <span className="material-symbols-outlined text-[16px] text-[#707070]" aria-hidden="true">delete</span>
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  </div>

                                  <div>
                                    <div className="habit-tracker-month-grid w-max">
                                      {WEEKDAY_INITIALS.map((d, i) => (
                                        <div
                                          key={i}
                                          className="flex items-center justify-center"
                                          style={{ fontSize: '9px', fontWeight: 600, color: '#999', letterSpacing: '0.5px', height: '14px' }}
                                          aria-hidden="true"
                                        >
                                          {d}
                                        </div>
                                      ))}
                                      {Array.from({ length: monthlyStartOffset }, (_, i) => (
                                        <div key={`spacer-${i}`} aria-hidden="true" />
                                      ))}
                                      {monthlyDates.map((dateStr) => {
                                        const status: HabitStatus = habit.tracking[dateStr] || "upcoming";
                                        const isToday = dateStr === todayStr;
                                        const labelDate = isToday ? `${getMonthDayLabel(dateStr)} (today)` : getMonthDayLabel(dateStr);
                                        return (
                                          <button
                                            key={dateStr}
                                            type="button"
                                            onClick={() => toggleHabitDate(habit.id, dateStr)}
                                            className="habit-tracker-month-dot-btn group"
                                            aria-label={`${habit.name}, ${labelDate}: ${status}`}
                                            title={`${labelDate}: ${status}`}
                                          >
                                            <span
                                              className="habit-tracker-month-dot transition-transform duration-150 group-hover:scale-125"
                                              style={getStatusCircleStyle(status, habitColor, "#d4d4d4", isToday)}
                                              aria-hidden="true"
                                            />
                                          </button>
                                        );
                                      })}
                                    </div>
                                    {/* Legend */}
                                    <div className="flex flex-wrap items-center gap-3 mt-3 pt-2.5 border-t border-[#f0f0f0]">
                                      <div className="flex items-center gap-1.5">
                                        <div style={{ width: '8px', height: '8px', borderRadius: '50%', border: `2px solid ${habitColor}`, backgroundColor: habitColor }} aria-hidden="true" />
                                        <span style={{ fontSize: '10px', color: '#777' }}>Done</span>
                                      </div>
                                      <div className="flex items-center gap-1.5">
                                        <div style={{ width: '8px', height: '8px', borderRadius: '50%', border: '2px solid #c9c9c9', backgroundColor: '#f0f0f0' }} aria-hidden="true" />
                                        <span style={{ fontSize: '10px', color: '#777' }}>Missed</span>
                                      </div>
                                      <div className="flex items-center gap-1.5">
                                        <div style={{ width: '8px', height: '8px', borderRadius: '50%', border: '2px solid #d4d4d4', backgroundColor: 'transparent' }} aria-hidden="true" />
                                        <span style={{ fontSize: '10px', color: '#777' }}>Upcoming</span>
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}

                {/* Add habit button */}
                <div style={{ marginTop: '14px' }}>
                  <button
                    type="button"
                    onClick={handleOpenCreate}
                    className="flex items-center gap-3 transition-colors duration-150 cursor-pointer group rounded-lg hover:bg-[#f0f0f0]"
                    style={{ height: '50px', paddingInline: '12px', fontSize: '14px', color: '#292929' }}
                    aria-label="Add new habit"
                  >
                    <span
                      className="transition-transform duration-200 group-hover:rotate-90 group-hover:scale-110"
                      style={{ fontSize: '27px', fontWeight: 300, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', width: '24px', height: '24px' }}
                      aria-hidden="true"
                    >
                      +
                    </span>
                    <span style={{ fontWeight: 500 }}>Add habit</span>
                  </button>
                </div>
              </>
            ) : (
              <div className="animate-fade-in">
                <p style={{ fontSize: '13px', color: '#858585', fontWeight: 500, letterSpacing: '1px', margin: '0 0 17px' }}>
                  NEW HABIT
                </p>
                {renderHabitForm(
                  newHabitName,
                  setNewHabitName,
                  newHabitEmoji,
                  setNewHabitEmoji,
                  newHabitColor,
                  setNewHabitColor,
                  handleCreateHabit,
                  handleCancelCreate,
                  "Create"
                )}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
