'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { importGpxActivity, logManualCardio } from '../actions/cardio';
import {
  createCardioRoutine,
  deleteCardioGoal,
  deleteCardioRoutine,
  saveCardioGoal,
  seedStarterCardioRoutines,
} from '../actions/cardio-goals';
import { formatSportLabel, formatMiles, formatCardioDuration } from '../../lib/healthConnect';
import {
  calculateVdot,
  formatHMS,
  formatPaceSecs,
  METERS_PER_MILE,
  metersToFeet,
  metersToMiles,
  riegelPredictSecs,
  vdotTrainingPaces,
  type RunSegmentType,
} from '../../lib/runningMath';
import {
  assessRaceTaper,
  type CompensatedCardioAllowance,
  type IntensityDistribution,
} from '../../lib/concurrentTraining';

type CardioRow = {
  id: string;
  sportType: string;
  title: string | null;
  date: string;
  startedAt: string;
  durationSecs: number;
  movingSecs: number | null;
  elapsedSecs: number | null;
  distanceMeters: number | null;
  avgPaceSecsPerMi: number | null;
  gapSecsPerMi: number | null;
  elevationGainM: number | null;
  netCalories: number | null;
  activeCalories: number | null;
  avgHeartRate: number | null;
  intensityZone: string | null;
  trainingState: string;
  source: string | null;
  segmentCount: number;
};

type CardioGoalRow = {
  id: string;
  goalType: string;
  title: string;
  targetDistanceM: number | null;
  targetDurationSecs: number | null;
  targetWeeklyMiles: number | null;
  targetDate: string | null;
  priorityMode: string;
  benchmarkVdot: number | null;
  isActive: boolean;
};

type CardioRoutineRow = {
  id: string;
  name: string;
  sportType: string;
  intensityZone: string;
  weeklyFrequency: number;
  warmupNotes: string | null;
  cooldownNotes: string | null;
  notes: string | null;
  steps: Array<{ label: string; targetMiles?: number | null; targetMins?: number | null; zone?: string }>;
};

type CardioStats = {
  weekMiles: number;
  weekSessions: number;
  longest30dMiles: number;
  safeCapMiles: number | null;
  intensityDist: IntensityDistribution;
  tdeeAllowance: CompensatedCardioAllowance;
};

type DraftSegment = {
  type: RunSegmentType;
  label: string;
  distanceMiles: string;
  minutes: string;
  seconds: string;
};

const ZONE_OPTIONS = [
  { value: '', label: 'Untagged' },
  { value: 'EASY', label: 'Easy / Zone 2' },
  { value: 'RECOVERY', label: 'Recovery' },
  { value: 'MARATHON', label: 'Marathon Pace' },
  { value: 'THRESHOLD', label: 'Threshold / Tempo' },
  { value: 'INTERVAL', label: 'Interval (VO₂max)' },
  { value: 'REPETITION', label: 'Repetition / Strides' },
  { value: 'RACE', label: 'Race / Time Trial' },
];

const ZONE_BADGE: Record<string, string> = {
  EASY: 'bg-emerald-950/60 text-emerald-300 border-emerald-800/70',
  RECOVERY: 'bg-teal-950/60 text-teal-300 border-teal-800/70',
  MARATHON: 'bg-blue-950/60 text-blue-300 border-blue-800/70',
  THRESHOLD: 'bg-amber-950/60 text-amber-300 border-amber-800/70',
  INTERVAL: 'bg-orange-950/60 text-orange-300 border-orange-800/70',
  REPETITION: 'bg-purple-950/60 text-purple-300 border-purple-800/70',
  RACE: 'bg-rose-950/60 text-rose-300 border-rose-800/70',
};

const DISTANCE_PRESETS = [
  { key: '1mi', label: '1 Mile', meters: METERS_PER_MILE },
  { key: '5k', label: '5K (3.11 mi)', meters: 5000 },
  { key: '10k', label: '10K (6.21 mi)', meters: 10000 },
  { key: 'hm', label: 'Half Marathon', meters: 21097.5 },
  { key: 'fm', label: 'Marathon', meters: 42195 },
];

const PRIORITY_LABELS: Record<string, string> = {
  HYPERTROPHY_FIRST: 'Hypertrophy First',
  BALANCED: 'Balanced',
  RUNNING_FIRST: 'Running First',
};

