// Parser & formatting helpers for Health Connect Webhook (HC Webhook) payloads.
// Android / Pixel flow: Strava (write) -> Health Connect -> HC Webhook -> POST here.

export type ParsedCardioActivity = {
  externalId: string;
  sportType: string;
  title: string | null;
  date: Date;
  startedAt: Date;
  endedAt: Date | null;
  durationSecs: number;
  distanceMeters: number | null;
  activeCalories: number | null;
  avgHeartRate: number | null;
  maxHeartRate: number | null;
  source: string | null;
};

// Android Health Connect ExerciseSessionRecord integer constants.
const HC_EXERCISE_TYPES: Record<number, string> = {
  0: 'OTHER',
  8: 'CYCLING',
  9: 'CYCLING',
  25: 'ELLIPTICAL',
  37: 'HIKING',
  55: 'ROWING',
  56: 'RUNNING',
  57: 'RUNNING_TREADMILL',
  68: 'STAIR_CLIMBING',
  70: 'STRENGTH_TRAINING',
  73: 'SWIMMING',
  74: 'SWIMMING',
  79: 'WALKING',
  81: 'WEIGHTLIFTING',
};

const SKIPPED_SPORT_TYPES = new Set([
  'STRENGTH_TRAINING',
  'WEIGHTLIFTING',
]);

function normalizeSportType(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return HC_EXERCISE_TYPES[raw] ?? 'OTHER';
  }
  if (typeof raw === 'string') {
    const clean = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
    if (!clean) return 'OTHER';
    if (clean === 'RUN' || clean === 'TRAIL_RUN' || clean === 'OUTDOOR_RUN') return 'RUNNING';
    if (clean === 'TREADMILL' || clean === 'TREADMILL_RUN' || clean === 'INDOOR_RUN') return 'RUNNING_TREADMILL';
    if (clean === 'RIDE' || clean === 'BIKING' || clean === 'BIKING_STATIONARY') return 'CYCLING';
    if (clean === 'HIKE') return 'HIKING';
    if (clean === 'WALK') return 'WALKING';
    if (clean === 'SWIM' || clean === 'SWIMMING_OPEN_WATER' || clean === 'SWIMMING_POOL') return 'SWIMMING';
    if (clean === 'WEIGHT_TRAINING' || clean === 'RESISTANCE_TRAINING') return 'STRENGTH_TRAINING';
    return clean;
  }
  return 'OTHER';
}

