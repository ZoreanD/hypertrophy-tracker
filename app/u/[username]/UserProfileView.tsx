'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { followUser, unfollowUser, setFollowAdHocNotifications } from '../../actions/social';
import { cloneCardioRoutine, setCardioRoutineSubscription } from '../../actions/cardio-goals';
import { formatCardioDuration, formatMiles, formatSportLabel } from '../../../lib/cardioFormat';
import { formatPaceSecs } from '../../../lib/runningMath';

type Routine = {
  id: string;
  name: string;
  focus: string | null;
  visibility: 'PRIVATE' | 'FOLLOWERS' | 'LINK';
  exerciseCount: number;
  canOpen: boolean;
};

type CardioRoutine = {
  id: string;
  name: string;
  sportType: string;
  intensityZone: string;
  weeklyFrequency: number;
  visibility: 'PRIVATE' | 'FOLLOWERS' | 'LINK';
  isSubscribed: boolean;
  canAccess: boolean;
};

type SharedRun = {
  id: string;
  title: string | null;
  sportType: string;
  date: string;
  distanceMeters: number | null;
  durationSecs: number;
  avgPaceSecsPerMi: number | null;
  intensityZone: string | null;
};

type SharedLift = {
  id: string;
  focus: string;
  date: string;
  durationMins: number;
  setCount: number;
};

type Profile = {
  username: string;
  profileId: string;
  isMe: boolean;
  isFollowing: boolean;
  notifyAdHocLifts?: boolean;
  notifyAdHocRuns?: boolean;
  followerCount: number;
  followingCount: number;
  routines: Routine[];
  cardioRoutines?: CardioRoutine[];
  sharedRuns?: SharedRun[];
  sharedLifts?: SharedLift[];
};

