'use server';

import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import prisma from '../../lib/prisma';
import { verifyToken } from '../../lib/auth';
import { isFollowing } from '../../lib/social';

const VALID_GOAL_TYPES = new Set(['RACE_TIME', 'WEEKLY_MILEAGE', 'PACE_TARGET']);
const VALID_PRIORITY_MODES = new Set(['HYPERTROPHY_FIRST', 'BALANCED', 'RUNNING_FIRST']);
const VALID_ZONES = new Set([
  'EASY',
  'MARATHON',
  'THRESHOLD',
  'INTERVAL',
  'REPETITION',
  'RACE',
  'RECOVERY',
]);

async function getProfile() {
  const cookieStore = await cookies();
  const token = cookieStore.get('auth_token')?.value;
  if (!token) return null;
  const decoded = await verifyToken(token);
  if (!decoded) return null;
  return prisma.profile.findUnique({ where: { userId: decoded.userId } });
}

export async function saveCardioGoal(input: {
  id?: string;
  goalType: 'RACE_TIME' | 'WEEKLY_MILEAGE' | 'PACE_TARGET';
  title: string;
  targetDistanceM?: number | null;
  targetDurationSecs?: number | null;
  targetWeeklyMiles?: number | null;
  targetDateStr?: string | null;
  priorityMode: 'HYPERTROPHY_FIRST' | 'BALANCED' | 'RUNNING_FIRST';
  benchmarkVdot?: number | null;
}) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false as const, error: 'Not authenticated' };

    const title = input.title.trim();
    if (!title) return { success: false as const, error: 'Goal title is required.' };

    const goalType = VALID_GOAL_TYPES.has(input.goalType) ? input.goalType : 'RACE_TIME';
    const priorityMode = VALID_PRIORITY_MODES.has(input.priorityMode)
      ? input.priorityMode
      : 'HYPERTROPHY_FIRST';

    const targetDistanceM =
      input.targetDistanceM != null && Number.isFinite(input.targetDistanceM) && input.targetDistanceM > 0
        ? Math.round(input.targetDistanceM)
        : null;
    const targetDurationSecs =
      input.targetDurationSecs != null && Number.isFinite(input.targetDurationSecs) && input.targetDurationSecs > 0
        ? Math.round(input.targetDurationSecs)
        : null;
    const targetWeeklyMiles =
      input.targetWeeklyMiles != null && Number.isFinite(input.targetWeeklyMiles) && input.targetWeeklyMiles > 0
        ? Math.round(input.targetWeeklyMiles * 10) / 10
        : null;
    const targetDate =
      input.targetDateStr && /^\d{4}-\d{2}-\d{2}$/.test(input.targetDateStr)
        ? new Date(`${input.targetDateStr}T12:00:00.000Z`)
        : null;
    const benchmarkVdot =
      input.benchmarkVdot != null && Number.isFinite(input.benchmarkVdot) && input.benchmarkVdot > 0
        ? Math.round(input.benchmarkVdot * 10) / 10
        : null;

    if (goalType === 'WEEKLY_MILEAGE' && !targetWeeklyMiles) {
      return { success: false as const, error: 'Enter a weekly mileage target.' };
    }
    if ((goalType === 'RACE_TIME' || goalType === 'PACE_TARGET') && !targetDistanceM) {
      return { success: false as const, error: 'Enter a target distance.' };
    }

    const goal = await prisma.$transaction(async (tx) => {
      await tx.cardioGoal.updateMany({
        where: { profileId: profile.id, isActive: true },
        data: { isActive: false },
      });

      if (input.id) {
        const existing = await tx.cardioGoal.findUnique({
          where: { id: input.id },
          select: { profileId: true },
        });
        if (existing && existing.profileId === profile.id) {
          return tx.cardioGoal.update({
            where: { id: input.id },
            data: {
              goalType,
              title,
              targetDistanceM,
              targetDurationSecs,
              targetWeeklyMiles,
              targetDate,
              priorityMode,
              benchmarkVdot,
              isActive: true,
            },
          });
        }
      }

      return tx.cardioGoal.create({
        data: {
          profileId: profile.id,
          goalType,
          title,
          targetDistanceM,
          targetDurationSecs,
          targetWeeklyMiles,
          targetDate,
          priorityMode,
          benchmarkVdot,
          isActive: true,
        },
      });
    });

    revalidatePath('/cardio');
    revalidatePath('/cardio/live');
    revalidatePath('/dashboard');

    return { success: true as const, goalId: goal.id };
  } catch (error) {
    console.error('saveCardioGoal failed:', error);
    return { success: false as const, error: 'Failed to save cardio goal.' };
  }
}

