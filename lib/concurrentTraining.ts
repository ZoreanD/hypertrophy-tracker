// Concurrent training (hypertrophy + endurance) guardrails & compensated TDEE:
//   - Pontzer et al. (2016) & Careau et al. (2021, Current Biology): ~28% exercise energy
//     compensation => net TDEE scales by ~0.72 * net cardio kcal.
//   - Seiler (2010, IJSPP): 80/20 polarized intensity distribution avoids gray-zone fatigue.
//   - Schumann et al. (2022, Sports Medicine): >=3h separation removes same-session interference.

import { METERS_PER_MILE } from './runningMath';

export const CARDIO_COMPENSATION_FACTOR = 0.72;

export type CompensatedCardioAllowance = {
  sessions14d: number;
  total14dMiles: number;
  avgDailyNetKcal: number;
  compensatedDailyKcal: number;
};

export function computeCompensatedCardioAllowance(
  activitiesLast14d: Array<{
    netCalories?: number | null;
    activeCalories?: number | null;
    distanceMeters?: number | null;
  }>,
): CompensatedCardioAllowance {
  let totalNetKcal = 0;
  let totalMeters = 0;

  for (const a of activitiesLast14d) {
    const kcal = a.netCalories != null && Number.isFinite(a.netCalories)
      ? a.netCalories
      : a.activeCalories != null && Number.isFinite(a.activeCalories)
        ? a.activeCalories * 0.85
        : 0;
    totalNetKcal += Math.max(0, kcal);
    if (a.distanceMeters != null && Number.isFinite(a.distanceMeters) && a.distanceMeters > 0) {
      totalMeters += a.distanceMeters;
    }
  }

  const avgDailyNetKcal = Math.round(totalNetKcal / 14);
  const compensatedDailyKcal = Math.round(avgDailyNetKcal * CARDIO_COMPENSATION_FACTOR);

  return {
    sessions14d: activitiesLast14d.length,
    total14dMiles: Math.round((totalMeters / METERS_PER_MILE) * 10) / 10,
    avgDailyNetKcal,
    compensatedDailyKcal,
  };
}

export type IntensityDistribution = {
  easyMins: number;
  hardMins: number;
  easyPct: number;
  hardPct: number;
  untaggedCount: number;
  status: 'POLARIZED' | 'MODERATE_HEAVY' | 'INSUFFICIENT';
};

const EASY_ZONES = new Set(['EASY', 'RECOVERY']);
const HARD_ZONES = new Set(['THRESHOLD', 'INTERVAL', 'REPETITION', 'RACE', 'MARATHON']);

export function assessIntensityDistribution(
  activitiesLast28d: Array<{
    intensityZone?: string | null;
    durationSecs: number;
    movingSecs?: number | null;
  }>,
): IntensityDistribution {
  let easySecs = 0;
  let hardSecs = 0;
  let taggedCount = 0;
  let untaggedCount = 0;

  for (const a of activitiesLast28d) {
    const zone = a.intensityZone?.toUpperCase() ?? '';
    const dur = Math.max(0, a.movingSecs ?? a.durationSecs);
    if (EASY_ZONES.has(zone)) {
      easySecs += dur;
      taggedCount += 1;
    } else if (HARD_ZONES.has(zone)) {
      hardSecs += dur;
      taggedCount += 1;
    } else {
      untaggedCount += 1;
    }
  }

  const totalSecs = easySecs + hardSecs;
  const easyMins = Math.round(easySecs / 60);
  const hardMins = Math.round(hardSecs / 60);

  if (taggedCount < 3 || totalSecs <= 0) {
    return {
      easyMins,
      hardMins,
      easyPct: totalSecs > 0 ? Math.round((easySecs / totalSecs) * 100) : 0,
      hardPct: totalSecs > 0 ? Math.round((hardSecs / totalSecs) * 100) : 0,
      untaggedCount,
      status: 'INSUFFICIENT',
    };
  }

  const easyPct = Math.round((easySecs / totalSecs) * 100);
  const hardPct = 100 - easyPct;

  return {
    easyMins,
    hardMins,
    easyPct,
    hardPct,
    untaggedCount,
    status: easyPct >= 75 ? 'POLARIZED' : 'MODERATE_HEAVY',
  };
}

export type InterferenceWarning = {
  severity: 'info' | 'warn';
  message: string;
};

const LOWER_BODY_FOCUSES = ['legs', 'lower', 'fullbody', 'full body'];

export function checkLegDayInterference(
  recentCardio: Array<{
    startedAt: Date;
    durationSecs: number;
    distanceMeters?: number | null;
    intensityZone?: string | null;
    sportType: string;
  }>,
  upcomingFocus: string,
  now: Date = new Date(),
): InterferenceWarning | null {
  const focusLower = upcomingFocus.toLowerCase();
  const isLowerBody = LOWER_BODY_FOCUSES.some((k) => focusLower.includes(k));
  if (!isLowerBody) return null;

  for (const c of recentCardio) {
    const hoursAgo = (now.getTime() - c.startedAt.getTime()) / 3600000;
    if (hoursAgo < 0 || hoursAgo > 24) continue;

    if (hoursAgo < 3) {
      return {
        severity: 'warn',
        message: `Cardio logged ${hoursAgo.toFixed(1)}h ago — Schumann et al. (2022) recommends ≥3h separation before lifting to prevent acute power interference.`,
      };
    }

    const isRunning = c.sportType.toUpperCase().includes('RUN');
    const isLong = (c.distanceMeters ?? 0) >= 5000;
    const isHard = ['THRESHOLD', 'INTERVAL', 'REPETITION', 'RACE'].includes(
      (c.intensityZone ?? '').toUpperCase(),
    );

    if (isRunning && (isLong || isHard)) {
      return {
        severity: 'info',
        message: `Significant run logged ${Math.round(hoursAgo)}h ago — expect slight quad/calf fatigue on today's ${upcomingFocus} session.`,
      };
    }
  }

  return null;
}

export type RaceTaperAssessment =
  | { inTaperWindow: false; daysUntilRace: number | null }
  | { inTaperWindow: true; daysUntilRace: number; volumeCutPct: string; guidance: string };

/**
 * Bosquet et al. (2007, MSSE): 2-week exponential taper cuts running volume 41–60%
 * while maintaining intensity & frequency to peak fresh without detraining.
 */
export function assessRaceTaper(
  targetDate: Date | null | undefined,
  now: Date = new Date(),
): RaceTaperAssessment {
  if (!targetDate) return { inTaperWindow: false, daysUntilRace: null };
  const diffDays = Math.ceil((targetDate.getTime() - now.getTime()) / 86400000);
  if (diffDays < 0 || diffDays > 14) {
    return { inTaperWindow: false, daysUntilRace: diffDays };
  }
  return {
    inTaperWindow: true,
    daysUntilRace: diffDays,
    volumeCutPct: diffDays <= 7 ? '50–60%' : '40–50%',
    guidance:
      'Bosquet 2-week race taper: cut running volume 41–60% exponentially while keeping intensity & frequency sharp, and trim heavy leg lifting sets in race week.',
  };
}
