import prisma from '../../lib/prisma';
import { cookies } from 'next/headers';
import { verifyToken } from '../../lib/auth';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import SaveTrialButton from './SaveTrialButton';
import CardioRoutinesSection from './CardioRoutinesSection';

export const dynamic = 'force-dynamic';

export default async function RoutinesPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { tab } = await searchParams;
  const activeTab = tab === 'cardio' ? 'cardio' : 'lifting';

  const cookieStore = await cookies();
  const token = cookieStore.get('auth_token')?.value;
  if (!token) return redirect('/login');

  const decodedToken = await verifyToken(token);
  if (!decodedToken) return redirect('/login');

  const profile = await prisma.profile.findUnique({
    where: { userId: decodedToken.userId },
  });
  if (!profile) return redirect('/setup');

  const [routines, cardioRoutines] = await Promise.all([
    prisma.routine.findMany({
      where: { profileId: profile.id },
      include: {
        exercises: {
          include: { exercise: true },
          orderBy: { order: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.cardioRoutine.findMany({
      where: { profileId: profile.id },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  // Resolve "based on @owner" attribution for cloned/trialed routines.
  const sourceIds = [...new Set(routines.map((r) => r.clonedFromRoutineId).filter(Boolean))] as string[];
  const sources = sourceIds.length
    ? await prisma.routine.findMany({
        where: { id: { in: sourceIds } },
        select: { id: true, profile: { select: { user: { select: { username: true } } } } },
      })
    : [];
  const sourceOwner: Record<string, string> = {};
  for (const s of sources) sourceOwner[s.id] = s.profile.user.username;

  const serializedCardio = cardioRoutines.map((r) => {
    const wu = r.warmupJson && typeof r.warmupJson === 'object' ? (r.warmupJson as { notes?: string }) : null;
    const cd = r.cooldownJson && typeof r.cooldownJson === 'object' ? (r.cooldownJson as { notes?: string }) : null;
    const steps = Array.isArray(r.stepsJson)
      ? (r.stepsJson as Array<{ label: string; targetMiles?: number | null; targetMins?: number | null; zone?: string }>)
      : [];
    return {
      id: r.id,
      name: r.name,
      sportType: r.sportType,
      intensityZone: r.intensityZone,
      weeklyFrequency: r.weeklyFrequency,
      warmupNotes: wu?.notes ?? null,
      cooldownNotes: cd?.notes ?? null,
      notes: r.notes,
      visibility: (r.visibility === 'FOLLOWERS' || r.visibility === 'LINK' ? r.visibility : 'PRIVATE') as
        | 'PRIVATE'
        | 'FOLLOWERS'
        | 'LINK',
      steps,
    };
  });

  return (
    <main className="min-h-screen bg-zinc-950 p-6 text-zinc-100 md:p-12">
      <div className="mx-auto max-w-4xl space-y-8">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-6">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-white">Routines</h1>
            <p className="mt-1 text-zinc-400">Your saved lifting and cardio templates in one place.</p>
          </div>
          <div className="flex items-center gap-3">
            <Link
              href="/dashboard"
              className="rounded-md border border-zinc-700 px-4 py-2 text-sm font-semibold text-zinc-300 hover:border-zinc-500 hover:text-white"
            >
              ← Dashboard
            </Link>
            {activeTab === 'lifting' && (
              <Link
                href="/routines/new"
                className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
              >
                + New Routine
              </Link>
            )}
          </div>
        </header>

        {/* Unified Routines Tabs */}
        <div className="flex gap-2 border-b border-zinc-800">
          <Link
            href="/routines"
            className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition ${
              activeTab === 'lifting'
                ? 'border-emerald-500 text-white'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Lifting Routines ({routines.length})
          </Link>
          <Link
            href="/routines?tab=cardio"
            className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition ${
              activeTab === 'cardio'
                ? 'border-sky-500 text-white'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Cardio Routines ({cardioRoutines.length})
          </Link>
        </div>

        {activeTab === 'cardio' ? (
          <CardioRoutinesSection routines={serializedCardio} />
        ) : routines.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-700 p-12 text-center">
            <p className="text-zinc-400">No lifting routines yet.</p>
            <p className="mt-1 text-sm text-zinc-500">
              Create your first routine to start planning your mesocycle.
            </p>
            <Link
              href="/routines/new"
              className="mt-4 inline-block rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
            >
              Build a Routine
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            {routines.map((routine) => (
              <div
                key={routine.id}
                className="rounded-xl border border-zinc-800 bg-zinc-900 p-6"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-bold text-white">{routine.name}</h2>
                      {routine.isTrial && (
                        <span className="rounded-full bg-yellow-900/40 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-yellow-400">
                          Trial
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-zinc-400">{routine.focus}</p>
                    {routine.clonedFromRoutineId && sourceOwner[routine.clonedFromRoutineId] && (
                      <Link
                        href={`/shared/${routine.clonedFromRoutineId}`}
                        className="mt-1 inline-block text-xs text-zinc-500 hover:text-emerald-400"
                      >
                        based on @{sourceOwner[routine.clonedFromRoutineId]}&apos;s routine
                      </Link>
                    )}
                    {routine.notes && (
                      <p className="mt-1 text-xs text-zinc-500">{routine.notes}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {routine.isTrial && <SaveTrialButton routineId={routine.id} />}
                    <span className="rounded-full bg-zinc-800 px-3 py-1 text-xs text-zinc-300">
                      {routine.exercises.length} exercises
                    </span>
                    <Link
                      href={`/routines/${routine.id}`}
                      className="rounded-md border border-zinc-700 px-3 py-1 text-xs text-zinc-400 hover:border-zinc-500 hover:text-white"
                    >
                      Edit
                    </Link>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap gap-2">
                  {routine.exercises.map((re) => (
                    <span
                      key={re.id}
                      className="rounded-md bg-zinc-800 px-2 py-1 text-xs text-zinc-400"
                    >
                      {re.exercise.name}
                    </span>
                  ))}
                </div>

                <div className="mt-4 flex flex-wrap gap-3">
                  {Object.entries(
                    routine.exercises.reduce((acc: Record<string, number>, re) => {
                      const m = re.exercise.primaryMuscle;
                      acc[m] = (acc[m] || 0) + re.targetSets;
                      return acc;
                    }, {})
                  ).map(([muscle, sets]) => (
                    <span key={muscle} className="text-xs text-zinc-500">
                      {muscle.replace(/_/g, ' ')}: <span className="text-zinc-300">{sets} sets</span>
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
