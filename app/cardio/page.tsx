import prisma from '../../lib/prisma';
import { cookies } from 'next/headers';
import { verifyToken } from '../../lib/auth';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import {
  calculateVdot,
  computeSingleRunCap30d,
  metersToMiles,
  type RunSegment,
} from '../../lib/runningMath';
import { buildRunningProgression } from '../../lib/runningProgression';
import {
  computeCompensatedCardioAllowance,
  assessIntensityDistribution,
} from '../../lib/concurrentTraining';
import { resolveTimeZone, todayInZone } from '../../lib/timezone';
import CardioHubClient from './CardioHubClient';

export const dynamic = 'force-dynamic';

export default async function CardioPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get('auth_token')?.value;
  if (!token) return redirect('/login');

  const decoded = await verifyToken(token);
  if (!decoded) return redirect('/login');

  const profile = await prisma.profile.findUnique({
    where: { userId: decoded.userId },
    select: { id: true, timezone: true },
  });
  if (!profile) return redirect('/setup');

  const now = new Date();
  const ninetyDaysAgo = new Date(now.getTime() - 90 * 86400000);
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86400000);
  const twentyEightDaysAgo = new Date(now.getTime() - 28 * 86400000);
  const fourteenDaysAgo = new Date(now.getTime() - 14 * 86400000);
  const sevenDaysAgo = new Date(now.getTime() - 7 * 86400000);

  const [activities, goals, allRunsForPr] = await Promise.all([
    prisma.cardioActivity.findMany({
      where: {
        profileId: profile.id,
        startedAt: { gte: ninetyDaysAgo },
      },
      orderBy: { startedAt: 'desc' },
    }),
    prisma.cardioGoal.findMany({
      where: { profileId: profile.id },
      orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
    }),
    prisma.cardioActivity.findMany({
      where: {
        profileId: profile.id,
        sportType: { contains: 'RUN' },
      },
      select: {
        id: true,
        sportType: true,
        title: true,
        date: true,
        startedAt: true,
        durationSecs: true,
        movingSecs: true,
        elapsedSecs: true,
        distanceMeters: true,
        avgPaceSecsPerMi: true,
        gapSecsPerMi: true,
        intensityZone: true,
        routeJson: true,
      },
      orderBy: { startedAt: 'asc' },
    }),
  ]);

  const last7 = activities.filter((a) => a.startedAt >= sevenDaysAgo);
  const last14 = activities.filter((a) => a.startedAt >= fourteenDaysAgo);
  const last28 = activities.filter((a) => a.startedAt >= twentyEightDaysAgo);
  const last30Runs = activities.filter(
    (a) => a.startedAt >= thirtyDaysAgo && a.sportType.toUpperCase().includes('RUN'),
  );

  const weekMiles = Math.round(
    last7.reduce((sum, a) => sum + metersToMiles(a.distanceMeters), 0) * 10,
  ) / 10;

  const cap30d = computeSingleRunCap30d(
    last30Runs.map((a) => a.distanceMeters ?? 0),
  );

  const intensityDist = assessIntensityDistribution(
    last28.map((a) => ({
      intensityZone: a.intensityZone,
      durationSecs: a.durationSecs,
      movingSecs: a.movingSecs,
    })),
  );

  const tdeeAllowance = computeCompensatedCardioAllowance(
    last14.map((a) => ({
      netCalories: a.netCalories,
      activeCalories: a.activeCalories,
      distanceMeters: a.distanceMeters,
    })),
  );

  const progression = buildRunningProgression(allRunsForPr);

  // Best recent running benchmark for pre-populating VDOT calculator
  let bestBenchmark: { distanceMeters: number; durationSecs: number; vdot: number; title: string } | null = null;
  for (const a of activities) {
    if (!a.sportType.toUpperCase().includes('RUN')) continue;
    const dist = a.distanceMeters ?? 0;
    const dur = a.elapsedSecs ?? a.durationSecs;
    if (dist < 800 || dur < 120) continue;
    const vdot = calculateVdot(dist, dur);
    if (vdot != null && (!bestBenchmark || vdot > bestBenchmark.vdot)) {
      bestBenchmark = {
        distanceMeters: dist,
        durationSecs: dur,
        vdot,
        title: a.title ?? 'Recent Run',
      };
    }
  }

  const todayStr = todayInZone(resolveTimeZone(profile.timezone));

  const serialized = activities.map((a) => {
    const segs = Array.isArray(a.segmentsJson) ? (a.segmentsJson as RunSegment[]) : [];
    return {
      id: a.id,
      sportType: a.sportType,
      title: a.title,
      date: a.date.toISOString(),
      startedAt: a.startedAt.toISOString(),
      durationSecs: a.durationSecs,
      movingSecs: a.movingSecs,
      elapsedSecs: a.elapsedSecs,
      distanceMeters: a.distanceMeters,
      avgPaceSecsPerMi: a.avgPaceSecsPerMi,
      gapSecsPerMi: a.gapSecsPerMi,
      elevationGainM: a.elevationGainM,
      netCalories: a.netCalories,
      activeCalories: a.activeCalories,
      avgHeartRate: a.avgHeartRate,
      intensityZone: a.intensityZone,
      trainingState: a.trainingState,
      source: a.source,
      segmentCount: segs.length,
    };
  });

  const serializedGoals = goals.map((g) => ({
    id: g.id,
    goalType: g.goalType,
    title: g.title,
    targetDistanceM: g.targetDistanceM,
    targetDurationSecs: g.targetDurationSecs,
    targetWeeklyMiles: g.targetWeeklyMiles,
    targetDate: g.targetDate ? g.targetDate.toISOString() : null,
    priorityMode: g.priorityMode,
    benchmarkVdot: g.benchmarkVdot,
    isActive: g.isActive,
  }));

  return (
    <main className="min-h-screen bg-zinc-950 p-6 text-zinc-100 md:p-12">
      <div className="mx-auto max-w-4xl space-y-8">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-6">
          <div>
            <Link href="/dashboard" className="mb-2 inline-block text-sm text-zinc-500 hover:text-zinc-300">
              ← Back to Dashboard
            </Link>
            <h1 className="text-3xl font-bold tracking-tight text-white">Cardio Hub</h1>
            <p className="mt-1 text-sm text-zinc-400">
              Track runs live, import GPX, monitor progressive overload &amp; PRs, and set running goals.
            </p>
          </div>
          <Link
            href="/routines?tab=cardio"
            className="rounded-md border border-zinc-700 px-3.5 py-2 text-sm font-semibold text-zinc-300 hover:border-zinc-500 hover:text-white"
          >
            Manage Cardio Routines →
          </Link>
        </header>

        <CardioHubClient
          todayStr={todayStr}
          stats={{
            weekMiles,
            weekSessions: last7.length,
            longest30dMiles: cap30d.maxSingleRunMeters > 0
              ? Math.round(metersToMiles(cap30d.maxSingleRunMeters) * 100) / 100
              : 0,
            safeCapMiles: cap30d.safeCapMeters != null
              ? Math.round(metersToMiles(cap30d.safeCapMeters) * 100) / 100
              : null,
            intensityDist,
            tdeeAllowance,
          }}
          activities={serialized}
          goals={serializedGoals}
          bestBenchmark={bestBenchmark}
          progression={progression}
        />
      </div>
    </main>
  );
}