export default function UserProfileView({ profile }: { profile: Profile }) {
  const router = useRouter();
  const [following, setFollowing] = useState(profile.isFollowing);
  const [notifyLifts, setNotifyLifts] = useState(Boolean(profile.notifyAdHocLifts));
  const [notifyRuns, setNotifyRuns] = useState(Boolean(profile.notifyAdHocRuns));
  const [pending, startTransition] = useTransition();
  const [subMap, setSubMap] = useState<Record<string, boolean>>(() => {
    const out: Record<string, boolean> = {};
    for (const r of profile.cardioRoutines ?? []) out[r.id] = r.isSubscribed;
    return out;
  });
  const [cloneMsg, setCloneMsg] = useState<string | null>(null);

  function toggleFollow() {
    const next = !following;
    setFollowing(next); // optimistic
    startTransition(async () => {
      const res = next ? await followUser(profile.profileId) : await unfollowUser(profile.profileId);
      if (!res.success) { setFollowing(!next); alert(res.error || 'Failed'); return; }
      router.refresh();
    });
  }

  async function toggleCardioSub(id: string) {
    const next = !subMap[id];
    setSubMap((prev) => ({ ...prev, [id]: next }));
    const res = await setCardioRoutineSubscription(id, next);
    if (!res.success) {
      setSubMap((prev) => ({ ...prev, [id]: !next }));
      alert(res.error || 'Failed');
    }
  }

  async function handleCloneCardio(id: string, name: string) {
    setCloneMsg(null);
    const res = await cloneCardioRoutine(id);
    if (!res.success) {
      alert(res.error || 'Failed to clone routine');
      return;
    }
    setCloneMsg(`Cloned "${name}" to your Cardio Routines.`);
  }

  async function toggleAdHoc(field: 'notifyAdHocLifts' | 'notifyAdHocRuns') {
    const isLift = field === 'notifyAdHocLifts';
    const nextVal = isLift ? !notifyLifts : !notifyRuns;
    if (isLift) setNotifyLifts(nextVal);
    else setNotifyRuns(nextVal);
    const res = await setFollowAdHocNotifications(profile.profileId, { [field]: nextVal });
    if (!res.success) {
      if (isLift) setNotifyLifts(!nextVal);
      else setNotifyRuns(!nextVal);
      alert(res.error || 'Failed');
    }
  }

  const cardioRoutines = profile.cardioRoutines ?? [];
  const sharedRuns = profile.sharedRuns ?? [];
  const sharedLifts = profile.sharedLifts ?? [];

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between border-b border-zinc-800 pb-5">
        <div>
          <h1 className="text-2xl font-bold text-white">@{profile.username}</h1>
          <p className="mt-1 text-sm text-zinc-500">
            {profile.followerCount} follower{profile.followerCount === 1 ? '' : 's'} · {profile.followingCount} following
          </p>
        </div>
        {!profile.isMe && (
          <button
            onClick={toggleFollow}
            disabled={pending}
            className={`rounded-md px-4 py-2 text-sm font-semibold transition disabled:opacity-50 ${
              following
                ? 'border border-zinc-700 text-zinc-300 hover:border-zinc-500'
                : 'bg-emerald-600 text-white hover:bg-emerald-500'
            }`}
          >
            {following ? 'Following' : 'Follow'}
          </button>
        )}
      </header>

      {!profile.isMe && following && (
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-zinc-400">Ad-hoc Notifications</p>
            <p className="text-xs text-zinc-500">Get notified when @{profile.username} shares a non-routine session.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => toggleAdHoc('notifyAdHocLifts')}
              className={`rounded-md border px-3 py-1.5 text-xs font-semibold transition ${
                notifyLifts
                  ? 'border-emerald-600 bg-emerald-950/50 text-emerald-300'
                  : 'border-zinc-700 text-zinc-400 hover:border-zinc-500 hover:text-zinc-200'
              }`}
            >
              🔔 Ad-hoc lifts
            </button>
            <button
              type="button"
              onClick={() => toggleAdHoc('notifyAdHocRuns')}
              className={`rounded-md border px-3 py-1.5 text-xs font-semibold transition ${
                notifyRuns
                  ? 'border-sky-500 bg-sky-900/60 text-sky-100'
                  : 'border-zinc-700 text-zinc-400 hover:border-zinc-500 hover:text-zinc-200'
              }`}
            >
              🔔 Ad-hoc runs
            </button>
          </div>
        </section>
      )}

      {cloneMsg && (
        <div className="rounded-lg border border-emerald-700 bg-emerald-950/30 px-4 py-2.5 text-sm text-emerald-200">
          {cloneMsg}{' '}
          <Link href="/routines?tab=cardio" className="underline text-emerald-300">
            View routines →
          </Link>
        </div>
      )}

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">
          {profile.isMe ? 'Your lifting routines' : 'Shared lifting routines'}
        </h2>
        {profile.routines.length === 0 && (
          <p className="text-sm text-zinc-500">No shared lifting routines yet.</p>
        )}
        {profile.routines.map((r) => (
          <div key={r.id} className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="font-semibold text-white">{r.name}</p>
                <p className="text-xs text-zinc-500">
                  {r.focus ? `${r.focus} · ` : ''}{r.exerciseCount} exercise{r.exerciseCount === 1 ? '' : 's'}
                </p>
              </div>
              <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[10px] uppercase tracking-wide text-zinc-400">
                {r.visibility === 'LINK' ? 'link' : r.visibility === 'FOLLOWERS' ? 'followers' : 'private'}
              </span>
            </div>

            {profile.isMe ? (
              <Link href={`/shared/${r.id}`} className="mt-3 inline-block text-xs text-emerald-400 hover:text-emerald-300">
                View →
              </Link>
            ) : r.canOpen ? (
              <Link
                href={`/shared/${r.id}`}
                className="mt-3 inline-block rounded-md bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                View numbers &amp; trial →
              </Link>
            ) : (
              <p className="mt-3 text-xs text-yellow-500/80">Follow to access this routine.</p>
            )}
          </div>
        ))}
      </section>

      {cardioRoutines.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">
            {profile.isMe ? 'Your cardio routines' : 'Shared cardio routines'}
          </h2>
          {cardioRoutines.map((r) => (
            <div key={r.id} className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-semibold text-white">{r.name}</p>
                  <p className="text-xs text-zinc-500">
                    {formatSportLabel(r.sportType)} · {r.intensityZone} · {r.weeklyFrequency}× / wk
                  </p>
                </div>
                <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[10px] uppercase tracking-wide text-zinc-400">
                  {r.visibility === 'LINK' ? 'link' : r.visibility === 'FOLLOWERS' ? 'followers' : 'private'}
                </span>
              </div>
              {!profile.isMe && r.canAccess && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => handleCloneCardio(r.id, r.name)}
                    className="rounded-md bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-600"
                  >
                    Clone to my routines
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleCardioSub(r.id)}
                    className={`rounded-md border px-3 py-1.5 text-xs font-semibold ${
                      subMap[r.id]
                        ? 'border-emerald-600 bg-emerald-950/40 text-emerald-300'
                        : 'border-zinc-700 text-zinc-300 hover:border-zinc-500'
                    }`}
                  >
                    {subMap[r.id] ? '🔔 Notifying' : 'Notify me'}
                  </button>
                </div>
              )}
              {!profile.isMe && !r.canAccess && (
                <p className="text-xs text-yellow-500/80">Follow to clone or subscribe to this routine.</p>
              )}
            </div>
          ))}
        </section>
      )}

      {sharedLifts.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">Recent shared ad-hoc lifts</h2>
          <div className="divide-y divide-zinc-800 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
            {sharedLifts.map((w) => (
              <div key={w.id} className="flex items-center justify-between px-4 py-3">
                <div>
                  <p className="text-sm font-medium text-white">{w.focus} (Ad-hoc)</p>
                  <p className="text-xs text-zinc-400">{w.setCount} sets · {w.durationMins} mins</p>
                </div>
                <span className="text-xs text-zinc-500">
                  {new Date(w.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {sharedRuns.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">Recent shared runs</h2>
          <div className="divide-y divide-zinc-800 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
            {sharedRuns.map((c) => {
              const parts = [
                formatMiles(c.distanceMeters),
                formatPaceSecs(c.avgPaceSecsPerMi),
                formatCardioDuration(c.durationSecs),
                c.intensityZone,
              ].filter(Boolean);
              return (
                <div key={c.id} className="flex items-center justify-between px-4 py-3">
                  <div>
                    <p className="text-sm font-medium text-white">
                      {c.title ?? formatSportLabel(c.sportType)}
                    </p>
                    <p className="text-xs text-zinc-400">{parts.join(' · ')}</p>
                  </div>
                  <span className="text-xs text-zinc-500">
                    {new Date(c.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
