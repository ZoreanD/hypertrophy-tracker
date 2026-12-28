import prisma from '../../lib/prisma';
import { cookies } from 'next/headers';
import { verifyToken } from '../../lib/auth';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { computeSingleRunCap30d, metersToMiles, type RunSegment } from '../../lib/runningMath';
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

  const activities = await prisma.cardioActivity.findMany({
    where: {
      profileId: profile.id,
      startedAt: { gte: ninetyDaysAgo },
    },
    orderBy: { startedAt: 'desc' },
  });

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
              Import GPX runs, log split sessions, and monitor safe mileage & concurrent training load.
            </p>
          </div>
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
        />
      </div>
    </main>
  );
}
