'use server';

import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import prisma from '../../lib/prisma';
import { verifyToken } from '../../lib/auth';
import { resolveTimeZone } from '../../lib/timezone';
import { parseGpxXml } from '../../lib/gpx';
import {
  analyzeTypedGpsSegments,
  METERS_PER_MILE,
  minettiNetKcal,
  type GpsPoint,
  type RunSegment,
  type RunSegmentType,
} from '../../lib/runningMath';
import { isEncryptedRoute, type EncryptedRouteEnvelope } from '../../lib/routeCrypto';
import { formatMiles, formatPacePerMile, formatSportLabel } from '../../lib/cardioFormat';

const VALID_ZONES = new Set([
  'EASY',
  'MARATHON',
  'THRESHOLD',
  'INTERVAL',
  'REPETITION',
  'RACE',
  'RECOVERY',
]);

const VALID_STATES = new Set(['NORMAL', 'DELOAD', 'TAPER', 'RETURNING']);
const VALID_SEG_TYPES = new Set<RunSegmentType>(['WARMUP', 'WORK', 'RECOVERY', 'COOLDOWN']);
const VALID_VIS = new Set(['PRIVATE', 'FOLLOWERS']);

function normalizeVis(raw?: string | null): 'PRIVATE' | 'FOLLOWERS' {
  const v = (raw ?? '').toUpperCase();
  return VALID_VIS.has(v) ? (v as 'PRIVATE' | 'FOLLOWERS') : 'PRIVATE';
}

// Best-effort push notification to followers & routine subscribers when a run is shared.
async function notifyFollowersOfCardio(
  profile: { id: string; userId: string },
  activity: {
    sportType: string;
    title: string | null;
    distanceMeters: number | null;
    durationSecs: number;
    intensityZone: string | null;
    cardioRoutineId: string | null;
    visibility: string;
  },
) {
  if (activity.visibility !== 'FOLLOWERS') return;
  try {
    const [followers, subs] = await Promise.all([
      prisma.follow.findMany({
        where: { followingId: profile.id, notifyAdHocRuns: true },
        select: { followerId: true },
      }),
      activity.cardioRoutineId
        ? prisma.cardioRoutineSubscription.findMany({
            where: { cardioRoutineId: activity.cardioRoutineId, notifyOnComplete: true },
            select: { subscriberId: true },
          })
        : Promise.resolve([]),
    ]);

    const recipientIds = new Set<string>();
    for (const f of followers) recipientIds.add(f.followerId);
    for (const s of subs) recipientIds.add(s.subscriberId);
    recipientIds.delete(profile.id);
    if (recipientIds.size === 0) return;

    const owner = await prisma.user.findUnique({
      where: { id: profile.userId },
      select: { username: true },
    });
    const miles = formatMiles(activity.distanceMeters);
    const pace = formatPacePerMile(activity.distanceMeters, activity.durationSecs);
    const label = activity.title ?? formatSportLabel(activity.sportType);
    const title = miles
      ? `@${owner?.username ?? 'A runner'} finished ${miles} (${label})`
      : `@${owner?.username ?? 'A runner'} finished ${label}`;
    const bodyParts = [pace, activity.intensityZone].filter(Boolean);
    const body = bodyParts.length > 0 ? bodyParts.join(' · ') : 'View their run stats.';

    const { sendPushToProfile } = await import('../../lib/push');
    await Promise.all(
      Array.from(recipientIds).map((id) => sendPushToProfile(id, { title, body })),
    );
  } catch (err) {
    console.error('Cardio follower notify failed:', err);
  }
}

async function getProfile() {
  const cookieStore = await cookies();
  const token = cookieStore.get('auth_token')?.value;
  if (!token) return null;
  const decoded = await verifyToken(token);
  if (!decoded) return null;
  return prisma.profile.findUnique({ where: { userId: decoded.userId } });
}

async function getLatestWeightKg(profileId: string): Promise<number> {
  const metric = await prisma.bodyMetric.findFirst({
    where: { profileId },
    orderBy: { date: 'desc' },
    select: { weightKg: true },
  });
  return metric?.weightKg && metric.weightKg > 0 ? metric.weightKg : 75;
}