export default function CardioHubClient({
  todayStr,
  stats,
  activities,
  goals = [],
  routines = [],
  bestBenchmark = null,
}: {
  todayStr: string;
  stats: CardioStats;
  activities: CardioRow[];
  goals?: CardioGoalRow[];
  routines?: CardioRoutineRow[];
  bestBenchmark?: { distanceMeters: number; durationSecs: number; vdot: number; title: string } | null;
}) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [tab, setTab] = useState<'overview' | 'goals' | 'routines'>('overview');
  const [gpxZone, setGpxZone] = useState('EASY');
  const [importing, setImporting] = useState(false);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [hasActiveLiveRun, setHasActiveLiveRun] = useState(false);

  // Manual logger state
  const [showManual, setShowManual] = useState(false);
  const [manualSport, setManualSport] = useState('RUNNING');
  const [manualTitle, setManualTitle] = useState('');
  const [manualDate, setManualDate] = useState(todayStr);
  const [manualZone, setManualZone] = useState('EASY');
  const [manualState, setManualState] = useState('NORMAL');
  const [manualRpe, setManualRpe] = useState('');
  const [manualNotes, setManualNotes] = useState('');
  const [segments, setSegments] = useState<DraftSegment[]>([
    { type: 'WORK', label: 'Working Run', distanceMiles: '3.0', minutes: '27', seconds: '00' },
  ]);
  const [savingManual, setSavingManual] = useState(false);

  // Goal form state
  const [goalType, setGoalType] = useState<'RACE_TIME' | 'WEEKLY_MILEAGE' | 'PACE_TARGET'>('RACE_TIME');
  const [goalTitle, setGoalTitle] = useState('');
  const [goalPreset, setGoalPreset] = useState('5k');
  const [goalCustomMiles, setGoalCustomMiles] = useState('3.11');
  const [goalTimeMin, setGoalTimeMin] = useState('25');
  const [goalTimeSec, setGoalTimeSec] = useState('00');
  const [goalWeeklyMiles, setGoalWeeklyMiles] = useState('12');
  const [goalDateStr, setGoalDateStr] = useState('');
  const [goalPriority, setGoalPriority] = useState<'HYPERTROPHY_FIRST' | 'BALANCED' | 'RUNNING_FIRST'>('HYPERTROPHY_FIRST');
  const [savingGoal, setSavingGoal] = useState(false);

  // VDOT Calculator state
  const [calcDistKey, setCalcDistKey] = useState('5k');
  const [calcMin, setCalcMin] = useState(
    bestBenchmark ? String(Math.floor(bestBenchmark.durationSecs / 60)) : '25',
  );
  const [calcSec, setCalcSec] = useState(
    bestBenchmark ? String(Math.round(bestBenchmark.durationSecs % 60)).padStart(2, '0') : '00',
  );
  const [calcCustomDistM, setCalcCustomDistM] = useState(
    bestBenchmark ? String(Math.round(bestBenchmark.distanceMeters)) : '5000',
  );

  // Routine builder state
  const [showRoutineForm, setShowRoutineForm] = useState(false);
  const [rtName, setRtName] = useState('');
  const [rtSport, setRtSport] = useState('RUNNING');
  const [rtZone, setRtZone] = useState('EASY');
  const [rtFreq, setRtFreq] = useState('2');
  const [rtWarmup, setRtWarmup] = useState('');
  const [rtCooldown, setRtCooldown] = useState('');
  const [rtNotes, setRtNotes] = useState('');
  const [rtStepLabel, setRtStepLabel] = useState('Easy aerobic run');
  const [rtStepMiles, setRtStepMiles] = useState('3.0');
  const [rtStepMins, setRtStepMins] = useState('30');
  const [savingRoutine, setSavingRoutine] = useState(false);
  const [seedingRoutines, setSeedingRoutines] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem('zh-active-run-v1');
      if (raw) {
        const parsed = JSON.parse(raw) as { status?: string };
        if (parsed?.status && parsed.status !== 'idle' && parsed.status !== 'countdown') {
          setHasActiveLiveRun(true);
        }
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const activeGoal = goals.find((g) => g.isActive) ?? null;
  const activeTaper = useMemo(
    () => assessRaceTaper(activeGoal?.targetDate ? new Date(activeGoal.targetDate) : null),
    [activeGoal],
  );

  const vdotCalcResult = useMemo(() => {
    const preset = DISTANCE_PRESETS.find((d) => d.key === calcDistKey);
    const distM = calcDistKey === 'custom' ? Number(calcCustomDistM) || 0 : preset?.meters ?? 5000;
    const secs = (Number(calcMin) || 0) * 60 + (Number(calcSec) || 0);
    const vdot = calculateVdot(distM, secs);
    if (vdot == null) return null;
    return {
      vdot,
      distM,
      secs,
      zones: vdotTrainingPaces(vdot),
      preds: {
        oneMi: riegelPredictSecs(distM, secs, METERS_PER_MILE),
        fiveK: riegelPredictSecs(distM, secs, 5000),
        tenK: riegelPredictSecs(distM, secs, 10000),
        half: riegelPredictSecs(distM, secs, 21097.5),
        full: riegelPredictSecs(distM, secs, 42195),
      },
    };
  }, [calcDistKey, calcCustomDistM, calcMin, calcSec]);

  async function handleGpxChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setToast(null);
    setImporting(true);
    try {
      const text = await file.text();
      const res = await importGpxActivity(text, { intensityZone: gpxZone || undefined });
      if (!res.success) {
        setToast({ kind: 'err', text: res.error });
        return;
      }
      setToast({ kind: 'ok', text: res.summary });
      router.push(`/cardio/${res.activityId}`);
    } catch (err) {
      setToast({ kind: 'err', text: err instanceof Error ? err.message : 'GPX import failed' });
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  function addSegment(type: RunSegmentType = 'WORK') {
    setSegments((prev) => [
      ...prev,
      {
        type,
        label: type === 'WARMUP' ? 'Warm-up' : type === 'COOLDOWN' ? 'Cool-down' : type === 'RECOVERY' ? 'Recovery' : `Leg ${prev.filter((s) => s.type === 'WORK').length + 1}`,
        distanceMiles: '',
        minutes: '',
        seconds: '00',
      },
    ]);
  }

  function updateSegment(idx: number, patch: Partial<DraftSegment>) {
    setSegments((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  }

  function removeSegment(idx: number) {
    setSegments((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));
  }

  async function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    setToast(null);
    setSavingManual(true);
    try {
      const parsedSegs = segments.map((s) => ({
        type: s.type,
        label: s.label.trim() || undefined,
        distanceMiles: Number(s.distanceMiles) || 0,
        durationSecs: Math.max(0, Math.round((Number(s.minutes) || 0) * 60 + (Number(s.seconds) || 0))),
      }));

      const res = await logManualCardio({
        sportType: manualSport,
        title: manualTitle || undefined,
        dateStr: manualDate,
        intensityZone: manualZone || undefined,
        trainingState: manualState,
        rpe: manualRpe ? Number(manualRpe) : null,
        notes: manualNotes || undefined,
        segments: parsedSegs,
      });

      if (!res.success) {
        setToast({ kind: 'err', text: res.error });
        return;
      }
      setToast({ kind: 'ok', text: 'Cardio session saved.' });
      setShowManual(false);
      router.push(`/cardio/${res.activityId}`);
    } finally {
      setSavingManual(false);
    }
  }

  async function handleSaveGoal(e: React.FormEvent) {
    e.preventDefault();
    setToast(null);
    setSavingGoal(true);
    try {
      const preset = DISTANCE_PRESETS.find((d) => d.key === goalPreset);
      const targetDistanceM = goalType === 'WEEKLY_MILEAGE'
        ? null
        : goalPreset === 'custom'
          ? (Number(goalCustomMiles) || 0) * METERS_PER_MILE
          : preset?.meters ?? 5000;
      const targetDurationSecs = goalType === 'WEEKLY_MILEAGE'
        ? null
        : (Number(goalTimeMin) || 0) * 60 + (Number(goalTimeSec) || 0);
      const defaultTitle =
        goalType === 'WEEKLY_MILEAGE'
          ? `${goalWeeklyMiles} mi / week`
          : `${preset?.label ?? `${goalCustomMiles} mi`} Target`;

      const res = await saveCardioGoal({
        goalType,
        title: goalTitle.trim() || defaultTitle,
        targetDistanceM,
        targetDurationSecs: targetDurationSecs && targetDurationSecs > 0 ? targetDurationSecs : null,
        targetWeeklyMiles: goalType === 'WEEKLY_MILEAGE' ? Number(goalWeeklyMiles) || null : null,
        targetDateStr: goalDateStr || null,
        priorityMode: goalPriority,
        benchmarkVdot: vdotCalcResult?.vdot ?? null,
      });
      if (!res.success) {
        setToast({ kind: 'err', text: res.error });
        return;
      }
      setToast({ kind: 'ok', text: 'Running goal saved and linked to Live Run audio cues!' });
      setGoalTitle('');
      router.refresh();
    } finally {
      setSavingGoal(false);
    }
  }

  async function handleDeleteGoal(goalId: string) {
    if (!confirm('Remove this running goal?')) return;
    const res = await deleteCardioGoal(goalId);
    if (res.success) router.refresh();
  }

  async function handleSeedRoutines() {
    setSeedingRoutines(true);
    setToast(null);
    const res = await seedStarterCardioRoutines();
    setSeedingRoutines(false);
    if (!res.success) {
      setToast({ kind: 'err', text: res.error });
      return;
    }
    setToast({
      kind: 'ok',
      text: res.createdCount > 0
        ? `Added ${res.createdCount} starter cardio routine${res.createdCount !== 1 ? 's' : ''}.`
        : 'All starter routines are already added.',
    });
    router.refresh();
  }

  async function handleCreateRoutine(e: React.FormEvent) {
    e.preventDefault();
    setSavingRoutine(true);
    setToast(null);
    const res = await createCardioRoutine({
      name: rtName,
      sportType: rtSport,
      intensityZone: rtZone,
      weeklyFrequency: Number(rtFreq) || 1,
      warmupNotes: rtWarmup,
      cooldownNotes: rtCooldown,
      notes: rtNotes,
      steps: [
        {
          label: rtStepLabel,
          targetMiles: rtStepMiles ? Number(rtStepMiles) : null,
          targetMins: rtStepMins ? Number(rtStepMins) : null,
          zone: rtZone,
        },
      ],
    });
    setSavingRoutine(false);
    if (!res.success) {
      setToast({ kind: 'err', text: res.error });
      return;
    }
    setToast({ kind: 'ok', text: 'Cardio routine created.' });
    setShowRoutineForm(false);
    setRtName('');
    router.refresh();
  }

  async function handleDeleteRoutine(routineId: string) {
    if (!confirm('Delete this cardio routine?')) return;
    const res = await deleteCardioRoutine(routineId);
    if (res.success) router.refresh();
  }

  return (
    <div className="space-y-6">
      {hasActiveLiveRun && (
        <Link
          href="/cardio/live"
          className="flex items-center justify-between rounded-xl border border-emerald-600/80 bg-emerald-950/40 px-4 py-3 text-sm font-semibold text-emerald-200 hover:bg-emerald-950/70 transition"
        >
          <span>🟢 Live run in progress — Resume</span>
          <span>→</span>
        </Link>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-zinc-800 pb-3">
        {[
          { key: 'overview', label: 'Runs & Overview' },
          { key: 'goals', label: 'Goals & VDOT' },
          { key: 'routines', label: `Routines${routines.length > 0 ? ` (${routines.length})` : ''}` },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => { setTab(t.key as typeof tab); setToast(null); }}
            className={`rounded-lg px-4 py-2 text-sm font-semibold transition ${
              tab === t.key
                ? 'bg-rose-600 text-white'
                : 'border border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-600 hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {toast && (
        <div
          className={`rounded-md border px-3 py-2 text-sm ${
            toast.kind === 'ok'
              ? 'border-emerald-700 bg-emerald-950/40 text-emerald-300'
              : 'border-red-700 bg-red-950/40 text-red-300'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* ── TAB 1: RUNS & OVERVIEW ──────────────────────────────────────────── */}
      {tab === 'overview' && (
        <div className="space-y-8">
          {activeGoal && (
            <div className="rounded-xl border border-emerald-800/60 bg-emerald-950/15 p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs text-emerald-400 font-semibold uppercase tracking-wide">
                  Active Running Goal · {PRIORITY_LABELS[activeGoal.priorityMode] ?? activeGoal.priorityMode}
                </p>
                <p className="text-lg font-bold text-white mt-0.5">
                  {activeGoal.title}
                  {activeGoal.targetDistanceM ? ` · ${metersToMiles(activeGoal.targetDistanceM).toFixed(2)} mi` : ''}
                  {activeGoal.targetDurationSecs ? ` in ${formatHMS(activeGoal.targetDurationSecs)}` : ''}
                  {activeGoal.targetWeeklyMiles ? ` · ${activeGoal.targetWeeklyMiles} mi/wk` : ''}
                </p>
                {activeTaper.inTaperWindow && (
                  <p className="mt-1 text-xs text-amber-300">
                    ⏳ Race Taper Window ({activeTaper.daysUntilRace}d out): cut volume {activeTaper.volumeCutPct}, keep intensity sharp (Bosquet 2007).
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setTab('goals')}
                className="rounded-md border border-emerald-700 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-950/40"
              >
                Edit Goal
              </button>
            </div>
          )}

          {/* Stats Strip */}
          <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-5">
              <p className="text-xs font-medium text-zinc-400">7-Day Volume</p>
              <p className="mt-2 text-3xl font-bold text-white">
                {stats.weekMiles.toFixed(1)}
                <span className="ml-1 text-base font-normal text-zinc-500">mi</span>
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                {stats.weekSessions} session{stats.weekSessions !== 1 ? 's' : ''} logged
              </p>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-5">
              <p className="text-xs font-medium text-zinc-400" title="Frandsen et al. (2025, BJSM): single-run spikes >10% above your 30-day max drive overuse injuries (+64% hazard).">
                Safe Long-Run Cap (30d)
              </p>
              <p className="mt-2 text-3xl font-bold text-rose-300">
                {stats.safeCapMiles != null ? stats.safeCapMiles.toFixed(2) : '—'}
                {stats.safeCapMiles != null && (
                  <span className="ml-1 text-base font-normal text-zinc-500">mi</span>
                )}
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                {stats.longest30dMiles > 0
                  ? `Longest: ${stats.longest30dMiles.toFixed(2)} mi (+10% cap)`
                  : 'Log a run to set baseline'}
              </p>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-5">
              <p className="text-xs font-medium text-zinc-400" title="Seiler (2010): ~80% Easy/Zone 2, ≤20% Threshold/Interval avoids gray-zone leg-day fatigue.">
                80/20 Intensity (28d)
              </p>
              <p className="mt-2 text-3xl font-bold text-white">
                {stats.intensityDist.easyPct + stats.intensityDist.hardPct > 0
                  ? `${stats.intensityDist.easyPct}/${stats.intensityDist.hardPct}`
                  : '—'}
              </p>
              <p className={`mt-1 text-xs ${
                stats.intensityDist.status === 'POLARIZED'
                  ? 'text-emerald-400'
                  : stats.intensityDist.status === 'MODERATE_HEAVY'
                    ? 'text-amber-400'
                    : 'text-zinc-500'
              }`}>
                {stats.intensityDist.status === 'POLARIZED'
                  ? 'Polarized (ideal)'
                  : stats.intensityDist.status === 'MODERATE_HEAVY'
                    ? 'High hard-zone share'
                    : 'Need ≥3 tagged runs'}
              </p>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-5">
              <p className="text-xs font-medium text-zinc-400" title="Pontzer (2016) & Careau (2021): ~28% exercise compensation => 0.72 × daily net cardio kcal.">
                Cardio TDEE Add (14d)
              </p>
              <p className="mt-2 text-3xl font-bold text-emerald-400">
                +{stats.tdeeAllowance.compensatedDailyKcal}
                <span className="ml-1 text-base font-normal text-zinc-500">kcal/d</span>
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                0.72 × {stats.tdeeAllowance.avgDailyNetKcal} net/d · {stats.tdeeAllowance.total14dMiles.toFixed(1)} mi
              </p>
            </div>
          </section>

          {/* Actions */}
          <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  href="/cardio/live"
                  className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-500 transition"
                >
                  + Start Live Run
                </Link>
                <select
                  value={gpxZone}
                  onChange={(e) => setGpxZone(e.target.value)}
                  aria-label="Intensity zone for GPX import"
                  className="rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 focus:border-rose-500 focus:outline-none"
                >
                  {ZONE_OPTIONS.map((z) => (
                    <option key={z.value} value={z.value}>{z.label}</option>
                  ))}
                </select>

                <label className="cursor-pointer rounded-md bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500 transition">
                  {importing ? 'Importing GPX…' : 'Import .gpx File'}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".gpx,application/gpx+xml,text/xml"
                    onChange={handleGpxChange}
                    disabled={importing}
                    className="sr-only"
                  />
                </label>
              </div>

              <button
                type="button"
                onClick={() => setShowManual((v) => !v)}
                className="rounded-md border border-zinc-700 px-4 py-2 text-sm font-semibold text-zinc-200 hover:border-zinc-500 hover:text-white"
              >
                {showManual ? 'Cancel Manual Log' : '+ Log Run / Cardio Manually'}
              </button>
            </div>

            {showManual && (
              <form onSubmit={handleManualSubmit} className="space-y-4 border-t border-zinc-800 pt-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Sport</label>
                    <select
                      value={manualSport}
                      onChange={(e) => setManualSport(e.target.value)}
                      className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                    >
                      <option value="RUNNING">Running</option>
                      <option value="RUNNING_TREADMILL">Treadmill Run</option>
                      <option value="WALKING">Walking</option>
                      <option value="CYCLING">Cycling</option>
                      <option value="HIKING">Hiking</option>
                      <option value="ROWING">Rowing</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Title</label>
                    <input
                      type="text"
                      value={manualTitle}
                      onChange={(e) => setManualTitle(e.target.value)}
                      placeholder="e.g., Morning Split Run"
                      className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Date</label>
                    <input
                      type="date"
                      value={manualDate}
                      onChange={(e) => setManualDate(e.target.value)}
                      className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Intensity Zone</label>
                    <select
                      value={manualZone}
                      onChange={(e) => setManualZone(e.target.value)}
                      className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                    >
                      {ZONE_OPTIONS.map((z) => (
                        <option key={z.value} value={z.value}>{z.label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-medium text-zinc-400">
                      Segments (warm-up/cool-down are excluded from working pace &amp; distance totals)
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => addSegment('WARMUP')} className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:border-zinc-500">
                        + Warm-up
                      </button>
                      <button type="button" onClick={() => addSegment('WORK')} className="rounded border border-rose-700 px-2 py-1 text-xs text-rose-300 hover:bg-rose-950/30">
                        + Working Leg
                      </button>
                      <button type="button" onClick={() => addSegment('COOLDOWN')} className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:border-zinc-500">
                        + Cool-down
                      </button>
                    </div>
                  </div>

                  {segments.map((seg, idx) => (
                    <div
                      key={idx}
                      className="grid gap-2 sm:grid-cols-[120px_1fr_90px_75px_75px_auto] items-end rounded-lg border border-zinc-800 bg-zinc-950/60 p-3"
                    >
                      <div>
                        <label className="block text-[11px] text-zinc-500 mb-1">Type</label>
                        <select
                          value={seg.type}
                          onChange={(e) => updateSegment(idx, { type: e.target.value as RunSegmentType })}
                          className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-white"
                        >
                          <option value="WARMUP">Warm-up</option>
                          <option value="WORK">Working</option>
                          <option value="RECOVERY">Recovery</option>
                          <option value="COOLDOWN">Cool-down</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-500 mb-1">Label</label>
                        <input
                          type="text"
                          value={seg.label}
                          onChange={(e) => updateSegment(idx, { label: e.target.value })}
                          className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-500 mb-1">Miles</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={seg.distanceMiles}
                          onChange={(e) => updateSegment(idx, { distanceMiles: e.target.value })}
                          placeholder="0.00"
                          className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-500 mb-1">Min</label>
                        <input
                          type="number"
                          min="0"
                          value={seg.minutes}
                          onChange={(e) => updateSegment(idx, { minutes: e.target.value })}
                          placeholder="0"
                          className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-500 mb-1">Sec</label>
                        <input
                          type="number"
                          min="0"
                          max="59"
                          value={seg.seconds}
                          onChange={(e) => updateSegment(idx, { seconds: e.target.value })}
                          placeholder="00"
                          className="w-full rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-white"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => removeSegment(idx)}
                        disabled={segments.length === 1}
                        className="pb-1.5 text-xs text-zinc-500 hover:text-red-400 disabled:opacity-30"
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Training State</label>
                    <select
                      value={manualState}
                      onChange={(e) => setManualState(e.target.value)}
                      className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                    >
                      <option value="NORMAL">Normal</option>
                      <option value="DELOAD">Deload (-30–40%)</option>
                      <option value="TAPER">Race Taper</option>
                      <option value="RETURNING">Returning</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">RPE (1–10)</label>
                    <input
                      type="number"
                      min="1"
                      max="10"
                      step="0.5"
                      value={manualRpe}
                      onChange={(e) => setManualRpe(e.target.value)}
                      placeholder="Optional"
                      className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Notes</label>
                    <input
                      type="text"
                      value={manualNotes}
                      onChange={(e) => setManualNotes(e.target.value)}
                      placeholder="Shoes, weather, feel…"
                      className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={savingManual}
                  className="rounded-md bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {savingManual ? 'Saving…' : 'Save Session'}
                </button>
              </form>
            )}
          </section>

          {/* Activity List */}
          <section className="space-y-3">
            <h2 className="text-xl font-semibold text-zinc-200">Recent Sessions (90 days)</h2>
            {activities.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-700 p-8 text-center">
                <p className="text-zinc-400">No cardio sessions yet.</p>
                <p className="mt-1 text-sm text-zinc-500">
                  Start a live run, import a `.gpx` file, or log a session manually above.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {activities.map((a) => {
                  const miles = formatMiles(a.distanceMeters);
                  const pace = formatPaceSecs(a.avgPaceSecsPerMi);
                  const gap = a.gapSecsPerMi && a.avgPaceSecsPerMi && Math.abs(a.gapSecsPerMi - a.avgPaceSecsPerMi) >= 5
                    ? `GAP ${formatPaceSecs(a.gapSecsPerMi)}`
                    : null;
                  const elev = a.elevationGainM && a.elevationGainM >= 3
                    ? `+${metersToFeet(a.elevationGainM)} ft`
                    : null;
                  const meta = [
                    new Date(a.date.slice(0, 10) + 'T12:00:00').toLocaleDateString('en-US', {
                      weekday: 'short', month: 'short', day: 'numeric',
                    }),
                    miles,
                    pace,
                    gap,
                    formatCardioDuration(a.movingSecs ?? a.durationSecs),
                    elev,
                    a.avgHeartRate ? `${a.avgHeartRate} bpm` : null,
                  ].filter(Boolean);

                  return (
                    <Link
                      key={a.id}
                      href={`/cardio/${a.id}`}
                      className="flex items-center justify-between gap-4 rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-3.5 hover:border-rose-700 transition"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium text-white truncate">
                            🏃 {a.title ?? formatSportLabel(a.sportType)}
                          </p>
                          {a.intensityZone && (
                            <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${ZONE_BADGE[a.intensityZone] ?? 'bg-zinc-800 text-zinc-300 border-zinc-700'}`}>
                              {a.intensityZone}
                            </span>
                          )}
                          {a.segmentCount > 1 && (
                            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300">
                              {a.segmentCount} segments
                            </span>
                          )}
                          {a.trainingState !== 'NORMAL' && (
                            <span className="rounded-full bg-sky-950/60 px-2 py-0.5 text-[11px] text-sky-300">
                              {a.trainingState}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-sm text-zinc-400">{meta.join(' · ')}</p>
                      </div>
                      <span className="text-zinc-600">→</span>
                    </Link>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ── TAB 2: GOALS & VDOT ─────────────────────────────────────────────── */}
      {tab === 'goals' && (
        <div className="space-y-6">
          {activeGoal && (
            <section className="rounded-xl border border-emerald-700/70 bg-emerald-950/20 p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
                    Active Goal · {PRIORITY_LABELS[activeGoal.priorityMode] ?? activeGoal.priorityMode}
                  </p>
                  <h2 className="text-2xl font-bold text-white mt-1">{activeGoal.title}</h2>
                  <p className="text-sm text-zinc-300 mt-1">
                    {activeGoal.targetDistanceM ? `${metersToMiles(activeGoal.targetDistanceM).toFixed(2)} mi` : ''}
                    {activeGoal.targetDurationSecs ? ` in ${formatHMS(activeGoal.targetDurationSecs)}` : ''}
                    {activeGoal.targetWeeklyMiles ? `${activeGoal.targetWeeklyMiles} mi / week` : ''}
                    {activeGoal.targetDate ? ` · Target: ${activeGoal.targetDate.slice(0, 10)}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteGoal(activeGoal.id)}
                  className="text-xs text-zinc-400 hover:text-red-400"
                >
                  Delete
                </button>
              </div>

              {activeTaper.inTaperWindow && (
                <div className="rounded-lg border border-amber-700/60 bg-amber-950/30 p-3 text-xs text-amber-200">
                  <strong>Race Taper Active ({activeTaper.daysUntilRace} days until target) — cut volume {activeTaper.volumeCutPct}:</strong>{' '}
                  {activeTaper.guidance}
                </div>
              )}
            </section>
          )}

          {/* Create / Set Running Goal */}
          <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-4">
            <h2 className="text-lg font-semibold text-white">Set Running Goal</h2>
            <p className="text-xs text-zinc-400">
              Your active distance/time goal automatically wires into Live Run Tracker headphone audio cues (ahead/behind goal pace &amp; goal-crossing celebration).
            </p>
            <form onSubmit={handleSaveGoal} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Goal Type</label>
                  <select
                    value={goalType}
                    onChange={(e) => setGoalType(e.target.value as typeof goalType)}
                    className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                  >
                    <option value="RACE_TIME">Race / Time Target</option>
                    <option value="PACE_TARGET">Pace Target</option>
                    <option value="WEEKLY_MILEAGE">Weekly Mileage</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Title</label>
                  <input
                    type="text"
                    value={goalTitle}
                    onChange={(e) => setGoalTitle(e.target.value)}
                    placeholder="e.g., Sub-25 5K or 1 Mile PR"
                    className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Hybrid Priority</label>
                  <select
                    value={goalPriority}
                    onChange={(e) => setGoalPriority(e.target.value as typeof goalPriority)}
                    className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                  >
                    <option value="HYPERTROPHY_FIRST">Hypertrophy First</option>
                    <option value="BALANCED">Balanced</option>
                    <option value="RUNNING_FIRST">Running First</option>
                  </select>
                </div>
              </div>

              {goalType === 'WEEKLY_MILEAGE' ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Target Weekly Miles</label>
                    <input
                      type="number"
                      step="0.5"
                      min="1"
                      value={goalWeeklyMiles}
                      onChange={(e) => setGoalWeeklyMiles(e.target.value)}
                      className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Target Date (optional)</label>
                    <input
                      type="date"
                      value={goalDateStr}
                      onChange={(e) => setGoalDateStr(e.target.value)}
                      className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-4">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Distance</label>
                    <select
                      value={goalPreset}
                      onChange={(e) => setGoalPreset(e.target.value)}
                      className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                    >
                      {DISTANCE_PRESETS.map((p) => (
                        <option key={p.key} value={p.key}>{p.label}</option>
                      ))}
                      <option value="custom">Custom miles</option>
                    </select>
                  </div>
                  {goalPreset === 'custom' && (
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1">Miles</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.1"
                        value={goalCustomMiles}
                        onChange={(e) => setGoalCustomMiles(e.target.value)}
                        className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Target Time (min:sec)</label>
                    <div className="flex gap-2">
                      <input
                        type="number"
                        min="0"
                        value={goalTimeMin}
                        onChange={(e) => setGoalTimeMin(e.target.value)}
                        aria-label="Goal minutes"
                        className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                      />
                      <input
                        type="number"
                        min="0"
                        max="59"
                        value={goalTimeSec}
                        onChange={(e) => setGoalTimeSec(e.target.value)}
                        aria-label="Goal seconds"
                        className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Race / Target Date</label>
                    <input
                      type="date"
                      value={goalDateStr}
                      onChange={(e) => setGoalDateStr(e.target.value)}
                      className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={savingGoal}
                className="rounded-md bg-emerald-600 px-5 py-2 text-sm font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {savingGoal ? 'Saving…' : 'Save Active Goal'}
              </button>
            </form>
          </section>

          {/* VDOT & Riegel Pace Calculator */}
          <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-white">VDOT &amp; Riegel Pace Calculator</h2>
              <p className="text-xs text-zinc-400 mt-0.5">
                Daniels &amp; Gilbert (1979) training pace zones + Riegel (1981) cross-distance predictions.
                {bestBenchmark && ` Pre-filled from your best recent run (${bestBenchmark.title}).`}
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Benchmark Distance</label>
                <select
                  value={calcDistKey}
                  onChange={(e) => setCalcDistKey(e.target.value)}
                  className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                >
                  {DISTANCE_PRESETS.map((p) => (
                    <option key={p.key} value={p.key}>{p.label}</option>
                  ))}
                  <option value="custom">Custom (meters)</option>
                </select>
              </div>
              {calcDistKey === 'custom' && (
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Meters</label>
                  <input
                    type="number"
                    min="800"
                    value={calcCustomDistM}
                    onChange={(e) => setCalcCustomDistM(e.target.value)}
                    className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Elapsed Time (min:sec)</label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    min="2"
                    value={calcMin}
                    onChange={(e) => setCalcMin(e.target.value)}
                    className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                  />
                  <input
                    type="number"
                    min="0"
                    max="59"
                    value={calcSec}
                    onChange={(e) => setCalcSec(e.target.value)}
                    className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                  />
                </div>
              </div>
            </div>

            {vdotCalcResult ? (
              <div className="space-y-4 pt-2">
                <p className="text-sm text-emerald-300 font-semibold">
                  VDOT: <span className="text-xl text-white">{vdotCalcResult.vdot}</span>
                </p>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                  <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
                    <p className="text-zinc-500">Easy (E)</p>
                    <p className="font-semibold text-white mt-0.5">
                      {formatPaceSecs(vdotCalcResult.zones.easyMaxSecsPerMi)?.replace(' /mi', '')}–{formatPaceSecs(vdotCalcResult.zones.easyMinSecsPerMi)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
                    <p className="text-zinc-500">Marathon (M)</p>
                    <p className="font-semibold text-white mt-0.5">{formatPaceSecs(vdotCalcResult.zones.marathonSecsPerMi)}</p>
                  </div>
                  <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
                    <p className="text-zinc-500">Threshold (T)</p>
                    <p className="font-semibold text-white mt-0.5">{formatPaceSecs(vdotCalcResult.zones.thresholdSecsPerMi)}</p>
                  </div>
                  <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
                    <p className="text-zinc-500">Interval (I)</p>
                    <p className="font-semibold text-white mt-0.5">{formatPaceSecs(vdotCalcResult.zones.intervalSecsPerMi)}</p>
                  </div>
                  <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
                    <p className="text-zinc-500">Repetition (R)</p>
                    <p className="font-semibold text-white mt-0.5">{formatPaceSecs(vdotCalcResult.zones.repetitionSecsPerMi)}</p>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                  {[
                    { label: '1 Mile', secs: vdotCalcResult.preds.oneMi },
                    { label: '5K', secs: vdotCalcResult.preds.fiveK },
                    { label: '10K', secs: vdotCalcResult.preds.tenK },
                    { label: 'Half', secs: vdotCalcResult.preds.half },
                    { label: 'Marathon', secs: vdotCalcResult.preds.full },
                  ].map((p) => (
                    <div key={p.label} className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2.5">
                      <p className="text-zinc-500">{p.label} est.</p>
                      <p className="font-semibold text-rose-300 mt-0.5">{formatHMS(p.secs)}</p>
                    </div>
                  ))}
                </div>
                <p className="text-[11px] text-zinc-500">
                  Note: Riegel projections from short distances (1–5K) can overestimate Half/Full Marathon readiness without sufficient weekly aerobic mileage.
                </p>
              </div>
            ) : (
              <p className="text-xs text-zinc-500">Enter a distance ≥800m and time ≥2:00 to compute VDOT zones.</p>
            )}
          </section>
        </div>
      )}

      {/* ── TAB 3: CARDIO ROUTINES ──────────────────────────────────────────── */}
      {tab === 'routines' && (
        <div className="space-y-5">
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={handleSeedRoutines}
              disabled={seedingRoutines}
              className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {seedingRoutines ? 'Adding…' : '+ Add Starter Templates'}
            </button>
            <button
              type="button"
              onClick={() => setShowRoutineForm((v) => !v)}
              className="rounded-md border border-zinc-700 px-4 py-2 text-sm font-semibold text-zinc-200 hover:border-zinc-500"
            >
              {showRoutineForm ? 'Cancel' : '+ Create Custom Routine'}
            </button>
          </div>

          {showRoutineForm && (
            <form onSubmit={handleCreateRoutine} className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Name</label>
                  <input
                    type="text"
                    required
                    value={rtName}
                    onChange={(e) => setRtName(e.target.value)}
                    placeholder="e.g., Tempo Tuesday"
                    className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Sport</label>
                  <select value={rtSport} onChange={(e) => setRtSport(e.target.value)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white">
                    <option value="RUNNING">Running</option>
                    <option value="WALKING">Walking</option>
                    <option value="CYCLING">Cycling</option>
                    <option value="HIKING">Hiking</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Zone</label>
                  <select value={rtZone} onChange={(e) => setRtZone(e.target.value)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white">
                    {ZONE_OPTIONS.filter((z) => z.value).map((z) => (
                      <option key={z.value} value={z.value}>{z.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Weekly Freq</label>
                  <input
                    type="number"
                    min="1"
                    max="7"
                    value={rtFreq}
                    onChange={(e) => setRtFreq(e.target.value)}
                    className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Main Step</label>
                  <input type="text" value={rtStepLabel} onChange={(e) => setRtStepLabel(e.target.value)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Target Miles</label>
                  <input type="number" step="0.1" min="0" value={rtStepMiles} onChange={(e) => setRtStepMiles(e.target.value)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Target Mins</label>
                  <input type="number" min="0" value={rtStepMins} onChange={(e) => setRtStepMins(e.target.value)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white" />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Warm-up (optional — auto-fills science default)</label>
                  <input type="text" value={rtWarmup} onChange={(e) => setRtWarmup(e.target.value)} placeholder="Easy jog + dynamic mobility" className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Cool-down (optional)</label>
                  <input type="text" value={rtCooldown} onChange={(e) => setRtCooldown(e.target.value)} placeholder="Easy walk/jog" className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white" />
                </div>
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Notes</label>
                <input type="text" value={rtNotes} onChange={(e) => setRtNotes(e.target.value)} placeholder="Optional coaching note" className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white" />
              </div>
              <button
                type="submit"
                disabled={savingRoutine}
                className="rounded-md bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {savingRoutine ? 'Saving…' : 'Save Routine'}
              </button>
            </form>
          )}

          {routines.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-700 p-8 text-center">
              <p className="text-zinc-400">No cardio routines yet.</p>
              <p className="mt-1 text-sm text-zinc-500">
                Click &quot;+ Add Starter Templates&quot; to get 4 evidence-based running sessions you can schedule on your calendar.
              </p>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {routines.map((r) => (
                <div key={r.id} className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 flex flex-col justify-between gap-3">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-semibold text-white">{r.name}</h3>
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${ZONE_BADGE[r.intensityZone] ?? 'bg-zinc-800 text-zinc-300 border-zinc-700'}`}>
                        {r.intensityZone}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-500">
                      {formatSportLabel(r.sportType)} · {r.weeklyFrequency}×/week
                    </p>
                    {r.warmupNotes && (
                      <p className="text-xs text-zinc-400">
                        <span className="text-emerald-400 font-medium">Warm-up:</span> {r.warmupNotes}
                      </p>
                    )}
                    {r.steps.length > 0 && (
                      <ul className="list-disc list-inside text-xs text-zinc-300 space-y-0.5">
                        {r.steps.map((st, idx) => (
                          <li key={idx}>
                            {st.label}
                            {st.targetMiles ? ` (${st.targetMiles} mi)` : ''}
                            {st.targetMins ? ` · ~${st.targetMins} min` : ''}
                          </li>
                        ))}
                      </ul>
                    )}
                    {r.notes && <p className="text-[11px] text-zinc-500 italic">{r.notes}</p>}
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-zinc-800">
                    <Link
                      href={`/cardio/live?routineId=${r.id}`}
                      className="rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
                    >
                      Start Live →
                    </Link>
                    <button
                      type="button"
                      onClick={() => handleDeleteRoutine(r.id)}
                      className="text-xs text-zinc-500 hover:text-red-400"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
