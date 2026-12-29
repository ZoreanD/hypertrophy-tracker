'use server';

import prisma from '../../lib/prisma';
import { Prisma } from '@prisma/client';
import { cookies } from 'next/headers';
import { verifyToken } from '../../lib/auth';
import { countWorkingSets } from '../../lib/volume';
import { todayInZone, resolveTimeZone } from '../../lib/timezone';
import { validateSet } from '../../lib/setValidation';
import { bestSetBy1RM, topEffectiveLoad } from '../../lib/effectiveLoad';
import { countsForStrength } from '../../lib/setQuality';
import { findComparableSession, PositionedSession } from '../../lib/positionHistory';
import { TrainingState, suppressesDeclineFlags, stateLabel } from '../../lib/trainingState';
import { postDeloadContext } from '../../lib/trainingGap';
import { isRealDrop, NOISE_FLOOR_PCT, pctChange } from '../../lib/declineDetection';

async function getProfile() {
  const cookieStore = await cookies();
  const token = cookieStore.get('auth_token')?.value;
  if (!token) return null;
  const decoded = await verifyToken(token);
  if (!decoded) return null;
  return prisma.profile.findUnique({ where: { userId: decoded.userId } });
}

// Calculate effective load for assisted/bodyweight exercises
function getEffectiveLoad(weightLbs: number, bodyweightLbs: number | null, assistanceWeightLbs: number | null, isAssisted: boolean, isBodyweight: boolean, weightIsPerSide?: boolean): number {
  if (isAssisted && bodyweightLbs && assistanceWeightLbs) {
    return bodyweightLbs - assistanceWeightLbs;
  }
  if (isBodyweight && bodyweightLbs) {
    return bodyweightLbs + weightLbs;
  }
  if (weightIsPerSide) {
    return weightLbs * 2;
  }
  return weightLbs;
}

export async function startWorkout(routineId: string, scheduledDate: string) {
  try {
    const profile = await getProfile();
    if (!profile) throw new Error('Not authenticated');

    const routine = await prisma.routine.findUnique({
      where: { id: routineId },
      include: {
        exercises: {
          include: { exercise: true },
          orderBy: { order: 'asc' },
        },
      },
    });
    if (!routine) throw new Error('Routine not found');

    // Resume an IN-PROGRESS workout for this routine+date (avoids accidental
    // duplicates from double-tapping Start). If the existing one(s) are already
    // finished, fall through and create a new instance — so the same routine can
    // be done more than once in a day.
    const inProgress = await prisma.workout.findFirst({
      where: {
        profileId: profile.id,
        routineId,
        date: new Date(scheduledDate),
        durationMins: 0,
      },
      orderBy: { date: 'desc' },
    });

    if (inProgress) {
      return { success: true, workoutId: inProgress.id };
    }

    const workout = await prisma.workout.create({
      data: {
        profileId: profile.id,
        routineId,
        focus: routine.focus ?? routine.name,
        durationMins: 0,
        date: new Date(scheduledDate),
      },
    });

    return { success: true, workoutId: workout.id };
  } catch (error) {
    console.error('Failed to start workout:', error);
    return { success: false };
  }
}

export async function logSet(data: {
  workoutId: string;
  exerciseId: string;
  weightLbs: number;
  reps: number;
  rir: number;
  isWarmup: boolean;
  executionOrder: number;
  setType?: string;
  setGroupId?: string | null;
  side?: string | null;
  assistanceWeightLbs?: number | null;
  bodyweightLbs?: number | null;
  durationSeconds?: number | null;
}) {
  try {
    // Authoritative bounds check — every logging path (straight, superset,
    // dropset, myorep, unilateral) funnels through here.
    const invalid = validateSet(data);
    if (invalid) return { success: false, error: invalid };

    const set = await prisma.set.create({
      data: {
        workoutId: data.workoutId,
        exerciseId: data.exerciseId,
        weightLbs: data.weightLbs,
        reps: data.reps,
        rir: data.rir,
        isWarmup: data.isWarmup,
        executionOrder: data.executionOrder,
        setType: data.setType ?? 'STRAIGHT',
        setGroupId: data.setGroupId ?? null,
        side: data.side ?? null,
        assistanceWeightLbs: data.assistanceWeightLbs ?? null,
        bodyweightLbs: data.bodyweightLbs ?? null,
        durationSeconds: data.durationSeconds ?? null,
      },
    });
    return { success: true, setId: set.id };
  } catch (error) {
    console.error('Failed to log set:', error);
    return { success: false };
  }
}

export async function deleteSet(setId: string) {
  try {
    await prisma.set.delete({ where: { id: setId } });
    return { success: true };
  } catch (error) {
    return { success: false };
  }
}