export async function importGpxActivity(
  gpxText: string,
  opts?: {
    title?: string;
    intensityZone?: string;
    trainingState?: string;
    visibility?: 'PRIVATE' | 'FOLLOWERS';
    shareRoute?: boolean;
  },
) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false as const, error: 'Not authenticated' };

    if (!gpxText || gpxText.length === 0) {
      return { success: false as const, error: 'Empty GPX file' };
    }
    if (gpxText.length > 15 * 1024 * 1024) {
      return { success: false as const, error: 'GPX file exceeds 15 MB limit' };
    }

    const weightKg = await getLatestWeightKg(profile.id);
    const timeZone = resolveTimeZone(profile.timezone);
    const parsed = parseGpxXml(gpxText, { weightKg, timeZone });

    const cleanTitle = opts?.title?.trim() || parsed.title || `${formatSportLabel(parsed.sportType)}`;
    const zone = opts?.intensityZone && VALID_ZONES.has(opts.intensityZone.toUpperCase())
      ? opts.intensityZone.toUpperCase()
      : null;
    const state = opts?.trainingState && VALID_STATES.has(opts.trainingState.toUpperCase())
      ? opts.trainingState.toUpperCase()
      : 'NORMAL';
    const visibility = normalizeVis(opts?.visibility);
    const shareRoute = visibility === 'FOLLOWERS' ? Boolean(opts?.shareRoute) : false;

    const activity = await prisma.cardioActivity.upsert({
      where: {
        profileId_externalId: {
          profileId: profile.id,
          externalId: parsed.externalId,
        },
      },
      update: {
        sportType: parsed.sportType,
        title: cleanTitle,
        date: parsed.date,
        startedAt: parsed.startedAt,
        endedAt: parsed.endedAt,
        durationSecs: parsed.movingSecs,
        movingSecs: parsed.movingSecs,
        elapsedSecs: parsed.elapsedSecs,
        distanceMeters: parsed.distanceMeters,
        avgPaceSecsPerMi: parsed.avgPaceSecsPerMi,
        gapSecsPerMi: parsed.gapSecsPerMi,
        netCalories: parsed.netCalories,
        activeCalories: parsed.netCalories,
        elevationGainM: parsed.elevationGainM,
        elevationLossM: parsed.elevationLossM,
        avgHeartRate: parsed.avgHeartRate,
        maxHeartRate: parsed.maxHeartRate,
        intensityZone: zone,
        trainingState: state,
        visibility,
        shareRoute,
        splitsJson: parsed.splits as unknown as Prisma.InputJsonValue,
        segmentsJson: parsed.segments as unknown as Prisma.InputJsonValue,
        routeJson: parsed.route as unknown as Prisma.InputJsonValue,
        source: 'gpx_import',
      },
      create: {
        profileId: profile.id,
        externalId: parsed.externalId,
        sportType: parsed.sportType,
        title: cleanTitle,
        date: parsed.date,
        startedAt: parsed.startedAt,
        endedAt: parsed.endedAt,
        durationSecs: parsed.movingSecs,
        movingSecs: parsed.movingSecs,
        elapsedSecs: parsed.elapsedSecs,
        distanceMeters: parsed.distanceMeters,
        avgPaceSecsPerMi: parsed.avgPaceSecsPerMi,
        gapSecsPerMi: parsed.gapSecsPerMi,
        netCalories: parsed.netCalories,
        activeCalories: parsed.netCalories,
        elevationGainM: parsed.elevationGainM,
        elevationLossM: parsed.elevationLossM,
        avgHeartRate: parsed.avgHeartRate,
        maxHeartRate: parsed.maxHeartRate,
        intensityZone: zone,
        trainingState: state,
        visibility,
        shareRoute,
        splitsJson: parsed.splits as unknown as Prisma.InputJsonValue,
        segmentsJson: parsed.segments as unknown as Prisma.InputJsonValue,
        routeJson: parsed.route as unknown as Prisma.InputJsonValue,
        source: 'gpx_import',
      },
    });

    await notifyFollowersOfCardio(profile, activity);

    revalidatePath('/cardio');
    revalidatePath('/history');
    revalidatePath('/calendar');
    revalidatePath('/dashboard');
    revalidatePath('/following');

    const miles = formatMiles(parsed.distanceMeters) ?? '0.00 mi';
    const pace = formatPacePerMile(parsed.distanceMeters, parsed.movingSecs);
    return {
      success: true as const,
      activityId: activity.id,
      summary: `Imported ${cleanTitle} (${miles}${pace ? ` · ${pace}` : ''})`,
    };
  } catch (error) {
    console.error('importGpxActivity failed:', error);
    const msg = error instanceof Error ? error.message : 'Failed to parse GPX file';
    return { success: false as const, error: msg };
  }
}

