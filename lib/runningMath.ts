// Evidence-based running physiology & telemetry math:
//   - Daniels & Gilbert (1979): VDOT effective VO2max & 5 training pace zones
//   - Riegel (1981): cross-distance race time projection
//   - Minetti et al. (2002, J Appl Physiol): gradient energy cost & Grade-Adjusted Pace (GAP)
//   - Frandsen et al. (2025, BJSM): 30-day max single-session distance cap (+10%)

export const METERS_PER_MILE = 1609.344;
export const METERS_PER_FOOT = 0.3048;

export type GpsPoint = {
  lat: number;
  lon: number;
  ele?: number | null;
  timeMs: number;
  hr?: number | null;
};

export type MileSplit = {
  mile: number;
  distanceM: number;
  movingSecs: number;
  elapsedSecs: number;
  paceSecsPerMi: number;
  gapSecsPerMi: number | null;
  elevDeltaM: number;
  isPartial: boolean;
};

export type RunSegmentType = 'WARMUP' | 'WORK' | 'RECOVERY' | 'COOLDOWN';

export type RunSegment = {
  type: RunSegmentType;
  label?: string;
  distanceM: number;
  movingSecs: number;
  elapsedSecs: number;
  paceSecsPerMi: number | null;
  gapSecsPerMi: number | null;
  elevGainM?: number;
  splits?: MileSplit[];
};

export type RoutePoint = {
  lat: number;
  lon: number;
  ele?: number;
  t?: number;
};

export type VdotZones = {
  vdot: number;
  easyMinSecsPerMi: number;
  easyMaxSecsPerMi: number;
  marathonSecsPerMi: number;
  thresholdSecsPerMi: number;
  intervalSecsPerMi: number;
  repetitionSecsPerMi: number;
};

export type AnalyzedTrack = {
  distanceMeters: number;
  movingSecs: number;
  elapsedSecs: number;
  avgPaceSecsPerMi: number | null;
  gapSecsPerMi: number | null;
  elevationGainM: number;
  elevationLossM: number;
  netCalories: number;
  avgHeartRate: number | null;
  maxHeartRate: number | null;
  splits: MileSplit[];
  segments: RunSegment[];
  route: RoutePoint[];
  startedAt: Date;
  endedAt: Date;
};

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/** Minetti et al. (2002) polynomial for running energy cost in J / (kg * m). */
export function minettiRunningCostJPerKgM(grade: number): number {
  const i = Math.max(-0.45, Math.min(0.45, grade));
  const i2 = i * i;
  const i3 = i2 * i;
  const i4 = i3 * i;
  const i5 = i4 * i;
  return 155.4 * i5 - 30.4 * i4 - 43.3 * i3 + 46.3 * i2 + 19.5 * i + 3.6;
}

/** Multiplier converting raw distance into flat-equivalent distance for GAP. */
export function gapMultiplier(grade: number): number {
  return minettiRunningCostJPerKgM(grade) / 3.6;
}

/** Net locomotion energy cost in kcal (excludes resting BMR). */
export function minettiNetKcal(distanceMeters: number, grade: number, weightKg: number): number {
  if (distanceMeters <= 0 || weightKg <= 0) return 0;
  return (minettiRunningCostJPerKgM(grade) * weightKg * distanceMeters) / 4184;
}

/** Daniels & Gilbert (1979) VDOT score from a distance (m) and elapsed time (s). */
export function calculateVdot(distanceMeters: number, durationSecs: number): number | null {
  if (!Number.isFinite(distanceMeters) || !Number.isFinite(durationSecs)) return null;
  if (distanceMeters < 800 || durationSecs < 120) return null;

  const t = durationSecs / 60;
  const v = distanceMeters / t; // m/min
  const vo2 = -4.60 + 0.182258 * v + 0.000104 * v * v;
  const pct = 0.8 + 0.1894393 * Math.exp(-0.012778 * t) + 0.2989558 * Math.exp(-0.1932605 * t);
  if (pct <= 0) return null;

  const vdot = vo2 / pct;
  if (!Number.isFinite(vdot) || vdot < 15 || vdot > 90) return null;
  return Math.round(vdot * 10) / 10;
}

