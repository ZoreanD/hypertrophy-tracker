import prisma from '../../lib/prisma';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { resetMesocycle } from "../actions/profile";
import { verifyToken } from '../../lib/auth';
import LogoutButton from './LogoutButton';
import NavIcon from '../components/NavIcon';
import VolumeChart from './VolumeChart';
import Tooltip from '../components/Tooltip';
import { GLOSSARY } from '../components/glossary';
import ProgressionChart from './ProgressionChart';
import TodayWorkoutCard from './TodayWorkoutCard';
import InProgressWorkoutCard from './InProgressWorkoutCard';
import { getHourlyQuote } from './quotes';
import { VOLUME_LANDMARKS, addSetVolume, setCountWeight, countWorkingSets } from '../../lib/volume';
import { todayInZone, resolveTimeZone } from '../../lib/timezone';
import { effectiveLoadOf, e1RMOf } from '../../lib/effectiveLoad';
import { countsForStrength } from '../../lib/setQuality';
import TimezoneSync from '../components/TimezoneSync';
import WhatsNew from '../components/WhatsNew';
import WrappedPrompt from '../components/WrappedPrompt';
import { activeWrappedYear } from '../../lib/wrapped';
import {
  computeCompensatedCardioAllowance,
  checkLegDayInterference,
  assessRaceTaper,
} from '../../lib/concurrentTraining';
import { computeSingleRunCap30d, formatHMS, formatPaceSecs, metersToMiles } from '../../lib/runningMath';
import { formatSportLabel, formatMiles, formatCardioDuration } from '../../lib/cardioFormat';

export const dynamic = 'force-dynamic';