export async function logManualCardio(input: {
  sportType: string;
  title?: string;
  dateStr: string;
  intensityZone?: string;
  trainingState?: string;
  rpe?: number | null;
  notes?: string;
  visibility?: 'PRIVATE' | 'FOLLOWERS';
  segments: Array<{
    type: RunSegmentType;
    label?: string;
    distanceMiles: number;
    durationSecs: number;
  }>;
}) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false as const, error: 'Not authenticated' };

    const cleanSegments = (input.segments ?? []).filter(
      (s) => Number.isFinite(s.durationSecs) && s.durationSecs > 0,
    );
    if (cleanSegments.length === 0) {
      return { success: false as const, error: 'Add at least one segment with a duration > 0.' };
    }

    const builtSegments: RunSegment[] = cleanSegments.map((s, idx) => {
      const type: RunSegmentType = VALID_SEG_TYPES.has(s.type) ? s.type : 'WORK';
      const distMiles = Number.isFinite(s.distanceMiles) && s.distanceMiles > 0 ? s.distanceMiles : 0;
      const distanceM = Math.round(distMiles * METERS_PER_MILE * 10) / 10;
      const dur = Math.round(s.durationSecs);
      const paceSecsPerMi = distanceM >= 10 ? Math.round((dur / distanceM) * METERS_PER_MILE) : null;
      const defaultLabel =
        type === 'WARMUP'
          ? 'Warm-up'
          : type === 'COOLDOWN'
            ? 'Cool-down'
            : type === 'RECOVERY'
              ? 'Recovery'
              : `Leg ${idx + 1}`;
      return {
        type,
        label: s.label?.trim() || defaultLabel,
        distanceM,
        movingSecs: dur,
        elapsedSecs: dur,
        paceSecsPerMi,
        gapSecsPerMi: paceSecsPerMi,
      };
    });

    const workSegs = builtSegments.filter((s) => s.type === 'WORK');
    const paceBasis = workSegs.length > 0 ? workSegs : builtSegments;

    const totalDistM = Math.round(builtSegments.reduce((acc, s) => acc + s.distanceM, 0) * 10) / 10;
    const totalDurSecs = Math.round(builtSegments.reduce((acc, s) => acc + s.movingSecs, 0));

    const workDistM = paceBasis.reduce((acc, s) => acc + s.distanceM, 0);
    const workDurSecs = paceBasis.reduce((acc, s) => acc + s.movingSecs, 0);
    const avgPaceSecsPerMi = workDistM >= 10 && workDurSecs > 0
      ? Math.round((workDurSecs / workDistM) * METERS_PER_MILE)
      : null;

    const weightKg = await getLatestWeightKg(profile.id);
    const netCalories = totalDistM > 0
      ? Math.round(minettiNetKcal(totalDistM, 0, weightKg))
      : Math.round((totalDurSecs / 60) * 8 * (weightKg / 75));

    const dayMatch = /^\d{4}-\d{2}-\d{2}$/.test(input.dateStr)
      ? input.dateStr
      : new Date().toISOString().slice(0, 10);
    const anchoredDate = new Date(`${dayMatch}T12:00:00.000Z`);
    const startedAt = new Date(`${dayMatch}T12:00:00.000Z`);
    const endedAt = new Date(startedAt.getTime() + totalDurSecs * 1000);

    const sportType = (input.sportType || 'RUNNING').trim().toUpperCase();
    const zone = input.intensityZone && VALID_ZONES.has(input.intensityZone.toUpperCase())
      ? input.intensityZone.toUpperCase()
      : null;
    const state = input.trainingState && VALID_STATES.has(input.trainingState.toUpperCase())
      ? input.trainingState.toUpperCase()
      : 'NORMAL';
    const rpe = input.rpe != null && Number.isFinite(input.rpe)
      ? Math.max(1, Math.min(10, Number(input.rpe)))
      : null;

    const activity = await prisma.cardioActivity.create({
      data: {
        profileId: profile.id,
        externalId: `manual-${crypto.randomUUID()}`,
        sportType,
        title: input.title?.trim() || formatSportLabel(sportType),
        date: anchoredDate,
        startedAt,
        endedAt,
        durationSecs: workDurSecs > 0 ? workDurSecs : totalDurSecs,
        movingSecs: totalDurSecs,
        elapsedSecs: totalDurSecs,
        distanceMeters: workDistM > 0 ? Math.round(workDistM * 10) / 10 : totalDistM > 0 ? totalDistM : null,
        avgPaceSecsPerMi,
        gapSecsPerMi: avgPaceSecsPerMi,
        netCalories,
        activeCalories: netCalories,
        intensityZone: zone,
        trainingState: state,
        rpe,
        notes: input.notes?.trim() || null,
        visibility: normalizeVis(input.visibility),
        shareRoute: false,
        segmentsJson: builtSegments as unknown as Prisma.InputJsonValue,
        source: 'manual',
      },
    });

    await notifyFollowersOfCardio(profile, activity);

    revalidatePath('/cardio');
    revalidatePath('/history');
    revalidatePath('/calendar');
    revalidatePath('/dashboard');
    revalidatePath('/following');

    return { success: true as const, activityId: activity.id };
  } catch (error) {
    console.error('logManualCardio failed:', error);
    return { success: false as const, error: 'Failed to log cardio activity' };
  }
}