/** Solves Daniels-Gilbert VO2 quadratic for pace in seconds per mile. */
export function velocityForVo2(targetVo2: number): number {
  const a = 0.000104;
  const b = 0.182258;
  const c = -4.60 - targetVo2;
  const disc = b * b - 4 * a * c;
  if (disc <= 0) return 0;
  const vMetersPerMin = (-b + Math.sqrt(disc)) / (2 * a);
  if (vMetersPerMin <= 0) return 0;
  return Math.round((METERS_PER_MILE / vMetersPerMin) * 60);
}

/** Five physiological training pace zones (secs/mi) derived from VDOT. */
export function vdotTrainingPaces(vdot: number): VdotZones {
  return {
    vdot,
    easyMinSecsPerMi: velocityForVo2(vdot * 0.59), // slowest easy pace
    easyMaxSecsPerMi: velocityForVo2(vdot * 0.72), // fastest easy pace
    marathonSecsPerMi: velocityForVo2(vdot * 0.81),
    thresholdSecsPerMi: velocityForVo2(vdot * 0.87),
    intervalSecsPerMi: velocityForVo2(vdot * 0.975),
    repetitionSecsPerMi: velocityForVo2(vdot * 1.03),
  };
}

/** Riegel (1981) empirical cross-distance race time prediction. */
export function riegelPredictSecs(
  knownDistM: number,
  knownSecs: number,
  targetDistM: number,
  exponent = 1.06,
): number {
  if (knownDistM <= 0 || knownSecs <= 0 || targetDistM <= 0) return 0;
  return Math.round(knownSecs * Math.pow(targetDistM / knownDistM, exponent));
}

export type SingleRunCap = {
  maxSingleRunMeters: number;
  safeCapMeters: number | null;
};

/** Frandsen et al. (2025, BJSM): 30-day max single-session distance cap (+10%). */
export function computeSingleRunCap30d(recentRunDistancesM: number[]): SingleRunCap {
  const valid = recentRunDistancesM.filter((d) => Number.isFinite(d) && d > 0);
  const maxSingleRunMeters = valid.length > 0 ? Math.max(...valid) : 0;
  return {
    maxSingleRunMeters: Math.round(maxSingleRunMeters),
    safeCapMeters: maxSingleRunMeters > 0 ? Math.round(maxSingleRunMeters * 1.10) : null,
  };
}

export type RunSpikeRisk = 'SAFE' | 'SMALL_SPIKE' | 'LARGE_SPIKE';

export function assessRunSpike(
  distanceM: number,
  maxSingleRunMeters: number,
): { spikePct: number | null; risk: RunSpikeRisk } {
  if (maxSingleRunMeters <= 0 || distanceM <= 0) {
    return { spikePct: null, risk: 'SAFE' };
  }
  const spikePct = Math.round(((distanceM - maxSingleRunMeters) / maxSingleRunMeters) * 100);
  if (spikePct <= 10) return { spikePct, risk: 'SAFE' };
  if (spikePct <= 100) return { spikePct, risk: 'SMALL_SPIKE' };
  return { spikePct, risk: 'LARGE_SPIKE' };
}

/** Simplifies a GPS track to compact RoutePoint[] capped at maxPoints. */
export function simplifyRoute(points: GpsPoint[], maxPoints = 220): RoutePoint[] {
  if (points.length === 0) return [];
  const t0 = points[0].timeMs;
  const mapPoint = (p: GpsPoint): RoutePoint => {
    const out: RoutePoint = {
      lat: Math.round(p.lat * 1e5) / 1e5,
      lon: Math.round(p.lon * 1e5) / 1e5,
      t: Math.max(0, Math.round((p.timeMs - t0) / 1000)),
    };
    if (p.ele != null && Number.isFinite(p.ele)) {
      out.ele = Math.round(p.ele * 10) / 10;
    }
    return out;
  };

  if (points.length <= maxPoints) {
    return points.map(mapPoint);
  }

  const out: RoutePoint[] = [];
  const stride = (points.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    const idx = i === maxPoints - 1 ? points.length - 1 : Math.round(i * stride);
    out.push(mapPoint(points[idx]));
  }
  return out;
}

type ProcessedStep = {
  dist: number;
  dt: number;
  isMoving: boolean;
  gapDist: number;
  elevDelta: number;
  gain: number;
  loss: number;
  kcal: number;
  elapsedDt: number;
};