export default async function Dashboard() {
  const cookieStore = await cookies();
  const token = cookieStore.get('auth_token')?.value;
  if (!token) return redirect('/login');

  const decodedToken = await verifyToken(token);
  if (!decodedToken) return redirect('/login');

  const profile = await prisma.profile.findUnique({
    where: { userId: decodedToken.userId },
  });
  if (!profile) return redirect('/setup');

  const user = await prisma.user.findUnique({
    where: { id: decodedToken.userId },
    select: { username: true },
  });
  const quote = getHourlyQuote();

  const currentMetric = await prisma.bodyMetric.findFirst({
    where: { profileId: profile.id },
    orderBy: { date: 'desc' },
  });

  const now = new Date();
  const currentDay = now.getDay(); // 0=Sun, 1=Mon, ...
  const weekStartDay = profile.weekStartDay ?? 0;
  const daysFromStart = (currentDay - weekStartDay + 7) % 7;
  const weekStart = new Date(now);
  weekStart.setDate(now.getDate() - daysFromStart);
  weekStart.setHours(0, 0, 0, 0);
  const recentWorkouts = await prisma.workout.findMany({
    where: {
      profileId: profile.id,
      date: { gte: weekStart },
    },
    include: {
      sets: {
        where: { isWarmup: false },
        include: { exercise: true },
      },
    },
    orderBy: { date: 'desc' },
  });

  // Direct sets credit the primary muscle group 1.0; each distinct secondary
  // group gets a fractional (0.5) "indirect" set. See lib/volume.ts.
  const weeklySetsByGroup: Record<string, number> = {};
  recentWorkouts.forEach((workout) => {
    workout.sets.forEach((set) => {
      addSetVolume(
        weeklySetsByGroup,
        set.exercise.primaryMuscle,
        set.exercise.secondaryMuscles,
        setCountWeight(set.side),
      );
    });
  });

  const volumeData = Object.entries(VOLUME_LANDMARKS).map(([key, landmark]) => ({
    muscle: key,
    label: landmark.label,
    sets: weeklySetsByGroup[key] || 0,
    mev: landmark.mev,
    mav: landmark.mav,
    status: !weeklySetsByGroup[key] ? 'none'
      : weeklySetsByGroup[key] < landmark.mev ? 'below_mev'
      : weeklySetsByGroup[key] <= landmark.mav ? 'in_mav'
      : 'above_mav',
  }));

  const eightWeeksAgo = new Date();
  eightWeeksAgo.setDate(eightWeeksAgo.getDate() - 56);

  const allRecentWorkouts = await prisma.workout.findMany({
    where: {
      profileId: profile.id,
      date: { gte: eightWeeksAgo },
    },
    include: {
      sets: { where: { isWarmup: false } },
    },
    orderBy: { date: 'asc' },
  });

  const weeklyVolume: { week: string; sets: number; workouts: number }[] = [];
  for (let i = 7; i >= 0; i--) {
    const weekStart = new Date();
    weekStart.setDate(weekStart.getDate() - (i * 7 + 6));
    weekStart.setHours(0, 0, 0, 0);
    const weekEnd = new Date();
    weekEnd.setDate(weekEnd.getDate() - i * 7);
    weekEnd.setHours(23, 59, 59, 999);

    const weekWorkouts = allRecentWorkouts.filter(
      (w) => w.date >= weekStart && w.date <= weekEnd
    );
    const totalSets = weekWorkouts.reduce((sum, w) => sum + countWorkingSets(w.sets), 0);

    weeklyVolume.push({
      week: weekStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      sets: totalSets,
      workouts: weekWorkouts.length,
    });
  }

  // What the lifter has ACTUALLY completed, with how recently and how often.
  // The picker used to be a flat alphabetical list defaulting to whatever sorted
  // first, so the chart opened on an exercise that might not have been trained
  // in months. Recency and frequency come from logged sets, not from routines —
  // what was planned isn't necessarily what got done.
  const exerciseStats = await prisma.set.groupBy({
    by: ['exerciseId'],
    where: { workout: { profileId: profile.id }, isWarmup: false },
    _count: { _all: true },
    _max: { createdAt: true },
  });

  const loggedExercises = await prisma.exercise.findMany({
    where: { id: { in: exerciseStats.map((s) => s.exerciseId) } },
    select: { id: true, name: true, isAssisted: true, isBodyweight: true, weightIsPerSide: true },
    orderBy: { name: 'asc' },
  });

  const statById = new Map(exerciseStats.map((s) => [s.exerciseId, s]));
  const byRecency = [...loggedExercises].sort((a, b) =>
    (statById.get(b.id)?._max.createdAt?.getTime() ?? 0)
    - (statById.get(a.id)?._max.createdAt?.getTime() ?? 0));
  const byFrequency = [...loggedExercises].sort((a, b) =>
    (statById.get(b.id)?._count._all ?? 0) - (statById.get(a.id)?._count._all ?? 0));

  const recentExercises = byRecency.slice(0, 8).map((e) => ({ id: e.id, name: e.name }));
  const recentIds = new Set(recentExercises.map((e) => e.id));
  const frequentExercises = byFrequency
    .filter((e) => !recentIds.has(e.id))
    .slice(0, 8)
    .map((e) => ({ id: e.id, name: e.name, sets: statById.get(e.id)?._count._all ?? 0 }));

  // Open on a RANDOM one of the recently trained exercises rather than always
  // the latest. Finishing a workout and scrolling down should surface something
  // you just did, but always showing the same lift makes the card stale — this
  // rotates through the recent ones on each visit. The page is force-dynamic, so
  // the pick is re-rolled per load.
  const defaultExercise = recentExercises.length > 0
    ? (byRecency[Math.floor(Math.random() * Math.min(recentExercises.length, byRecency.length))] ?? byRecency[0])
    : (byRecency[0] ?? null);
  let progressionData: { date: string; e1RM: number; weight: number; reps: number }[] = [];

  if (defaultExercise) {
    const sets = await prisma.set.findMany({
      where: {
        exerciseId: defaultExercise.id,
        workout: { profileId: profile.id },
        isWarmup: false,
      },
      include: { workout: { select: { date: true } } },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });

    const byDate = new Map<string, typeof sets>();
    sets.forEach((s) => {
      const key = s.workout.date.toISOString().split('T')[0];
      if (!byDate.has(key)) byDate.set(key, []);
      byDate.get(key)!.push(s);
    });

    progressionData = Array.from(byDate.entries()).flatMap(([date, dateSets]) => {
      // Drop-set drops and myo-rep minis are fatigued fragments — they must
      // never set an estimated 1RM (see lib/setQuality).
      const repSets = dateSets.filter((s) => s.reps != null
        && !(s.durationSeconds != null && s.durationSeconds > 0)
        && countsForStrength(s.setType));
      if (repSets.length === 0) return [];
      // Rank by estimated 1RM on EFFECTIVE load, matching the workout screen.
      // Ranking by weight x reps picked the lighter back-off set, and using the
      // raw selection inverts assisted machines.
      const eff = (s: typeof repSets[number]) =>
        effectiveLoadOf(s.weightLbs, defaultExercise!, s.bodyweightLbs, s.assistanceWeightLbs);
      const best = repSets.reduce((b, s) =>
        e1RMOf(eff(s), s.reps!) > e1RMOf(eff(b), b.reps!) ? s : b
      );
      return [{
        date,
        e1RM: Math.round(e1RMOf(eff(best), best.reps!)),
        weight: best.weightLbs,
        reps: best.reps!,
      }];
    });
  }

  const firstWorkout = await prisma.workout.findFirst({
    where: { profileId: profile.id },
    orderBy: { date: 'asc' },
  });
  const mesoAnchor = profile.mesocycleStartDate ?? firstWorkout?.date;
  const mesocycleWeek = mesoAnchor
    ? Math.floor((Date.now() - mesoAnchor.getTime()) / (7 * 24 * 60 * 60 * 1000)) + 1
    : 1;

  // Today's scheduled workouts, resolved in the lifter's own timezone.
const profileTz = resolveTimeZone(profile.timezone);
const todayDateStr = todayInZone(profileTz);
// Non-null only inside the Wrapped window (Dec 20 – Jan 7), in the user's zone.
const wrappedYear = activeWrappedYear(todayDateStr);
const todayStartUTC = new Date(todayDateStr + 'T00:00:00.000Z');
const todayEndUTC = new Date(todayDateStr + 'T23:59:59.999Z');

const todayScheduled = await prisma.scheduledWorkout.findMany({
  where: {
    profileId: profile.id,
    date: { gte: todayStartUTC, lte: todayEndUTC },
  },
  include: { routine: true },
  orderBy: { date: 'asc' },
});

const todayWorkouts = await prisma.workout.findMany({
  where: {
    profileId: profile.id,
    date: { gte: todayStartUTC, lte: todayEndUTC },
  },
  select: { id: true, routineId: true, durationMins: true, focus: true },
});

const thirtyDaysAgoDash = new Date(Date.now() - 30 * 86400000);
const fourteenDaysAgoDash = new Date(Date.now() - 14 * 86400000);
const sevenDaysAgoDash = new Date(Date.now() - 7 * 86400000);
const [last30Cardio, activeCardioGoal, todayScheduledCardio, last7Workouts] = await Promise.all([
  prisma.cardioActivity.findMany({
    where: { profileId: profile.id, startedAt: { gte: thirtyDaysAgoDash } },
    orderBy: { startedAt: 'desc' },
  }),
  prisma.cardioGoal.findFirst({
    where: { profileId: profile.id, isActive: true },
    orderBy: { createdAt: 'desc' },
  }),
  prisma.scheduledCardio.findMany({
    where: {
      profileId: profile.id,
      date: { gte: todayStartUTC, lte: todayEndUTC },
    },
    include: { cardioRoutine: true },
    orderBy: { date: 'asc' },
  }),
  prisma.workout.findMany({
    where: {
      profileId: profile.id,
      date: { gte: sevenDaysAgoDash },
      durationMins: { gt: 0 },
    },
    include: { sets: { where: { isWarmup: false }, select: { side: true } } },
    orderBy: { date: 'desc' },
  }),
]);

const last14Cardio = last30Cardio.filter((c) => c.startedAt >= fourteenDaysAgoDash);
const last7Cardio = last30Cardio.filter((c) => c.startedAt >= sevenDaysAgoDash);
const last30RunsOnly = last30Cardio.filter((c) => c.sportType.toUpperCase().includes('RUN'));
const cardioAllowance = computeCompensatedCardioAllowance(last14Cardio);
const cardioTdeeAdd = profile.includeCardioInTdee ? cardioAllowance.compensatedDailyKcal : 0;
const effectiveTdee = currentMetric?.calculatedTdee
  ? currentMetric.calculatedTdee + cardioTdeeAdd
  : null;
const effectiveTargetCalories = currentMetric?.targetCalories
  ? currentMetric.targetCalories + cardioTdeeAdd
  : null;
const weekCardioMiles = Math.round(
  last7Cardio.reduce((sum, c) => sum + metersToMiles(c.distanceMeters), 0) * 10,
) / 10;
const cap30dDash = computeSingleRunCap30d(last30RunsOnly.map((r) => r.distanceMeters ?? 0));
const taperDash = assessRaceTaper(activeCardioGoal?.targetDate ?? null);

type RecentSessionEntry =
  | {
      kind: 'workout';
      id: string;
      sortMs: number;
      date: Date;
      title: string;
      durationMins: number;
      setCount: number;
    }
  | {
      kind: 'cardio';
      id: string;
      sortMs: number;
      date: Date;
      title: string;
      sportLabel: string;
      distanceStr: string | null;
      paceStr: string | null;
      durationStr: string;
    };

const recentSessions: RecentSessionEntry[] = [
  ...last7Workouts.map((w) => ({
    kind: 'workout' as const,
    id: w.id,
    sortMs: w.date.getTime(),
    date: w.date,
    title: w.focus,
    durationMins: w.durationMins,
    setCount: countWorkingSets(w.sets),
  })),
  ...last7Cardio.map((c) => ({
    kind: 'cardio' as const,
    id: c.id,
    sortMs: c.startedAt.getTime(),
    date: c.date,
    title: c.title ?? formatSportLabel(c.sportType),
    sportLabel: c.sportType.toUpperCase().includes('RUN') ? 'Run' : formatSportLabel(c.sportType),
    distanceStr: formatMiles(c.distanceMeters),
    paceStr: formatPaceSecs(c.avgPaceSecsPerMi),
    durationStr: formatCardioDuration(c.movingSecs ?? c.durationSecs),
  })),
].sort((a, b) => b.sortMs - a.sortMs);

const legDayWarnings = todayScheduled
  .map((s) => checkLegDayInterference(last30Cardio, s.routine.focus ?? ''))
  .filter((w): w is NonNullable<typeof w> => w !== null);

// In-progress ad-hoc workouts (no routine) — these aren't covered by the
// scheduled "Today" cards, so surface them here so they're resumable. Scheduled
// routine workouts already show their in-progress state in TodayWorkoutCard.
const inProgressWorkouts = todayWorkouts.filter((w) => w.durationMins === 0 && !w.routineId);
// Any unfinished session (routine or ad-hoc). Used to hold back interruptions
// like the What's New card until the workout is done.
const midWorkout = todayWorkouts.some((w) => w.durationMins === 0);

  return (
    <main className="min-h-screen bg-zinc-950 p-6 text-zinc-100 md:p-12">
      {/* Silently keeps Profile.timezone current; renders nothing. */}
      <TimezoneSync />
      {/* Deploy-triggered changelog card; no-ops if already dismissed. Held back
          mid-workout so a deploy can't interrupt a session — it'll surface on
          the next visit once the workout is finished. */}
      {!midWorkout && <WhatsNew />}
      <div className="mx-auto max-w-4xl space-y-8">
        {wrappedYear !== null && <WrappedPrompt year={wrappedYear} />}

        <header className="border-b border-zinc-800 pb-6 space-y-4">
          {/* Date + nav buttons */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-zinc-500">
              {new Date().toLocaleDateString('en-US', {
                weekday: 'long', month: 'long', day: 'numeric', timeZone: profileTz,
              })}
            </p>
            <div className="ff-nav flex flex-wrap gap-2">
              <Link href="/workout/new" title="Log a workout" className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-500">
                <span className="nav-ico" aria-hidden><NavIcon name="log" /></span><span className="nav-label">+ Log</span>
              </Link>
              <Link href="/routines" title="Routines" className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm font-semibold text-zinc-300 hover:border-zinc-500 hover:text-white">
                <span className="nav-ico" aria-hidden><NavIcon name="routines" /></span><span className="nav-label">Routines</span>
              </Link>
              <Link href="/calendar" title="Calendar" className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm font-semibold text-zinc-300 hover:border-zinc-500 hover:text-white">
                <span className="nav-ico" aria-hidden><NavIcon name="calendar" /></span><span className="nav-label">Calendar</span>
              </Link>
              <Link href="/cardio" title="Cardio" className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm font-semibold text-zinc-300 hover:border-zinc-500 hover:text-white">
                <span className="nav-ico" aria-hidden><NavIcon name="cardio" /></span><span className="nav-label">Cardio</span>
              </Link>
              <Link href="/following" title="Following" className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm font-semibold text-zinc-300 hover:border-zinc-500 hover:text-white">
                <span className="nav-ico" aria-hidden><NavIcon name="following" /></span><span className="nav-label">Following</span>
              </Link>
              <Link href="/history" title="History" className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm font-semibold text-zinc-300 hover:border-zinc-500 hover:text-white">
                <span className="nav-ico" aria-hidden><NavIcon name="history" /></span><span className="nav-label">History</span>
              </Link>
              <Link href="/suggestions" title="Suggestions" className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm font-semibold text-zinc-300 hover:border-zinc-500 hover:text-white">
                <span className="nav-ico" aria-hidden><NavIcon name="suggestions" /></span><span className="nav-label">Ideas</span>
              </Link>
              <Link href="/settings" title="Settings" className="rounded-md border border-zinc-700 px-3 py-1.5 text-sm font-semibold text-zinc-300 hover:border-zinc-500 hover:text-white">
                <span className="nav-ico" aria-hidden><NavIcon name="settings" /></span><span className="nav-label">Settings</span>
              </Link>
              <LogoutButton />
            </div>
          </div>

          {/* Welcome + quote */}
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-white">
              Welcome back, {user?.username ?? 'Athlete'}
            </h1>
            <p className="mt-2 text-sm text-zinc-500 italic">"{quote}"</p>
          </div>
        </header>

        {/* In-progress workouts (resume) — covers ad-hoc, which aren't scheduled */}
        {inProgressWorkouts.length > 0 && (
          <section>
            <h2 className="mb-3 text-xl font-semibold text-zinc-200">In progress</h2>
            <div className="space-y-2">
              {inProgressWorkouts.map((w) => (
                <InProgressWorkoutCard
                  key={w.id}
                  workoutId={w.id}
                  focus={w.focus}
                  isAdHoc={!w.routineId}
                />
              ))}
            </div>
          </section>
        )}

        {/* Today's Sessions */}
      {(todayScheduled.length > 0 || todayScheduledCardio.length > 0) && (
        <section className="space-y-3">
          <h2 className="text-xl font-semibold text-zinc-200">Today</h2>
          {legDayWarnings.map((w, idx) => (
            <div
              key={idx}
              className={`rounded-lg border px-4 py-2.5 text-xs ${
                w.severity === 'warn'
                  ? 'border-amber-700 bg-amber-950/30 text-amber-200'
                  : 'border-sky-800 bg-sky-950/25 text-sky-200'
              }`}
            >
              {w.severity === 'warn' ? '⚠️ ' : 'ℹ️ '}{w.message}
            </div>
          ))}
          <div className="space-y-2">
            {todayScheduled.map((s) => {
              // Prefer completed workout over in-progress; most recent if multiple in-progress
              const matching = todayWorkouts.filter((w) => w.routineId === s.routineId);
              const existing = matching.find((w) => w.durationMins > 0)
                ?? matching[matching.length - 1]
                ?? null;
              return (
                <TodayWorkoutCard
                  key={s.id}
                  scheduledId={s.id}
                  routineId={s.routineId}
                  routineName={s.routine.name}
                  routineFocus={s.routine.focus ?? ''}
                  scheduledDate={s.date.toISOString()}
                  existingWorkoutId={existing?.id ?? null}
                  existingDurationMins={existing?.durationMins ?? null}
                />
              );
            })}
            {todayScheduledCardio.map((sc) => (
              <div
                key={sc.id}
                className="flex items-center justify-between rounded-xl border border-rose-800/60 bg-rose-950/15 px-4 py-3"
              >
                <div>
                  <p className="font-semibold text-white">🏃 {sc.cardioRoutine.name}</p>
                  <p className="text-xs text-rose-300/80">{sc.cardioRoutine.intensityZone} · Scheduled Cardio</p>
                </div>
                <Link
                  href={`/cardio/live?routineId=${sc.cardioRoutineId}`}
                  className="rounded-md bg-rose-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-rose-500"
                >
                  Start Run →
                </Link>
              </div>
            ))}
          </div>
        </section>
      )}

        <section className="grid gap-4 sm:grid-cols-4">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-6">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-zinc-400">Target Calories</p>
              <span className="cursor-help text-xs text-zinc-600" title="Daily calorie target based on your TDEE and goal. CUT = TDEE - 300-500kcal, BULK = TDEE + 275kcal, MAINTAIN = TDEE.">?</span>
            </div>
            <p className="mt-2 text-4xl font-bold text-white">
              {effectiveTargetCalories || '---'}
              <span className="ml-1 text-lg font-normal text-zinc-500">kcal</span>
            </p>
            {cardioTdeeAdd > 0 && (
              <p className="mt-1 text-xs text-emerald-400">+{cardioTdeeAdd} kcal cardio (72% comp)</p>
            )}
          </div>
          <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-6">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-zinc-400">Target Protein</p>
              <span className="cursor-help text-xs text-zinc-600" title="Daily protein target. CUT = 2.2g/kg bodyweight, BULK = 1.8g/kg, MAINTAIN = 2.0g/kg. Higher during cut to preserve muscle.">?</span>
            </div>
            <p className="mt-2 text-4xl font-bold text-emerald-400">
              {currentMetric?.targetProtein || '---'}
              <span className="ml-1 text-lg font-normal text-zinc-500">g</span>
            </p>
          </div>
          <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-6">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-zinc-400">Calculated TDEE</p>
              <span className="cursor-help text-xs text-zinc-600" title="Total Daily Energy Expenditure — Mifflin-St Jeor BMR × lifting multiplier + optional 0.72 × 14-day net cardio burn.">?</span>
            </div>
            <p className="mt-2 text-4xl font-bold text-zinc-300">
              {effectiveTdee || '---'}
              <span className="ml-1 text-lg font-normal text-zinc-500">kcal</span>
            </p>
            {cardioTdeeAdd > 0 && (
              <p className="mt-1 text-xs text-emerald-400">+{cardioTdeeAdd} kcal cardio (72% comp)</p>
            )}
          </div>
          <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-6">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-zinc-400"><Tooltip definition={GLOSSARY.mesocycle}>Mesocycle</Tooltip></p>
              <form action={resetMesocycle}>
                <button type="submit" className="text-xs text-emerald-500 hover:text-emerald-400">Restart Today</button>
              </form>
            </div>
            <p className="mt-2 text-4xl font-bold text-zinc-300">
              Week {mesocycleWeek}
              <span className="ml-1 text-lg font-normal text-zinc-500">of 6</span>
            </p>
            <p className="mt-1 text-xs text-zinc-600">
              {mesocycleWeek <= 2 ? 'Accumulation — start conservative'
                : mesocycleWeek <= 4 ? 'Intensification — push hard'
                : mesocycleWeek === 5 ? 'Peak — near MRV'
                : mesocycleWeek === 6 ? 'Deload week · cut cardio 30–40%, Zone 2 only'
                : 'Overdue for a new mesocycle'}
            </p>
          </div>
        </section>

        {(activeCardioGoal || last30Cardio.length > 0) && (
          <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wider text-rose-400">
                Concurrent Cardio
              </p>
              <p className="text-lg font-bold text-white">
                {weekCardioMiles.toFixed(1)} mi this week
                {activeCardioGoal?.targetWeeklyMiles ? ` / ${activeCardioGoal.targetWeeklyMiles} mi goal` : ''}
                {cap30dDash.safeCapMeters != null && (
                  <span className="ml-2 text-xs font-normal text-zinc-400">
                    · Safe 30d cap: {metersToMiles(cap30dDash.safeCapMeters).toFixed(2)} mi
                  </span>
                )}
              </p>
              {activeCardioGoal && (
                <p className="text-xs text-zinc-400">
                  Goal: {activeCardioGoal.title}
                  {activeCardioGoal.targetDistanceM ? ` (${metersToMiles(activeCardioGoal.targetDistanceM).toFixed(2)} mi` : ''}
                  {activeCardioGoal.targetDurationSecs ? ` in ${formatHMS(activeCardioGoal.targetDurationSecs)})` : activeCardioGoal.targetDistanceM ? ')' : ''}
                </p>
              )}
              {taperDash.inTaperWindow && (
                <p className="text-xs text-amber-300">
                  ⏳ Taper window ({taperDash.daysUntilRace}d to goal): cut volume {taperDash.volumeCutPct}, keep intensity sharp.
                </p>
              )}
            </div>
            <Link
              href="/cardio"
              className="rounded-md border border-rose-700 px-3.5 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-950/40"
            >
              Open Cardio Hub →
            </Link>
          </section>
        )}

        <section>
          <h2 className="mb-4 text-xl font-semibold text-zinc-200">Weekly Volume</h2>
          <p className="mb-4 text-sm text-zinc-500">
            Direct working sets per muscle group this week vs <Tooltip definition={GLOSSARY.MEV}>MEV</Tooltip>/<Tooltip definition={GLOSSARY.MAV}>MAV</Tooltip> landmarks.
          </p>
          <VolumeChart data={volumeData} />
        </section>

        <section>
          <h2 className="mb-2 text-xl font-semibold text-zinc-200">Progressive Overload</h2>
          <p className="mb-4 text-sm text-zinc-500">
            Estimated 1RM trend per exercise over time using the Epley formula.
          </p>
          {loggedExercises.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-700 p-8 text-center">
              <p className="text-zinc-400">No workout data yet.</p>
              <p className="mt-1 text-sm text-zinc-500">Log your first session to see trends.</p>
            </div>
          ) : (
            <ProgressionChart
              exercises={loggedExercises}
              recentExercises={recentExercises}
              frequentExercises={frequentExercises}
              defaultExerciseId={defaultExercise?.id ?? ''}
              initialData={progressionData}
              profileId={profile.id}
            />
          )}
        </section>

        <section>
          <h2 className="mb-4 text-xl font-semibold text-zinc-200">8-Week Volume Trend</h2>
          <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900">
            <div className="grid grid-cols-8 gap-0 divide-x divide-zinc-800">
              {weeklyVolume.map((week, i) => {
                const isCurrentWeek = i === weeklyVolume.length - 1;
                const maxSets = Math.max(...weeklyVolume.map((w) => w.sets), 1);
                const heightPct = week.sets > 0 ? Math.max((week.sets / maxSets) * 100, 8) : 0;

                return (
                  <div key={week.week} className={`flex flex-col items-center p-3 ${isCurrentWeek ? 'bg-zinc-800/50' : ''}`}>
                    <div className="flex h-20 w-full items-end justify-center">
                      <div
                        className={`w-4 rounded-t transition-all ${isCurrentWeek ? 'bg-emerald-500' : 'bg-zinc-700'}`}
                        style={{ height: `${heightPct}%` }}
                      />
                    </div>
                    <p className="mt-2 text-center text-xs font-medium text-white">{week.sets}</p>
                    <p className="text-center text-xs text-zinc-600">{week.week}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-xl font-semibold text-zinc-200">Recent Sessions</h2>
          {recentSessions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-700 p-8 text-center">
              <p className="text-zinc-400">No sessions recorded in the last 7 days.</p>
              <p className="mt-1 text-sm text-zinc-500">Time to lift or go for a run.</p>
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900">
              <ul className="divide-y divide-zinc-800">
                {recentSessions.map((session) =>
                  session.kind === 'workout' ? (
                    <li key={`w-${session.id}`}>
                      <Link
                        href={`/workout/${session.id}`}
                        className="flex items-center justify-between p-4 hover:bg-zinc-800/50"
                      >
                        <div>
                          <p className="font-medium text-white">{session.title}</p>
                          <p className="text-sm text-zinc-400">
                            {session.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-medium text-zinc-300">{session.durationMins} mins</p>
                          <p className="text-xs text-zinc-500">{session.setCount} sets</p>
                        </div>
                      </Link>
                    </li>
                  ) : (
                    <li key={`c-${session.id}`}>
                      <Link
                        href={`/cardio/${session.id}`}
                        className="flex items-center justify-between p-4 hover:bg-zinc-800/50"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="font-medium text-white">{session.title}</p>
                            <span className="rounded bg-sky-900/70 border border-sky-600/60 px-1.5 py-0.5 text-[10px] font-semibold text-sky-100">
                              {session.sportLabel}
                            </span>
                          </div>
                          <p className="text-sm text-zinc-400">
                            {session.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-medium text-zinc-300">
                            {session.distanceStr ?? session.durationStr}
                          </p>
                          <p className="text-xs text-zinc-500">
                            {[session.paceStr, session.distanceStr ? session.durationStr : null]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        </div>
                      </Link>
                    </li>
                  ),
                )}
              </ul>
            </div>
          )}
        </section>

      </div>
    </main>
  );
}