// Get user's current bodyweight for assisted/bodyweight exercise logging
export async function getCurrentBodyweight(profileId: string): Promise<number | null> {
  try {
    const metric = await prisma.bodyMetric.findFirst({
      where: { profileId },
      orderBy: { date: 'desc' },
    });
    return metric ? Math.round(metric.weightKg * 2.20462 * 10) / 10 : null;
  } catch {
    return null;
  }
}

export async function getExerciseHistory(
  exerciseId: string,
  profileId: string,
  currentExecutionOrder: number
) {
  try {
    const recentSets = await prisma.set.findMany({
      where: {
        exerciseId,
        workout: { profileId, trainingState: { not: 'DELOAD' } },
        isWarmup: false,
      },
      include: {
        workout: { select: { date: true, id: true } },
        exercise: { select: { isAssisted: true, isBodyweight: true, isTimeBased: true, equipment: true, weightIsPerSide: true } },
      },
      orderBy: [{ workout: { date: 'desc' } }, { createdAt: 'desc' }],
      take: 30,
    });

    if (recentSets.length === 0) return null;

    const byWorkout = new Map<string, typeof recentSets>();
    recentSets.forEach((s) => {
      const id = s.workout.id;
      if (!byWorkout.has(id)) byWorkout.set(id, []);
      byWorkout.get(id)!.push(s);
    });

    // Match the routine path: compare against the most recent session at a
    // COMPARABLE slot. Without this, an exercise added or swapped in mid-session
    // was compared against whatever it did most recently — often a fresh, much
    // heavier session — with no caveat at all.
    const rawSessions = Array.from(byWorkout.values());
    const positioned: PositionedSession<(typeof rawSessions)[number][number]>[] =
      rawSessions.map((sets) => ({
        executionOrder: sets[0]?.executionOrder ?? 0,
        date: sets[0].workout.date,
        sets,
      }));
    const match = findComparableSession(positioned, currentExecutionOrder);
    const lastSession = match ? match.session.sets : rawSessions[0];
    const matchIdx = match ? positioned.indexOf(match.session) : 0;
    const prevMatch = findComparableSession(positioned.slice(matchIdx + 1), currentExecutionOrder);
    const prevSession = prevMatch ? prevMatch.session.sets : rawSessions[matchIdx + 1];
    const sessions = rawSessions;
    const lastExecutionOrder = lastSession[0]?.executionOrder ?? 0;
    const positionChanged = Math.abs(lastExecutionOrder - currentExecutionOrder) >= 2;

    // Time-based exercises store reps=0, so rank by duration. Everything else
    // ranks by estimated 1RM (see lib/effectiveLoad) so a heavy top set isn't
    // discarded in favour of a lighter, higher-volume back-off set.
    const isTimeBased = lastSession[0]?.exercise?.isTimeBased ?? false;
    const shape = {
      isAssisted: lastSession[0]?.exercise?.isAssisted ?? false,
      isBodyweight: lastSession[0]?.exercise?.isBodyweight ?? false,
      weightIsPerSide: lastSession[0]?.exercise?.weightIsPerSide ?? false,
    };
    const bestSet = isTimeBased
      ? lastSession.reduce((best, s) => ((s.durationSeconds ?? 0) > (best.durationSeconds ?? 0) ? s : best))
      : (bestSetBy1RM(lastSession, shape) ?? lastSession[0]);

    const isAssisted = bestSet.exercise?.isAssisted ?? false;
    const isBodyweight = bestSet.exercise?.isBodyweight ?? false;
    const effectiveLoad = getEffectiveLoad(
      bestSet.weightLbs,
      bestSet.bodyweightLbs,
      bestSet.assistanceWeightLbs,
      isAssisted,
      isBodyweight,
      bestSet.exercise?.weightIsPerSide ?? false
    );

    const e1RM = Math.round(effectiveLoad * (1 + bestSet.reps / 30));

    return {
      lastWeight: bestSet.weightLbs,
      lastReps: bestSet.reps,
      lastRir: bestSet.rir,
      lastDate: lastSession[0].workout.date,
      lastExecutionOrder,
      samePosition: match?.samePosition ?? true,
      slotDelta: match?.slotDelta ?? 0,
      skippedNewerCount: match?.skippedNewerCount ?? 0,
      // Top-set load of the session before last. Without this the load-drop
      // guard in getProgressionHint can't fire for exercises added or swapped
      // in mid-session, and they'd be told to add weight on top of a load that
      // was just reduced.
      prevWeight: prevSession ? (bestSetBy1RM(prevSession, shape)?.weightLbs ?? null) : null,
      topLoad: topEffectiveLoad(lastSession, shape),
      prevTopLoad: prevSession ? topEffectiveLoad(prevSession, shape) : null,
      positionChanged,
      currentExecutionOrder,
      e1RM,
      effectiveLoad,
      isAssisted,
      isBodyweight,
      allSets: lastSession.map((s) => ({
        weight: s.weightLbs,
        reps: s.reps,
        rir: s.rir,
        durationSeconds: s.durationSeconds ?? null,
        side: s.side,
        effectiveLoad: getEffectiveLoad(s.weightLbs, s.bodyweightLbs, s.assistanceWeightLbs, isAssisted, isBodyweight, bestSet.exercise?.weightIsPerSide ?? false),
      })),
    };
  } catch (error) {
    console.error('Failed to get exercise history:', error);
    return null;
  }
}