export async function updateCardioActivity(
  activityId: string,
  patch: {
    title?: string;
    intensityZone?: string | null;
    trainingState?: string;
    rpe?: number | null;
    notes?: string | null;
    visibility?: 'PRIVATE' | 'FOLLOWERS';
    shareRoute?: boolean;
  },
) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false as const, error: 'Not authenticated' };

    const existing = await prisma.cardioActivity.findUnique({
      where: { id: activityId },
      select: { profileId: true, visibility: true },
    });
    if (!existing || existing.profileId !== profile.id) {
      return { success: false as const, error: 'Activity not found' };
    }

    const data: Prisma.CardioActivityUpdateInput = {};
    if (patch.title !== undefined) {
      const t = patch.title.trim();
      data.title = t.length > 0 ? t : null;
    }
    if (patch.intensityZone !== undefined) {
      data.intensityZone =
        patch.intensityZone && VALID_ZONES.has(patch.intensityZone.toUpperCase())
          ? patch.intensityZone.toUpperCase()
          : null;
    }
    if (patch.trainingState !== undefined && VALID_STATES.has(patch.trainingState.toUpperCase())) {
      data.trainingState = patch.trainingState.toUpperCase();
    }
    if (patch.rpe !== undefined) {
      data.rpe =
        patch.rpe != null && Number.isFinite(patch.rpe)
          ? Math.max(1, Math.min(10, Number(patch.rpe)))
          : null;
    }
    if (patch.notes !== undefined) {
      const n = patch.notes?.trim() ?? '';
      data.notes = n.length > 0 ? n : null;
    }
    if (patch.visibility !== undefined) {
      data.visibility = normalizeVis(patch.visibility);
      if (data.visibility === 'PRIVATE') data.shareRoute = false;
    }
    if (patch.shareRoute !== undefined) {
      data.shareRoute = Boolean(patch.shareRoute);
    }

    const updated = await prisma.cardioActivity.update({
      where: { id: activityId },
      data,
    });

    if (existing.visibility !== 'FOLLOWERS' && updated.visibility === 'FOLLOWERS') {
      await notifyFollowersOfCardio(profile, updated);
    }

    revalidatePath('/cardio');
    revalidatePath(`/cardio/${activityId}`);
    revalidatePath('/history');
    revalidatePath('/calendar');
    revalidatePath('/dashboard');
    revalidatePath('/following');

    return { success: true as const };
  } catch (error) {
    console.error('updateCardioActivity failed:', error);
    return { success: false as const, error: 'Failed to update activity' };
  }
}

