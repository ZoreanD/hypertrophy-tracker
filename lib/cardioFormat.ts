// Shared formatting helpers for cardio activities.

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