function computeSteps(
  points: GpsPoint[],
  weightKg: number,
  pauseSpeedMps: number,
  pauseGapSecs: number,
): ProcessedStep[] {
  const steps: ProcessedStep[] = [];
  let eleAnchor: number | null = points[0]?.ele != null && Number.isFinite(points[0].ele) ? points[0].ele : null;
  let lastValidEle: number | null = eleAnchor;

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const dt = (curr.timeMs - prev.timeMs) / 1000;
    if (dt <= 0) continue;

    const rawDist = haversineMeters(prev.lat, prev.lon, curr.lat, curr.lon);
    const speed = rawDist / dt;

    // Filter obvious GPS teleport spikes
    if (rawDist > 150 && speed > 12) {
      continue;
    }

    const isMoving = dt <= pauseGapSecs && speed >= pauseSpeedMps && rawDist > 0;
    let rawElevDelta = 0;
    let gain = 0;
    let loss = 0;

    if (curr.ele != null && Number.isFinite(curr.ele)) {
      if (lastValidEle != null) {
        rawElevDelta = curr.ele - lastValidEle;
      }
      if (eleAnchor == null) {
        eleAnchor = curr.ele;
      } else {
        const diff = curr.ele - eleAnchor;
        if (diff >= 3) {
          gain = diff;
          eleAnchor = curr.ele;
        } else if (diff <= -3) {
          loss = -diff;
          eleAnchor = curr.ele;
        }
      }
      lastValidEle = curr.ele;
    }

    let stepGrade = 0;
    if (isMoving && rawDist >= 1 && curr.ele != null && prev.ele != null) {
      // Clamp step grade gently to prevent noisy GPS elevation jumps from exploding GAP
      stepGrade = Math.max(-0.45, Math.min(0.45, rawElevDelta / rawDist));
    }

    const gapDist = isMoving ? rawDist * gapMultiplier(stepGrade) : 0;
    const kcal = isMoving ? minettiNetKcal(rawDist, stepGrade, weightKg) : 0;

    steps.push({
      dist: isMoving ? rawDist : 0,
      dt: isMoving ? dt : 0,
      elapsedDt: dt,
      isMoving,
      gapDist,
      elevDelta: isMoving ? rawElevDelta : 0,
      gain,
      loss,
      kcal,
    });
  }

  return steps;
}

function buildSplitsFromSteps(steps: ProcessedStep[]): MileSplit[] {
  const splits: MileSplit[] = [];
  let mileIdx = 1;
  let splitDist = 0;
  let splitMoving = 0;
  let splitElapsed = 0;
  let splitGapDist = 0;
  let splitElevDelta = 0;

  for (const s of steps) {
    splitElapsed += s.elapsedDt;
    if (!s.isMoving || s.dist <= 0) {
      continue;
    }

    let remDist = s.dist;
    let remMoving = s.dt;
    let remGap = s.gapDist;
    let remElev = s.elevDelta;

    while (splitDist + remDist >= METERS_PER_MILE) {
      const need = METERS_PER_MILE - splitDist;
      const frac = remDist > 0 ? need / remDist : 0;

      const addMoving = remMoving * frac;
      const addGap = remGap * frac;
      const addElev = remElev * frac;

      const totalMoving = splitMoving + addMoving;
      const totalGap = splitGapDist + addGap;

      splits.push({
        mile: mileIdx,
        distanceM: Math.round(METERS_PER_MILE * 10) / 10,
        movingSecs: Math.round(totalMoving),
        elapsedSecs: Math.round(Math.max(totalMoving, splitElapsed)),
        paceSecsPerMi: Math.round(totalMoving),
        gapSecsPerMi: totalGap > 0 ? Math.round((totalMoving * METERS_PER_MILE) / totalGap) : null,
        elevDeltaM: Math.round((splitElevDelta + addElev) * 10) / 10,
        isPartial: false,
      });

      mileIdx += 1;
      remDist -= need;
      remMoving -= addMoving;
      remGap -= addGap;
      remElev -= addElev;

      splitDist = 0;
      splitMoving = 0;
      splitElapsed = 0;
      splitGapDist = 0;
      splitElevDelta = 0;
    }

    splitDist += remDist;
    splitMoving += remMoving;
    splitGapDist += remGap;
    splitElevDelta += remElev;
  }

  if (splitDist >= 80 && splitMoving > 0) {
    const pace = Math.round((splitMoving / splitDist) * METERS_PER_MILE);
    const gap = splitGapDist > 0 ? Math.round((splitMoving / splitGapDist) * METERS_PER_MILE) : null;
    splits.push({
      mile: mileIdx,
      distanceM: Math.round(splitDist * 10) / 10,
      movingSecs: Math.round(splitMoving),
      elapsedSecs: Math.round(Math.max(splitMoving, splitElapsed)),
      paceSecsPerMi: pace,
      gapSecsPerMi: gap,
      elevDeltaM: Math.round(splitElevDelta * 10) / 10,
      isPartial: true,
    });
  }

  return splits;
}