function toDate(val: unknown): Date | null {
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
  if (typeof val === 'number' && Number.isFinite(val)) {
    const ms = val < 1e12 ? val * 1000 : val;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof val === 'string' && val.trim().length > 0) {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function toNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function extractObjectDistance(val: unknown): number | null {
  const direct = toNumber(val);
  if (direct != null) return direct;
  if (val && typeof val === 'object') {
    const o = val as Record<string, unknown>;
    return toNumber(o.inMeters ?? o.meters ?? o.distance_meters ?? o.distanceMeters ?? o.value);
  }
  return null;
}

function extractObjectCalories(val: unknown): number | null {
  const direct = toNumber(val);
  if (direct != null) return direct;
  if (val && typeof val === 'object') {
    const o = val as Record<string, unknown>;
    return toNumber(o.inKilocalories ?? o.kcal ?? o.calories ?? o.value);
  }
  return null;
}

function getArray(obj: Record<string, unknown>, keys: string[]): Record<string, unknown>[] {
  for (const k of keys) {
    const v = obj[k];
    if (Array.isArray(v)) {
      return v.filter((x): x is Record<string, unknown> => x != null && typeof x === 'object');
    }
  }
  return [];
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

type HrSample = { time: Date; bpm: number };

function parseHeartRateSamples(container: Record<string, unknown>): HrSample[] {
  const raw = getArray(container, ['heart_rate', 'heartRate', 'heart_rate_records', 'heartRateRecords']);
  const out: HrSample[] = [];
  for (const item of raw) {
    if (Array.isArray(item.samples)) {
      for (const s of item.samples) {
        if (!s || typeof s !== 'object') continue;
        const sr = s as Record<string, unknown>;
        const bpm = toNumber(sr.bpm ?? sr.beatsPerMinute ?? sr.beats_per_minute ?? sr.value);
        const time = toDate(sr.time ?? sr.timestamp);
        if (bpm != null && bpm > 0 && time) out.push({ time, bpm });
      }
      continue;
    }
    const bpm = toNumber(item.bpm ?? item.beatsPerMinute ?? item.beats_per_minute ?? item.value);
    const time = toDate(item.time ?? item.timestamp ?? item.start_time ?? item.startTime);
    if (bpm != null && bpm > 0 && time) out.push({ time, bpm });
  }
  return out;
}

export function parseHealthConnectPayload(
  payload: unknown,
  timeZone: string,
): { activities: ParsedCardioActivity[]; skipped: number; topLevelKeys: string[] } {
  let root: Record<string, unknown> = {};
  let sessions: Record<string, unknown>[] = [];
  let topLevelKeys: string[] = [];

  if (Array.isArray(payload)) {
    sessions = payload.filter((x): x is Record<string, unknown> => x != null && typeof x === 'object');
    topLevelKeys = ['[array]'];
  } else if (payload && typeof payload === 'object') {
    root = payload as Record<string, unknown>;
    topLevelKeys = Object.keys(root);
    const nested = (root.data && typeof root.data === 'object')
      ? (root.data as Record<string, unknown>)
      : root;

    sessions = getArray(root, ['exercise', 'exercises', 'exercise_sessions', 'exerciseSessions']);
    if (sessions.length === 0 && nested !== root) {
      sessions = getArray(nested, ['exercise', 'exercises', 'exercise_sessions', 'exerciseSessions']);
    }
    if (sessions.length === 0) {
      const records = getArray(root, ['records']);
      sessions = records.filter((r) => {
        const rt = String(r.recordType ?? r.record_type ?? r.type ?? '').toUpperCase();
        return rt.includes('EXERCISE') || 'exercise_type' in r || 'exerciseType' in r;
      });
    }
    root = nested !== root && getArray(root, ['distance', 'heart_rate', 'active_calories']).length === 0 ? nested : root;
  }

  const distanceRecords = getArray(root, ['distance', 'distance_records', 'distanceRecords']);
  const calorieRecords = getArray(root, [
    'active_calories',
    'total_calories',
    'active_calories_burned',
    'activeCaloriesBurned',
    'total_calories_burned',
    'totalCaloriesBurned',
  ]);
  const hrSamples = parseHeartRateSamples(root);

  const activities: ParsedCardioActivity[] = [];
  let skipped = 0;

  for (const s of sessions) {
    if (s.deleted === true) {
      skipped += 1;
      continue;
    }

    const rawType = s.exercise_type ?? s.exerciseType ?? s.type ?? s.activity_type ?? s.activityType;
    const sportType = normalizeSportType(rawType);
    if (SKIPPED_SPORT_TYPES.has(sportType)) {
      skipped += 1;
      continue;
    }

    const startedAt = toDate(s.start_time ?? s.startTime ?? s.startedAt ?? s.started_at ?? s.timestamp);
    if (!startedAt) {
      skipped += 1;
      continue;
    }

    const endedAt = toDate(s.end_time ?? s.endTime ?? s.endedAt ?? s.ended_at);
    const explicitDur = toNumber(s.duration_seconds ?? s.durationSeconds ?? s.duration_secs);
    const durationSecs = explicitDur != null && explicitDur > 0
      ? Math.round(explicitDur)
      : endedAt
      ? Math.round((endedAt.getTime() - startedAt.getTime()) / 1000)
      : 0;

    if (durationSecs <= 0) {
      skipped += 1;
      continue;
    }

    const effectiveEnd = endedAt ?? new Date(startedAt.getTime() + durationSecs * 1000);
    const winStart = startedAt.getTime() - 60_000;
    const winEnd = effectiveEnd.getTime() + 60_000;

    let distanceMeters = extractObjectDistance(
      s.distance_meters ?? s.distanceMeters ?? s.total_distance_meters ?? s.total_distance ?? s.distance,
    );
    if (distanceMeters == null && distanceRecords.length > 0) {
      let sum = 0;
      let matched = false;
      for (const dr of distanceRecords) {
        const t = toDate(dr.start_time ?? dr.startTime ?? dr.end_time ?? dr.endTime ?? dr.time ?? dr.timestamp);
        if (!t) continue;
        const ms = t.getTime();
        if (ms >= winStart && ms <= winEnd) {
          const m = extractObjectDistance(dr.distance_meters ?? dr.distanceMeters ?? dr.distance ?? dr.meters ?? dr.value);
          if (m != null && m > 0) {
            sum += m;
            matched = true;
          }
        }
      }
      if (matched) distanceMeters = Math.round(sum * 100) / 100;
    }

    let activeCalories = extractObjectCalories(
      s.active_calories_kcal ?? s.activeCaloriesKcal ?? s.active_calories ?? s.activeCalories ?? s.total_calories ?? s.calories,
    );
    if (activeCalories == null && calorieRecords.length > 0) {
      let sum = 0;
      let matched = false;
      for (const cr of calorieRecords) {
        const t = toDate(cr.start_time ?? cr.startTime ?? cr.end_time ?? cr.endTime ?? cr.time ?? cr.timestamp);
        if (!t) continue;
        const ms = t.getTime();
        if (ms >= winStart && ms <= winEnd) {
          const cal = extractObjectCalories(cr.active_calories ?? cr.total_calories ?? cr.energy_kcal ?? cr.energy ?? cr.kcal ?? cr.calories ?? cr.value);
          if (cal != null && cal > 0) {
            sum += cal;
            matched = true;
          }
        }
      }
      if (matched) activeCalories = Math.round(sum * 10) / 10;
    }

    let avgHeartRate = toNumber(s.avg_heart_rate ?? s.avgHeartRate ?? s.average_heart_rate ?? s.averageHeartRate);
    let maxHeartRate = toNumber(s.max_heart_rate ?? s.maxHeartRate);
    if ((avgHeartRate == null || maxHeartRate == null) && hrSamples.length > 0) {
      const inWindow = hrSamples.filter((h) => {
        const ms = h.time.getTime();
        return ms >= startedAt.getTime() && ms <= effectiveEnd.getTime();
      });
      if (inWindow.length > 0) {
        if (avgHeartRate == null) {
          avgHeartRate = inWindow.reduce((acc, h) => acc + h.bpm, 0) / inWindow.length;
        }
        if (maxHeartRate == null) {
          maxHeartRate = Math.max(...inWindow.map((h) => h.bpm));
        }
      }
    }

    const meta = (s.metadata && typeof s.metadata === 'object')
      ? (s.metadata as Record<string, unknown>)
      : null;
    const rawId = s.uuid ?? s.id ?? meta?.id;
    const externalId = typeof rawId === 'string' && rawId.trim().length > 0
      ? rawId.trim()
      : `${startedAt.toISOString()}-${sportType}`;

    const rawTitle = s.title ?? s.name;
    const title = typeof rawTitle === 'string' && rawTitle.trim().length > 0 ? rawTitle.trim() : null;

    const rawSource = s.source ?? s.dataOrigin ?? s.data_origin ?? meta?.dataOrigin ?? meta?.data_origin;
    const source = typeof rawSource === 'string' && rawSource.trim().length > 0
      ? rawSource.trim()
      : (rawSource && typeof rawSource === 'object' && typeof (rawSource as Record<string, unknown>).packageName === 'string')
      ? String((rawSource as Record<string, unknown>).packageName)
      : null;

    activities.push({
      externalId,
      sportType,
      title,
      date: anchorCalendarDay(startedAt, timeZone),
      startedAt,
      endedAt,
      durationSecs,
      distanceMeters: distanceMeters != null ? Math.round(distanceMeters * 100) / 100 : null,
      activeCalories: activeCalories != null ? Math.round(activeCalories * 10) / 10 : null,
      avgHeartRate: avgHeartRate != null ? Math.round(avgHeartRate) : null,
      maxHeartRate: maxHeartRate != null ? Math.round(maxHeartRate) : null,
      source,
    });
  }

  return { activities, skipped, topLevelKeys };
}

export function formatSportLabel(sportType: string): string {
  switch (sportType) {
    case 'RUNNING': return 'Running';
    case 'RUNNING_TREADMILL': return 'Treadmill Run';
    case 'CYCLING': return 'Cycling';
    case 'WALKING': return 'Walking';
    case 'HIKING': return 'Hiking';
    case 'SWIMMING': return 'Swimming';
    case 'ROWING': return 'Rowing';
    case 'ELLIPTICAL': return 'Elliptical';
    case 'STAIR_CLIMBING': return 'Stair Climbing';
    default:
      return sportType
        .toLowerCase()
        .split('_')
        .filter(Boolean)
        .map((w) => w[0].toUpperCase() + w.slice(1))
        .join(' ') || 'Cardio';
  }
}

export function formatMiles(distanceMeters: number | null | undefined): string | null {
  if (distanceMeters == null || distanceMeters <= 0) return null;
  const miles = distanceMeters / 1609.344;
  return `${miles.toFixed(2)} mi`;
}

export function formatPacePerMile(
  distanceMeters: number | null | undefined,
  durationSecs: number,
): string | null {
  if (distanceMeters == null || distanceMeters < 100 || durationSecs <= 0) return null;
  const miles = distanceMeters / 1609.344;
  const secsPerMile = Math.round(durationSecs / miles);
  const m = Math.floor(secsPerMile / 60);
  const s = secsPerMile % 60;
  return `${m}:${String(s).padStart(2, '0')} /mi`;
}

export function formatCardioDuration(durationSecs: number): string {
  const totalMins = Math.max(1, Math.round(durationSecs / 60));
  if (totalMins < 60) return `${totalMins} min`;
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}
