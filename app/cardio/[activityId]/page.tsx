import prisma from '../../../lib/prisma';
import { cookies } from 'next/headers';
import { verifyToken } from '../../../lib/auth';
import { redirect } from 'next/navigation';
import {
  assessRunSpike,
  calculateVdot,
  computeSingleRunCap30d,
  vdotTrainingPaces,
  type MileSplit,
  type RoutePoint,
  type RunSegment,
} from '../../../lib/runningMath';
import { rankRunBestEfforts } from '../../../lib/runningProgression';
import { isEncryptedRoute } from '../../../lib/routeCrypto';
import RunDetailClient from './RunDetailClient';

export const dynamic = 'force-dynamic';

export default async function CardioDetailPage({
  params,
}: {
  params: Promise<{ activityId: string }>;
}) {
  const { activityId } = await params;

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

  const activity = await prisma.cardioActivity.findUnique({
    where: { id: activityId },
  });
  if (!activity || activity.profileId !== profile.id) {
    return redirect('/cardio');
  }

  // Compare against the 30 days strictly BEFORE this activity for Frandsen (2025) spike risk
  // and load all profile runs for all-time Best Efforts PR medals.
  const prior30Start = new Date(activity.startedAt.getTime() - 30 * 86400000);
  const [priorRuns, allRuns] = await Promise.all([
    prisma.cardioActivity.findMany({
      where: {
        profileId: profile.id,
        id: { not: activity.id },
        startedAt: { gte: prior30Start, lt: activity.startedAt },
        sportType: { contains: 'RUN' },
      },
      select: { distanceMeters: true },
    }),
    prisma.cardioActivity.findMany({
      where: {
        profileId: profile.id,
        sportType: { contains: 'RUN' },
      },
      select: {
        id: true,
        title: true,
        date: true,
        sportType: true,
        distanceMeters: true,
        movingSecs: true,
        elapsedSecs: true,
        durationSecs: true,
        routeJson: true,
      },
    }),
  ]);

  const cap = computeSingleRunCap30d(priorRuns.map((r) => r.distanceMeters ?? 0));
  const spike = activity.distanceMeters
    ? assessRunSpike(activity.distanceMeters, cap.maxSingleRunMeters)
    : null;

  const medals = activity.sportType.toUpperCase().includes('RUN')
    ? rankRunBestEfforts(activity.id, allRuns)
    : [];

  // VDOT scored strictly on elapsed time (per Daniels & Gilbert / race-timing rule)
  const vdotScore = activity.sportType.toUpperCase().includes('RUN') && activity.distanceMeters
    ? calculateVdot(activity.distanceMeters, activity.elapsedSecs ?? activity.durationSecs)
    : null;
  const vdotZones = vdotScore != null && activity.intensityZone === 'RACE'
    ? vdotTrainingPaces(vdotScore)
    : null;

  const splits = Array.isArray(activity.splitsJson) ? (activity.splitsJson as MileSplit[]) : [];
  const segments = Array.isArray(activity.segmentsJson) ? (activity.segmentsJson as RunSegment[]) : [];
  const encryptedRoute = isEncryptedRoute(activity.routeJson) ? activity.routeJson : null;
  const route = Array.isArray(activity.routeJson) ? (activity.routeJson as RoutePoint[]) : [];

  return (
    <main className="min-h-screen bg-zinc-950 p-6 text-zinc-100 md:p-12">
      <div className="mx-auto max-w-4xl">
        <RunDetailClient
          activity={{
            id: activity.id,
            sportType: activity.sportType,
            title: activity.title,
            date: activity.date.toISOString(),
            startedAt: activity.startedAt.toISOString(),
            durationSecs: activity.durationSecs,
            movingSecs: activity.movingSecs,
            elapsedSecs: activity.elapsedSecs,
            distanceMeters: activity.distanceMeters,
            avgPaceSecsPerMi: activity.avgPaceSecsPerMi,
            gapSecsPerMi: activity.gapSecsPerMi,
            elevationGainM: activity.elevationGainM,
            elevationLossM: activity.elevationLossM,
            netCalories: activity.netCalories,
            activeCalories: activity.activeCalories,
            avgHeartRate: activity.avgHeartRate,
            maxHeartRate: activity.maxHeartRate,
            intensityZone: activity.intensityZone,
            trainingState: activity.trainingState,
            rpe: activity.rpe,
            notes: activity.notes,
            visibility: activity.visibility === 'FOLLOWERS' ? 'FOLLOWERS' : 'PRIVATE',
            shareRoute: activity.shareRoute,
            source: activity.source,
            splits,
            segments,
            route,
            encryptedRoute,
          }}
          spike={spike}
          priorMaxMeters={cap.maxSingleRunMeters}
          vdotScore={vdotScore}
          vdotZones={vdotZones}
          medals={medals}
        />
      </div>
    </main>
  );
}