// Discard an in-progress workout entirely: deletes it (and its sets, via
// cascade) so it never counts as a completed workout. Refuses to delete a
// workout that's already been finished (durationMins > 0).
export async function cancelWorkout(workoutId: string) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false, error: 'Not authenticated' };

    const workout = await prisma.workout.findUnique({
      where: { id: workoutId },
      select: { profileId: true, durationMins: true },
    });
    if (!workout || workout.profileId !== profile.id) {
      return { success: false, error: 'Workout not found' };
    }
    if (workout.durationMins > 0) {
      return { success: false, error: 'Workout already completed' };
    }

    await prisma.workout.delete({ where: { id: workoutId } });
    return { success: true };
  } catch (error) {
    console.error('Failed to cancel workout:', error);
    return { success: false, error: 'Failed to cancel workout' };
  }
}

// Un-finish a workout that was completed by accident — sets it back to
// in-progress (durationMins 0, clears the summary) so it can be resumed. Only
// allowed for TODAY's workout, so you can't retroactively edit history.
export async function reopenWorkout(workoutId: string) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false, error: 'Not authenticated' };

    const workout = await prisma.workout.findUnique({
      where: { id: workoutId },
      select: { profileId: true, date: true, durationMins: true },
    });
    if (!workout || workout.profileId !== profile.id) {
      return { success: false, error: 'Workout not found' };
    }

    // "Today" in the lifter's own timezone (see lib/timezone.ts).
    const todayStr = todayInZone(resolveTimeZone(profile.timezone));
    const workoutStr = new Date(workout.date).toISOString().slice(0, 10);
    if (workoutStr !== todayStr) {
      return { success: false, error: "Only today's workout can be reopened." };
    }

    await prisma.workout.update({
      where: { id: workoutId },
      data: {
        durationMins: 0,
        summaryJson: Prisma.DbNull,
        // Rewind the start by the time already logged, so finishing again adds
        // to the previous duration instead of counting from the reopen.
        startedAt: new Date(Date.now() - workout.durationMins * 60000),
      },
    });

    const { revalidatePath } = await import('next/cache');
    revalidatePath('/dashboard');
    return { success: true };
  } catch (error) {
    console.error('Failed to reopen workout:', error);
    return { success: false, error: 'Failed to reopen workout' };
  }
}

