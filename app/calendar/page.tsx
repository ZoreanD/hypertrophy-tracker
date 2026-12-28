import prisma from '../../lib/prisma';
import { cookies } from 'next/headers';
import { verifyToken } from '../../lib/auth';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import CalendarView from './CalendarView';

export const dynamic = 'force-dynamic';

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string; month?: string }>;
}) {
  const cookieStore = await cookies();
  const token = cookieStore.get('auth_token')?.value;
  if (!token) return redirect('/login');

  const decoded = await verifyToken(token);
  if (!decoded) return redirect('/login');

  const profile = await prisma.profile.findUnique({
    where: { userId: decoded.userId },
  });
  if (!profile) return redirect('/setup');

  // Month to display is driven by the URL so any past/future month loads its own
  // scheduled + completed data (server-fetched below). Defaults to the current
  // month. Clamped to sane bounds so a hand-typed URL can't break the query.
  const now = new Date();
  const parsedYear = Number((await searchParams).year);
  const parsedMonth = Number((await searchParams).month);
  const year = Number.isInteger(parsedYear) && parsedYear >= 2000 && parsedYear <= 2100
    ? parsedYear : now.getFullYear();
  const month = Number.isInteger(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12
    ? parsedMonth : now.getMonth() + 1;

  const start = new Date(year, month - 1, 1);
  const end = new Date(year, month, 0, 23, 59, 59);

  const scheduled = await prisma.scheduledWorkout.findMany({
    where: {
      profileId: profile.id,
      date: { gte: start, lte: end },
    },
    include: { routine: true },
    orderBy: { date: 'asc' },
  });

  const completedWorkouts = await prisma.workout.findMany({
    where: {
      profileId: profile.id,
      durationMins: { gt: 0 },
      date: { gte: start, lte: end },
    },
    select: { id: true, routineId: true, date: true, focus: true, durationMins: true },
    orderBy: { date: 'asc' },
  });

  const completedMap = new Map(
    completedWorkouts
      .filter((w) => w.routineId !== null)
      .map((w) => [
        `${w.routineId}-${w.date.toISOString().split('T')[0]}`,
        w.id,
      ])
  );

  // Track which completed workout IDs are already represented by a ScheduledWorkout
  // chip so we can surface any ad-hoc (routineId === null) or unscheduled completed
  // workouts directly on the calendar too.
  const matchedWorkoutIds = new Set<string>();
  const scheduledItems = scheduled.map((s) => {
    const completedWorkoutId = completedMap.get(`${s.routineId}-${s.date.toISOString().split('T')[0]}`) ?? null;
    if (completedWorkoutId) matchedWorkoutIds.add(completedWorkoutId);
    return {
      id: s.id,
      date: s.date.toISOString(),
      routineId: s.routineId,
      routineName: s.routine.name,
      routineFocus: s.routine.focus ?? '',
      completedWorkoutId,
    };
  });

  const unscheduledCompleted = completedWorkouts
    .filter((w) => !matchedWorkoutIds.has(w.id))
    .map((w) => ({
      id: w.id,
      date: w.date.toISOString(),
      focus: w.focus,
      durationMins: w.durationMins,
      isAdHoc: w.routineId === null,
    }));

  const routines = await prisma.routine.findMany({
    where: { profileId: profile.id },
    orderBy: { createdAt: 'desc' },
  });

  const [cardioActivities, scheduledCardio, cardioRoutines] = await Promise.all([
    prisma.cardioActivity.findMany({
      where: {
        profileId: profile.id,
        date: { gte: start, lte: end },
      },
      orderBy: { startedAt: 'asc' },
    }),
    prisma.scheduledCardio.findMany({
      where: {
        profileId: profile.id,
        date: { gte: start, lte: end },
      },
      include: { cardioRoutine: true },
      orderBy: { date: 'asc' },
    }),
    prisma.cardioRoutine.findMany({
      where: { profileId: profile.id },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  return (
    <main className="min-h-screen bg-zinc-950 p-6 text-zinc-100 md:p-12">
      <div className="mx-auto max-w-5xl space-y-8">
        <header className="flex items-center justify-between border-b border-zinc-800 pb-6">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-white">Training Calendar</h1>
            <p className="mt-1 text-zinc-400">Tap a day to assign a routine or review logged sessions.</p>
          </div>
          <Link
            href="/dashboard"
            className="rounded-md border border-zinc-700 px-4 py-2 text-sm font-semibold text-zinc-300 hover:border-zinc-500 hover:text-white"
          >
            ← Dashboard
          </Link>
        </header>
        <CalendarView
          year={year}
          month={month}
          scheduled={scheduledItems}
          unscheduledCompleted={unscheduledCompleted}
          cardioActivities={cardioActivities.map((c) => ({
            id: c.id,
            date: c.date.toISOString(),
            sportType: c.sportType,
            title: c.title,
            durationSecs: c.durationSecs,
            distanceMeters: c.distanceMeters,
            activeCalories: c.activeCalories,
            avgHeartRate: c.avgHeartRate,
          }))}
          scheduledCardio={scheduledCardio.map((sc) => ({
            id: sc.id,
            date: sc.date.toISOString(),
            cardioRoutineId: sc.cardioRoutineId,
            routineName: sc.cardioRoutine.name,
            intensityZone: sc.cardioRoutine.intensityZone,
          }))}
          cardioRoutines={cardioRoutines.map((r) => ({
            id: r.id,
            name: r.name,
            intensityZone: r.intensityZone,
          }))}
          routines={routines.map((r) => ({
            id: r.id,
            name: r.name,
            focus: r.focus ?? '',
          }))}
        />
      </div>
    </main>
  );
}