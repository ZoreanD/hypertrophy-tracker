import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import prisma from '../../../../../lib/prisma';
import { verifyToken } from '../../../../../lib/auth';
import { buildGpxXml } from '../../../../../lib/gpx';
import type { RoutePoint } from '../../../../../lib/runningMath';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ activityId: string }> },
) {
  const { activityId } = await params;

  const cookieStore = await cookies();
  const token = cookieStore.get('auth_token')?.value;
  if (!token) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  const decoded = await verifyToken(token);
  if (!decoded) {
    return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401 });
  }

  const profile = await prisma.profile.findUnique({
    where: { userId: decoded.userId },
    select: { id: true },
  });
  if (!profile) {
    return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
  }

  const activity = await prisma.cardioActivity.findUnique({
    where: { id: activityId },
    select: {
      profileId: true,
      title: true,
      sportType: true,
      date: true,
      startedAt: true,
      routeJson: true,
    },
  });

  if (!activity || activity.profileId !== profile.id) {
    return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
  }

  const route = Array.isArray(activity.routeJson) ? (activity.routeJson as RoutePoint[]) : [];
  if (route.length === 0) {
    return NextResponse.json({ error: 'No GPS route stored for this activity' }, { status: 404 });
  }

  const xml = buildGpxXml({
    title: activity.title,
    sportType: activity.sportType,
    startedAt: activity.startedAt,
    routeJson: route,
  });

  const dayStr = activity.date.toISOString().slice(0, 10);
  return new NextResponse(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/gpx+xml; charset=utf-8',
      'Content-Disposition': `attachment; filename="run-${dayStr}.gpx"`,
    },
  });
}
