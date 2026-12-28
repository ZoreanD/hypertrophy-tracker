import prisma from '../../../lib/prisma';
import { cookies } from 'next/headers';
import { verifyToken } from '../../../lib/auth';
import { redirect } from 'next/navigation';
import { computeSingleRunCap30d, metersToMiles } from '../../../lib/runningMath';
import LiveRunClient from './LiveRunClient';

export const dynamic = 'force-dynamic';

export default async function LiveRunPage() {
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

  const latestMetric = await prisma.bodyMetric.findFirst({
    where: { profileId: profile.id },
    orderBy: { date: 'desc' },
    select: { weightKg: true },
  });
  const weightKg = latestMetric?.weightKg && latestMetric.weightKg > 0 ? latestMetric.weightKg : 75;

  const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000);
  const recentRuns = await prisma.cardioActivity.findMany({
    where: {
      profileId: profile.id,
      startedAt: { gte: thirtyDaysAgo },
      sportType: { contains: 'RUN' },
    },
    select: { distanceMeters: true },
  });
  const cap = computeSingleRunCap30d(recentRuns.map((r) => r.distanceMeters ?? 0));
  const safeCapMiles = cap.safeCapMeters != null
    ? Math.round(metersToMiles(cap.safeCapMeters) * 100) / 100
    : null;

  return (
    <main className="min-h-screen bg-zinc-950 p-4 text-zinc-100 md:p-10">
      <div className="mx-auto max-w-2xl">
        <LiveRunClient weightKg={weightKg} safeCapMiles={safeCapMiles} />
      </div>
    </main>
  );
}
