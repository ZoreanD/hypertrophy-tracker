'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { importGpxActivity, logManualCardio } from '../actions/cardio';
import { formatSportLabel, formatMiles, formatCardioDuration } from '../../lib/healthConnect';
import { formatPaceSecs, metersToFeet, type RunSegmentType } from '../../lib/runningMath';
import type { CompensatedCardioAllowance, IntensityDistribution } from '../../lib/concurrentTraining';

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

export default function CardioHubClient({
  todayStr,
  stats,
  activities,
}: {
  todayStr: string;
  stats: CardioStats;
  activities: CardioRow[];
}) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [gpxZone, setGpxZone] = useState('EASY');
  const [importing, setImporting] = useState(false);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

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
  const [hasActiveLiveRun, setHasActiveLiveRun] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem('zh-active-run-v1');
      if (raw) {
        const parsed = JSON.parse(raw) as { status?: string };
        if (parsed?.status && parsed.status !== 'idle') {
          setHasActiveLiveRun(true);
        }
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  async function handleGpxChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setToast(null);
    setImporting(true);
    try {
      const text = await file.text();
      const res = await importGpxActivity(text, {
        intensityZone: gpxZone || undefined,
      });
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
      const parsedSegs = segments.map((s) => {
        const mins = Number(s.minutes) || 0;
        const secs = Number(s.seconds) || 0;
        return {
          type: s.type,
          label: s.label.trim() || undefined,
          distanceMiles: Number(s.distanceMiles) || 0,
          durationSecs: Math.max(0, Math.round(mins * 60 + secs)),
        };
      });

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

  return (
    <div className="space-y-8">
      {hasActiveLiveRun && (
        <Link
          href="/cardio/live"
          className="flex items-center justify-between rounded-xl border border-emerald-600/80 bg-emerald-950/40 px-4 py-3 text-sm font-semibold text-emerald-200 hover:bg-emerald-950/70 transition"
        >
          <span>🟢 Live run in progress — Resume</span>
          <span>→</span>
        </Link>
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
                  Segments (warm-up/cool-down are excluded from working pace & distance totals)
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => addSegment('WARMUP')}
                    className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:border-zinc-500"
                  >
                    + Warm-up
                  </button>
                  <button
                    type="button"
                    onClick={() => addSegment('WORK')}
                    className="rounded border border-rose-700 px-2 py-1 text-xs text-rose-300 hover:bg-rose-950/30"
                  >
                    + Working Leg
                  </button>
                  <button
                    type="button"
                    onClick={() => addSegment('COOLDOWN')}
                    className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:border-zinc-500"
                  >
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
              Import a `.gpx` file from Strava/OpenTracks or log a run manually above.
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
  );
}