/**
 * Analyzes one or more GPS track segments (`<trkseg>`).
 * Preserves per-segment telemetry for split runs AND computes combined totals & mile splits.
 */
export function analyzeGpsTrack(
  segments: GpsPoint[][],
  opts?: { weightKg?: number; pauseSpeedMps?: number; pauseGapSecs?: number },
): AnalyzedTrack {
  const weightKg = opts?.weightKg && opts.weightKg > 0 ? opts.weightKg : 75;
  const pauseSpeedMps = opts?.pauseSpeedMps ?? 0.6;
  const pauseGapSecs = opts?.pauseGapSecs ?? 15;

  const nonEmptySegments = segments
    .map((seg) => [...seg].sort((a, b) => a.timeMs - b.timeMs))
    .filter((seg) => seg.length >= 2);

  if (nonEmptySegments.length === 0) {
    throw new Error('GPX track must contain at least 2 valid timestamped points');
  }

  const allPoints: GpsPoint[] = [];
  const allSteps: ProcessedStep[] = [];
  const parsedSegments: RunSegment[] = [];

  let totalDist = 0;
  let totalMoving = 0;
  let totalGapDist = 0;
  let totalGain = 0;
  let totalLoss = 0;
  let totalKcal = 0;

  for (let i = 0; i < nonEmptySegments.length; i++) {
    const seg = nonEmptySegments[i];
    allPoints.push(...seg);
    const segSteps = computeSteps(seg, weightKg, pauseSpeedMps, pauseGapSecs);
    allSteps.push(...segSteps);

    let segDist = 0;
    let segMoving = 0;
    let segGap = 0;
    let segGain = 0;
    let segLoss = 0;
    let segKcal = 0;
    for (const s of segSteps) {
      segDist += s.dist;
      segMoving += s.dt;
      segGap += s.gapDist;
      segGain += s.gain;
      segLoss += s.loss;
      segKcal += s.kcal;
    }

    const segElapsed = Math.max(
      Math.round(segMoving),
      Math.round((seg[seg.length - 1].timeMs - seg[0].timeMs) / 1000),
    );
    const segPace = segDist >= 10 && segMoving > 0 ? Math.round((segMoving / segDist) * METERS_PER_MILE) : null;
    const segGapPace = segGap >= 10 && segMoving > 0 ? Math.round((segMoving / segGap) * METERS_PER_MILE) : null;

    if (segDist > 0 || segMoving > 0) {
      parsedSegments.push({
        type: 'WORK',
        label: nonEmptySegments.length > 1 ? `Leg ${i + 1}` : 'Working Run',
        distanceM: Math.round(segDist * 10) / 10,
        movingSecs: Math.round(segMoving),
        elapsedSecs: segElapsed,
        paceSecsPerMi: segPace,
        gapSecsPerMi: segGapPace,
        elevGainM: Math.round(segGain * 10) / 10,
        splits: buildSplitsFromSteps(segSteps),
      });
    }

    totalDist += segDist;
    totalMoving += segMoving;
    totalGapDist += segGap;
    totalGain += segGain;
    totalLoss += segLoss;
    totalKcal += segKcal;
  }

  const startedAt = new Date(nonEmptySegments[0][0].timeMs);
  const lastSeg = nonEmptySegments[nonEmptySegments.length - 1];
  const endedAt = new Date(lastSeg[lastSeg.length - 1].timeMs);

  const movingSecs = Math.max(1, Math.round(totalMoving));
  const elapsedSecs = Math.max(movingSecs, Math.round((endedAt.getTime() - startedAt.getTime()) / 1000));
  const avgPaceSecsPerMi = totalDist >= 10 ? Math.round((movingSecs / totalDist) * METERS_PER_MILE) : null;
  const gapSecsPerMi = totalGapDist >= 10 ? Math.round((movingSecs / totalGapDist) * METERS_PER_MILE) : null;

  const hrValues = allPoints
    .map((p) => p.hr)
    .filter((h): h is number => h != null && Number.isFinite(h) && h > 0);
  const avgHeartRate = hrValues.length > 0
    ? Math.round(hrValues.reduce((sum, h) => sum + h, 0) / hrValues.length)
    : null;
  const maxHeartRate = hrValues.length > 0 ? Math.round(Math.max(...hrValues)) : null;

  return {
    distanceMeters: Math.round(totalDist * 10) / 10,
    movingSecs,
    elapsedSecs,
    avgPaceSecsPerMi,
    gapSecsPerMi,
    elevationGainM: Math.round(totalGain * 10) / 10,
    elevationLossM: Math.round(totalLoss * 10) / 10,
    netCalories: Math.round(totalKcal),
    avgHeartRate,
    maxHeartRate,
    splits: buildSplitsFromSteps(allSteps),
    segments: parsedSegments,
    route: simplifyRoute(allPoints, 220),
    startedAt,
    endedAt,
  };
}