export async function deleteCardioActivityAction(activityId: string) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false as const, error: 'Not authenticated' };

    const existing = await prisma.cardioActivity.findUnique({
      where: { id: activityId },
      select: { profileId: true, visibility: true },
    });
    if (!existing || existing.profileId !== profile.id) {
      return { success: false as const, error: 'Activity not found' };
    }

    await prisma.cardioActivity.delete({ where: { id: activityId } });

    revalidatePath('/cardio');
    revalidatePath('/history');
    revalidatePath('/calendar');
    revalidatePath('/dashboard');

    return { success: true as const };
  } catch (error) {
    console.error('deleteCardioActivityAction failed:', error);
    return { success: false as const, error: 'Failed to delete activity' };
  }
}

function anchorCalendarDayUtc(d: Date, timeZone: string): Date {
  try {
    const dayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
    return new Date(`${dayStr}T12:00:00.000Z`);
  } catch {
    return new Date(`${d.toISOString().slice(0, 10)}T12:00:00.000Z`);
  }
}

export async function saveLiveRunActivity(input: {
  sportType: string;
  title?: string;
  intensityZone?: string;
  trainingState?: string;
  rpe?: number | null;
  notes?: string;
  typedSegments: Array<{
    type: RunSegmentType;
    label?: string;
    points: GpsPoint[];
  }>;
  trimRouteEndsMeters?: number;
  omitRoute?: boolean;
  encryptedRoute?: EncryptedRouteEnvelope | null;
  cardioRoutineId?: string | null;
  visibility?: 'PRIVATE' | 'FOLLOWERS';
  shareRoute?: boolean;
}) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false as const, error: 'Not authenticated' };

    const validSegs = (input.typedSegments ?? [])
      .map((s) => ({
        type: (VALID_SEG_TYPES.has(s.type) ? s.type : 'WORK') as RunSegmentType,
        label: s.label?.trim() || undefined,
        points: Array.isArray(s.points) ? s.points : [],
      }))
      .filter((s) => s.points.length >= 2);

    if (validSegs.length === 0) {
      return { success: false as const, error: 'Not enough GPS points recorded to save this run.' };
    }

    const weightKg = await getLatestWeightKg(profile.id);
    const timeZone = resolveTimeZone(profile.timezone);
    const analyzed = analyzeTypedGpsSegments(validSegs, {
      weightKg,
      trimRouteEndsMeters: input.trimRouteEndsMeters && input.trimRouteEndsMeters > 0
        ? Math.min(1000, Math.round(input.trimRouteEndsMeters))
        : 0,
    });

    const routeValue: Prisma.InputJsonValue | typeof Prisma.JsonNull = input.omitRoute
      ? Prisma.JsonNull
      : input.encryptedRoute && isEncryptedRoute(input.encryptedRoute)
        ? (input.encryptedRoute as unknown as Prisma.InputJsonValue)
        : (analyzed.route as unknown as Prisma.InputJsonValue);

    const sportType = (input.sportType || 'RUNNING').trim().toUpperCase();
    const cleanTitle = input.title?.trim() || formatSportLabel(sportType);
    const zone = input.intensityZone && VALID_ZONES.has(input.intensityZone.toUpperCase())
      ? input.intensityZone.toUpperCase()
      : null;
    const state = input.trainingState && VALID_STATES.has(input.trainingState.toUpperCase())
      ? input.trainingState.toUpperCase()
      : 'NORMAL';
    const rpe = input.rpe != null && Number.isFinite(input.rpe)
      ? Math.max(1, Math.min(10, Number(input.rpe)))
      : null;

    const date = anchorCalendarDayUtc(analyzed.startedAt, timeZone);
    const externalId = `live-${analyzed.startedAt.toISOString()}`;

    let validRoutineId: string | null = null;
    if (input.cardioRoutineId) {
      const r = await prisma.cardioRoutine.findUnique({
        where: { id: input.cardioRoutineId },
        select: { profileId: true },
      });
      if (r && r.profileId === profile.id) validRoutineId = input.cardioRoutineId;
    }

    const visibility = normalizeVis(input.visibility);
    const shareRoute =
      visibility === 'FOLLOWERS' && !input.omitRoute && !input.encryptedRoute
        ? Boolean(input.shareRoute)
        : false;

    const activity = await prisma.cardioActivity.upsert({
      where: {
        profileId_externalId: {
          profileId: profile.id,
          externalId,
        },
      },
      update: {
        sportType,
        title: cleanTitle,
        date,
        startedAt: analyzed.startedAt,
        endedAt: analyzed.endedAt,
        durationSecs: analyzed.movingSecs,
        movingSecs: analyzed.movingSecs,
        elapsedSecs: analyzed.elapsedSecs,
        distanceMeters: analyzed.distanceMeters,
        avgPaceSecsPerMi: analyzed.avgPaceSecsPerMi,
        gapSecsPerMi: analyzed.gapSecsPerMi,
        netCalories: analyzed.netCalories,
        activeCalories: analyzed.netCalories,
        elevationGainM: analyzed.elevationGainM,
        elevationLossM: analyzed.elevationLossM,
        avgHeartRate: analyzed.avgHeartRate,
        maxHeartRate: analyzed.maxHeartRate,
        intensityZone: zone,
        trainingState: state,
        rpe,
        notes: input.notes?.trim() || null,
        visibility,
        shareRoute,
        splitsJson: analyzed.splits as unknown as Prisma.InputJsonValue,
        segmentsJson: analyzed.segments as unknown as Prisma.InputJsonValue,
        routeJson: routeValue,
        cardioRoutineId: validRoutineId,
        source: 'live_tracker',
      },
      create: {
        profileId: profile.id,
        externalId,
        sportType,
        title: cleanTitle,
        date,
        startedAt: analyzed.startedAt,
        endedAt: analyzed.endedAt,
        durationSecs: analyzed.movingSecs,
        movingSecs: analyzed.movingSecs,
        elapsedSecs: analyzed.elapsedSecs,
        distanceMeters: analyzed.distanceMeters,
        avgPaceSecsPerMi: analyzed.avgPaceSecsPerMi,
        gapSecsPerMi: analyzed.gapSecsPerMi,
        netCalories: analyzed.netCalories,
        activeCalories: analyzed.netCalories,
        elevationGainM: analyzed.elevationGainM,
        elevationLossM: analyzed.elevationLossM,
        avgHeartRate: analyzed.avgHeartRate,
        maxHeartRate: analyzed.maxHeartRate,
        intensityZone: zone,
        trainingState: state,
        rpe,
        notes: input.notes?.trim() || null,
        visibility,
        shareRoute,
        splitsJson: analyzed.splits as unknown as Prisma.InputJsonValue,
        segmentsJson: analyzed.segments as unknown as Prisma.InputJsonValue,
        routeJson: routeValue,
        cardioRoutineId: validRoutineId,
        source: 'live_tracker',
      },
    });

    await notifyFollowersOfCardio(profile, activity);

    revalidatePath('/cardio');
    revalidatePath('/history');
    revalidatePath('/calendar');
    revalidatePath('/dashboard');
    revalidatePath('/following');

    return { success: true as const, activityId: activity.id };
  } catch (error) {
    console.error('saveLiveRunActivity failed:', error);
    const msg = error instanceof Error ? error.message : 'Failed to save live run';
    return { success: false as const, error: msg };
  }
}
