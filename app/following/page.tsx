import { redirect } from 'next/navigation';
import Link from 'next/link';
import prisma from '../../lib/prisma';
import { getProfileFromCookie } from '../../lib/session';
import { formatCardioDuration, formatMiles, formatSportLabel } from '../../lib/cardioFormat';
import { formatPaceSecs } from '../../lib/runningMath';
import { countWorkingSets } from '../../lib/volume';
import FollowingHub from './FollowingHub';

export const dynamic = 'force-dynamic';

export default async function FollowingPage() {
  const me = await getProfileFromCookie();
  if (!me) return redirect('/login');

  const edges = await prisma.follow.findMany({
    where: { followerId: me.id },
    select: {
      notifyAdHocLifts: true,
      notifyAdHocRuns: true,
      following: { select: { id: true, user: { select: { username: true } } } },
    },
    orderBy: { createdAt: 'desc' },
  });

  const following = edges.map((e) => ({
    profileId: e.following.id,
    username: e.following.user.username,
    notifyAdHocLifts: e.notifyAdHocLifts,
    notifyAdHocRuns: e.notifyAdHocRuns,
  }));

  const followingIds = following.map((f) => f.profileId);

  const [liftingFeed, adHocLiftFeed, cardioFeed] = followingIds.length
    ? await Promise.all([
        prisma.workout.findMany({
          where: {
            profileId: { in: followingIds },
            durationMins: { gt: 0 },
            routineId: { not: null },
            routine: { is: { visibility: { not: 'PRIVATE' }, isTrial: false } },
          },
          orderBy: { date: 'desc' },
          take: 15,
          select: {
            id: true,
            date: true,
            routineId: true,
            routine: { select: { name: true } },
            profile: { select: { user: { select: { username: true } } } },
          },
        }),
        prisma.workout.findMany({
          where: {
            profileId: { in: followingIds },
            durationMins: { gt: 0 },
            routineId: null,
            visibility: 'FOLLOWERS',
          },
          orderBy: { date: 'desc' },
          take: 15,
          select: {
            id: true,
            date: true,
            focus: true,
            durationMins: true,
            sets: { where: { isWarmup: false }, select: { side: true } },
            profile: { select: { user: { select: { username: true } } } },
          },
        }),
        prisma.cardioActivity.findMany({
          where: {
            profileId: { in: followingIds },
            visibility: 'FOLLOWERS',
          },
          orderBy: { startedAt: 'desc' },
          take: 15,
          select: {
            id: true,
            date: true,
            startedAt: true,
            sportType: true,
            title: true,
            distanceMeters: true,
            movingSecs: true,
            durationSecs: true,
            avgPaceSecsPerMi: true,
            intensityZone: true,
            profile: { select: { user: { select: { username: true } } } },
          },
        }),
      ])
    : [[], [], []];

  type FeedItem =
    | { kind: 'workout'; id: string; sortMs: number; date: Date; username: string; routineId: string; routineName: string }
    | {
        kind: 'adhoc_lift';
        id: string;
        sortMs: number;
        date: Date;
        username: string;
        focus: string;
        durationMins: number;
        setCount: number;
      }
    | {
        kind: 'cardio';
        id: string;
        sortMs: number;
        date: Date;
        username: string;
        sportLabel: string;
        distanceStr: string | null;
        paceStr: string | null;
        durationStr: string;
        zone: string | null;
      };

  const mergedFeed: FeedItem[] = [
    ...liftingFeed.map((w) => ({
      kind: 'workout' as const,
      id: w.id,
      sortMs: w.date.getTime(),
      date: w.date,
      username: w.profile.user.username,
      routineId: w.routineId!,
      routineName: w.routine?.name ?? 'Workout',
    })),
    ...adHocLiftFeed.map((w) => ({
      kind: 'adhoc_lift' as const,
      id: w.id,
      sortMs: w.date.getTime(),
      date: w.date,
      username: w.profile.user.username,
      focus: w.focus,
      durationMins: w.durationMins,
      setCount: countWorkingSets(w.sets),
    })),
    ...cardioFeed.map((c) => ({
      kind: 'cardio' as const,
      id: c.id,
      sortMs: c.startedAt.getTime(),
      date: c.date,
      username: c.profile.user.username,
      sportLabel: c.sportType.toUpperCase().includes('RUN') ? 'ran' : `logged ${formatSportLabel(c.sportType)}`,
      distanceStr: formatMiles(c.distanceMeters),
      paceStr: formatPaceSecs(c.avgPaceSecsPerMi),
      durationStr: formatCardioDuration(c.movingSecs ?? c.durationSecs),
      zone: c.intensityZone,
    })),
  ]
    .sort((a, b) => b.sortMs - a.sortMs)
    .slice(0, 20);

  return (
    <main className="min-h-screen bg-zinc-950 p-6 text-zinc-100 md:p-12">
      <div className="mx-auto max-w-2xl space-y-6">
        <header className="flex items-center justify-between border-b border-zinc-800 pb-5">
          <div>
            <h1 className="text-2xl font-bold text-white">Following</h1>
            <p className="mt-1 text-sm text-zinc-500">Find lifters &amp; runners, opt into ad-hoc alerts, and view shared activity.</p>
          </div>
          <Link href="/dashboard" className="text-sm text-zinc-500 hover:text-zinc-300">Dashboard</Link>
        </header>
        <FollowingHub following={following} />

        {mergedFeed.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">Recent activity</h2>
            <div className="divide-y divide-zinc-800 overflow-hidden rounded-lg border border-zinc-800">
              {mergedFeed.map((item) =>
                item.kind === 'workout' ? (
                  <Link
                    key={`w-${item.id}`}
                    href={`/shared/${item.routineId}`}
                    className="flex items-center justify-between px-3 py-3 hover:bg-zinc-900/50"
                  >
                    <span className="text-sm text-zinc-200">
                      <span className="font-medium text-white">@{item.username}</span> finished{' '}
                      <span className="text-emerald-400">{item.routineName}</span>
                    </span>
                    <span className="text-xs text-zinc-500">
                      {item.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}
                    </span>
                  </Link>
                ) : item.kind === 'adhoc_lift' ? (
                  <Link
                    key={`ah-${item.id}`}
                    href={`/u/${encodeURIComponent(item.username)}`}
                    className="flex items-center justify-between px-3 py-3 hover:bg-zinc-900/50"
                  >
                    <span className="text-sm text-zinc-200">
                      <span className="font-medium text-white">@{item.username}</span> finished an ad-hoc{' '}
                      <span className="text-emerald-400 font-medium">{item.focus}</span> workout
                      <span className="text-zinc-400 text-xs">
                        {' '}({item.setCount} sets · {item.durationMins} min)
                      </span>
                    </span>
                    <span className="text-xs text-zinc-500">
                      {item.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}
                    </span>
                  </Link>
                ) : (
                  <Link
                    key={`c-${item.id}`}
                    href={`/u/${encodeURIComponent(item.username)}`}
                    className="flex items-center justify-between px-3 py-3 hover:bg-zinc-900/50"
                  >
                    <span className="text-sm text-zinc-200">
                      <span className="font-medium text-white">@{item.username}</span> {item.sportLabel}{' '}
                      <span className="text-sky-300 font-medium">{item.distanceStr ?? item.durationStr}</span>
                      {(item.paceStr || item.zone) && (
                        <span className="text-zinc-400 text-xs">
                          {' '}({[item.paceStr, item.zone].filter(Boolean).join(' · ')})
                        </span>
                      )}
                    </span>
                    <span className="text-xs text-zinc-500">
                      {item.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}
                    </span>
                  </Link>
                ),
              )}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