export type TypedGpsSegment = {
  type: RunSegmentType;
  label?: string;
  points: GpsPoint[];
};

/**
 * Trims points within `trimMeters` cumulative distance from start and end.
 * Used strictly for stored route map privacy (never affects run distance/splits/calories).
 */
export function trimRouteEnds(points: GpsPoint[], trimMeters: number): GpsPoint[] {
  if (!Number.isFinite(trimMeters) || trimMeters <= 0) return points;
  if (points.length < 2) return [];

  const cum: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    cum.push(cum[i - 1] + haversineMeters(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon));
  }
  const total = cum[cum.length - 1];
  if (total <= trimMeters * 2) return [];

  let startIdx = 0;
  while (startIdx < cum.length && cum[startIdx] < trimMeters) startIdx++;

  let endIdx = cum.length - 1;
  while (endIdx > startIdx && total - cum[endIdx] < trimMeters) endIdx--;

  const sliced = points.slice(startIdx, endIdx + 1);
  return sliced.length >= 2 ? sliced : [];
}

/**
 * Analyzes live-tracked typed segments (WARMUP / WORK / RECOVERY / COOLDOWN).
 * Working totals & splits reflect WORK segments only (falling back to all if no WORK points),
 * while netCalories, elevation, HR, and route cover the full session.
 */
