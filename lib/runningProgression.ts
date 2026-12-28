// Pure, side-effect-free running progressive overload, Best Efforts PRs,
// Strava-style distance markers, sub-splits, negative splits, and profile data.

import {
  calculateVdot,
  haversineMeters,
  METERS_PER_FOOT,
  METERS_PER_MILE,
  type MileSplit,
  type RoutePoint,
} from './runningMath';

export type BestEffortDistance = {
  key: string;
  label: string;
  meters: number;
};

export const BEST_EFFORT_DISTANCES: BestEffortDistance[] = [
  { key: '400m', label: '400m', meters: 400 },
  { key: 'half_mi', label: '½ Mile', meters: 804.672 },
  { key: '1k', label: '1K', meters: 1000 },
  { key: '1mi', label: '1 Mile', meters: 1609.344 },
  { key: '2mi', label: '2 Mile', meters: 3218.688 },
  { key: '5k', label: '5K', meters: 5000 },
  { key: '10k', label: '10K', meters: 10000 },
  { key: 'half_marathon', label: 'Half Marathon', meters: 21097.5 },
];

export type BestEffort = {
  key: string;
  label: string;
  meters: number;
  timeSecs: number;
  paceSecsPerMi: number;
};

export type AllTimeBestEffort = BestEffort & {
  activityId: string;
  title: string;
  date: string;
};

export type BestEffortMedal = BestEffort & {
  rank: 1 | 2 | 3;
};

export type RunProgressionInput = {
  id: string;
  sportType: string;
  title: string | null;
  date: Date | string;
  startedAt?: Date | string;
  durationSecs: number;
  movingSecs?: number | null;
  elapsedSecs?: number | null;
  distanceMeters: number | null;
  avgPaceSecsPerMi?: number | null;
  gapSecsPerMi?: number | null;
  intensityZone?: string | null;
  routeJson?: unknown;
};

export type DistanceMarker = {
  lat: number;
  lon: number;
  mile: number;
  label: string;
  elapsedSecs: number;
  splitSecs: number;
  splitPaceSecsPerMi: number;
};

export type SubSplit = {
  index: number;
  label: string;
  distanceM: number;
  movingSecs: number;
  paceSecsPerMi: number;
  elevDeltaM: number;
  isPartial: boolean;
};

export type NegativeSplitResult = {
  firstHalfPace: number;
  secondHalfPace: number;
  diffSecs: number;
  isNegativeSplit: boolean;
};

export type PaceElevChartPoint = {
  mile: number;
  paceMinPerMi: number | null;
  elevFt: number | null;
};

export type PaceSeriesPoint = {
  id: string;
  date: string;
  label: string;
  title: string;
  zone: string;
  distanceMiles: number;
  avgPaceSecs: number;
  gapSecs: number | null;
  vdot: number | null;
  aerobicEff: number | null;
};

export type WeeklyMileagePoint = {
  week: string;
  miles: number;
  runs: number;
};

export type RunningProgressionSummary = {
  paceSeries: PaceSeriesPoint[];
  paceDelta4wSecs: number | null;
  easyPaceDelta4wSecs: number | null;
  latestVdot: number | null;
  vdotDelta: number | null;
  weeklyMileage8w: WeeklyMileagePoint[];
  bestEfforts: AllTimeBestEffort[];
};

const MIN_PLAUSIBLE_PACE_SECS_PER_MI = 100; // ~1:40/mi safety floor against GPS teleport glitches

