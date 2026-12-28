import { NextRequest, NextResponse } from 'next/server';
import prisma from '../../../../lib/prisma';
import { resolveTimeZone } from '../../../../lib/timezone';
import {
  parseHealthConnectPayload,
  formatSportLabel,
  formatMiles,
} from '../../../../lib/healthConnect';

export const dynamic = 'force-dynamic';

function extractToken(req: NextRequest): string | null {
  const fromQuery = req.nextUrl.searchParams.get('token')?.trim();
  if (fromQuery) return fromQuery;

  const auth = req.headers.get('authorization');
  if (auth && auth.toLowerCase().startsWith('bearer ')) {
    const t = auth.slice(7).trim();
    if (t) return t;
  }

  const headerToken = req.headers.get('x-webhook-token')?.trim();
  if (headerToken) return headerToken;

  return null;
}

export async function GET() {
  return NextResponse.json({ ok: true, status: 'ready' });
}

export async function POST(req: NextRequest) {
  const token = extractToken(req);
  if (!token) {
    return NextResponse.json({ error: 'Missing webhook token' }, { status: 401 });
  }

  const profile = await prisma.profile.findUnique({
    where: { healthWebhookToken: token },
    select: { id: true, timezone: true },
  });
  if (!profile) {
    return NextResponse.json({ error: 'Invalid webhook token' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const timeZone = resolveTimeZone(profile.timezone);
  const { activities, skipped, topLevelKeys } = parseHealthConnectPayload(body, timeZone);

  for (const a of activities) {
    await prisma.cardioActivity.upsert({
      where: {
        profileId_externalId: {
          profileId: profile.id,
          externalId: a.externalId,
        },
      },
      update: {
        sportType: a.sportType,
        title: a.title,
        date: a.date,
        startedAt: a.startedAt,
        endedAt: a.endedAt,
        durationSecs: a.durationSecs,
        distanceMeters: a.distanceMeters,
        activeCalories: a.activeCalories,
        avgHeartRate: a.avgHeartRate,
        maxHeartRate: a.maxHeartRate,
        source: a.source,
      },
      create: {
        profileId: profile.id,
        externalId: a.externalId,
        sportType: a.sportType,
        title: a.title,
        date: a.date,
        startedAt: a.startedAt,
        endedAt: a.endedAt,
        durationSecs: a.durationSecs,
        distanceMeters: a.distanceMeters,
        activeCalories: a.activeCalories,
        avgHeartRate: a.avgHeartRate,
        maxHeartRate: a.maxHeartRate,
        source: a.source,
      },
    });
  }

  const synced = activities.length;
  let summary: string;
  if (synced > 0) {
    const latest = [...activities].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0];
    const miles = formatMiles(latest.distanceMeters);
    summary = `Synced ${synced} activit${synced === 1 ? 'y' : 'ies'} (latest: ${formatSportLabel(latest.sportType)}${miles ? ` · ${miles}` : ''})`;
  } else {
    let details: string;
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const entries = Object.entries(body as Record<string, unknown>).map(([k, v]) => {
        if (!Array.isArray(v)) return k;
        if (v.length === 0) return `${k}(0)`;
        const first = v[0];
        if (first && typeof first === 'object' && !Array.isArray(first)) {
          const fObj = first as Record<string, unknown>;
          const fKeys = Object.keys(fObj);
          const metaObj =
            fObj.metadata && typeof fObj.metadata === 'object' && !Array.isArray(fObj.metadata)
              ? (fObj.metadata as Record<string, unknown>)
              : null;
          const src =
            typeof fObj.source === 'string'
              ? fObj.source
              : typeof fObj.dataOrigin === 'string'
                ? fObj.dataOrigin
                : metaObj && typeof metaObj.dataOrigin === 'string'
                  ? metaObj.dataOrigin
                  : null;
          const parts = [...fKeys];
          if (src) parts.push(`source=${src}`);
          return `${k}(${v.length}${parts.length > 0 ? `: ${parts.join(',')}` : ''})`;
        }
        return `${k}(${v.length})`;
      });
      details = entries.join(', ') || 'none';
    } else {
      details = topLevelKeys.join(', ') || 'none';
    }
    const rawSummary = `Received payload (0 cardio sessions; ${details})`;
    summary = rawSummary.length > 500 ? `${rawSummary.slice(0, 497)}...` : rawSummary;
  }

  await prisma.profile.update({
    where: { id: profile.id },
    data: {
      lastHealthSyncAt: new Date(),
      lastHealthSyncSummary: summary,
    },
  });

  return NextResponse.json({ ok: true, synced, skipped, summary });
}