export function analyzeTypedGpsSegments(
  segments: TypedGpsSegment[],
  opts?: {
    weightKg?: number;
    pauseSpeedMps?: number;
    pauseGapSecs?: number;
    trimRouteEndsMeters?: number;
  },
): AnalyzedTrack {
  const weightKg = opts?.weightKg && opts.weightKg > 0 ? opts.weightKg : 75;
  const pauseSpeedMps = opts?.pauseSpeedMps ?? 0.6;
  const pauseGapSecs = opts?.pauseGapSecs ?? 15;
  const trimMeters = opts?.trimRouteEndsMeters ?? 0;

  const usable = segments
    .map((seg) => ({
      ...seg,
      points: [...seg.points].sort((a, b) => a.timeMs - b.timeMs),
    }))
    .filter((seg) => seg.points.length >= 2);

  if (usable.length === 0) {
    throw new Error('Live run must contain at least 2 valid GPS points.');
  }

  const allPoints: GpsPoint[] = [];
  const allSteps: ProcessedStep[] = [];
  const workSteps: ProcessedStep[] = [];
  const parsedSegments: RunSegment[] = [];

  let totalDist = 0;
  let totalMoving = 0;
  let totalGapDist = 0;
  let totalGain = 0;
  let totalLoss = 0;
  let totalKcal = 0;

  let workDist = 0;
  let workMoving = 0;
  let workGapDist = 0;
  let hasWorkSeg = false;

  for (let i = 0; i < usable.length; i++) {
    const seg = usable[i];
    allPoints.push(...seg.points);
    const segSteps = computeSteps(seg.points, weightKg, pauseSpeedMps, pauseGapSecs);
    allSteps.push(...segSteps);

    let segDist = 0;
    let segMoving = 0;
    let segGap = 0;
    let segGain = 0;
    let segLoss = 0;
    let segKcal = 0;
    for (const s of segSteps) {
      segDist += s.dist;
      segMoving += s.dt;
      segGap += s.gapDist;
      segGain += s.gain;
      segLoss += s.loss;
      segKcal += s.kcal;
    }

    const segElapsed = Math.max(
      Math.round(segMoving),
      Math.round((seg.points[seg.points.length - 1].timeMs - seg.points[0].timeMs) / 1000),
    );
    const segPace = segDist >= 10 && segMoving > 0 ? Math.round((segMoving / segDist) * METERS_PER_MILE) : null;
    const segGapPace = segGap >= 10 && segMoving > 0 ? Math.round((segMoving / segGap) * METERS_PER_MILE) : null;

    const defaultLabel =
      seg.type === 'WARMUP'
        ? 'Warm-up'
        : seg.type === 'COOLDOWN'
          ? 'Cool-down'
          : seg.type === 'RECOVERY'
            ? 'Recovery'
            : `Leg ${parsedSegments.filter((x) => x.type === 'WORK').length + 1}`;

    parsedSegments.push({
      type: seg.type,
      label: seg.label?.trim() || defaultLabel,
      distanceM: Math.round(segDist * 10) / 10,
      movingSecs: Math.round(segMoving),
      elapsedSecs: segElapsed,
      paceSecsPerMi: segPace,
      gapSecsPerMi: segGapPace,
      elevGainM: Math.round(segGain * 10) / 10,
      splits: buildSplitsFromSteps(segSteps),
    });

    totalDist += segDist;
    totalMoving += segMoving;
    totalGapDist += segGap;
    totalGain += segGain;
    totalLoss += segLoss;
    totalKcal += segKcal;

    if (seg.type === 'WORK') {
      hasWorkSeg = true;
      workDist += segDist;
      workMoving += segMoving;
      workGapDist += segGap;
      workSteps.push(...segSteps);
    }
  }

  const useWorkBasis = hasWorkSeg && (workDist > 0 || workMoving > 0);
  const basisDist = useWorkBasis ? workDist : totalDist;
  const basisMoving = useWorkBasis ? workMoving : totalMoving;
  const basisGap = useWorkBasis ? workGapDist : totalGapDist;
  const basisSteps = useWorkBasis ? workSteps : allSteps;

  const startedAt = new Date(usable[0].points[0].timeMs);
  const lastSeg = usable[usable.length - 1];
  const endedAt = new Date(lastSeg.points[lastSeg.points.length - 1].timeMs);

  const movingSecs = Math.max(1, Math.round(basisMoving));
  const elapsedSecs = Math.max(movingSecs, Math.round((endedAt.getTime() - startedAt.getTime()) / 1000));
  const avgPaceSecsPerMi = basisDist >= 10 ? Math.round((movingSecs / basisDist) * METERS_PER_MILE) : null;
  const gapSecsPerMi = basisGap >= 10 ? Math.round((movingSecs / basisGap) * METERS_PER_MILE) : null;

  const hrValues = allPoints
    .map((p) => p.hr)
    .filter((h): h is number => h != null && Number.isFinite(h) && h > 0);
  const avgHeartRate = hrValues.length > 0
    ? Math.round(hrValues.reduce((sum, h) => sum + h, 0) / hrValues.length)
    : null;
  const maxHeartRate = hrValues.length > 0 ? Math.round(Math.max(...hrValues)) : null;

  const routeSource = trimMeters > 0 ? trimRouteEnds(allPoints, trimMeters) : allPoints;

  return {
    distanceMeters: Math.round(basisDist * 10) / 10,
    movingSecs,
    elapsedSecs,
    avgPaceSecsPerMi,
    gapSecsPerMi,
    elevationGainM: Math.round(totalGain * 10) / 10,
    elevationLossM: Math.round(totalLoss * 10) / 10,
    netCalories: Math.round(totalKcal),
    avgHeartRate,
    maxHeartRate,
    splits: buildSplitsFromSteps(basisSteps),
    segments: parsedSegments,
    route: simplifyRoute(routeSource, 220),
    startedAt,
    endedAt,
  };
}

export function formatPaceSecs(secsPerMi: number | null | undefined): string | null {
  if (secsPerMi == null || !Number.isFinite(secsPerMi) || secsPerMi <= 0) return null;
  const rounded = Math.round(secsPerMi);
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return `${m}:${String(s).padStart(2, '0')} /mi`;
}

export function formatHMS(totalSecs: number): string {
  const safe = Math.max(0, Math.round(totalSecs));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function metersToFeet(meters: number): number {
  return Math.round(meters / METERS_PER_FOOT);
}

export function metersToMiles(meters: number | null | undefined): number {
  if (meters == null || !Number.isFinite(meters) || meters <= 0) return 0;
  return meters / METERS_PER_MILE;
}