export async function finishWorkout(
  workoutId: string,
  clientDurationMins: number,
  removedExerciseIds: string[] = [],
  endedEarlyIds: string[] = [],
  clientSwaps: any[] = [],
) {
  try {
    const profile = await getProfile();
    if (!profile) throw new Error('Not authenticated');

    const workout = await prisma.workout.findUnique({
      where: { id: workoutId },
      include: {
        sets: {
          include: {
            exercise: {
              select: {
                name: true,
                isUnilateral: true,
                isAssisted: true,
                isBodyweight: true,
                weightIsPerSide: true,
                isTimeBased: true,
              },
            },
          },
          where: { isWarmup: false },
        },
        routine: {
          include: {
            exercises: {
              include: { exercise: true },
              orderBy: { order: 'asc' },
            },
          },
        },
      },
    });

    if (!workout) throw new Error('Workout not found');
    // Ownership check. Without this any authenticated user could finish someone
    // else's in-progress workout — and because previousSets is scoped to the
    // CALLER's profile, the summary written onto it would be computed from the
    // wrong person's history.
    if (workout.profileId !== profile.id) {
      return { success: false, error: 'Workout not found' };
    }

    // Duration comes from the server-side start time, not the client's. The
    // client clock restarts whenever the live-workout component remounts (a trip
    // to the dashboard, a reload, the PWA being killed), which silently
    // under-reports long sessions. Take whichever is larger so an unusually
    // clock-skewed device can't shorten a workout either, and clamp to a sane
    // ceiling so a session left open overnight doesn't report 14 hours.
    const MAX_SESSION_MINS = 6 * 60;
    const serverMins = Math.round((Date.now() - workout.startedAt.getTime()) / 60000);
    const durationMins = Math.min(
      MAX_SESSION_MINS,
      Math.max(1, serverMins, Math.round(clientDurationMins) || 1),
    );

    const exerciseSummaries = [];

    // Build the list of exercises to summarize: every routine exercise, plus any
    // exercise that was logged but isn't in the routine (added mid-session via
    // "+ Exercise", or a non-routine superset partner). Without this, ad-hoc work
    // is silently dropped from the breakdown even though it counts toward totalSets.
    type SummaryTarget = {
      exerciseId: string;
      exercise: { name: string; isUnilateral: boolean; isAssisted: boolean; isBodyweight: boolean; weightIsPerSide: boolean; isTimeBased: boolean };
      planned: { targetSets: number; targetRepMin: number; targetRepMax: number; targetRir: number } | null;
      restTimerSecs: number;
    };

    // Exercises the user dropped from this session are excluded from the
    // breakdown (unless sets somehow remain for them). The routine itself is
    // untouched — they reappear next time the routine is run.
    const removed = new Set(removedExerciseIds);
    // Exercises the lifter deliberately stopped short on — reported as a
    // choice, not a shortfall, and never counted as a performance decline.
    const endedEarly = new Set(endedEarlyIds);
    const trainingState = (workout.trainingState ?? 'NORMAL') as TrainingState;
    const postDeload = trainingState === 'NORMAL'
      ? await postDeloadContext(profile.id, workoutId, workout.date)
      : null;
    const isPostDeloadW1 = postDeload?.phase === 1;
    const suppressDeclines = suppressesDeclineFlags(trainingState) || isPostDeloadW1;
    const exercisesToSummarize: SummaryTarget[] = (workout.routine?.exercises ?? [])
      .filter((re) => !(removed.has(re.exerciseId) && !workout.sets.some((s) => s.exerciseId === re.exerciseId)))
      .map((re) => ({
        exerciseId: re.exerciseId,
        exercise: re.exercise,
        planned: { targetSets: re.targetSets, targetRepMin: re.targetRepMin, targetRepMax: re.targetRepMax, targetRir: re.targetRir },
        restTimerSecs: re.restTimerSecs ?? 120,
      }));

    const seenExerciseIds = new Set(exercisesToSummarize.map((t) => t.exerciseId));
    for (const s of workout.sets) {
      if (seenExerciseIds.has(s.exerciseId)) continue;
      seenExerciseIds.add(s.exerciseId);
      exercisesToSummarize.push({
        exerciseId: s.exerciseId,
        exercise: s.exercise,
        planned: null,
        restTimerSecs: 120,
      });
    }

    for (const target of exercisesToSummarize) {
      const setsForExercise = workout.sets.filter(
        (s) => s.exerciseId === target.exerciseId
      );

      const planned = target.planned;
      const plannedSummary = planned
        ? { sets: planned.targetSets, repMin: planned.targetRepMin, repMax: planned.targetRepMax, rir: planned.targetRir }
        : null;

      const isUnilateral = target.exercise.isUnilateral;
      const isAssisted = target.exercise.isAssisted;
      const isBodyweight = target.exercise.isBodyweight;
      const weightIsPerSide = target.exercise.weightIsPerSide;
      const isTimeBased = target.exercise.isTimeBased;

      if (setsForExercise.length === 0) {
        exerciseSummaries.push({
          exerciseName: target.exercise.name,
          status: 'skipped' as const,
          planned: plannedSummary,
          sets: [],
          progressionFlag: null,
          progressionNote: '',
          asymmetryFlag: null,
        });
        continue;
      }

      // Time-based exercises don't have reps, so e1RM/volume progression is meaningless
      if (isTimeBased) {
        exerciseSummaries.push({
          exerciseName: target.exercise.name,
          status: 'completed' as const,
          isUnilateral,
          isAssisted,
          isBodyweight,
          planned: plannedSummary,
          sets: setsForExercise.map((s) => ({
            weight: s.weightLbs,
            reps: s.reps,
            rir: s.rir,
            durationSeconds: s.durationSeconds ?? null,
            setType: s.setType,
            side: s.side,
            effectiveLoad: s.weightLbs,
            assistanceWeight: null,
          })),
          progressionFlag: null,
          progressionNote: '',
          asymmetryFlag: null,
          avgRestSecs: null,
          restNote: null,
          currentE1RM: null,
          previousE1RM: null,
        });
        continue;
      }

      // ── Asymmetry check for unilateral exercises ──────────────────────
      let asymmetryFlag: null | { level: 'mild' | 'significant'; pct: number; weakSide: string } = null;

      if (isUnilateral) {
        const leftSets = setsForExercise.filter((s) => s.side === 'LEFT');
        const rightSets = setsForExercise.filter((s) => s.side === 'RIGHT');

        if (leftSets.length > 0 && rightSets.length > 0) {
          const leftVolume = leftSets.reduce((sum, s) => {
            const eff = getEffectiveLoad(s.weightLbs, s.bodyweightLbs, s.assistanceWeightLbs, isAssisted, isBodyweight, weightIsPerSide);
            return sum + eff * s.reps;
          }, 0);
          const rightVolume = rightSets.reduce((sum, s) => {
            const eff = getEffectiveLoad(s.weightLbs, s.bodyweightLbs, s.assistanceWeightLbs, isAssisted, isBodyweight, weightIsPerSide);
            return sum + eff * s.reps;
          }, 0);

          const maxVol = Math.max(leftVolume, rightVolume);
          const asymmetryPct = Math.round((Math.abs(leftVolume - rightVolume) / maxVol) * 100);
          const weakSide = leftVolume < rightVolume ? 'LEFT' : 'RIGHT';

          if (asymmetryPct >= 20) {
            asymmetryFlag = { level: 'significant', pct: asymmetryPct, weakSide };
          } else if (asymmetryPct >= 15) {
            asymmetryFlag = { level: 'mild', pct: asymmetryPct, weakSide };
          }
        }
      }

      // ── Progressive overload ──────────────────────────────────────────
      // Only compare against the same session type (Push vs Fullbody etc.)
      // Prevents cross-contamination: a fresh fullbody bench shouldn't be
      // compared against a fatigued Push-day bench, and vice versa.
      const previousSets = await prisma.set.findMany({
        where: {
          exerciseId: target.exerciseId,
          workout: {
            profileId: profile.id,
            focus: workout.focus,
            trainingState: { not: 'DELOAD' },
          },
          isWarmup: false,
          NOT: { workoutId },
        },
        include: { workout: { select: { id: true, date: true } }, exercise: { select: { equipment: true, weightIsPerSide: true } } },
        // Order by the DAY the work happened, not when the rows were written.
        // Keying off createdAt means a backfilled or re-entered session sorts by
        // insert time, so "the previous session" could be an older, stronger day.
        orderBy: [{ workout: { date: 'desc' } }, { createdAt: 'desc' }],
        // Must span at least two prior sessions so the previous one is reachable
        // even after a set-heavy day.
        take: 60,
      });

      const matchingSetType = setsForExercise[0]?.setType ?? 'STRAIGHT';

      // Compare against ONE previous session, not the best of recent history.
      // This used to take the best set out of the last 20 sets, which spanned
      // several sessions — so anything short of a recent PR was reported as a
      // decline. Real case: identical dip sessions a week apart were called
      // -11.5% because the comparison reached back six weeks to a harder day.
      const prevCandidates = previousSets.filter((s) => s.setType === matchingSetType);
      const prevByWorkout = new Map<string, typeof prevCandidates>();
      prevCandidates.forEach((s) => {
        const wid = s.workout.id;
        if (!prevByWorkout.has(wid)) prevByWorkout.set(wid, []);
        prevByWorkout.get(wid)!.push(s);
      });
      const prevSessions = Array.from(prevByWorkout.values());
      // And prefer a previous session at a comparable position, for the same
      // reason the live hint does (see lib/positionHistory).
      const currentOrder = setsForExercise[0]?.executionOrder ?? 0;
      const prevPositioned: PositionedSession<(typeof prevCandidates)[number]>[] =
        prevSessions.map((sets) => ({
          executionOrder: sets[0]?.executionOrder ?? 0,
          date: sets[0].workout.date,
          sets,
        }));
      const prevSessionMatch = findComparableSession(prevPositioned, currentOrder);
      const prevMatchingSets = prevSessionMatch
        ? prevSessionMatch.session.sets
        : (prevSessions[0] ?? []);

      // Use effective load for e1RM calculation
      const calcE1RM = (s: { weightLbs: number; reps: number; bodyweightLbs: number | null; assistanceWeightLbs: number | null }) => {
        const eff = getEffectiveLoad(s.weightLbs, s.bodyweightLbs, s.assistanceWeightLbs, isAssisted, isBodyweight, weightIsPerSide);
        return Math.round(eff * (1 + s.reps / 30));
      };

      const prevBest = prevMatchingSets.length > 0
        ? prevMatchingSets.reduce((b, s) => calcE1RM(s) > calcE1RM(b) ? s : b)
        : null;

      // Exclude fatigued fragments. prevE1RM is already fragment-free (previous
      // sets are filtered to the matching set type), so leaving drops in here
      // compared a drop against a top set and reported a PR on an identical
      // session — which then fed the decline/deload flags.
      const strengthSets = setsForExercise.filter((s) => countsForStrength(s.setType));
      const currBest = (strengthSets.length > 0 ? strengthSets : setsForExercise)
        .reduce((b, s) => calcE1RM(s) > calcE1RM(b) ? s : b);

      const currE1RM = calcE1RM(currBest);
      const prevE1RM = prevBest ? calcE1RM(prevBest) : null;

      const positionChanged = prevBest
        ? Math.abs((prevBest.executionOrder ?? 0) - (currBest.executionOrder ?? 0)) >= 2
        : false;

      const currTotalVolume = setsForExercise.reduce((sum, s) => {
        const eff = getEffectiveLoad(s.weightLbs, s.bodyweightLbs, s.assistanceWeightLbs, isAssisted, isBodyweight, weightIsPerSide);
        return sum + eff * s.reps;
      }, 0);
      const prevTotalVolume = prevMatchingSets.reduce((sum, s) => {
        const eff = getEffectiveLoad(s.weightLbs, s.bodyweightLbs ?? null, s.assistanceWeightLbs ?? null, isAssisted, isBodyweight, weightIsPerSide);
        return sum + eff * s.reps;
      }, 0);

      const isGrouped = ['SUPERSET_A', 'SUPERSET_B', 'MYOREP_ACTIVATION', 'MYOREP_MINI', 'DROPSET_PRIMARY', 'DROPSET_DROP'].includes(matchingSetType);
      const isVolumeBased = ['MYOREP_MINI', 'DROPSET_DROP'].includes(matchingSetType);

      let progressionFlag: 'improved' | 'maintained' | 'declined' | 'context_change' | 'first_time' | 'not_compared' = 'first_time';
      let progressionNote = '';

      const contextTag = isGrouped ? ` (${matchingSetType.replace(/_/g, ' ').toLowerCase()})` : '';
      const loadLabel = isAssisted ? 'effective load' : 'e1RM';

      if (!prevE1RM && prevTotalVolume === 0) {
        progressionFlag = 'first_time';
        progressionNote = `First time logging this exercise${contextTag}.`;
      } else if (positionChanged && !isGrouped) {
        progressionFlag = 'context_change';
        const orderDiff = (currBest.executionOrder ?? 0) - (prevBest?.executionOrder ?? 0);
        progressionNote = `Exercise position changed (${orderDiff > 0 ? 'later' : 'earlier'} in session). Performance not directly comparable.`;
      } else if (isVolumeBased) {
        if (currTotalVolume > prevTotalVolume) {
          progressionFlag = 'improved';
          progressionNote = `Total volume: ${Math.round(prevTotalVolume)}lbs → ${Math.round(currTotalVolume)}lbs (+${Math.round(currTotalVolume - prevTotalVolume)}lbs)${contextTag}.`;
        } else if (currTotalVolume === prevTotalVolume) {
          progressionFlag = 'maintained';
          progressionNote = `Total volume held at ${Math.round(currTotalVolume)}lbs${contextTag}.`;
        } else if (!isRealDrop(prevTotalVolume, currTotalVolume)) {
          progressionFlag = 'maintained';
          progressionNote = `Total volume: ${Math.round(prevTotalVolume)}lbs → ${Math.round(currTotalVolume)}lbs — within normal variation${contextTag}.`;
        } else {
          progressionFlag = 'declined';
          progressionNote = `Total volume: ${Math.round(prevTotalVolume)}lbs → ${Math.round(currTotalVolume)}lbs${contextTag}.`;
        }
      } else if (currE1RM && prevE1RM) {
        if (currE1RM > prevE1RM) {
          progressionFlag = 'improved';
          progressionNote = `${loadLabel}: ${prevE1RM}lbs → ${currE1RM}lbs (+${currE1RM - prevE1RM}lbs)${contextTag}.`;
        } else if (currE1RM === prevE1RM) {
          progressionFlag = 'maintained';
          progressionNote = `${loadLabel} held at ${currE1RM}lbs${contextTag}.`;
        } else if (!isRealDrop(prevE1RM, currE1RM)) {
          // Inside measurement noise (1RM test-retest sits near a 4.2% median
          // CV), so this is day-to-day variation, not a decline.
          progressionFlag = 'maintained';
          progressionNote = `${loadLabel}: ${prevE1RM}lbs → ${currE1RM}lbs — within normal day-to-day variation${contextTag}.`;
        } else {
          progressionFlag = 'declined';
          progressionNote = `${loadLabel}: ${prevE1RM}lbs → ${currE1RM}lbs (${Math.round(pctChange(prevE1RM, currE1RM))}%)${contextTag}. Check position, rest, fatigue.`;
        }
      }

      // ── Rest time analysis ────────────────────────────────────────────────
        const sortedSets = [...setsForExercise].sort(
          (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        );

        const restTimes: number[] = [];
        for (let i = 1; i < sortedSets.length; i++) {
          const restSecs = Math.round(
            (new Date(sortedSets[i].createdAt).getTime() -
              new Date(sortedSets[i - 1].createdAt).getTime()) / 1000
          );
          if (restSecs >= 15 && restSecs <= 600) {
            restTimes.push(restSecs);
          }
        }

        const avgRestSecs = restTimes.length > 0
          ? Math.round(restTimes.reduce((a, b) => a + b, 0) / restTimes.length)
          : null;

        // Flag if consistently under-resting on compounds
        const plannedRestSecs = target.restTimerSecs ?? 120;
        const underResting = avgRestSecs !== null && avgRestSecs < plannedRestSecs * 0.7;
        const overResting = avgRestSecs !== null && avgRestSecs > 300;

        let restNote: string | null = null;
        if (underResting && !suppressDeclines) {
          restNote = `Avg rest: ${avgRestSecs}s (planned ${plannedRestSecs}s). Under-resting may explain lower reps.`;
        } else if (overResting) {
          restNote = `Avg rest: ${avgRestSecs}s — unusually long. Equipment wait or distraction?`;
        }

      const wasEndedEarly = endedEarly.has(target.exerciseId);

      // A decline is only meaningful when a normal effort was intended. On a
      // deload, on the first sessions back from a layoff, or on an exercise the
      // lifter deliberately cut short, lower numbers are the plan — flagging
      // them tells the lifter to deload when they are already deloading.
      if (progressionFlag === 'declined' && (suppressDeclines || wasEndedEarly)) {
        progressionFlag = 'not_compared';
        progressionNote = isPostDeloadW1
          ? 'Post-deload Week 1 (CNS Intro) — lighter re-entry (~95% load, 2–3 RIR) expected, not counted as a decline.'
          : suppressDeclines
            ? `${stateLabel(trainingState as TrainingState)} session — lower numbers expected, not counted as a decline.`
            : `Stopped at ${countWorkingSets(setsForExercise)}${plannedSummary ? ` of ${plannedSummary.sets}` : ''} sets by choice — not compared to last time.`;
      }

      exerciseSummaries.push({
        exerciseName: target.exercise.name,
        status: 'completed' as const,
        endedEarly: wasEndedEarly,
        isUnilateral,
        isAssisted,
        isBodyweight,
        planned: plannedSummary,
        sets: setsForExercise.map((s) => ({
          weight: s.weightLbs,
          reps: s.reps,
          rir: s.rir,
          setType: s.setType,
          side: s.side,
          effectiveLoad: getEffectiveLoad(s.weightLbs, s.bodyweightLbs, s.assistanceWeightLbs, isAssisted, isBodyweight, weightIsPerSide),
          assistanceWeight: s.assistanceWeightLbs,
        })),
        progressionFlag,
        progressionNote,
        asymmetryFlag,
        avgRestSecs,
        restNote,
        currentE1RM: currE1RM,
        previousE1RM: prevE1RM,
      });
    }

    const unexplainedDeclines = exerciseSummaries.filter(
      (e) => e.progressionFlag === 'declined'
    ).length;
    const totalCompleted = exerciseSummaries.filter(
      (e) => e.status === 'completed'
    ).length;

    // A deload recommendation now needs the decline to PERSIST. One rough
    // session is mostly noise, and the old rule (>= 50% declined in a single
    // session) fired on a bad night's sleep. Require the same exercises to have
    // declined in the previous completed session too.
    let repeatDecliners = 0;
    if (!suppressDeclines && unexplainedDeclines > 0) {
      const prevCompleted = await prisma.workout.findFirst({
        where: {
          profileId: profile.id,
          durationMins: { gt: 0 },
          id: { not: workoutId },
          date: { lte: workout.date },
          // Same focus only. On a split, the most recent completed workout is a
          // different day type with no overlapping exercises, so an unfiltered
          // lookup found zero repeat decliners and a deload could never fire.
          focus: workout.focus,
        },
        orderBy: { date: 'desc' },
        select: { summaryJson: true },
      });
      const prevSummaries = (prevCompleted?.summaryJson as any)?.exerciseSummaries;
      if (Array.isArray(prevSummaries)) {
        const declinedLastTime = new Set(
          prevSummaries.filter((e: any) => e.progressionFlag === 'declined')
            .map((e: any) => e.exerciseName),
        );
        repeatDecliners = exerciseSummaries.filter(
          (e) => e.progressionFlag === 'declined' && declinedLastTime.has(e.exerciseName),
        ).length;
      }
    }

    // Never recommend a deload to someone already deloading or just back.
    const deloadRecommended = !suppressDeclines && totalCompleted > 0 &&
      repeatDecliners > 0 && repeatDecliners / totalCompleted >= 0.5;

    await prisma.workout.update({
      where: { id: workoutId },
      data: {
        durationMins,
        summaryJson: {
          exerciseSummaries,
          deloadRecommended,
          totalSets: countWorkingSets(workout.sets),
          durationMins,
        },
      },
    });

    // Live updates: notify followers who subscribed to this routine. Best-effort
    // — never let a push failure break finishing the workout.
    try {
      if (workout.routineId) {
        const subs = await prisma.routineSubscription.findMany({
          where: { routineId: workout.routineId, notifyOnComplete: true },
          select: { subscriberId: true },
        });
        if (subs.length > 0) {
          const owner = await prisma.user.findUnique({
            where: { id: profile.userId },
            select: { username: true },
          });
          const routineName = workout.routine?.name ?? workout.focus;
          const { sendPushToProfile } = await import('../../lib/push');
          await Promise.all(
            subs.map((s) =>
              sendPushToProfile(s.subscriberId, {
                title: `@${owner?.username ?? 'A lifter'} finished ${routineName}`,
                body: 'See their latest numbers.',
              })
            )
          );
        }
      }
    } catch (notifyErr) {
      console.error('Subscriber notify failed:', notifyErr);
    }

    const { revalidatePath: revalidate } = await import('next/cache');
    revalidate('/dashboard');
    revalidate('/calendar');

    let suggestedSwaps: any[] = [];
    if (clientSwaps.length > 0 && workout.routineId) {
      const pastWorkouts = await prisma.workout.findMany({
        where: { routineId: workout.routineId, profileId: profile.id, durationMins: { gt: 0 }, id: { not: workoutId } },
        orderBy: { date: 'desc' },
        take: 2,
        include: { sets: { select: { exerciseId: true } } }
      });
      if (pastWorkouts.length === 2) {
        for (const swap of clientSwaps) {
          const wasSubstitutedInBoth = pastWorkouts.every(pw => 
            pw.sets.some(s => s.exerciseId === swap.replacement.id) &&
            !pw.sets.some(s => s.exerciseId === swap.originalId)
          );
          if (wasSubstitutedInBoth) {
            suggestedSwaps.push(swap);
          }
        }
      }
    }

    return {
      success: true,
      summary: {
        exerciseSummaries,
        deloadRecommended,
        totalSets: countWorkingSets(workout.sets),
        durationMins,
        suggestedSwaps,
      },
    };
  } catch (error) {
    console.error('Failed to finish workout:', error);
    return { success: false };
  }
}

export async function getSubstituteExercises(
  exerciseId: string,
  primaryMuscle: string,
  movementPattern: string
) {
  try {
    const all = await prisma.exercise.findMany({
      where: {
        primaryMuscle: primaryMuscle as any,
        NOT: { id: exerciseId },
      },
      select: {
        id: true,
        name: true,
        primaryMuscle: true,
        equipment: true,
        movementPattern: true,
        isUnilateral: true,
        isAssisted: true,
        isBodyweight: true,
        isTimeBased: true,
      },
      orderBy: { name: 'asc' },
    });

    // Sort: same movementPattern first (closest substitutes), then others
    const substitutes = [
      ...all.filter((e) => e.movementPattern === movementPattern),
      ...all.filter((e) => e.movementPattern !== movementPattern),
    ];

    return { success: true, substitutes };
  } catch (error) {
    console.error('Failed to fetch substitutes:', error);
    return { success: true, substitutes: [] };
  }
}

export async function shareWorkoutWithFollowers(workoutId: string) {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get('auth_token')?.value;
    if (!token) return { success: false as const, error: 'Not authenticated' };

    const decoded = await verifyToken(token);
    if (!decoded) return { success: false as const, error: 'Not authenticated' };

    const profile = await prisma.profile.findUnique({
      where: { userId: decoded.userId },
      select: { id: true, userId: true },
    });
    if (!profile) return { success: false as const, error: 'Profile not found' };

    const workout = await prisma.workout.findUnique({
      where: { id: workoutId },
      select: {
        id: true,
        profileId: true,
        focus: true,
        durationMins: true,
        visibility: true,
        sets: { where: { isWarmup: false }, select: { side: true } },
      },
    });
    if (!workout || workout.profileId !== profile.id) {
      return { success: false as const, error: 'Workout not found' };
    }
    if (workout.visibility === 'FOLLOWERS') {
      return { success: true as const, alreadyShared: true };
    }

    await prisma.workout.update({
      where: { id: workoutId },
      data: { visibility: 'FOLLOWERS' },
    });

    // Notify followers who explicitly opted in to ad-hoc lift notifications.
    try {
      const followers = await prisma.follow.findMany({
        where: { followingId: profile.id, notifyAdHocLifts: true },
        select: { followerId: true },
      });
      if (followers.length > 0) {
        const owner = await prisma.user.findUnique({
          where: { id: profile.userId },
          select: { username: true },
        });
        const totalSets = countWorkingSets(workout.sets);
        const { sendPushToProfile } = await import('../../lib/push');
        await Promise.all(
          followers.map((f) =>
            sendPushToProfile(f.followerId, {
              title: `@${owner?.username ?? 'A lifter'} finished an ad-hoc ${workout.focus} workout`,
              body: `${totalSets} working sets · ${workout.durationMins} mins`,
            }),
          ),
        );
      }
    } catch (notifyErr) {
      console.error('Ad-hoc lift notify failed:', notifyErr);
    }

    const { revalidatePath: revalidate } = await import('next/cache');
    revalidate('/following');
    revalidate('/dashboard');
    return { success: true as const, alreadyShared: false };
  } catch (error) {
    console.error('shareWorkoutWithFollowers failed:', error);
    return { success: false as const, error: 'Failed to share workout' };
  }
}