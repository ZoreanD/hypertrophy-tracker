'use client';

import { useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { updateCardioActivity, deleteCardioActivityAction } from '../../actions/cardio';
import { formatSportLabel, formatMiles } from '../../../lib/cardioFormat';
import { decryptRoute, type EncryptedRouteEnvelope } from '../../../lib/routeCrypto';
import { buildGpxXml } from '../../../lib/gpx';
import {
  formatHMS,
  formatPaceSecs,
  metersToFeet,
  metersToMiles,
  type MileSplit,
  type RoutePoint,
  type RunSegment,
  type RunSpikeRisk,
  type VdotZones,
} from '../../../lib/runningMath';
import {
  computeNegativeSplit,
  computeSubSplits,
  type BestEffortMedal,
} from '../../../lib/runningProgression';

const InteractiveRunMap = dynamic(() => import('./InteractiveRunMap'), {
  ssr: false,
  loading: () => (
    <div className="flex h-72 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 text-xs text-zinc-500">
      Loading interactive GPS map…
    </div>
  ),
});

type ActivityDetail = {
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
  elevationLossM: number | null;
  netCalories: number | null;
  activeCalories: number | null;
  avgHeartRate: number | null;
  maxHeartRate: number | null;
  intensityZone: string | null;
  trainingState: string;
  rpe: number | null;
  notes: string | null;
  visibility: 'PRIVATE' | 'FOLLOWERS';
  shareRoute: boolean;
  source: string | null;
  splits: MileSplit[];
  segments: RunSegment[];
  route: RoutePoint[];
  encryptedRoute: EncryptedRouteEnvelope | null;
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

function RouteMapSvg({ route }: { route: RoutePoint[] }) {
  if (route.length < 2) return null;

  const lats = route.map((p) => p.lat);
  const lons = route.map((p) => p.lon);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const avgLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const lonScale = Math.max(0.2, Math.cos(avgLatRad));

  const spanX = Math.max(1e-5, (maxLon - minLon) * lonScale);
  const spanY = Math.max(1e-5, maxLat - minLat);

  const width = 600;
  const height = 240;
  const pad = 22;
  const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
  const offsetX = (width - spanX * scale) / 2;
  const offsetY = (height - spanY * scale) / 2;

  const toXY = (p: RoutePoint) => ({
    x: offsetX + (p.lon - minLon) * lonScale * scale,
    y: height - (offsetY + (p.lat - minLat) * scale),
  });

  const coords = route.map(toXY);
  const pathD = coords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');
  const start = coords[0];
  const end = coords[coords.length - 1];

  const eles = route.map((p) => p.ele).filter((e): e is number => e != null && Number.isFinite(e));
  let elevPathD: string | null = null;
  if (eles.length >= 2) {
    const minEle = Math.min(...eles);
    const maxEle = Math.max(...eles);
    const eleSpan = Math.max(1, maxEle - minEle);
    const eleW = 600;
    const eleH = 68;
    const elePad = 6;
    const pts = route
      .map((p, i) => ({ x: (i / Math.max(1, route.length - 1)) * eleW, ele: p.ele }))
      .filter((x): x is { x: number; ele: number } => x.ele != null && Number.isFinite(x.ele));
    elevPathD = pts
      .map((p, idx) => {
        const y = eleH - elePad - ((p.ele - minEle) / eleSpan) * (eleH - elePad * 2);
        return `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(' ');
  }

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 space-y-3">
      <div className="flex items-center justify-between text-xs text-zinc-400">
        <span>GPS Route</span>
        <span>{route.length} pts · green start / rose finish</span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-56 rounded-lg bg-zinc-950 border border-zinc-800"
        role="img"
        aria-label="GPS route map"
      >
        <path d={pathD} fill="none" stroke="#f43f5e" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={start.x} cy={start.y} r="6" fill="#22c55e" stroke="#09090b" strokeWidth="2" />
        <circle cx={end.x} cy={end.y} r="6" fill="#f43f5e" stroke="#09090b" strokeWidth="2" />
      </svg>
      {elevPathD && (
        <div>
          <p className="text-[11px] text-zinc-500 mb-1">Elevation Profile</p>
          <svg
            viewBox="0 0 600 68"
            className="w-full h-16 rounded-lg bg-zinc-950 border border-zinc-800"
            role="img"
            aria-label="Elevation profile"
          >
            <path d={elevPathD} fill="none" stroke="#38bdf8" strokeWidth="2" />
          </svg>
        </div>
      )}
    </div>
  );
}

export default function RunDetailClient({
  activity,
  spike,
  priorMaxMeters,
  vdotScore,
  vdotZones,
  medals = [],
}: {
  activity: ActivityDetail;
  spike: { spikePct: number | null; risk: RunSpikeRisk } | null;
  priorMaxMeters: number;
  vdotScore: number | null;
  vdotZones: VdotZones | null;
  medals?: BestEffortMedal[];
}) {
  const router = useRouter();
  const [title, setTitle] = useState(activity.title ?? formatSportLabel(activity.sportType));
  const [intensityZone, setIntensityZone] = useState(activity.intensityZone ?? '');
  const [trainingState, setTrainingState] = useState(activity.trainingState || 'NORMAL');
  const [rpe, setRpe] = useState(activity.rpe != null ? String(activity.rpe) : '');
  const [notes, setNotes] = useState(activity.notes ?? '');
  const [visibility, setVisibility] = useState<'PRIVATE' | 'FOLLOWERS'>(activity.visibility);
  const [shareRoute, setShareRoute] = useState<boolean>(activity.shareRoute);
  const [splitInterval, setSplitInterval] = useState<'1' | '0.5'>('1');
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [unlockPass, setUnlockPass] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockErr, setUnlockErr] = useState<string | null>(null);
  const [unlockedRoute, setUnlockedRoute] = useState<RoutePoint[] | null>(null);

  const displayRoute = unlockedRoute ?? activity.route;
  const negSplit = useMemo(() => computeNegativeSplit(activity.splits), [activity.splits]);
  const halfMileSplits = useMemo(
    () => (displayRoute.length >= 2 ? computeSubSplits(displayRoute, 0.5) : []),
    [displayRoute],
  );
  const halfSplitPaces = halfMileSplits.map((s) => s.paceSecsPerMi).filter((p) => p > 0);
  const halfFastest = halfSplitPaces.length > 0 ? Math.min(...halfSplitPaces) : 0;
  const halfSlowest = halfSplitPaces.length > 0 ? Math.max(...halfSplitPaces) : 0;

  async function handleUnlockRoute(e: React.FormEvent) {
    e.preventDefault();
    if (!activity.encryptedRoute) return;
    setUnlocking(true);
    setUnlockErr(null);
    try {
      const pts = await decryptRoute(activity.encryptedRoute, unlockPass);
      setUnlockedRoute(pts);
    } catch {
      setUnlockErr('Incorrect passphrase — could not decrypt route.');
    } finally {
      setUnlocking(false);
    }
  }

  function handleDownloadDecryptedGpx() {
    if (!unlockedRoute || unlockedRoute.length === 0) return;
    const xml = buildGpxXml({
      title: activity.title,
      sportType: activity.sportType,
      startedAt: new Date(activity.startedAt),
      routeJson: unlockedRoute,
    });
    const blob = new Blob([xml], { type: 'application/gpx+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `run-${activity.date.slice(0, 10)}.gpx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const movingSecs = activity.movingSecs ?? activity.durationSecs;
  const elapsedSecs = activity.elapsedSecs ?? activity.durationSecs;
  const showElapsedDiff = Math.abs(elapsedSecs - movingSecs) >= 5;

  const workSegs = activity.segments.filter((s) => s.type === 'WORK');
  const nonWorkSegs = activity.segments.filter((s) => s.type !== 'WORK');
  const workTotalDistM = workSegs.reduce((sum, s) => sum + s.distanceM, 0);
  const workTotalMoving = workSegs.reduce((sum, s) => sum + s.movingSecs, 0);
  const workTotalPace = workTotalDistM >= 10 && workTotalMoving > 0
    ? Math.round((workTotalMoving / workTotalDistM) * 1609.344)
    : null;

  const splitPaces = activity.splits.map((s) => s.paceSecsPerMi).filter((p) => p > 0);
  const fastestPace = splitPaces.length > 0 ? Math.min(...splitPaces) : 0;
  const slowestPace = splitPaces.length > 0 ? Math.max(...splitPaces) : 0;

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    setErrMsg(null);
    const res = await updateCardioActivity(activity.id, {
      title,
      intensityZone: intensityZone || null,
      trainingState,
      rpe: rpe ? Number(rpe) : null,
      notes: notes || null,
      visibility,
      shareRoute,
    });
    setSaving(false);
    if (!res.success) {
      setErrMsg(res.error);
      return;
    }
    setSavedMsg('Saved changes.');
    router.refresh();
  }

  async function handleDelete() {
    if (!confirm('Delete this cardio session? This cannot be undone.')) return;
    const res = await deleteCardioActivityAction(activity.id);
    if (res.success) {
      router.push('/cardio');
    } else {
      setErrMsg(res.error);
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-800 pb-6">
        <div className="space-y-2">
          <Link href="/cardio" className="inline-block text-sm text-zinc-500 hover:text-zinc-300">
            ← Cardio Hub
          </Link>
          <h1 className="text-3xl font-bold tracking-tight text-white">
            🏃 {activity.title ?? formatSportLabel(activity.sportType)}
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-zinc-400">
              {new Date(activity.date.slice(0, 10) + 'T12:00:00').toLocaleDateString('en-US', {
                weekday: 'long', month: 'short', day: 'numeric', year: 'numeric',
              })}
            </span>
            <span className="rounded-full bg-rose-900/60 px-2 py-0.5 text-rose-300">
              {formatSportLabel(activity.sportType)}
            </span>
            {activity.intensityZone && (
              <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-zinc-200">
                {activity.intensityZone}
              </span>
            )}
            {activity.trainingState !== 'NORMAL' && (
              <span className="rounded-full bg-sky-950/70 px-2 py-0.5 text-sky-300">
                {activity.trainingState}
              </span>
            )}
            {spike && spike.risk !== 'SAFE' && spike.spikePct != null && (
              <span className={`rounded-full px-2 py-0.5 ${
                spike.risk === 'LARGE_SPIKE'
                  ? 'bg-red-950/80 text-red-300'
                  : 'bg-amber-950/80 text-amber-300'
              }`}>
                +{spike.spikePct}% vs 30d max ({metersToMiles(priorMaxMeters).toFixed(2)} mi)
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {unlockedRoute && unlockedRoute.length > 0 ? (
            <button
              type="button"
              onClick={handleDownloadDecryptedGpx}
              className="rounded-md border border-emerald-700 px-3 py-1.5 text-sm font-semibold text-emerald-300 hover:bg-emerald-950/40"
            >
              Download .gpx
            </button>
          ) : activity.route.length > 0 ? (
            <a
              href={`/api/cardio/${activity.id}/gpx`}
              className="rounded-md border border-emerald-700 px-3 py-1.5 text-sm font-semibold text-emerald-300 hover:bg-emerald-950/40"
            >
              Download .gpx
            </a>
          ) : null}
          <button
            type="button"
            onClick={handleDelete}
            className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm font-semibold text-zinc-400 hover:border-red-600 hover:text-red-400"
          >
            Delete
          </button>
        </div>
      </header>

      {/* Primary Stats Grid */}
      <section className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
          <p className="text-xs text-zinc-500">Distance</p>
          <p className="mt-1 text-2xl font-bold text-white">
            {formatMiles(activity.distanceMeters) ?? '—'}
          </p>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
          <p className="text-xs text-zinc-500">Moving Time</p>
          <p className="mt-1 text-2xl font-bold text-white">{formatHMS(movingSecs)}</p>
          {showElapsedDiff && (
            <p className="text-[11px] text-zinc-500">Elapsed: {formatHMS(elapsedSecs)}</p>
          )}
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
          <p className="text-xs text-zinc-500">Avg Pace</p>
          <p className="mt-1 text-2xl font-bold text-white">
            {formatPaceSecs(activity.avgPaceSecsPerMi) ?? '—'}
          </p>
          {activity.gapSecsPerMi != null && (
            <p className="text-[11px] text-sky-400">
              GAP: {formatPaceSecs(activity.gapSecsPerMi)}
            </p>
          )}
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
          <p className="text-xs text-zinc-500">Elevation</p>
          <p className="mt-1 text-2xl font-bold text-white">
            {activity.elevationGainM != null ? `+${metersToFeet(activity.elevationGainM)} ft` : '—'}
          </p>
          {activity.elevationLossM != null && activity.elevationLossM > 0 && (
            <p className="text-[11px] text-zinc-500">-{metersToFeet(activity.elevationLossM)} ft</p>
          )}
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
          <p className="text-xs text-zinc-500">Net Energy</p>
          <p className="mt-1 text-2xl font-bold text-emerald-400">
            {activity.netCalories != null
              ? `${Math.round(activity.netCalories)}`
              : activity.activeCalories != null
                ? `${Math.round(activity.activeCalories)}`
                : '—'}
            {(activity.netCalories != null || activity.activeCalories != null) && (
              <span className="ml-1 text-xs font-normal text-zinc-500">kcal</span>
            )}
          </p>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
          <p className="text-xs text-zinc-500">Heart Rate</p>
          <p className="mt-1 text-2xl font-bold text-rose-300">
            {activity.avgHeartRate != null ? `${activity.avgHeartRate}` : '—'}
            {activity.avgHeartRate != null && (
              <span className="ml-1 text-xs font-normal text-zinc-500">bpm</span>
            )}
          </p>
          {activity.maxHeartRate != null && (
            <p className="text-[11px] text-zinc-500">Max: {activity.maxHeartRate} bpm</p>
          )}
        </div>
      </section>

      {/* VDOT Race Zones */}
      {vdotZones && vdotScore != null && (
        <section className="rounded-xl border border-emerald-800/50 bg-emerald-950/15 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-emerald-300">
              Estimated VDOT: {vdotScore} (Daniels & Gilbert)
            </h2>
            <span className="text-xs text-zinc-400">Based on elapsed race time</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
            <div className="rounded bg-zinc-900/70 p-2">
              <p className="text-zinc-500">Easy (E)</p>
              <p className="font-semibold text-white">
                {formatPaceSecs(vdotZones.easyMaxSecsPerMi)?.replace(' /mi', '')}–{formatPaceSecs(vdotZones.easyMinSecsPerMi)}
              </p>
            </div>
            <div className="rounded bg-zinc-900/70 p-2">
              <p className="text-zinc-500">Marathon (M)</p>
              <p className="font-semibold text-white">{formatPaceSecs(vdotZones.marathonSecsPerMi)}</p>
            </div>
            <div className="rounded bg-zinc-900/70 p-2">
              <p className="text-zinc-500">Threshold (T)</p>
              <p className="font-semibold text-white">{formatPaceSecs(vdotZones.thresholdSecsPerMi)}</p>
            </div>
            <div className="rounded bg-zinc-900/70 p-2">
              <p className="text-zinc-500">Interval (I)</p>
              <p className="font-semibold text-white">{formatPaceSecs(vdotZones.intervalSecsPerMi)}</p>
            </div>
            <div className="rounded bg-zinc-900/70 p-2">
              <p className="text-zinc-500">Repetition (R)</p>
              <p className="font-semibold text-white">{formatPaceSecs(vdotZones.repetitionSecsPerMi)}</p>
            </div>
          </div>
        </section>
      )}

      {/* Route Map (plaintext or AES-256-GCM encrypted) */}
      {activity.encryptedRoute && !unlockedRoute ? (
        <section className="rounded-xl border border-zinc-700 bg-zinc-900 p-5 space-y-3">
          <div className="flex items-center gap-2">
            <span className="text-lg">🔒</span>
            <div>
              <h2 className="text-sm font-semibold text-white">Encrypted GPS Route (AES-256-GCM)</h2>
              <p className="text-xs text-zinc-400">
                Your route was encrypted on-device. Enter your passphrase to unlock the map and export GPX.
              </p>
            </div>
          </div>
          <form onSubmit={handleUnlockRoute} className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              value={unlockPass}
              onChange={(e) => setUnlockPass(e.target.value)}
              placeholder="Enter passphrase"
              className="flex-1 min-w-[200px] rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
            />
            <button
              type="submit"
              disabled={unlocking}
              className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {unlocking ? 'Unlocking…' : 'Unlock Map'}
            </button>
          </form>
          {unlockErr && <p className="text-xs text-red-400">{unlockErr}</p>}
        </section>
      ) : displayRoute.length >= 2 ? (
        <InteractiveRunMap route={displayRoute} />
      ) : null}

      {/* Best Efforts & Achievements */}
      {medals.length > 0 && (
        <section className="rounded-xl border border-amber-700/50 bg-amber-950/15 p-5 space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-amber-300">
            Best Efforts &amp; Achievements
          </h2>
          <div className="grid gap-2.5 sm:grid-cols-3">
            {medals.map((m) => (
              <div
                key={m.key}
                className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900/90 px-3.5 py-2.5"
              >
                <div>
                  <p className="text-xs text-zinc-400">
                    {m.rank === 1 ? '🥇 PR' : m.rank === 2 ? '🥈 2nd Best' : '🥉 3rd Best'} · {m.label}
                  </p>
                  <p className="text-base font-bold text-white">{formatHMS(m.timeSecs)}</p>
                </div>
                <span className="text-xs text-sky-400">{formatPaceSecs(m.paceSecsPerMi)}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Segments / Split-Run Breakdown */}
      {activity.segments.length >= 1 && (
        <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-white">
              Segments{activity.segments.length > 1 ? ` (${activity.segments.length})` : ''}
            </h2>
            {nonWorkSegs.length > 0 && workSegs.length > 0 && (
              <span className="text-xs text-zinc-400">
                Working total excludes warm-up / cool-down / recovery
              </span>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-zinc-800 text-left text-xs text-zinc-500">
                  <th className="py-2 pr-3">Segment</th>
                  <th className="py-2 pr-3">Type</th>
                  <th className="py-2 pr-3 text-right">Distance</th>
                  <th className="py-2 pr-3 text-right">Moving</th>
                  <th className="py-2 pr-3 text-right">Elapsed</th>
                  <th className="py-2 text-right">Pace</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {activity.segments.map((seg, idx) => (
                  <tr key={idx}>
                    <td className="py-2 pr-3 font-medium text-white">
                      {seg.label || `Segment ${idx + 1}`}
                    </td>
                    <td className="py-2 pr-3">
                      <span className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                        seg.type === 'WORK'
                          ? 'bg-rose-950/70 text-rose-300'
                          : 'bg-zinc-800 text-zinc-400'
                      }`}>
                        {seg.type}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-right text-zinc-200">
                      {formatMiles(seg.distanceM) ?? '—'}
                    </td>
                    <td className="py-2 pr-3 text-right text-zinc-200">
                      {formatHMS(seg.movingSecs)}
                    </td>
                    <td className="py-2 pr-3 text-right text-zinc-400">
                      {formatHMS(seg.elapsedSecs)}
                    </td>
                    <td className="py-2 text-right text-white">
                      {formatPaceSecs(seg.paceSecsPerMi) ?? '—'}
                    </td>
                  </tr>
                ))}
                {workSegs.length > 0 && (
                  <tr className="border-t border-zinc-700 font-semibold text-white">
                    <td className="py-2 pr-3" colSpan={2}>Working Total</td>
                    <td className="py-2 pr-3 text-right">{formatMiles(workTotalDistM) ?? '—'}</td>
                    <td className="py-2 pr-3 text-right">{formatHMS(workTotalMoving)}</td>
                    <td className="py-2 pr-3 text-right text-zinc-400">—</td>
                    <td className="py-2 text-right">{formatPaceSecs(workTotalPace) ?? '—'}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Mile / Half-Mile Splits */}
      {(activity.splits.length > 0 || halfMileSplits.length > 0) && (
        <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-white">Splits</h2>
            {halfMileSplits.length > 0 && (
              <div className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setSplitInterval('1')}
                  className={`rounded px-2.5 py-1 font-medium ${splitInterval === '1' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'}`}
                >
                  1 Mile
                </button>
                <button
                  type="button"
                  onClick={() => setSplitInterval('0.5')}
                  className={`rounded px-2.5 py-1 font-medium ${splitInterval === '0.5' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'}`}
                >
                  0.5 Mile
                </button>
              </div>
            )}
          </div>

          {negSplit && (
            <div className={`rounded-lg border px-3 py-2 text-xs ${
              negSplit.isNegativeSplit
                ? 'border-emerald-700/60 bg-emerald-950/30 text-emerald-200'
                : 'border-zinc-800 bg-zinc-950/60 text-zinc-400'
            }`}>
              {negSplit.isNegativeSplit ? (
                <>
                  <strong>⚡ Negative Split</strong> — 2nd half {formatHMS(Math.abs(negSplit.diffSecs))}/mi faster ({formatPaceSecs(negSplit.firstHalfPace)} → {formatPaceSecs(negSplit.secondHalfPace)})
                </>
              ) : (
                <>
                  Split balance: 1st half {formatPaceSecs(negSplit.firstHalfPace)} · 2nd half {formatPaceSecs(negSplit.secondHalfPace)}
                </>
              )}
            </div>
          )}

          <div className="overflow-x-auto">
            {splitInterval === '0.5' && halfMileSplits.length > 0 ? (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-800 text-left text-xs text-zinc-500">
                    <th className="py-2 pr-3">Split</th>
                    <th className="py-2 pr-3 text-right">Pace</th>
                    <th className="py-2 pr-3 text-right">Time</th>
                    <th className="py-2 pr-3 text-right">Elev</th>
                    <th className="py-2 w-40">Relative</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {halfMileSplits.map((sp) => {
                    const isFastest = !sp.isPartial && sp.paceSecsPerMi === halfFastest && halfSplitPaces.length > 1;
                    const range = Math.max(1, halfSlowest - halfFastest);
                    const barPct = halfSlowest > halfFastest
                      ? 40 + ((halfSlowest - sp.paceSecsPerMi) / range) * 60
                      : 75;
                    const elevFt = metersToFeet(sp.elevDeltaM);
                    return (
                      <tr key={sp.index}>
                        <td className="py-2 pr-3 font-medium text-white">
                          {sp.isPartial ? `${sp.label} (part)` : sp.label}
                        </td>
                        <td className={`py-2 pr-3 text-right font-semibold ${isFastest ? 'text-emerald-400' : 'text-white'}`}>
                          {formatPaceSecs(sp.paceSecsPerMi)}
                        </td>
                        <td className="py-2 pr-3 text-right text-zinc-300">
                          {formatHMS(sp.movingSecs)}
                        </td>
                        <td className="py-2 pr-3 text-right text-zinc-400">
                          {elevFt > 0 ? `+${elevFt}` : elevFt} ft
                        </td>
                        <td className="py-2">
                          <div className="h-2.5 w-full rounded bg-zinc-800 overflow-hidden">
                            <div
                              className={`h-full rounded ${isFastest ? 'bg-emerald-500' : 'bg-rose-500/80'}`}
                              style={{ width: `${Math.max(20, Math.min(100, barPct))}%` }}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-800 text-left text-xs text-zinc-500">
                    <th className="py-2 pr-3">Mile</th>
                    <th className="py-2 pr-3 text-right">Pace</th>
                    <th className="py-2 pr-3 text-right">GAP</th>
                    <th className="py-2 pr-3 text-right">Elev</th>
                    <th className="py-2 w-40">Relative</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {activity.splits.map((sp) => {
                    const isFastest = !sp.isPartial && sp.paceSecsPerMi === fastestPace && splitPaces.length > 1;
                    const range = Math.max(1, slowestPace - fastestPace);
                    const barPct = slowestPace > fastestPace
                      ? 40 + ((slowestPace - sp.paceSecsPerMi) / range) * 60
                      : 75;
                    const elevFt = metersToFeet(sp.elevDeltaM);
                    return (
                      <tr key={sp.mile}>
                        <td className="py-2 pr-3 font-medium text-white">
                          {sp.isPartial ? `${sp.mile} (part · ${metersToMiles(sp.distanceM).toFixed(2)} mi)` : sp.mile}
                        </td>
                        <td className={`py-2 pr-3 text-right font-semibold ${isFastest ? 'text-emerald-400' : 'text-white'}`}>
                          {formatPaceSecs(sp.paceSecsPerMi)}
                        </td>
                        <td className="py-2 pr-3 text-right text-sky-400">
                          {formatPaceSecs(sp.gapSecsPerMi) ?? '—'}
                        </td>
                        <td className="py-2 pr-3 text-right text-zinc-400">
                          {elevFt > 0 ? `+${elevFt}` : elevFt} ft
                        </td>
                        <td className="py-2">
                          <div className="h-2.5 w-full rounded bg-zinc-800 overflow-hidden">
                            <div
                              className={`h-full rounded ${isFastest ? 'bg-emerald-500' : 'bg-rose-500/80'}`}
                              style={{ width: `${Math.max(20, Math.min(100, barPct))}%` }}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}

      {/* Session Metadata Editor */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5">
        <h2 className="text-lg font-semibold text-white mb-4">Session Details</h2>
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              />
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
            <label className="block text-xs text-zinc-400 mb-1">Notes</label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="How did your legs feel? Weather, shoes, fueling…"
              className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
            />
          </div>

          <div className="flex flex-wrap items-center gap-5 border-t border-zinc-800 pt-3 text-sm text-zinc-300">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Visibility</label>
              <select
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as 'PRIVATE' | 'FOLLOWERS')}
                className="rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm text-white"
              >
                <option value="PRIVATE">Private (only you)</option>
                <option value="FOLLOWERS">Followers</option>
              </select>
            </div>
            {visibility === 'FOLLOWERS' && (
              <label className="flex items-center gap-2 pt-4 cursor-pointer">
                <input
                  type="checkbox"
                  checked={shareRoute}
                  onChange={(e) => setShareRoute(e.target.checked)}
                  className="accent-emerald-500"
                />
                Include GPS map when shared
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
            {savedMsg && <span className="text-sm text-emerald-400">{savedMsg}</span>}
            {errMsg && <span className="text-sm text-red-400">{errMsg}</span>}
          </div>
        </form>
      </section>
    </div>
  );
}
