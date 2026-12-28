'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { saveLiveRunActivity } from '../../actions/cardio';
import { getGpsProvider, type GpsFix } from '../../../lib/gpsProvider';
import { encryptRoute } from '../../../lib/routeCrypto';
import {
  analyzeTypedGpsSegments,
  formatHMS,
  formatPaceSecs,
  haversineMeters,
  METERS_PER_MILE,
  metersToMiles,
  type GpsPoint,
  type RunSegmentType,
} from '../../../lib/runningMath';

export const ACTIVE_RUN_STORAGE_KEY = 'zh-active-run-v1';

type RunStatus = 'idle' | 'running' | 'paused' | 'finishing';

type LiveSegment = {
  type: RunSegmentType;
  label: string;
  points: GpsPoint[];
};

type LiveSplitEntry = {
  mile: number;
  secs: number;
};

type RoutePrivacyMode = 'standard' | 'encrypted' | 'omit';

type PersistedRun = {
  status: RunStatus;
  sportType: string;
  intensityZone: string;
  trainingState: string;
  autoPause: boolean;
  voiceCallouts: boolean;
  startedAtMs: number | null;
  pausedTotalMs: number;
  pausedSinceMs: number | null;
  segments: LiveSegment[];
  activeSegIdx: number;
  liveSplits: LiveSplitEntry[];
};

const ZONE_OPTIONS = [
  { value: 'EASY', label: 'Easy / Zone 2' },
  { value: 'RECOVERY', label: 'Recovery' },
  { value: 'MARATHON', label: 'Marathon Pace' },
  { value: 'THRESHOLD', label: 'Threshold / Tempo' },
  { value: 'INTERVAL', label: 'Interval (VO₂max)' },
  { value: 'REPETITION', label: 'Repetition / Strides' },
  { value: 'RACE', label: 'Race / Time Trial' },
];

function computePointsDist(points: GpsPoint[]): number {
  let d = 0;
  for (let i = 1; i < points.length; i++) {
    const dt = (points[i].timeMs - points[i - 1].timeMs) / 1000;
    if (dt <= 0) continue;
    const step = haversineMeters(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
    if (step > 150 && step / dt > 12) continue;
    if (dt <= 15 && step / dt >= 0.6) d += step;
  }
  return d;
}

function computePointsMovingSecs(points: GpsPoint[], autoPause: boolean): number {
  if (points.length < 2) return 0;
  let secs = 0;
  for (let i = 1; i < points.length; i++) {
    const dt = (points[i].timeMs - points[i - 1].timeMs) / 1000;
    if (dt <= 0 || dt > 15) continue;
    if (!autoPause) {
      secs += dt;
      continue;
    }
    const step = haversineMeters(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
    if (step / dt >= 0.6) secs += dt;
  }
  return secs;
}

function computeRollingPaceSecs(points: GpsPoint[]): number | null {
  if (points.length < 2) return null;
  const last = points[points.length - 1];
  const cutoff = last.timeMs - 30_000;
  let dist = 0;
  let dtSum = 0;
  for (let i = points.length - 1; i >= 1; i--) {
    const curr = points[i];
    const prev = points[i - 1];
    if (curr.timeMs < cutoff) break;
    const dt = (curr.timeMs - prev.timeMs) / 1000;
    if (dt <= 0 || dt > 15) continue;
    const step = haversineMeters(prev.lat, prev.lon, curr.lat, curr.lon);
    if (step > 150 && step / dt > 12) continue;
    if (step / dt >= 0.6) {
      dist += step;
      dtSum += dt;
    }
  }
  if (dist < 25 || dtSum <= 0) return null;
  return Math.round((dtSum / dist) * METERS_PER_MILE);
}

function defaultRunTitle(sportType: string): string {
  const hour = new Date().getHours();
  const tod = hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening';
  const noun = sportType === 'WALKING' ? 'Walk' : sportType === 'CYCLING' ? 'Ride' : sportType === 'HIKING' ? 'Hike' : 'Run';
  return `${tod} ${noun}`;
}

function speakText(text: string) {
  try {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.05;
      window.speechSynthesis.speak(utter);
    }
  } catch {
    // Voice callouts are best-effort only
  }
}

function LiveTrailSvg({ points }: { points: GpsPoint[] }) {
  if (points.length < 2) {
    return (
      <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-zinc-800 bg-zinc-950/60 text-xs text-zinc-500">
        GPS trail appears once moving…
      </div>
    );
  }
  const lats = points.map((p) => p.lat);
  const lons = points.map((p) => p.lon);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const avgLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const lonScale = Math.max(0.2, Math.cos(avgLatRad));
  const spanX = Math.max(1e-5, (maxLon - minLon) * lonScale);
  const spanY = Math.max(1e-5, maxLat - minLat);
  const w = 500;
  const h = 180;
  const pad = 16;
  const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
  const offX = (w - spanX * scale) / 2;
  const offY = (h - spanY * scale) / 2;

  const coords = points.map((p) => ({
    x: offX + (p.lon - minLon) * lonScale * scale,
    y: h - (offY + (p.lat - minLat) * scale),
  }));
  const d = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const start = coords[0];
  const end = coords[coords.length - 1];

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="h-44 w-full rounded-xl border border-zinc-800 bg-zinc-950"
      role="img"
      aria-label="Live GPS trail"
    >
      <path d={d} fill="none" stroke="#f43f5e" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={start.x} cy={start.y} r="5" fill="#22c55e" />
      <circle cx={end.x} cy={end.y} r="5.5" fill="#f43f5e" stroke="#fff" strokeWidth="1.5" />
    </svg>
  );
}

