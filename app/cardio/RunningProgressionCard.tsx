'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import { formatHMS, formatPaceSecs } from '../../lib/runningMath';
import type { RunningProgressionSummary } from '../../lib/runningProgression';

type ZoneFilter = 'all' | 'easy' | 'hard';

function formatDeltaSecs(delta: number | null): string | null {
  if (delta == null) return null;
  if (delta === 0) return 'even';
  const sign = delta < 0 ? '-' : '+';
  return `${sign}${formatHMS(Math.abs(delta))}/mi`;
}

export default function RunningProgressionCard({
  progression,
}: {
  progression: RunningProgressionSummary;
}) {
  const [zoneFilter, setZoneFilter] = useState<ZoneFilter>('all');

  const filteredSeries = useMemo(() => {
    const base = progression.paceSeries.filter((p) => {
      if (zoneFilter === 'easy') return p.zone === 'EASY' || p.zone === 'RECOVERY';
      if (zoneFilter === 'hard') {
        return ['THRESHOLD', 'INTERVAL', 'REPETITION', 'RACE', 'MARATHON'].includes(p.zone);
      }
      return true;
    });
    return base.map((p) => ({
      ...p,
      paceMin: Math.round((p.avgPaceSecs / 60) * 100) / 100,
      gapMin: p.gapSecs != null ? Math.round((p.gapSecs / 60) * 100) / 100 : null,
    }));
  }, [progression.paceSeries, zoneFilter]);

  const maxWeeklyMiles = Math.max(...progression.weeklyMileage8w.map((w) => w.miles), 1);

  if (progression.paceSeries.length === 0 && progression.bestEfforts.length === 0) {
    return null;
  }

  const paceDeltaStr = formatDeltaSecs(progression.paceDelta4wSecs);
  const easyDeltaStr = formatDeltaSecs(progression.easyPaceDelta4wSecs);

  return (
    <div className="space-y-6">
      {/* Running Progressive Overload */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">Running Progressive Overload</h2>
            <p className="text-xs text-zinc-400">
              Higher on the chart = faster pace. Track declining mile times, Zone 2 efficiency, VDOT, and weekly mileage.
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 p-0.5 text-xs">
            {([
              ['all', 'All'],
              ['easy', 'Easy (Z2)'],
              ['hard', 'Tempo / Race'],
            ] as [ZoneFilter, string][]).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setZoneFilter(key)}
                className={`rounded px-2.5 py-1 font-medium transition ${
                  zoneFilter === key
                    ? 'bg-zinc-800 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-3 grid-cols-2 sm:grid-cols-3">
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
            <p className="text-[11px] text-zinc-500">4-Wk Avg Pace Shift</p>
            <p className={`mt-0.5 text-lg font-bold ${
              progression.paceDelta4wSecs == null
                ? 'text-zinc-400'
                : progression.paceDelta4wSecs < 0
                  ? 'text-emerald-400'
                  : 'text-amber-300'
            }`}>
              {paceDeltaStr ?? 'Need 4w data'}
            </p>
            <p className="text-[10px] text-zinc-500">Negative = faster</p>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
            <p className="text-[11px] text-zinc-500">Zone 2 Base Shift</p>
            <p className={`mt-0.5 text-lg font-bold ${
              progression.easyPaceDelta4wSecs == null
                ? 'text-zinc-400'
                : progression.easyPaceDelta4wSecs < 0
                  ? 'text-emerald-400'
                  : 'text-amber-300'
            }`}>
              {easyDeltaStr ?? 'Need 4w Z2'}
            </p>
            <p className="text-[10px] text-zinc-500">Aerobic economy</p>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 col-span-2 sm:col-span-1">
            <p className="text-[11px] text-zinc-500">Latest VDOT (90d)</p>
            <p className="mt-0.5 text-lg font-bold text-white">
              {progression.latestVdot != null ? progression.latestVdot : '—'}
              {progression.vdotDelta != null && progression.vdotDelta !== 0 && (
                <span className={`ml-2 text-xs font-semibold ${
                  progression.vdotDelta > 0 ? 'text-emerald-400' : 'text-amber-300'
                }`}>
                  {progression.vdotDelta > 0 ? `+${progression.vdotDelta}` : progression.vdotDelta}
                </span>
              )}
            </p>
            <p className="text-[10px] text-zinc-500">Daniels-Gilbert fitness</p>
          </div>
        </div>

        {filteredSeries.length >= 2 ? (
          <div className="h-52 w-full pt-1">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={filteredSeries} margin={{ top: 6, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                <XAxis dataKey="label" tick={{ fill: '#71717a', fontSize: 11 }} />
                <YAxis
                  reversed
                  domain={['auto', 'auto']}
                  tick={{ fill: '#71717a', fontSize: 11 }}
                  width={44}
                  tickFormatter={(v) => `${Math.floor(v)}:${String(Math.round((v % 1) * 60)).padStart(2, '0')}`}
                />
                <Tooltip
                  contentStyle={{ backgroundColor: '#09090b', borderColor: '#27272a', fontSize: 12 }}
                  formatter={(value: unknown, name: unknown) => {
                    const num = Number(value);
                    if (!Number.isFinite(num)) return ['—', String(name)];
                    const secs = Math.round(num * 60);
                    return [formatPaceSecs(secs) ?? '—', name === 'paceMin' ? 'Avg Pace' : 'GAP'];
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="paceMin"
                  stroke="#f43f5e"
                  strokeWidth={2.5}
                  dot={{ r: 3 }}
                  name="paceMin"
                />
                <Line
                  type="monotone"
                  dataKey="gapMin"
                  stroke="#38bdf8"
                  strokeWidth={1.8}
                  strokeDasharray="4 4"
                  dot={false}
                  connectNulls
                  name="gapMin"
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="text-xs text-zinc-500">
            Log at least 2 runs in this filter to plot your pace &amp; GAP trend.
          </p>
        )}

        {/* 8-Week Mileage Trend */}
        <div className="border-t border-zinc-800 pt-4">
          <p className="mb-2 text-xs font-medium text-zinc-400">8-Week Mileage Trend</p>
          <div className="grid grid-cols-8 divide-x divide-zinc-800 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
            {progression.weeklyMileage8w.map((w, i) => {
              const isCurrent = i === progression.weeklyMileage8w.length - 1;
              const pct = w.miles > 0 ? Math.max((w.miles / maxWeeklyMiles) * 100, 10) : 0;
              return (
                <div key={w.week} className={`flex flex-col items-center p-2 ${isCurrent ? 'bg-zinc-800/40' : ''}`}>
                  <div className="flex h-16 w-full items-end justify-center">
                    <div
                      className={`w-3.5 rounded-t ${isCurrent ? 'bg-sky-400' : 'bg-zinc-700'}`}
                      style={{ height: `${pct}%` }}
                    />
                  </div>
                  <p className="mt-1.5 text-[11px] font-medium text-white">{w.miles.toFixed(1)}</p>
                  <p className="text-[10px] text-zinc-500 truncate max-w-full">{w.week}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* All-Time Personal Records (Best Efforts) */}
      {progression.bestEfforts.length > 0 && (
        <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-3">
          <div>
            <h2 className="text-lg font-semibold text-white">All-Time Best Efforts</h2>
            <p className="text-xs text-zinc-400">
              Fastest continuous splits detected across all your logged runs.
            </p>
          </div>
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-4">
            {progression.bestEfforts.map((pr) => (
              <Link
                key={pr.key}
                href={`/cardio/${pr.activityId}`}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3.5 hover:border-amber-500/60 transition"
              >
                <p className="text-xs text-amber-300 font-semibold">🥇 {pr.label}</p>
                <p className="mt-1 text-2xl font-bold text-white">{formatHMS(pr.timeSecs)}</p>
                <p className="text-[11px] text-sky-400">{formatPaceSecs(pr.paceSecsPerMi)}</p>
                <p className="mt-1 truncate text-[10px] text-zinc-500">
                  {pr.title} · {pr.date}
                </p>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