function normalizeRoute(raw: unknown): RoutePoint[] {
  if (!Array.isArray(raw)) return [];
  const out: RoutePoint[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const lat = Number(o.lat);
    const lon = Number(o.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const pt: RoutePoint = { lat, lon };
    if (o.ele != null && Number.isFinite(Number(o.ele))) pt.ele = Number(o.ele);
    if (o.t != null && Number.isFinite(Number(o.t))) pt.t = Number(o.t);
    out.push(pt);
  }
  return out;
}

type CumSeries = {
  points: RoutePoint[];
  cumDistM: number[];
  cumTimeS: number[];
};

function buildCumulativeSeries(route: RoutePoint[]): CumSeries | null {
  if (route.length < 2) return null;
  const hasTimestamps = route.every((p) => p.t != null && Number.isFinite(p.t));
  if (!hasTimestamps) return null;

  const cleanPts: RoutePoint[] = [route[0]];
  const cumDistM: number[] = [0];
  const cumTimeS: number[] = [0];
  let dist = 0;
  let lastT = route[0].t!;

  for (let i = 1; i < route.length; i++) {
    const prev = cleanPts[cleanPts.length - 1];
    const curr = route[i];
    const t = curr.t!;
    const dt = t - lastT;
    if (dt < 0) continue;

    const step = haversineMeters(prev.lat, prev.lon, curr.lat, curr.lon);
    if (dt > 0 && step > 150 && step / dt > 12) continue;

    dist += step;
    lastT = t;
    cleanPts.push(curr);
    cumDistM.push(dist);
    cumTimeS.push(Math.max(cumTimeS[cumTimeS.length - 1], t - route[0].t!));
  }

  if (cleanPts.length < 2 || dist <= 0) return null;
  return { points: cleanPts, cumDistM, cumTimeS };
}

/**
 * Extracts best continuous efforts for standard Strava distances using an O(N)
 * two-pointer sliding window with linear interpolation on the trailing segment.
 */
export function extractBestEffortsFromRoute(
  route: RoutePoint[],
  fallbackDistM?: number | null,
  fallbackSecs?: number | null,
): BestEffort[] {
  const series = buildCumulativeSeries(route);
  const efforts: BestEffort[] = [];

  if (series) {
    const { cumDistM, cumTimeS } = series;
    const totalDist = cumDistM[cumDistM.length - 1];
    const n = cumDistM.length;

    for (const def of BEST_EFFORT_DISTANCES) {
      if (totalDist < def.meters) continue;
      const minPlausibleTime = (def.meters / METERS_PER_MILE) * MIN_PLAUSIBLE_PACE_SECS_PER_MI;
      let bestTime = Infinity;
      let right = 0;

      for (let left = 0; left < n - 1; left++) {
        const targetDist = cumDistM[left] + def.meters;
        if (targetDist > totalDist) break;

        if (right < left + 1) right = left + 1;
        while (right < n && cumDistM[right] < targetDist) {
          right += 1;
        }
        if (right >= n) break;

        const d0 = cumDistM[right - 1];
        const d1 = cumDistM[right];
        const t0 = cumTimeS[right - 1];
        const t1 = cumTimeS[right];
        const segD = d1 - d0;
        const frac = segD > 0 ? Math.max(0, Math.min(1, (targetDist - d0) / segD)) : 0;
        const endT = t0 + frac * (t1 - t0);
        const elapsed = endT - cumTimeS[left];

        if (elapsed >= minPlausibleTime && elapsed < bestTime) {
          bestTime = elapsed;
        }
      }

      if (Number.isFinite(bestTime) && bestTime > 0) {
        const timeSecs = Math.round(bestTime);
        efforts.push({
          key: def.key,
          label: def.label,
          meters: def.meters,
          timeSecs,
          paceSecsPerMi: Math.round((timeSecs / def.meters) * METERS_PER_MILE),
        });
      }
    }

    return efforts;
  }

  // Fallback when route is missing/timestamp-less: only infer cleanly when the
  // total run distance matches the benchmark within 8%.
  if (
    fallbackDistM != null &&
    fallbackDistM > 0 &&
    fallbackSecs != null &&
    fallbackSecs > 0
  ) {
    for (const def of BEST_EFFORT_DISTANCES) {
      if (fallbackDistM >= def.meters && fallbackDistM <= def.meters * 1.08) {
        const scaledSecs = (fallbackSecs / fallbackDistM) * def.meters;
        const minPlausibleTime = (def.meters / METERS_PER_MILE) * MIN_PLAUSIBLE_PACE_SECS_PER_MI;
        if (scaledSecs >= minPlausibleTime) {
          const timeSecs = Math.round(scaledSecs);
          efforts.push({
            key: def.key,
            label: def.label,
            meters: def.meters,
            timeSecs,
            paceSecsPerMi: Math.round((timeSecs / def.meters) * METERS_PER_MILE),
          });
        }
      }
    }
  }

  return efforts;
}

function toIsoDay(d: Date | string): string {
  if (d instanceof Date) return d.toISOString().slice(0, 10);
  return String(d).slice(0, 10);
}

function toDateObj(d: Date | string): Date {
  return d instanceof Date ? d : new Date(d);
}

function getEffortsForActivity(a: RunProgressionInput): BestEffort[] {
  const route = normalizeRoute(a.routeJson);
  const fallbackSecs = a.movingSecs ?? a.elapsedSecs ?? a.durationSecs;
  return extractBestEffortsFromRoute(route, a.distanceMeters, fallbackSecs);
}

export function computeAllTimeBestEfforts(activities: RunProgressionInput[]): AllTimeBestEffort[] {
  const bestByKey = new Map<string, AllTimeBestEffort>();

  for (const a of activities) {
    if (!a.sportType.toUpperCase().includes('RUN')) continue;
    const efforts = getEffortsForActivity(a);
    const day = toIsoDay(a.date);
    const title = a.title ?? 'Run';

    for (const eff of efforts) {
      const existing = bestByKey.get(eff.key);
      if (!existing || eff.timeSecs < existing.timeSecs) {
        bestByKey.set(eff.key, {
          ...eff,
          activityId: a.id,
          title,
          date: day,
        });
      }
    }
  }

  return BEST_EFFORT_DISTANCES
    .map((d) => bestByKey.get(d.key))
    .filter((x): x is AllTimeBestEffort => x != null);
}

export function rankRunBestEfforts(
  targetId: string,
  activities: RunProgressionInput[],
): BestEffortMedal[] {
  const target = activities.find((a) => a.id === targetId);
  if (!target) return [];
  const targetEfforts = getEffortsForActivity(target);
  if (targetEfforts.length === 0) return [];

  const board = new Map<string, { activityId: string; timeSecs: number }[]>();
  for (const a of activities) {
    if (!a.sportType.toUpperCase().includes('RUN')) continue;
    const efforts = a.id === targetId ? targetEfforts : getEffortsForActivity(a);
    for (const eff of efforts) {
      if (!board.has(eff.key)) board.set(eff.key, []);
      board.get(eff.key)!.push({ activityId: a.id, timeSecs: eff.timeSecs });
    }
  }

  const medals: BestEffortMedal[] = [];
  for (const eff of targetEfforts) {
    const entries = (board.get(eff.key) ?? []).slice().sort((a, b) => a.timeSecs - b.timeSecs);
    const idx = entries.findIndex((e) => e.activityId === targetId);
    if (idx === 0 || idx === 1 || idx === 2) {
      medals.push({
        ...eff,
        rank: (idx + 1) as 1 | 2 | 3,
      });
    }
  }
  return medals;
}

function formatMarkerLabel(mile: number): string {
  const rounded = Math.round(mile * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Computes interpolated lat/lon pins at every 0.5 mi or 1.0 mi crossing along a route.
 */
export function computeDistanceMarkers(
  route: RoutePoint[],
  intervalMiles: 0.5 | 1.0,
): DistanceMarker[] {
  if (route.length < 2) return [];
  const stepMeters = intervalMiles * METERS_PER_MILE;
  const markers: DistanceMarker[] = [];

  let cumDist = 0;
  let nextTarget = stepMeters;
  let lastMarkerTime = route[0].t ?? 0;
  let prevLat = route[0].lat;
  let prevLon = route[0].lon;
  let prevTime = route[0].t ?? 0;

  for (let i = 1; i < route.length; i++) {
    const curr = route[i];
    const currTime = curr.t ?? prevTime;
    const dt = currTime - prevTime;
    const segDist = haversineMeters(prevLat, prevLon, curr.lat, curr.lon);
    if (dt > 0 && segDist > 150 && segDist / dt > 12) continue;

    while (segDist > 0 && cumDist + segDist >= nextTarget) {
      const frac = Math.max(0, Math.min(1, (nextTarget - cumDist) / segDist));
      const lat = prevLat + frac * (curr.lat - prevLat);
      const lon = prevLon + frac * (curr.lon - prevLon);
      const elapsed = prevTime + frac * (currTime - prevTime) - (route[0].t ?? 0);
      const splitSecs = Math.max(1, elapsed - lastMarkerTime);
      const mile = Math.round((nextTarget / METERS_PER_MILE) * 10) / 10;

      markers.push({
        lat,
        lon,
        mile,
        label: formatMarkerLabel(mile),
        elapsedSecs: Math.round(elapsed),
        splitSecs: Math.round(splitSecs),
        splitPaceSecsPerMi: Math.round(splitSecs / intervalMiles),
      });

      lastMarkerTime = elapsed;
      nextTarget += stepMeters;
    }

    cumDist += segDist;
    prevLat = curr.lat;
    prevLon = curr.lon;
    prevTime = currTime;
  }

  return markers;
}

/**
 * Computes 0.5 mi or 1.0 mi split rows directly from route points.
 */
export function computeSubSplits(
  route: RoutePoint[],
  intervalMiles: 0.5 | 1.0,
): SubSplit[] {
  const series = buildCumulativeSeries(route);
  if (!series) return [];

  const { points, cumDistM, cumTimeS } = series;
  const stepMeters = intervalMiles * METERS_PER_MILE;
  const splits: SubSplit[] = [];

  let splitIdx = 1;
  let splitDist = 0;
  let splitSecs = 0;
  let splitElevDelta = 0;

  for (let i = 1; i < points.length; i++) {
    let remDist = cumDistM[i] - cumDistM[i - 1];
    let remSecs = cumTimeS[i] - cumTimeS[i - 1];
    const p0Ele = points[i - 1].ele;
    const p1Ele = points[i].ele;
    let remElev = p0Ele != null && p1Ele != null ? p1Ele - p0Ele : 0;

    while (remDist > 0 && splitDist + remDist >= stepMeters) {
      const need = stepMeters - splitDist;
      const frac = need / remDist;
      const addSecs = remSecs * frac;
      const addElev = remElev * frac;
      const totalSecs = Math.max(1, splitSecs + addSecs);
      const endMile = Math.round(splitIdx * intervalMiles * 10) / 10;

      splits.push({
        index: splitIdx,
        label: `Mile ${formatMarkerLabel(endMile)}`,
        distanceM: Math.round(stepMeters * 10) / 10,
        movingSecs: Math.round(totalSecs),
        paceSecsPerMi: Math.round(totalSecs / intervalMiles),
        elevDeltaM: Math.round((splitElevDelta + addElev) * 10) / 10,
        isPartial: false,
      });

      splitIdx += 1;
      remDist -= need;
      remSecs -= addSecs;
      remElev -= addElev;
      splitDist = 0;
      splitSecs = 0;
      splitElevDelta = 0;
    }

    splitDist += remDist;
    splitSecs += remSecs;
    splitElevDelta += remElev;
  }

  if (splitDist >= 80 && splitSecs > 0) {
    const endMile = Math.round(((splitIdx - 1) * intervalMiles + splitDist / METERS_PER_MILE) * 100) / 100;
    splits.push({
      index: splitIdx,
      label: `Mile ${endMile.toFixed(2)}`,
      distanceM: Math.round(splitDist * 10) / 10,
      movingSecs: Math.round(splitSecs),
      paceSecsPerMi: Math.round((splitSecs / splitDist) * METERS_PER_MILE),
      elevDeltaM: Math.round(splitElevDelta * 10) / 10,
      isPartial: true,
    });
  }

  return splits;
}

/**
 * Compares 1st-half average pace vs 2nd-half average pace across splits.
 */
export function computeNegativeSplit(splits: MileSplit[]): NegativeSplitResult | null {
  const fullSplits = splits.filter((s) => !s.isPartial && s.distanceM > 0 && s.movingSecs > 0);
  const basis = fullSplits.length >= 2 ? fullSplits : splits.filter((s) => s.distanceM > 0 && s.movingSecs > 0);
  if (basis.length < 2) return null;

  const totalDist = basis.reduce((sum, s) => sum + s.distanceM, 0);
  if (totalDist < METERS_PER_MILE) return null;

  const mid = Math.floor(basis.length / 2);
  const firstHalf = basis.slice(0, mid);
  const secondHalf = basis.slice(mid);
  if (firstHalf.length === 0 || secondHalf.length === 0) return null;

  const avgPace = (arr: MileSplit[]) => {
    const d = arr.reduce((sum, s) => sum + s.distanceM, 0);
    const t = arr.reduce((sum, s) => sum + s.movingSecs, 0);
    return d > 0 ? Math.round((t / d) * METERS_PER_MILE) : 0;
  };

  const firstHalfPace = avgPace(firstHalf);
  const secondHalfPace = avgPace(secondHalf);
  if (firstHalfPace <= 0 || secondHalfPace <= 0) return null;

  const diffSecs = secondHalfPace - firstHalfPace;
  return {
    firstHalfPace,
    secondHalfPace,
    diffSecs,
    isNegativeSplit: diffSecs < 0,
  };
}

/**
 * Builds up to 60 smoothed pace (min/mi) & elevation (ft) points for Recharts.
 */
export function buildPaceElevProfile(route: RoutePoint[]): PaceElevChartPoint[] {
  const series = buildCumulativeSeries(route);
  if (!series || series.points.length < 3) return [];

  const { points, cumDistM, cumTimeS } = series;
  const n = points.length;
  const raw: PaceElevChartPoint[] = [];

  for (let i = 0; i < n; i++) {
    const startIdx = Math.max(0, i - 2);
    const endIdx = Math.min(n - 1, i + 2);
    const dd = cumDistM[endIdx] - cumDistM[startIdx];
    const dt = cumTimeS[endIdx] - cumTimeS[startIdx];

    let paceMinPerMi: number | null = null;
    if (dd >= 8 && dt > 0) {
      const minPerMi = (dt / 60) / (dd / METERS_PER_MILE);
      if (minPerMi >= 4 && minPerMi <= 24) {
        paceMinPerMi = Math.round(minPerMi * 100) / 100;
      }
    }

    const elevFt = points[i].ele != null && Number.isFinite(points[i].ele)
      ? Math.round((points[i].ele! / METERS_PER_FOOT) * 10) / 10
      : null;

    raw.push({
      mile: Math.round((cumDistM[i] / METERS_PER_MILE) * 100) / 100,
      paceMinPerMi,
      elevFt,
    });
  }

  const maxPts = 60;
  if (raw.length <= maxPts) return raw;
  const out: PaceElevChartPoint[] = [];
  const stride = (raw.length - 1) / (maxPts - 1);
  for (let i = 0; i < maxPts; i++) {
    const idx = i === maxPts - 1 ? raw.length - 1 : Math.round(i * stride);
    out.push(raw[idx]);
  }
  return out;
}

/**
 * Full progressive overload rollup for running activities.
 */
export function buildRunningProgression(activities: RunProgressionInput[]): RunningProgressionSummary {
  const runs = activities
    .filter((a) => a.sportType.toUpperCase().includes('RUN'))
    .slice()
    .sort((a, b) => toDateObj(a.startedAt ?? a.date).getTime() - toDateObj(b.startedAt ?? b.date).getTime());

  const paceSeries: PaceSeriesPoint[] = [];
  for (const r of runs) {
    const distM = r.distanceMeters ?? 0;
    const moving = r.movingSecs ?? r.durationSecs;
    const elapsed = r.elapsedSecs ?? r.durationSecs;
    const avgPace = r.avgPaceSecsPerMi != null && r.avgPaceSecsPerMi > 0
      ? r.avgPaceSecsPerMi
      : distM >= 160 && moving > 0
        ? Math.round((moving / distM) * METERS_PER_MILE)
        : null;
    if (avgPace == null || distM < 160) continue;

    const vdot = distM >= 800 && elapsed >= 120 ? calculateVdot(distM, elapsed) : null;
    const dateIso = toIsoDay(r.date);
    const label = new Date(`${dateIso}T12:00:00.000Z`).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });

    paceSeries.push({
      id: r.id,
      date: dateIso,
      label,
      title: r.title ?? 'Run',
      zone: (r.intensityZone ?? 'UNTAGGED').toUpperCase(),
      distanceMiles: Math.round((distM / METERS_PER_MILE) * 100) / 100,
      avgPaceSecs: Math.round(avgPace),
      gapSecs: r.gapSecsPerMi != null && r.gapSecsPerMi > 0 ? Math.round(r.gapSecsPerMi) : null,
      vdot,
      aerobicEff: vdot,
    });
  }

  const now = Date.now();
  const d28 = now - 28 * 86400000;
  const d56 = now - 56 * 86400000;
  const d90 = now - 90 * 86400000;

  const avgOf = (arr: PaceSeriesPoint[]) =>
    arr.length > 0 ? Math.round(arr.reduce((s, x) => s + x.avgPaceSecs, 0) / arr.length) : null;

  const recent4w = paceSeries.filter((p) => new Date(`${p.date}T12:00:00.000Z`).getTime() >= d28);
  const prior4w = paceSeries.filter((p) => {
    const t = new Date(`${p.date}T12:00:00.000Z`).getTime();
    return t >= d56 && t < d28;
  });

  const recAvg = avgOf(recent4w);
  const priAvg = avgOf(prior4w);
  const paceDelta4wSecs = recAvg != null && priAvg != null ? recAvg - priAvg : null;

  const isEasy = (z: string) => z === 'EASY' || z === 'RECOVERY';
  const recEasyAvg = avgOf(recent4w.filter((p) => isEasy(p.zone)));
  const priEasyAvg = avgOf(prior4w.filter((p) => isEasy(p.zone)));
  const easyPaceDelta4wSecs = recEasyAvg != null && priEasyAvg != null ? recEasyAvg - priEasyAvg : null;

  const vdot90 = paceSeries.filter(
    (p) => p.vdot != null && new Date(`${p.date}T12:00:00.000Z`).getTime() >= d90,
  );
  const latestVdot = vdot90.length > 0 ? vdot90[vdot90.length - 1].vdot : null;
  const firstVdot = vdot90.length >= 2 ? vdot90[0].vdot : null;
  const vdotDelta =
    latestVdot != null && firstVdot != null
      ? Math.round((latestVdot - firstVdot) * 10) / 10
      : null;

  const weeklyMileage8w: WeeklyMileagePoint[] = [];
  for (let i = 7; i >= 0; i--) {
    const weekStart = new Date();
    weekStart.setDate(weekStart.getDate() - (i * 7 + 6));
    weekStart.setHours(0, 0, 0, 0);
    const weekEnd = new Date();
    weekEnd.setDate(weekEnd.getDate() - i * 7);
    weekEnd.setHours(23, 59, 59, 999);

    const wRuns = runs.filter((r) => {
      const dt = toDateObj(r.startedAt ?? r.date);
      return dt >= weekStart && dt <= weekEnd;
    });
    const miles = Math.round(
      wRuns.reduce((sum, r) => sum + ((r.distanceMeters ?? 0) / METERS_PER_MILE), 0) * 10,
    ) / 10;

    weeklyMileage8w.push({
      week: weekStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      miles,
      runs: wRuns.length,
    });
  }

  return {
    paceSeries,
    paceDelta4wSecs,
    easyPaceDelta4wSecs,
    latestVdot,
    vdotDelta,
    weeklyMileage8w,
    bestEfforts: computeAllTimeBestEfforts(runs),
  };
}
