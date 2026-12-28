'use server';

import crypto from 'crypto';
import prisma from '../../lib/prisma';
import { cookies } from 'next/headers';
import { verifyToken } from '../../lib/auth';

async function getProfile() {
  const cookieStore = await cookies();
  const token = cookieStore.get('auth_token')?.value;
  if (!token) return null;
  const decoded = await verifyToken(token);
  if (!decoded) return null;
  return prisma.profile.findUnique({ where: { userId: decoded.userId } });
}

export async function generateHealthWebhookToken() {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false, error: 'Not authenticated' };

    const token = crypto.randomBytes(24).toString('hex');
    await prisma.profile.update({
      where: { id: profile.id },
      data: { healthWebhookToken: token },
    });
    return { success: true, token };
  } catch (error) {
    console.error('generateHealthWebhookToken failed:', error);
    return { success: false, error: 'Failed to generate webhook token' };
  }
}

export async function revokeHealthWebhookToken() {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false, error: 'Not authenticated' };

    await prisma.profile.update({
      where: { id: profile.id },
      data: { healthWebhookToken: null },
    });
    return { success: true };
  } catch (error) {
    console.error('revokeHealthWebhookToken failed:', error);
    return { success: false, error: 'Failed to revoke webhook token' };
  }
}

export async function deleteCardioActivity(activityId: string) {
  try {
    const profile = await getProfile();
    if (!profile) return { success: false, error: 'Not authenticated' };

    const existing = await prisma.cardioActivity.findUnique({
      where: { id: activityId },
      select: { profileId: true },
    });
    if (!existing || existing.profileId !== profile.id) {
      return { success: false, error: 'Activity not found' };
    }

    await prisma.cardioActivity.delete({ where: { id: activityId } });
    return { success: true };
  } catch (error) {
    console.error('deleteCardioActivity failed:', error);
    return { success: false, error: 'Failed to delete activity' };
  }
}
