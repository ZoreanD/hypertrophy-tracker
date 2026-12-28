import prisma from '../../../lib/prisma';
import { cookies } from 'next/headers';
import { verifyToken } from '../../../lib/auth';
import { redirect } from 'next/navigation';
import { computeSingleRunCap30d, metersToMiles } from '../../../lib/runningMath';
import LiveRunClient from './LiveRunClient';

export const dynamic = 'force-dynamic';

export default async function LiveRunPage({
  searchParams,
}: {
  searchParams: Promise<{ routineId?: string }>;
}) {
  const { routineId } = await searchParams;

  const cookieStore = await cookies();
  const token = cookieStore.get('auth_token')?.value;
  if (!token) return redirect('/login');

  const decoded = await verifyToken(token);
  if (!decoded) return redirect('/login');

  const profile = await prisma.profile.findUnique({
    where: { userId: decoded.userId },
    select: { id: true },
  });
  if (!profile) return redirect('/setup');

  const [latestMetric, recentRuns, activeGoal, routines] = await Promise.all([
    prisma.bodyMetric.findFirst({
      where: { profileId: profile.id },
      orderBy: { date: 'desc' },
      select: { weightKg: true },
    }),
    prisma.cardioActivity.findMany({
      where: {
        profileId: profile.id,
        startedAt: { gte: new Date(Date.now() - 30 * 86400000) },
        sportType: { contains: 'RUN' },
      },
      select: { distanceMeters: true },
    }),
    prisma.cardioGoal.findFirst({
      where: { profileId: profile.id, isActive: true },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.cardioRoutine.findMany({
      where: { profileId: profile.id },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  const weightKg = latestMetric?.weightKg && latestMetric.weightKg > 0 ? latestMetric.weightKg : 75;
  const cap = computeSingleRunCap30d(recentRuns.map((r) => r.distanceMeters ?? 0));
  const safeCapMiles = cap.safeCapMeters != null
    ? Math.round(metersToMiles(cap.safeCapMeters) * 100) / 100
    : null;

  const serializedGoal = activeGoal
    ? {
        id: activeGoal.id,
        title: activeGoal.title,
        goalType: activeGoal.goalType,
        targetDistanceM: activeGoal.targetDistanceM,
        targetDurationSecs: activeGoal.targetDurationSecs,
      }
    : null;

  const serializedRoutines = routines.map((r) => {
    const wu = r.warmupJson && typeof r.warmupJson === 'object' ? (r.warmupJson as { notes?: string }) : null;
    const steps = Array.isArray(r.stepsJson)
      ? (r.stepsJson as Array<{ label: string; targetMiles?: number | null; targetMins?: number | null; zone?: string }>)
      : [];
    return {
      id: r.id,
      name: r.name,
      sportType: r.sportType,
      intensityZone: r.intensityZone,
      visibility: r.visibility === 'FOLLOWERS' ? 'FOLLOWERS' : 'PRIVATE',
      warmupNotes: wu?.notes ?? null,
      steps,
    };
  });

  return (
    <main className="min-h-screen bg-zinc-950 p-4 text-zinc-100 md:p-10">
      <div className="mx-auto max-w-2xl">
        <LiveRunClient
          weightKg={weightKg}
          safeCapMiles={safeCapMiles}
          activeGoal={serializedGoal}
          routines={serializedRoutines}
          initialRoutineId={routineId ?? ''}
        />
      </div>
    </main>
  );
}