export default function LiveRunClient({
  weightKg,
  safeCapMiles,
}: {
  weightKg: number;
  safeCapMiles: number | null;
}) {
  const router = useRouter();

  const [status, setStatus] = useState<RunStatus>('idle');
  const [sportType, setSportType] = useState('RUNNING');
  const [intensityZone, setIntensityZone] = useState('EASY');
  const [trainingState, setTrainingState] = useState('NORMAL');
  const [autoPause, setAutoPause] = useState(true);
  const [voiceCallouts, setVoiceCallouts] = useState(true);

  const [startedAtMs, setStartedAtMs] = useState<number | null>(null);
  const [pausedTotalMs, setPausedTotalMs] = useState(0);
  const [pausedSinceMs, setPausedSinceMs] = useState<number | null>(null);
  const [segments, setSegments] = useState<LiveSegment[]>([]);
  const [activeSegIdx, setActiveSegIdx] = useState(0);
  const [liveSplits, setLiveSplits] = useState<LiveSplitEntry[]>([]);

  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(0);
  const [pocketMode, setPocketMode] = useState(false);
  const [unlockTapCount, setUnlockTapCount] = useState(0);
  const [hydrated, setHydrated] = useState(false);

  // Finish review state
  const [title, setTitle] = useState('');
  const [rpe, setRpe] = useState('');
  const [notes, setNotes] = useState('');
  const [trimEnds, setTrimEnds] = useState(false);
  const [privacyMode, setPrivacyMode] = useState<RoutePrivacyMode>('standard');
  const [passphrase, setPassphrase] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const lastSaveRef = useRef<number>(0);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAnnouncedMileRef = useRef<number>(0);
  const lastMileTimeSecsRef = useRef<number>(0);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);

  const stateRef = useRef<PersistedRun | null>(null);
  stateRef.current = {
    status,
    sportType,
    intensityZone,
    trainingState,
    autoPause,
    voiceCallouts,
    startedAtMs,
    pausedTotalMs,
    pausedSinceMs,
    segments,
    activeSegIdx,
    liveSplits,
  };

  function persistSnapshot(snap: PersistedRun | null) {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    try {
      if (!snap || snap.status === 'idle') {
        localStorage.removeItem(ACTIVE_RUN_STORAGE_KEY);
      } else {
        localStorage.setItem(ACTIVE_RUN_STORAGE_KEY, JSON.stringify(snap));
      }
      lastSaveRef.current = Date.now();
    } catch {
      // Storage full or unavailable
    }
  }

  function scheduleSnapshotSave(snap: PersistedRun) {
    if (Date.now() - lastSaveRef.current >= 1000) {
      persistSnapshot(snap);
      return;
    }
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      if (stateRef.current && stateRef.current.status !== 'idle') {
        persistSnapshot(stateRef.current);
      }
    }, 250);
  }

  // Flush unsaved GPS points immediately if user switches apps, locks phone, or reloads
  useEffect(() => {
    const flush = () => {
      if (stateRef.current && stateRef.current.status !== 'idle') {
        persistSnapshot(stateRef.current);
      }
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', flush);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  // Hydrate crash-recovery snapshot on mount (never during SSR)
  useEffect(() => {
    setNowMs(Date.now());
    try {
      const raw = localStorage.getItem(ACTIVE_RUN_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as PersistedRun;
        if (parsed && parsed.status && parsed.status !== 'idle' && Array.isArray(parsed.segments) && parsed.segments.length > 0) {
          setStatus(parsed.status);
          setSportType(parsed.sportType || 'RUNNING');
          setIntensityZone(parsed.intensityZone || 'EASY');
          setTrainingState(parsed.trainingState || 'NORMAL');
          setAutoPause(parsed.autoPause !== false);
          setVoiceCallouts(parsed.voiceCallouts !== false);
          setStartedAtMs(parsed.startedAtMs ?? null);
          setPausedTotalMs(parsed.pausedTotalMs ?? 0);
          setPausedSinceMs(parsed.pausedSinceMs ?? null);
          setSegments(parsed.segments);
          setActiveSegIdx(Math.min(parsed.activeSegIdx ?? 0, parsed.segments.length - 1));
          setLiveSplits(Array.isArray(parsed.liveSplits) ? parsed.liveSplits : []);
          lastAnnouncedMileRef.current = Array.isArray(parsed.liveSplits) ? parsed.liveSplits.length : 0;
          lastMileTimeSecsRef.current = Array.isArray(parsed.liveSplits)
            ? parsed.liveSplits.reduce((sum, sp) => sum + (Number(sp.secs) || 0), 0)
            : 0;
          if (parsed.status === 'finishing') {
            setTitle(defaultRunTitle(parsed.sportType || 'RUNNING'));
          }
        }
      }
    } catch {
      // Ignore corrupt snapshot
    } finally {
      setHydrated(true);
    }
  }, []);

  // 1s clock ticker while active
  useEffect(() => {
    if (status !== 'running' && status !== 'paused') return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [status]);

  // Wake Lock while running
  useEffect(() => {
    if (status !== 'running') {
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
      return;
    }

    let cancelled = false;
    async function requestWake() {
      try {
        const nav = navigator as unknown as {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        };
        if (nav.wakeLock) {
          const lock = await nav.wakeLock.request('screen');
          if (cancelled) {
            await lock.release().catch(() => {});
          } else {
            wakeLockRef.current = lock;
          }
        }
      } catch {
        // Wake lock unavailable or denied
      }
    }
    requestWake();

    return () => {
      cancelled = true;
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, [status]);

  // GPS subscription while running
  useEffect(() => {
    if (!hydrated || status !== 'running') return;
    const provider = getGpsProvider();
    setGpsError(null);

    const handle = provider.watch(
      (fix: GpsFix) => {
        setGpsAccuracy(fix.accuracy);
        setGpsError(null);
        const pt: GpsPoint = {
          lat: fix.lat,
          lon: fix.lon,
          ele: fix.ele,
          timeMs: fix.timeMs,
        };

        setSegments((prev) => {
          const idx = stateRef.current?.activeSegIdx ?? prev.length - 1;
          if (!prev[idx]) return prev;
          const next = prev.map((seg, i) =>
            i === idx ? { ...seg, points: [...seg.points, pt] } : seg,
          );
          if (stateRef.current) {
            stateRef.current = { ...stateRef.current, segments: next };
            scheduleSnapshotSave(stateRef.current);
          }
          return next;
        });
      },
      (msg: string) => {
        setGpsError(msg);
      },
    );

    return () => {
      handle.stop();
    };
  }, [hydrated, status]);

  // Computed live telemetry
  const telemetry = useMemo(() => {
    const workSegs = segments.filter((s) => s.type === 'WORK');
    const basis = workSegs.length > 0 ? workSegs : segments;

    let workDistM = 0;
    let workMovingSecs = 0;
    for (const s of basis) {
      workDistM += computePointsDist(s.points);
      workMovingSecs += computePointsMovingSecs(s.points, autoPause);
    }

    const totalDistM = segments.reduce((acc, s) => acc + computePointsDist(s.points), 0);
    const allPoints = segments.flatMap((s) => s.points);
    const activeSeg = segments[activeSegIdx];
    const currentPaceSecs = activeSeg ? computeRollingPaceSecs(activeSeg.points) : null;
    const avgPaceSecs = workDistM >= 25 && workMovingSecs > 0
      ? Math.round((workMovingSecs / workDistM) * METERS_PER_MILE)
      : null;

    const elapsedSecs = startedAtMs != null
      ? Math.max(0, Math.round(((pausedSinceMs ?? nowMs) - startedAtMs) / 1000))
      : 0;
    const activeTimerSecs = startedAtMs != null
      ? Math.max(0, Math.round(((pausedSinceMs ?? nowMs) - startedAtMs - pausedTotalMs) / 1000))
      : 0;

    return {
      workDistM,
      totalDistM,
      workMovingSecs: Math.round(workMovingSecs),
      activeTimerSecs,
      elapsedSecs,
      currentPaceSecs,
      avgPaceSecs,
      allPoints,
      hasWorkSeg: workSegs.length > 0,
    };
  }, [segments, activeSegIdx, autoPause, startedAtMs, pausedTotalMs, pausedSinceMs, nowMs]);

  // Voice mile split callouts
  useEffect(() => {
    if (status !== 'running' || !telemetry.hasWorkSeg) return;
    const completedMiles = Math.floor(telemetry.workDistM / METERS_PER_MILE);
    if (completedMiles > lastAnnouncedMileRef.current && completedMiles > 0) {
      const splitSecs = Math.max(1, telemetry.workMovingSecs - lastMileTimeSecsRef.current);
      lastAnnouncedMileRef.current = completedMiles;
      lastMileTimeSecsRef.current = telemetry.workMovingSecs;

      setLiveSplits((prev) => {
        const next = [...prev, { mile: completedMiles, secs: splitSecs }];
        if (stateRef.current) {
          persistSnapshot({ ...stateRef.current, liveSplits: next });
        }
        return next;
      });

      if (voiceCallouts) {
        const m = Math.floor(splitSecs / 60);
        const s = splitSecs % 60;
        speakText(`Mile ${completedMiles} complete, ${m} minutes ${s} seconds`);
      }
    }
  }, [status, telemetry.hasWorkSeg, telemetry.workDistM, telemetry.workMovingSecs, voiceCallouts]);

  function startRun(withWarmup: boolean) {
    const startMs = Date.now();
    const initialSeg: LiveSegment = withWarmup
      ? { type: 'WARMUP', label: 'Warm-up', points: [] }
      : { type: 'WORK', label: 'Leg 1', points: [] };
    lastAnnouncedMileRef.current = 0;
    lastMileTimeSecsRef.current = 0;
    setStartedAtMs(startMs);
    setPausedTotalMs(0);
    setPausedSinceMs(null);
    setNowMs(startMs);
    setSegments([initialSeg]);
    setActiveSegIdx(0);
    setLiveSplits([]);
    setGpsError(null);
    setStatus('running');
    persistSnapshot({
      status: 'running',
      sportType,
      intensityZone,
      trainingState,
      autoPause,
      voiceCallouts,
      startedAtMs: startMs,
      pausedTotalMs: 0,
      pausedSinceMs: null,
      segments: [initialSeg],
      activeSegIdx: 0,
      liveSplits: [],
    });
  }

  function switchSegment(type: RunSegmentType) {
    setSegments((prev) => {
      const workCount = prev.filter((s) => s.type === 'WORK').length;
      const label =
        type === 'WARMUP'
          ? 'Warm-up'
          : type === 'COOLDOWN'
            ? 'Cool-down'
            : type === 'RECOVERY'
              ? 'Recovery'
              : `Leg ${workCount + 1}`;
      const next = [...prev, { type, label, points: [] }];
      const nextIdx = next.length - 1;
      setActiveSegIdx(nextIdx);
      if (stateRef.current) {
        persistSnapshot({ ...stateRef.current, segments: next, activeSegIdx: nextIdx });
      }
      return next;
    });
  }

  function togglePause() {
    const now = Date.now();
    if (status === 'running') {
      setStatus('paused');
      setPausedSinceMs(now);
      if (stateRef.current) {
        persistSnapshot({ ...stateRef.current, status: 'paused', pausedSinceMs: now });
      }
    } else if (status === 'paused') {
      const extraPause = pausedSinceMs != null ? Math.max(0, now - pausedSinceMs) : 0;
      const newPausedTotal = pausedTotalMs + extraPause;
      setPausedTotalMs(newPausedTotal);
      setPausedSinceMs(null);
      setNowMs(now);
      setStatus('running');
      if (stateRef.current) {
        persistSnapshot({
          ...stateRef.current,
          status: 'running',
          pausedTotalMs: newPausedTotal,
          pausedSinceMs: null,
        });
      }
    }
  }

  function openFinishReview() {
    const now = Date.now();
    const extraPause = status === 'paused' && pausedSinceMs != null ? 0 : 0;
    setPocketMode(false);
    setSaveError(null);
    if (!title) setTitle(defaultRunTitle(sportType));
    setStatus('finishing');
    setPausedSinceMs((prev) => prev ?? now);
    if (stateRef.current) {
      persistSnapshot({
        ...stateRef.current,
        status: 'finishing',
        pausedTotalMs: pausedTotalMs + extraPause,
        pausedSinceMs: pausedSinceMs ?? now,
      });
    }
  }

  function resumeFromFinish() {
    const now = Date.now();
    const extraPause = pausedSinceMs != null ? Math.max(0, now - pausedSinceMs) : 0;
    const newPausedTotal = pausedTotalMs + extraPause;
    setPausedTotalMs(newPausedTotal);
    setPausedSinceMs(null);
    setNowMs(now);
    setStatus('running');
    if (stateRef.current) {
      persistSnapshot({
        ...stateRef.current,
        status: 'running',
        pausedTotalMs: newPausedTotal,
        pausedSinceMs: null,
      });
    }
  }

  function discardRun() {
    if (!confirm('Discard this live run and delete recorded GPS points?')) return;
    setPocketMode(false);
    setStatus('idle');
    setSegments([]);
    setActiveSegIdx(0);
    setLiveSplits([]);
    setStartedAtMs(null);
    setPausedTotalMs(0);
    setPausedSinceMs(null);
    persistSnapshot(null);
  }

  async function handleSaveRun(e: React.FormEvent) {
    e.preventDefault();
    setSaveError(null);

    if (privacyMode === 'encrypted' && !passphrase.trim()) {
      setSaveError('Enter a passphrase to encrypt your GPS route.');
      return;
    }

    const usableSegs = segments.filter((s) => s.points.length >= 2);
    if (usableSegs.length === 0) {
      setSaveError('Not enough GPS points recorded (need at least 2 points).');
      return;
    }

    setSaving(true);
    try {
      let encryptedRoute = null;
      if (privacyMode === 'encrypted') {
        const preview = analyzeTypedGpsSegments(usableSegs, {
          weightKg,
          trimRouteEndsMeters: trimEnds ? 200 : 0,
        });
        encryptedRoute = await encryptRoute(preview.route, passphrase);
      }

      const res = await saveLiveRunActivity({
        sportType,
        title: title.trim() || defaultRunTitle(sportType),
        intensityZone,
        trainingState,
        rpe: rpe ? Number(rpe) : null,
        notes: notes.trim() || undefined,
        typedSegments: usableSegs,
        trimRouteEndsMeters: trimEnds ? 200 : 0,
        omitRoute: privacyMode === 'omit',
        encryptedRoute,
      });

      if (!res.success) {
        setSaveError(res.error);
        setSaving(false);
        return;
      }

      persistSnapshot(null);
      router.push(`/cardio/${res.activityId}`);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save run.');
      setSaving(false);
    }
  }

  function handlePocketUnlockTap() {
    setUnlockTapCount((prev) => {
      if (prev + 1 >= 2) {
        setPocketMode(false);
        return 0;
      }
      setTimeout(() => setUnlockTapCount(0), 1200);
      return prev + 1;
    });
  }

  const activeSeg = segments[activeSegIdx];
  const gpsBadgeColor =
    gpsAccuracy == null
      ? 'text-zinc-400 border-zinc-700'
      : gpsAccuracy <= 15
        ? 'text-emerald-400 border-emerald-700'
        : gpsAccuracy <= 35
          ? 'text-amber-400 border-amber-700'
          : 'text-red-400 border-red-700';

  if (!hydrated) {
    return (
      <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-8 text-center text-sm text-zinc-400">
        Loading Live Run Tracker…
      </div>
    );
  }

  // ── Pre-run Setup ──────────────────────────────────────────────────────────
  if (status === 'idle') {
    return (
      <div className="space-y-6">
        <header className="border-b border-zinc-800 pb-5">
          <Link href="/cardio" className="mb-2 inline-block text-sm text-zinc-500 hover:text-zinc-300">
            ← Cardio Hub
          </Link>
          <h1 className="text-3xl font-bold tracking-tight text-white">Live Run Tracker</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Private, on-device GPS tracking with warm-ups, split runs, mile callouts, and optional AES-256 route encryption.
          </p>
        </header>

        {safeCapMiles != null && (
          <div className="rounded-xl border border-rose-900/50 bg-rose-950/20 px-4 py-3 text-sm text-rose-200">
            <strong>Frandsen 30d Safe Long-Run Cap:</strong> Keep today&apos;s working run under{' '}
            <span className="font-semibold text-white">{safeCapMiles.toFixed(2)} mi</span> (+10% vs your 30-day max) to minimize overuse injury risk.
          </div>
        )}

        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Sport</label>
              <select
                value={sportType}
                onChange={(e) => setSportType(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              >
                <option value="RUNNING">Running</option>
                <option value="WALKING">Walking</option>
                <option value="CYCLING">Cycling</option>
                <option value="HIKING">Hiking</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Intensity Zone</label>
              <select
                value={intensityZone}
                onChange={(e) => setIntensityZone(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              >
                {ZONE_OPTIONS.map((z) => (
                  <option key={z.value} value={z.value}>{z.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Training State</label>
              <select
                value={trainingState}
                onChange={(e) => setTrainingState(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              >
                <option value="NORMAL">Normal</option>
                <option value="DELOAD">Deload</option>
                <option value="TAPER">Race Taper</option>
                <option value="RETURNING">Returning</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap gap-5 pt-1 text-sm text-zinc-300">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoPause}
                onChange={(e) => setAutoPause(e.target.checked)}
                className="accent-emerald-500"
              />
              Auto-pause when stopped
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={voiceCallouts}
                onChange={(e) => setVoiceCallouts(e.target.checked)}
                className="accent-emerald-500"
              />
              Voice mile callouts
            </label>
          </div>

          <div className="grid gap-3 pt-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => startRun(false)}
              className="w-full rounded-xl bg-rose-600 py-4 text-base font-bold text-white hover:bg-rose-500 transition"
            >
              Start Working Run
            </button>
            <button
              type="button"
              onClick={() => startRun(true)}
              className="w-full rounded-xl border border-zinc-700 bg-zinc-800/60 py-4 text-base font-semibold text-zinc-100 hover:border-zinc-500 transition"
            >
              Start with Warm-up
            </button>
          </div>

          <p className="text-xs text-zinc-500">
            Tip: On mobile web, use Pocket Mode (keeps the screen awake on pure black). For true screen-off pocket GPS, the upcoming Android APK plugs straight into this screen.
          </p>
        </div>
      </div>
    );
  }

  // ── Finish Review ──────────────────────────────────────────────────────────
  if (status === 'finishing') {
    return (
      <div className="space-y-6">
        <header className="border-b border-zinc-800 pb-4">
          <h1 className="text-2xl font-bold text-white">Save Live Run</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Review your segments and choose how your GPS route is stored.
          </p>
        </header>

        <section className="grid grid-cols-3 gap-3">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
            <p className="text-xs text-zinc-500">Working Distance</p>
            <p className="mt-1 text-2xl font-bold text-white">
              {metersToMiles(telemetry.workDistM).toFixed(2)} mi
            </p>
          </div>
          <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
            <p className="text-xs text-zinc-500">Working Time</p>
            <p className="mt-1 text-2xl font-bold text-white">{formatHMS(telemetry.workMovingSecs)}</p>
          </div>
          <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
            <p className="text-xs text-zinc-500">Avg Pace</p>
            <p className="mt-1 text-2xl font-bold text-white">
              {formatPaceSecs(telemetry.avgPaceSecs) ?? '—'}
            </p>
          </div>
        </section>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 space-y-2">
          <p className="text-xs font-medium text-zinc-400">Segments ({segments.length})</p>
          {segments.map((seg, i) => (
            <div key={i} className="flex items-center justify-between text-sm">
              <span className="text-zinc-200">
                {seg.label}{' '}
                <span className="ml-1 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                  {seg.type}
                </span>
              </span>
              <span className="text-zinc-400">
                {metersToMiles(computePointsDist(seg.points)).toFixed(2)} mi · {seg.points.length} pts
              </span>
            </div>
          ))}
        </div>

        <form onSubmit={handleSaveRun} className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="block text-xs text-zinc-400 mb-1">Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Afternoon Run"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">RPE (1–10)</label>
              <input
                type="number"
                min="1"
                max="10"
                step="0.5"
                value={rpe}
                onChange={(e) => setRpe(e.target.value)}
                placeholder="Optional"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1">Intensity Zone</label>
            <select
              value={intensityZone}
              onChange={(e) => setIntensityZone(e.target.value)}
              className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
            >
              {ZONE_OPTIONS.map((z) => (
                <option key={z.value} value={z.value}>{z.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1">Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Weather, legs, fueling…"
              className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
            />
          </div>

          <div className="space-y-3 border-t border-zinc-800 pt-4">
            <p className="text-xs font-semibold text-zinc-300">GPS Privacy</p>
            <label className="flex items-center gap-2 text-sm text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={trimEnds}
                onChange={(e) => setTrimEnds(e.target.checked)}
                className="accent-emerald-500"
              />
              Trim first &amp; last 200m from saved map (Hide Home)
            </label>

            <div className="space-y-2 text-sm">
              <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
                <input
                  type="radio"
                  name="routePrivacy"
                  checked={privacyMode === 'standard'}
                  onChange={() => setPrivacyMode('standard')}
                  className="accent-emerald-500"
                />
                Standard (private to your account)
              </label>
              <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
                <input
                  type="radio"
                  name="routePrivacy"
                  checked={privacyMode === 'encrypted'}
                  onChange={() => setPrivacyMode('encrypted')}
                  className="accent-emerald-500"
                />
                Zero-Knowledge Encrypt (AES-256-GCM passphrase)
              </label>
              <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
                <input
                  type="radio"
                  name="routePrivacy"
                  checked={privacyMode === 'omit'}
                  onChange={() => setPrivacyMode('omit')}
                  className="accent-emerald-500"
                />
                Don&apos;t save GPS map (stats &amp; splits only)
              </label>
            </div>

            {privacyMode === 'encrypted' && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  Encryption Passphrase (never sent to server)
                </label>
                <input
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="Enter passphrase to lock route map"
                  className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
                />
              </div>
            )}
          </div>

          {saveError && (
            <div className="rounded-md border border-red-700 bg-red-950/40 px-3 py-2 text-sm text-red-300">
              {saveError}
            </div>
          )}

          <div className="flex flex-wrap gap-3 pt-1">
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save Run'}
            </button>
            <button
              type="button"
              onClick={resumeFromFinish}
              className="rounded-md border border-zinc-700 px-4 py-2.5 text-sm text-zinc-300 hover:border-zinc-500"
            >
              Resume Run
            </button>
            <button
              type="button"
              onClick={discardRun}
              className="ml-auto rounded-md border border-zinc-800 px-4 py-2.5 text-sm text-zinc-500 hover:border-red-700 hover:text-red-400"
            >
              Discard
            </button>
          </div>
        </form>
      </div>
    );
  }

  // ── Active Run HUD (`running` | `paused`) ─────────────────────────────────
  return (
    <div className="space-y-5">
      {/* Pocket Mode AMOLED Overlay */}
      {pocketMode && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black p-6 text-center select-none"
          role="dialog"
          aria-label="Pocket Mode"
        >
          <p className="text-xs uppercase tracking-widest text-zinc-600">
            Pocket Mode · {status === 'paused' ? 'Paused' : activeSeg?.label ?? 'Running'}
          </p>
          <p className="mt-6 text-7xl font-black tabular-nums text-zinc-300">
            {metersToMiles(telemetry.workDistM).toFixed(2)}
          </p>
          <p className="text-sm text-zinc-600">working miles</p>
          <div className="mt-8 flex gap-10 text-zinc-400">
            <div>
              <p className="text-2xl font-bold tabular-nums">{formatHMS(telemetry.activeTimerSecs)}</p>
              <p className="text-[11px] text-zinc-600">moving</p>
            </div>
            <div>
              <p className="text-2xl font-bold tabular-nums">
                {formatPaceSecs(telemetry.avgPaceSecs) ?? '—'}
              </p>
              <p className="text-[11px] text-zinc-600">avg pace</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handlePocketUnlockTap}
            className="mt-14 rounded-full border border-zinc-800 px-7 py-3 text-sm text-zinc-500 hover:border-zinc-600 hover:text-zinc-300"
          >
            {unlockTapCount === 1 ? 'Tap again to Unlock' : 'Double-Tap to Unlock'}
          </button>
        </div>
      )}

      {/* Top status bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className={`inline-block h-2.5 w-2.5 rounded-full ${status === 'running' ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
          <span className="text-sm font-semibold text-white">
            {activeSeg?.label ?? 'Run'} ({activeSeg?.type ?? 'WORK'})
          </span>
          {status === 'paused' && (
            <span className="rounded bg-amber-950/70 px-2 py-0.5 text-xs text-amber-300">PAUSED</span>
          )}
        </div>
        <span className={`rounded-full border px-2.5 py-0.5 text-xs ${gpsBadgeColor}`}>
          {gpsAccuracy != null ? `GPS ±${Math.round(gpsAccuracy)}m` : 'Acquiring GPS…'}
        </span>
      </div>

      {gpsError && (
        <div className="rounded-md border border-amber-800 bg-amber-950/30 px-3 py-2 text-xs text-amber-300">
          {gpsError}
        </div>
      )}

      {/* Primary Hero Stats */}
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-6 text-center space-y-5">
        <div>
          <p className="text-xs uppercase tracking-wider text-zinc-500">
            {telemetry.hasWorkSeg ? 'Working Distance' : 'Warm-up Distance'}
          </p>
          <p className="mt-1 text-6xl font-black tabular-nums text-white">
            {metersToMiles(telemetry.workDistM).toFixed(2)}
            <span className="ml-2 text-xl font-normal text-zinc-500">mi</span>
          </p>
        </div>

        <div className="grid grid-cols-3 gap-3 border-t border-zinc-800 pt-4">
          <div>
            <p className="text-xs text-zinc-500">Moving</p>
            <p className="text-xl font-bold tabular-nums text-white">{formatHMS(telemetry.activeTimerSecs)}</p>
            <p className="text-[11px] text-zinc-500">Elap {formatHMS(telemetry.elapsedSecs)}</p>
          </div>
          <div>
            <p className="text-xs text-zinc-500">Current Pace</p>
            <p className="text-xl font-bold tabular-nums text-rose-300">
              {formatPaceSecs(telemetry.currentPaceSecs)?.replace(' /mi', '') ?? '—'}
            </p>
            <p className="text-[11px] text-zinc-500">/mi</p>
          </div>
          <div>
            <p className="text-xs text-zinc-500">Avg Pace</p>
            <p className="text-xl font-bold tabular-nums text-white">
              {formatPaceSecs(telemetry.avgPaceSecs)?.replace(' /mi', '') ?? '—'}
            </p>
            <p className="text-[11px] text-zinc-500">/mi</p>
          </div>
        </div>
      </div>

      {/* Segment Action Bar */}
      <div className="space-y-2.5">
        {activeSeg?.type === 'WARMUP' && (
          <button
            type="button"
            onClick={() => switchSegment('WORK')}
            className="w-full rounded-xl bg-rose-600 py-3.5 text-base font-bold text-white hover:bg-rose-500"
          >
            Start Working Run →
          </button>
        )}

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <button
            type="button"
            onClick={togglePause}
            className={`rounded-xl py-3 text-sm font-bold ${
              status === 'running'
                ? 'bg-amber-600 text-white hover:bg-amber-500'
                : 'bg-emerald-600 text-white hover:bg-emerald-500'
            }`}
          >
            {status === 'running' ? 'Pause' : 'Resume'}
          </button>

          {activeSeg?.type === 'WORK' && (
            <button
              type="button"
              onClick={() => switchSegment('WORK')}
              className="rounded-xl border border-rose-700 bg-rose-950/30 py-3 text-sm font-semibold text-rose-200 hover:bg-rose-950/60"
            >
              + Split Leg
            </button>
          )}

          {activeSeg?.type === 'WORK' && (
            <button
              type="button"
              onClick={() => switchSegment('COOLDOWN')}
              className="rounded-xl border border-zinc-700 bg-zinc-800 py-3 text-sm font-semibold text-zinc-200 hover:border-zinc-500"
            >
              Cool-down
            </button>
          )}

          <button
            type="button"
            onClick={() => setPocketMode(true)}
            className="rounded-xl border border-zinc-700 bg-zinc-900 py-3 text-sm font-semibold text-zinc-300 hover:border-zinc-500"
          >
            Pocket Mode
          </button>
        </div>

        <button
          type="button"
          onClick={openFinishReview}
          className="w-full rounded-xl border border-emerald-700 bg-emerald-950/30 py-3 text-sm font-bold text-emerald-300 hover:bg-emerald-950/60"
        >
          Finish Run
        </button>
      </div>

      {/* Live Trail */}
      <LiveTrailSvg points={telemetry.allPoints} />

      {/* Live Splits & Segments */}
      {(liveSplits.length > 0 || segments.length > 0) && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 space-y-3">
          {liveSplits.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs font-medium text-emerald-400">Live Mile Splits</p>
              <div className="flex flex-wrap gap-2">
                {liveSplits.map((sp) => (
                  <span
                    key={sp.mile}
                    className="rounded-md border border-emerald-800/70 bg-emerald-950/30 px-2.5 py-1 text-xs font-semibold text-emerald-200"
                  >
                    Mile {sp.mile}: {formatPaceSecs(sp.secs)}
                  </span>
                ))}
              </div>
            </div>
          )}
          <div className="space-y-1">
            <p className="text-xs font-medium text-zinc-400">Segments ({segments.length})</p>
            {segments.map((seg, i) => (
              <div key={i} className="flex items-center justify-between text-xs text-zinc-300">
                <span>
                  {seg.label}{' '}
                  <span className="text-zinc-500">({seg.type})</span>
                  {i === activeSegIdx && <span className="ml-1.5 text-rose-400">● active</span>}
                </span>
                <span className="tabular-nums text-zinc-400">
                  {metersToMiles(computePointsDist(seg.points)).toFixed(2)} mi
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
