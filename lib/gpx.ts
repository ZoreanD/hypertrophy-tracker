// Zero-dependency GPX 1.0/1.1 parser and exporter.
// Handles Strava, Garmin, OpenTracks, and RunnerUp GPX files including
// multi-segment split runs (<trkseg>) and heart-rate extensions.

import {
  analyzeGpsTrack,
  type AnalyzedTrack,
  type GpsPoint,
  type RoutePoint,
} from './runningMath';

export type ParsedGpxActivity = AnalyzedTrack & {
  externalId: string;
  sportType: string;
  title: string | null;
  date: Date;
};

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeGpxSport(raw: string | null): string {
  if (!raw) return 'RUNNING';
  const clean = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (clean.includes('TREADMILL')) return 'RUNNING_TREADMILL';
  if (clean.includes('RUN') || clean === '9' || clean === 'JOG') return 'RUNNING';
  if (clean.includes('WALK')) return 'WALKING';
  if (clean.includes('HIKE') || clean.includes('HIKING')) return 'HIKING';
  if (clean.includes('CYCLE') || clean.includes('CYCLING') || clean.includes('BIKE') || clean.includes('RIDE')) return 'CYCLING';
  if (clean.includes('SWIM')) return 'SWIMMING';
  if (clean.includes('ROW')) return 'ROWING';
  return 'RUNNING';
}

function anchorCalendarDay(d: Date, timeZone: string): Date {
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

function parseTrkpts(block: string): GpsPoint[] {
  const pts: GpsPoint[] = [];
  const ptRegex = /<trkpt\b([^>]*?)(?:\/>|>([\s\S]*?)<\/trkpt>)/gi;
  let match: RegExpExecArray | null;

  while ((match = ptRegex.exec(block)) !== null) {
    const attrs = match[1] ?? '';
    const inner = match[2] ?? '';

    const latMatch = /\blat=["']([^"']+)["']/i.exec(attrs);
    const lonMatch = /\blon=["']([^"']+)["']/i.exec(attrs);
    if (!latMatch || !lonMatch) continue;

    const lat = Number(latMatch[1]);
    const lon = Number(lonMatch[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      continue;
    }

    const timeMatch = /<time>\s*([^<]+?)\s*<\/time>/i.exec(inner);
    if (!timeMatch) continue;
    const timeMs = Date.parse(timeMatch[1]);
    if (!Number.isFinite(timeMs)) continue;

    const eleMatch = /<ele>\s*([^<]+?)\s*<\/ele>/i.exec(inner);
    const ele = eleMatch ? Number(eleMatch[1]) : null;

    const hrMatch = /<(?:[a-zA-Z0-9_-]+:)?hr>\s*([0-9]+(?:\.[0-9]+)?)\s*<\/(?:[a-zA-Z0-9_-]+:)?hr>/i.exec(inner);
    const hr = hrMatch ? Number(hrMatch[1]) : null;

    pts.push({
      lat,
      lon,
      ele: ele != null && Number.isFinite(ele) ? ele : null,
      timeMs,
      hr: hr != null && Number.isFinite(hr) ? hr : null,
    });
  }

  return pts;
}

export function parseGpxXml(
  xml: string,
  opts?: { weightKg?: number; timeZone?: string },
): ParsedGpxActivity {
  if (!xml || typeof xml !== 'string' || !xml.includes('<trkpt')) {
    throw new Error('Invalid GPX file: no GPS track points (<trkpt>) found.');
  }

  const trkBlockMatch = /<trk\b[^>]*>([\s\S]*?)<\/trk>/i.exec(xml);
  const trkScope = trkBlockMatch ? trkBlockMatch[1] : xml;

  const nameMatch = /<name>\s*([^<]+?)\s*<\/name>/i.exec(trkScope);
  const title = nameMatch ? decodeXmlEntities(nameMatch[1].trim()) : null;

  const typeMatch = /<type>\s*([^<]+?)\s*<\/type>/i.exec(trkScope);
  const sportType = normalizeGpxSport(typeMatch ? decodeXmlEntities(typeMatch[1]) : null);

  const segments: GpsPoint[][] = [];
  const segRegex = /<trkseg\b[^>]*>([\s\S]*?)<\/trkseg>/gi;
  let segMatch: RegExpExecArray | null;

  while ((segMatch = segRegex.exec(xml)) !== null) {
    const pts = parseTrkpts(segMatch[1]);
    if (pts.length >= 2) segments.push(pts);
  }

  if (segments.length === 0) {
    const fallbackPts = parseTrkpts(xml);
    if (fallbackPts.length >= 2) segments.push(fallbackPts);
  }

  if (segments.length === 0) {
    throw new Error('GPX file must contain at least 2 valid timestamped track points.');
  }

  const analyzed = analyzeGpsTrack(segments, { weightKg: opts?.weightKg });
  const timeZone = opts?.timeZone ?? 'America/Chicago';

  return {
    ...analyzed,
    externalId: `gpx-${analyzed.startedAt.toISOString()}`,
    sportType,
    title,
    date: anchorCalendarDay(analyzed.startedAt, timeZone),
  };
}

export function buildGpxXml(activity: {
  title?: string | null;
  sportType: string;
  startedAt: Date;
  routeJson: RoutePoint[];
}): string {
  const safeName = escapeXml(activity.title || activity.sportType);
  const safeType = escapeXml(activity.sportType.toLowerCase());
  const startMs = activity.startedAt.getTime();

  const ptsXml = activity.routeJson
    .map((pt, idx) => {
      const offsetSecs = pt.t != null && Number.isFinite(pt.t) ? pt.t : idx;
      const iso = new Date(startMs + offsetSecs * 1000).toISOString();
      const eleLine = pt.ele != null && Number.isFinite(pt.ele)
        ? `\n        <ele>${pt.ele.toFixed(1)}</ele>`
        : '';
      return `      <trkpt lat="${pt.lat.toFixed(5)}" lon="${pt.lon.toFixed(5)}">${eleLine}\n        <time>${iso}</time>\n      </trkpt>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Zorean Hypertrophy Tracker" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <time>${activity.startedAt.toISOString()}</time>
  </metadata>
  <trk>
    <name>${safeName}</name>
    <type>${safeType}</type>
    <trkseg>
${ptsXml}
    </trkseg>
  </trk>
</gpx>
`;
}