export async function deleteCardioGoal(goalId: string) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false as const, error: 'Not authenticated' };

    const existing = await prisma.cardioGoal.findUnique({
      where: { id: goalId },
      select: { profileId: true },
    });
    if (!existing || existing.profileId !== profile.id) {
      return { success: false as const, error: 'Goal not found' };
    }

    await prisma.cardioGoal.delete({ where: { id: goalId } });
    revalidatePath('/cardio');
    revalidatePath('/cardio/live');
    revalidatePath('/dashboard');
    return { success: true as const };
  } catch (error) {
    console.error('deleteCardioGoal failed:', error);
    return { success: false as const, error: 'Failed to delete goal.' };
  }
}

export type CardioRoutineStep = {
  label: string;
  targetMiles?: number | null;
  targetMins?: number | null;
  zone?: string;
};

export async function createCardioRoutine(input: {
  name: string;
  sportType: string;
  intensityZone: string;
  weeklyFrequency: number;
  warmupNotes?: string;
  steps: CardioRoutineStep[];
  cooldownNotes?: string;
  notes?: string;
  visibility?: 'PRIVATE' | 'FOLLOWERS' | 'LINK';
}) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false as const, error: 'Not authenticated' };

    const name = input.name.trim();
    if (!name) return { success: false as const, error: 'Routine name is required.' };

    const sportType = (input.sportType || 'RUNNING').trim().toUpperCase();
    const intensityZone = VALID_ZONES.has((input.intensityZone || '').toUpperCase())
      ? input.intensityZone.toUpperCase()
      : 'EASY';
    const isHard = ['THRESHOLD', 'INTERVAL', 'REPETITION', 'RACE'].includes(intensityZone);

    const warmupText = input.warmupNotes?.trim() || (
      isHard
        ? '10 min easy jog → dynamic mobility (leg swings, high knees, A-skips) → 2–4 strides. Skip static stretching pre-run.'
        : 'Optional 3–5 min gradual easy jog.'
    );
    const cooldownText = input.cooldownNotes?.trim() || (
      isHard ? '10 min easy jog cool-down + light mobility.' : 'Easy walk to settle heart rate.'
    );

    const steps = (input.steps ?? []).filter((s) => s.label?.trim().length > 0).map((s) => ({
      label: s.label.trim(),
      targetMiles: s.targetMiles != null && Number.isFinite(s.targetMiles) && s.targetMiles > 0 ? s.targetMiles : null,
      targetMins: s.targetMins != null && Number.isFinite(s.targetMins) && s.targetMins > 0 ? s.targetMins : null,
      zone: s.zone && VALID_ZONES.has(s.zone.toUpperCase()) ? s.zone.toUpperCase() : intensityZone,
    }));

    const vis =
      input.visibility === 'FOLLOWERS' || input.visibility === 'LINK'
        ? input.visibility
        : 'PRIVATE';
    const shareToken = vis === 'LINK' ? randomUUID().replace(/-/g, '') : null;

    const routine = await prisma.cardioRoutine.create({
      data: {
        profileId: profile.id,
        name,
        sportType,
        intensityZone,
        weeklyFrequency: Math.max(1, Math.min(7, Math.round(input.weeklyFrequency || 1))),
        warmupJson: { notes: warmupText } as Prisma.InputJsonValue,
        stepsJson: steps as unknown as Prisma.InputJsonValue,
        cooldownJson: { notes: cooldownText } as Prisma.InputJsonValue,
        notes: input.notes?.trim() || null,
        visibility: vis,
        shareToken,
      },
    });

    revalidatePath('/routines');
    revalidatePath('/cardio');
    revalidatePath('/calendar');
    revalidatePath('/dashboard');
    revalidatePath('/following');

    return { success: true as const, routineId: routine.id };
  } catch (error) {
    console.error('createCardioRoutine failed:', error);
    return { success: false as const, error: 'Failed to create cardio routine.' };
  }
}

