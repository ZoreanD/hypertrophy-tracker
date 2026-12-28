'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  assignRoutineToDay,
  removeRoutineFromDay,
  moveScheduledWorkout,
  assignCardioRoutineToDay,
  removeCardioRoutineFromDay,
} from '../actions/calendar';
import { startWorkout } from '../actions/workout-session';
import { deleteCardioActivity } from '../actions/health-connect';
import {
  formatSportLabel,
  formatMiles,
  formatPacePerMile,
  formatCardioDuration,
} from '../../lib/healthConnect';

type ScheduledItem = {
  id: string;
  date: string;
  routineId: string;
  routineName: string;
  routineFocus: string;
  completedWorkoutId?: string | null;
};

type CompletedWorkoutItem = {
  id: string;
  date: string;
  focus: string;
  durationMins: number;
  isAdHoc: boolean;
};

type CardioItem = {
  id: string;
  date: string;
  sportType: string;
  title: string | null;
  durationSecs: number;
  distanceMeters: number | null;
  activeCalories: number | null;
  avgHeartRate: number | null;
};

type ScheduledCardioItem = {
  id: string;
  date: string;
  cardioRoutineId: string;
  routineName: string;
  intensityZone: string;
};

type CardioRoutineOption = {
  id: string;
  name: string;
  intensityZone: string;
};

type Routine = {
  id: string;
  name: string;
  focus: string;
};

const FOCUS_COLORS: Record<string, string> = {
  Push: 'bg-blue-900/60 text-blue-300 border-blue-700',
  Pull: 'bg-purple-900/60 text-purple-300 border-purple-700',
  Legs: 'bg-green-900/60 text-green-300 border-green-700',
  Upper: 'bg-cyan-900/60 text-cyan-300 border-cyan-700',
  Lower: 'bg-teal-900/60 text-teal-300 border-teal-700',
  Fullbody: 'bg-yellow-900/60 text-yellow-300 border-yellow-700',
  Chest: 'bg-red-900/60 text-red-300 border-red-700',
  Back: 'bg-indigo-900/60 text-indigo-300 border-indigo-700',
  Shoulders: 'bg-orange-900/60 text-orange-300 border-orange-700',
  Arms: 'bg-pink-900/60 text-pink-300 border-pink-700',
  Core: 'bg-lime-900/60 text-lime-300 border-lime-700',
  Cardio: 'bg-rose-900/60 text-rose-300 border-rose-700',
};