const STARTER_CARDIO_ROUTINES = [
  {
    name: 'Easy Zone 2 Aerobic Base',
    sportType: 'RUNNING',
    intensityZone: 'EASY',
    weeklyFrequency: 2,
    warmupNotes: 'Optional 3–5 min gradual easy jog.',
    steps: [
      { label: 'Easy conversational run (Zone 2)', targetMiles: 3.5, targetMins: 35, zone: 'EASY' },
    ],
    cooldownNotes: 'Easy 3–5 min walk.',
    notes: 'Core of 80/20 polarized running — builds aerobic base without leg-day fatigue.',
  },
  {
    name: '4×1mi Threshold Cruise',
    sportType: 'RUNNING',
    intensityZone: 'THRESHOLD',
    weeklyFrequency: 1,
    warmupNotes: '10 min easy jog → dynamic mobility (leg swings, high knees, A-skips) → 2–4 strides. No static stretching.',
    steps: [
      { label: '4 × 1 mile at Threshold (T) pace', targetMiles: 4, targetMins: 32, zone: 'THRESHOLD' },
      { label: '90s easy jog recovery between reps', targetMiles: 0.5, targetMins: 6, zone: 'RECOVERY' },
    ],
    cooldownNotes: '10 min easy jog cool-down.',
    notes: 'Comfortably hard (~60-min race effort) to raise lactate clearance.',
  },
  {
    name: '6×400m VO₂max Intervals',
    sportType: 'RUNNING',
    intensityZone: 'INTERVAL',
    weeklyFrequency: 1,
    warmupNotes: '10 min easy jog → dynamic drills → 3–4 short strides for PAP.',
    steps: [
      { label: '6 × 400m (0.25 mi) at Interval (I) pace', targetMiles: 1.5, targetMins: 10, zone: 'INTERVAL' },
      { label: '2 min easy jog recovery between reps', targetMiles: 1, targetMins: 12, zone: 'RECOVERY' },
    ],
    cooldownNotes: '10 min easy jog cool-down.',
    notes: 'Keep ≥24h clear before heavy leg days when possible.',
  },
  {
    name: 'Progressive Long Run',
    sportType: 'RUNNING',
    intensityZone: 'EASY',
    weeklyFrequency: 1,
    warmupNotes: 'Start the first mile 30–45s/mi slower than easy pace.',
    steps: [
      { label: 'First 75% easy Zone 2 (cap within +10% of 30d max)', targetMiles: 4.5, targetMins: 45, zone: 'EASY' },
      { label: 'Final 25% steady aerobic finish', targetMiles: 1.5, targetMins: 14, zone: 'MARATHON' },
    ],
    cooldownNotes: '5 min walk + hydration.',
    notes: 'Frandsen et al. (2025): avoid jumping >10% above your longest run in the past 30 days.',
  },
];

export async function seedStarterCardioRoutines() {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false as const, error: 'Not authenticated' };

    const existing = await prisma.cardioRoutine.findMany({
      where: { profileId: profile.id },
      select: { name: true },
    });
    const existingNames = new Set(existing.map((r) => r.name));

    let createdCount = 0;
    for (const tpl of STARTER_CARDIO_ROUTINES) {
      if (existingNames.has(tpl.name)) continue;
      await prisma.cardioRoutine.create({
        data: {
          profileId: profile.id,
          name: tpl.name,
          sportType: tpl.sportType,
          intensityZone: tpl.intensityZone,
          weeklyFrequency: tpl.weeklyFrequency,
          warmupJson: { notes: tpl.warmupNotes } as Prisma.InputJsonValue,
          stepsJson: tpl.steps as unknown as Prisma.InputJsonValue,
          cooldownJson: { notes: tpl.cooldownNotes } as Prisma.InputJsonValue,
          notes: tpl.notes,
        },
      });
      createdCount += 1;
    }

    revalidatePath('/routines');
    revalidatePath('/cardio');
    revalidatePath('/calendar');
    revalidatePath('/dashboard');

    return { success: true as const, createdCount };
  } catch (error) {
    console.error('seedStarterCardioRoutines failed:', error);
    return { success: false as const, error: 'Failed to add starter routines.' };
  }
}