// Base hue per focus (exposed as --chip on the chip). The dark themes use the
// Tailwind classes above unchanged; light themes recolor from this hue (see
// globals.css .cal-chip) so chips stay readable on a light background.
const FOCUS_HUE: Record<string, string> = {
  Push: '#3b82f6', Pull: '#a855f7', Legs: '#22c55e', Upper: '#06b6d4',
  Lower: '#14b8a6', Fullbody: '#eab308', Chest: '#ef4444', Back: '#6366f1',
  Shoulders: '#f97316', Arms: '#ec4899', Core: '#84cc16', Cardio: '#f43f5e',
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

export default function CalendarView({
  year,
  month,
  scheduled = [],
  unscheduledCompleted = [],
  cardioActivities = [],
  scheduledCardio = [],
  cardioRoutines = [],
  routines = [],
}: {
  year: number;
  month: number;
  scheduled: ScheduledItem[];
  unscheduledCompleted?: CompletedWorkoutItem[];
  cardioActivities?: CardioItem[];
  scheduledCardio?: ScheduledCardioItem[];
  cardioRoutines?: CardioRoutineOption[];
  routines: Routine[];
}) {
  const router = useRouter();
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedRoutineId, setSelectedRoutineId] = useState<string>('');
  const [selectedCardioRoutineId, setSelectedCardioRoutineId] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const [movingItem, setMovingItem] = useState<ScheduledItem | null>(null);

  const firstDay = new Date(year, month - 1, 1).getDay();
  const daysInMonth = new Date(year, month, 0).getDate();
  // Browser-local calendar day, resolved AFTER mount. A client component is
  // still server-rendered, so computing this inline would use the server's
  // timezone and React would not correct it on hydration — highlighting the
  // wrong cell and warning about a hydration mismatch. Empty on the first paint
  // (no cell highlighted), then filled in with the device's real day, which is
  // also what the `isPast` check below uses.
  const [today, setToday] = useState('');
  useEffect(() => { setToday(new Date().toLocaleDateString('en-CA')); }, []);

  const scheduledByDate: Record<string, ScheduledItem[]> = {};
  scheduled.forEach((s) => {
    const dateKey = s.date.split('T')[0];
    if (!scheduledByDate[dateKey]) scheduledByDate[dateKey] = [];
    scheduledByDate[dateKey].push(s);
  });

  const unscheduledByDate: Record<string, CompletedWorkoutItem[]> = {};
  unscheduledCompleted.forEach((w) => {
    const dateKey = w.date.split('T')[0];
    if (!unscheduledByDate[dateKey]) unscheduledByDate[dateKey] = [];
    unscheduledByDate[dateKey].push(w);
  });

  const cardioByDate: Record<string, CardioItem[]> = {};
  cardioActivities.forEach((c) => {
    const dateKey = c.date.split('T')[0];
    if (!cardioByDate[dateKey]) cardioByDate[dateKey] = [];
    cardioByDate[dateKey].push(c);
  });

  const scheduledCardioByDate: Record<string, ScheduledCardioItem[]> = {};
  scheduledCardio.forEach((sc) => {
    const dateKey = sc.date.split('T')[0];
    if (!scheduledCardioByDate[dateKey]) scheduledCardioByDate[dateKey] = [];
    scheduledCardioByDate[dateKey].push(sc);
  });

  function getDateString(day: number) {
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  // Navigate by pushing the target month into the URL so the server refetches
  // that month's scheduled + completed workouts.
  function goToMonth(y: number, m: number) {
    setSelectedDate(null);
    setMovingItem(null);
    router.push(`/calendar?year=${y}&month=${m}`);
  }

  function prevMonth() {
    if (month === 1) goToMonth(year - 1, 12);
    else goToMonth(year, month - 1);
  }

  function nextMonth() {
    if (month === 12) goToMonth(year + 1, 1);
    else goToMonth(year, month + 1);
  }

  function handleDayClick(dateStr: string) {
    setSelectedDate(dateStr === selectedDate ? null : dateStr);
    setSelectedRoutineId(routines[0]?.id ?? '');
    setSelectedCardioRoutineId(cardioRoutines[0]?.id ?? '');
    setMovingItem(null);
  }

  async function handleAssign() {
    if (!selectedDate || !selectedRoutineId) return;
    setIsLoading(true);
    await assignRoutineToDay(selectedRoutineId, selectedDate);
    setIsLoading(false);
    setSelectedDate(null);
    router.refresh();
  }

  async function handleRemove(scheduledId: string) {
    setIsLoading(true);
    await removeRoutineFromDay(scheduledId);
    setIsLoading(false);
    router.refresh();
  }

  async function handleStart(item: ScheduledItem) {
    const result = await startWorkout(item.routineId, selectedDate!);
    if (result.success && result.workoutId) {
      router.push(`/workout/${result.workoutId}`);
    }
  }

  async function handleMove(itemId: string, newDate: string) {
    setIsLoading(true);
    await moveScheduledWorkout(itemId, newDate);
    setMovingItem(null);
    setSelectedDate(null);
    setIsLoading(false);
    router.refresh();
  }

  async function handleRemoveCardio(activityId: string) {
    setIsLoading(true);
    await deleteCardioActivity(activityId);
    setIsLoading(false);
    router.refresh();
  }

  async function handleAssignCardio() {
    if (!selectedDate || !selectedCardioRoutineId) return;
    setIsLoading(true);
    await assignCardioRoutineToDay(selectedCardioRoutineId, selectedDate);
    setIsLoading(false);
    router.refresh();
  }

  async function handleRemoveScheduledCardio(id: string) {
    setIsLoading(true);
    await removeCardioRoutineFromDay(id);
    setIsLoading(false);
    router.refresh();
  }

  const selectedItems = selectedDate ? (scheduledByDate[selectedDate] ?? []) : [];
  const selectedUnscheduled = selectedDate ? (unscheduledByDate[selectedDate] ?? []) : [];
  const selectedCardio = selectedDate ? (cardioByDate[selectedDate] ?? []) : [];
  const selectedScheduledCardio = selectedDate ? (scheduledCardioByDate[selectedDate] ?? []) : [];

  return (
    <div className="space-y-6">

      {/* Month navigation */}
      <div className="flex items-center justify-between">
        <button
          onClick={prevMonth}
          className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:border-zinc-500"
        >
          ← Prev
        </button>
        <div className="flex flex-col items-center gap-1">
          <h2 className="text-xl font-bold text-white">
            {MONTHS[month - 1]} {year}
          </h2>
          {(() => {
            const nowD = new Date();
            const isCurrent = year === nowD.getFullYear() && month === nowD.getMonth() + 1;
            return isCurrent ? null : (
              <button
                onClick={() => goToMonth(nowD.getFullYear(), nowD.getMonth() + 1)}
                className="text-xs text-emerald-400 hover:underline"
              >
                Jump to today
              </button>
            );
          })()}
        </div>
        <button
          onClick={nextMonth}
          className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:border-zinc-500"
        >
          Next →
        </button>
      </div>

      {/* Day headers */}
      <div className="grid grid-cols-7 gap-1">
        {DAYS.map((d) => (
          <div key={d} className="py-2 text-center text-xs font-medium text-zinc-500">
            {d}
          </div>
        ))}

        {/* Empty cells before first day */}
        {Array.from({ length: firstDay }).map((_, i) => (
          <div key={`empty-${i}`} />
        ))}

        {/* Day cells */}
        {Array.from({ length: daysInMonth }).map((_, i) => {
          const day = i + 1;
          const dateStr = getDateString(day);
          const items = scheduledByDate[dateStr] ?? [];
          const adHocItems = unscheduledByDate[dateStr] ?? [];
          const cardioItems = cardioByDate[dateStr] ?? [];
          const schedCardioItems = scheduledCardioByDate[dateStr] ?? [];
          const isToday = dateStr === today;
          const isSelected = dateStr === selectedDate;
          // `green` is intentionally un-themed, so completed days read green in
          // every theme (the accent emerald turns gold in the ffxiv themes).
          const hasCompleted = items.some((it) => it.completedWorkoutId) || adHocItems.length > 0 || cardioItems.length > 0;
          const allChips = [
            ...items.map((item) => ({
              key: item.id,
              label: item.routineFocus || item.routineName,
              focus: item.routineFocus,
            })),
            ...schedCardioItems.map((sc) => ({
              key: `sc-${sc.id}`,
              label: `📅 🏃 ${sc.routineName}`,
              focus: 'Cardio',
            })),
            ...adHocItems.map((w) => ({
              key: w.id,
              label: w.focus || (w.isAdHoc ? 'Ad-hoc' : 'Workout'),
              focus: w.focus,
            })),
            ...cardioItems.map((c) => {
              const mi = c.distanceMeters && c.distanceMeters > 0
                ? `${(c.distanceMeters / 1609.344).toFixed(1)} mi`
                : formatSportLabel(c.sportType);
              return {
                key: c.id,
                label: `🏃 ${mi}`,
                focus: 'Cardio',
              };
            }),
          ];

          return (
            <button
              key={day}
              onClick={() => handleDayClick(dateStr)}
              className={`min-h-[72px] rounded-lg border p-1.5 text-left transition-colors ${
                isSelected
                  ? 'border-emerald-500 bg-emerald-950/30'
                  : hasCompleted
                  ? 'border-green-600 bg-green-950/35'
                  : isToday
                  ? 'border-zinc-500 bg-zinc-800/50'
                  : 'border-zinc-800 bg-zinc-900/30 hover:border-zinc-600'
              }`}
            >
              <span className={`text-xs font-medium ${
                isToday ? 'text-emerald-400' : 'text-zinc-400'
              }`}>
                {day}
              </span>
              <div className="mt-1 space-y-0.5">
                {allChips.slice(0, 2).map((chip) => (
                  <div
                    key={chip.key}
                    style={{ '--chip': FOCUS_HUE[chip.focus] ?? '#71717a' } as React.CSSProperties}
                    className={`cal-chip truncate rounded border px-1 py-0.5 text-xs ${
                      FOCUS_COLORS[chip.focus] ?? 'bg-zinc-800 text-zinc-300 border-zinc-700'
                    }`}
                  >
                    {chip.label}
                  </div>
                ))}
                {allChips.length > 2 && (
                  <div className="text-xs text-zinc-600">+{allChips.length - 2} more</div>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Day detail panel */}
      {selectedDate && (
        <div className="rounded-xl border border-zinc-700 bg-zinc-900 p-5 space-y-4">
          <h3 className="font-semibold text-white">
            {new Date(selectedDate + 'T12:00:00').toLocaleDateString('en-US', {
              weekday: 'long', month: 'long', day: 'numeric',
            })}
          </h3>

          {/* Existing assignments */}
          {selectedItems.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs text-zinc-500">Scheduled</p>
              {selectedItems.map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-zinc-800 bg-zinc-800/50 p-3 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-medium text-white">{item.routineName}</p>
                      <p className="text-xs text-zinc-500">{item.routineFocus}</p>
                    </div>
                    <div className="flex gap-2">
                      {(() => {
                        const itemDateStr = item.date.slice(0, 10);
                        const todayStr = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
                        const isPast = itemDateStr < todayStr;
                        if (item.completedWorkoutId) {
                          return (
                            <button
                              onClick={() => router.push(`/workout/${item.completedWorkoutId}`)}
                              className="rounded-md border border-emerald-700 px-3 py-1 text-xs font-semibold text-emerald-400 hover:bg-emerald-950/40"
                            >
                              View
                            </button>
                          );
                        }
                        if (isPast) {
                          return <span className="text-xs text-zinc-600">Missed</span>;
                        }
                        return (
                          <>
                            <button
                              onClick={() => handleStart(item)}
                              className="rounded-md bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-500"
                            >
                              Start
                            </button>
                            <button
                              onClick={() => setMovingItem(movingItem?.id === item.id ? null : item)}
                              className={`rounded-md border px-3 py-1 text-xs font-semibold ${
                                movingItem?.id === item.id
                                  ? 'border-yellow-600 text-yellow-400'
                                  : 'border-zinc-700 text-zinc-400 hover:border-zinc-500'
                              }`}
                            >
                              {movingItem?.id === item.id ? 'Cancel' : 'Move'}
                            </button>
                            <button
                              onClick={() => handleRemove(item.id)}
                              disabled={isLoading}
                              className="text-xs text-zinc-600 hover:text-red-400"
                            >
                              Remove
                            </button>
                          </>
                        );
                      })()}
                    </div>
                  </div>

                  {/* Move date picker */}
                  {movingItem?.id === item.id && (
                    <div className="rounded-md border border-yellow-700/50 bg-yellow-900/10 p-3 space-y-2">
                      <p className="text-xs text-yellow-400">Pick a new date</p>
                      <input
                        type="date"
                        className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-sm text-white focus:border-yellow-500 focus:outline-none"
                        onChange={async (e) => {
                          if (!e.target.value) return;
                          await handleMove(item.id, e.target.value);
                        }}
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Completed ad-hoc / unscheduled workouts */}
          {selectedUnscheduled.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs text-zinc-500">Logged</p>
              {selectedUnscheduled.map((w) => (
                <div
                  key={w.id}
                  className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-800/50 p-3"
                >
                  <div>
                    <p className="text-sm font-medium text-white">{w.focus || 'Ad-hoc Workout'}</p>
                    <p className="text-xs text-zinc-500">
                      {w.isAdHoc ? 'Ad-hoc' : 'Unscheduled'} · {w.durationMins} min
                    </p>
                  </div>
                  <button
                    onClick={() => router.push(`/workout/${w.id}`)}
                    className="rounded-md border border-emerald-700 px-3 py-1 text-xs font-semibold text-emerald-400 hover:bg-emerald-950/40"
                  >
                    View
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Synced cardio activities (Strava / Health Connect) */}
          {selectedCardio.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs text-zinc-500">Cardio</p>
              {selectedCardio.map((c) => {
                const miles = formatMiles(c.distanceMeters);
                const pace = formatPacePerMile(c.distanceMeters, c.durationSecs);
                const parts = [
                  miles,
                  pace,
                  formatCardioDuration(c.durationSecs),
                  c.avgHeartRate ? `${c.avgHeartRate} bpm` : null,
                  c.activeCalories ? `${Math.round(c.activeCalories)} kcal` : null,
                ].filter(Boolean);
                return (
                  <div
                    key={c.id}
                    className="flex items-center justify-between rounded-lg border border-rose-800/60 bg-rose-950/20 p-3"
                  >
                    <div>
                      <p className="text-sm font-medium text-white">
                        🏃 {c.title ?? formatSportLabel(c.sportType)}
                      </p>
                      <p className="text-xs text-rose-300/80">{parts.join(' · ')}</p>
                    </div>
                    <div className="flex items-center gap-3">
                      <Link
                        href={`/cardio/${c.id}`}
                        className="rounded-md border border-rose-700 px-3 py-1 text-xs font-semibold text-rose-300 hover:bg-rose-950/40"
                      >
                        View details →
                      </Link>
                      <button
                        onClick={() => handleRemoveCardio(c.id)}
                        disabled={isLoading}
                        className="text-xs text-zinc-500 hover:text-red-400 disabled:opacity-50"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Scheduled cardio routines */}
          {selectedScheduledCardio.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs text-zinc-500">Scheduled Cardio</p>
              {selectedScheduledCardio.map((sc) => (
                <div
                  key={sc.id}
                  className="flex items-center justify-between rounded-lg border border-rose-800/60 bg-rose-950/15 p-3"
                >
                  <div>
                    <p className="text-sm font-medium text-white">🏃 {sc.routineName}</p>
                    <p className="text-xs text-rose-300/80">{sc.intensityZone}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <Link
                      href={`/cardio/live?routineId=${sc.cardioRoutineId}`}
                      className="rounded-md bg-rose-600 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-500"
                    >
                      Start Run
                    </Link>
                    <button
                      onClick={() => handleRemoveScheduledCardio(sc.id)}
                      disabled={isLoading}
                      className="text-xs text-zinc-500 hover:text-red-400 disabled:opacity-50"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Assign a cardio routine */}
          {cardioRoutines.length > 0 && (
            <div className="space-y-2 border-t border-zinc-800 pt-3">
              <p className="text-xs text-zinc-500">Assign a cardio routine</p>
              <div className="flex gap-2">
                <select
                  value={selectedCardioRoutineId}
                  onChange={(e) => setSelectedCardioRoutineId(e.target.value)}
                  className="flex-1 rounded-md border border-zinc-700 bg-zinc-950 p-2 text-sm text-white focus:border-rose-500 focus:outline-none"
                >
                  {cardioRoutines.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} — {r.intensityZone}
                    </option>
                  ))}
                </select>
                <button
                  onClick={handleAssignCardio}
                  disabled={isLoading}
                  className="rounded-md bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                >
                  Add
                </button>
              </div>
            </div>
          )}

          {/* Assign a routine */}
          {routines.length > 0 ? (
            <div className="space-y-3">
              <p className="text-xs text-zinc-500">Add a routine</p>
              <select
                value={selectedRoutineId}
                onChange={(e) => setSelectedRoutineId(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
              >
                {routines.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} {r.focus ? `— ${r.focus}` : ''}
                  </option>
                ))}
              </select>
              <button
                onClick={handleAssign}
                disabled={isLoading}
                className="w-full rounded-md bg-emerald-600 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {isLoading ? 'Saving...' : 'Assign to Day'}
              </button>
            </div>
          ) : (
            <p className="text-sm text-zinc-500">
              No routines yet.{' '}
              <a href="/routines/new" className="text-emerald-400 hover:underline">
                Create one first.
              </a>
            </p>
          )}
        </div>
      )}
    </div>
  );
}