export async function deleteCardioRoutine(routineId: string) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false as const, error: 'Not authenticated' };

    const existing = await prisma.cardioRoutine.findUnique({
      where: { id: routineId },
      select: { profileId: true },
    });
    if (!existing || existing.profileId !== profile.id) {
      return { success: false as const, error: 'Routine not found' };
    }

    await prisma.cardioRoutine.delete({ where: { id: routineId } });
    revalidatePath('/routines');
    revalidatePath('/cardio');
    revalidatePath('/calendar');
    revalidatePath('/dashboard');
    revalidatePath('/following');
    return { success: true as const };
  } catch (error) {
    console.error('deleteCardioRoutine failed:', error);
    return { success: false as const, error: 'Failed to delete routine.' };
  }
}

export async function setCardioRoutineVisibility(
  routineId: string,
  visibility: 'PRIVATE' | 'FOLLOWERS' | 'LINK',
) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false as const, error: 'Not authenticated' };

    const existing = await prisma.cardioRoutine.findUnique({
      where: { id: routineId },
      select: { profileId: true, shareToken: true },
    });
    if (!existing || existing.profileId !== profile.id) {
      return { success: false as const, error: 'Routine not found' };
    }

    const shareToken =
      visibility === 'LINK'
        ? existing.shareToken ?? randomUUID().replace(/-/g, '')
        : existing.shareToken;

    await prisma.cardioRoutine.update({
      where: { id: routineId },
      data: { visibility, shareToken },
    });

    revalidatePath('/routines');
    revalidatePath('/cardio');
    revalidatePath('/following');
    return { success: true as const, shareToken: visibility === 'LINK' ? shareToken : null };
  } catch (error) {
    console.error('setCardioRoutineVisibility failed:', error);
    return { success: false as const, error: 'Failed to update visibility.' };
  }
}

export async function setCardioRoutineSubscription(cardioRoutineId: string, subscribed: boolean) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false as const, error: 'Not authenticated' };

    const routine = await prisma.cardioRoutine.findUnique({
      where: { id: cardioRoutineId },
      select: { profileId: true, visibility: true },
    });
    if (!routine) return { success: false as const, error: 'Routine not found' };
    if (routine.profileId === profile.id) {
      return { success: false as const, error: "Can't subscribe to your own routine" };
    }
    const allowed =
      routine.visibility === 'LINK' ||
      (routine.visibility === 'FOLLOWERS' && (await isFollowing(profile.id, routine.profileId)));
    if (!allowed) return { success: false as const, error: 'Follow first' };

    if (subscribed) {
      await prisma.cardioRoutineSubscription.upsert({
        where: { subscriberId_cardioRoutineId: { subscriberId: profile.id, cardioRoutineId } },
        update: { notifyOnComplete: true },
        create: { subscriberId: profile.id, cardioRoutineId, notifyOnComplete: true },
      });
    } else {
      await prisma.cardioRoutineSubscription.deleteMany({
        where: { subscriberId: profile.id, cardioRoutineId },
      });
    }
    revalidatePath('/following');
    return { success: true as const };
  } catch (error) {
    console.error('setCardioRoutineSubscription failed:', error);
    return { success: false as const, error: 'Failed to update subscription.' };
  }
}

export async function cloneCardioRoutine(sourceRoutineId: string) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false as const, error: 'Not authenticated' };

    const source = await prisma.cardioRoutine.findUnique({
      where: { id: sourceRoutineId },
    });
    if (!source) return { success: false as const, error: 'Routine not found' };
    if (source.profileId !== profile.id) {
      const allowed =
        source.visibility === 'LINK' ||
        (source.visibility === 'FOLLOWERS' && (await isFollowing(profile.id, source.profileId)));
      if (!allowed) return { success: false as const, error: 'Not allowed' };
    }

    const created = await prisma.cardioRoutine.create({
      data: {
        profileId: profile.id,
        name: source.name,
        sportType: source.sportType,
        intensityZone: source.intensityZone,
        weeklyFrequency: source.weeklyFrequency,
        warmupJson: (source.warmupJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        stepsJson: (source.stepsJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        cooldownJson: (source.cooldownJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        notes: source.notes,
        visibility: 'PRIVATE',
      },
      select: { id: true },
    });

    revalidatePath('/routines');
    revalidatePath('/cardio');
    revalidatePath('/calendar');
    return { success: true as const, routineId: created.id };
  } catch (error) {
    console.error('cloneCardioRoutine failed:', error);
    return { success: false as const, error: 'Failed to clone routine.' };
  }
}
