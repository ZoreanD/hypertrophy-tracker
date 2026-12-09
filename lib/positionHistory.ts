// Position-aware history.
//
// Where an exercise sits in a session changes what you can lift, so comparing a
// session where it ran LAST against one where it ran second isn't like for like.
// Triceps dips taken last — with triceps, chest and front delts already fatigued
// — will use less weight at genuine failure than the same movement done fresh.
// That is not a decline, and calling it one is the app's mistake, not the
// lifter's.
//
// Today the app only knows position CHANGED (>= 2 slots) and gives up. Keeping
// per-position history lets it say something useful instead: compare against the
// last time this exercise ran in a comparable slot, and only fall back to the
// most recent session (clearly labelled) when there's no positional match.

/** Slots within this distance count as "comparable" fatigue-wise. */
export const POSITION_TOLERANCE = 1;

/**
 * Guardrails against stale positional matches. If a lifter routinely moves an
 * exercise to a different slot, reaching back months (or past 4+ newer sessions)
 * to grab an old weight from the original slot surfaces obsolete numbers instead
 * of last week's actual load. Fall back to the most recent session (flagged
 * `samePosition: false`) when the only positional match is stale.
 */
export const MAX_POSITION_MATCH_SKIPPED = 2;
export const MAX_POSITION_MATCH_AGE_DAYS = 30;

export type PositionedSession<S> = {
  /** Where the exercise ran in that session (0-based). */
  executionOrder: number;
  date: Date;
  sets: S[];
};

export function isComparablePosition(a: number, b: number): boolean {
  return Math.abs(a - b) <= POSITION_TOLERANCE;
}

export type PositionMatch<S> = {
  session: PositionedSession<S>;
  /** true when the match ran in a comparable slot; false = fallback. */
  samePosition: boolean;
  /** Slot difference vs the current position (signed: + = later today). */
  slotDelta: number;
  /** Number of newer sessions that were skipped to find this match */
  skippedNewerCount: number;
};

/**
 * Best comparison session for an exercise about to be performed at
 * `currentOrder`. Prefers the most recent session at a comparable position;
 * otherwise returns the most recent session flagged as not positionally
 * comparable, so callers can say so rather than pretending.
 */
export function findComparableSession<S>(
  sessionsNewestFirst: PositionedSession<S>[],
  currentOrder: number,
): PositionMatch<S> | null {
  if (sessionsNewestFirst.length === 0) return null;

  const matchIdx = sessionsNewestFirst.findIndex((s) =>
    isComparablePosition(s.executionOrder, currentOrder));
  if (matchIdx !== -1) {
    const match = sessionsNewestFirst[matchIdx];
    const newestDate = sessionsNewestFirst[0].date.getTime();
    const ageDays = (newestDate - match.date.getTime()) / 86400000;
    if (matchIdx <= MAX_POSITION_MATCH_SKIPPED && ageDays <= MAX_POSITION_MATCH_AGE_DAYS) {
      return { session: match, samePosition: true, slotDelta: currentOrder - match.executionOrder, skippedNewerCount: matchIdx };
    }
  }

  const fallback = sessionsNewestFirst[0];
  return {
    session: fallback,
    samePosition: false,
    slotDelta: currentOrder - fallback.executionOrder,
    skippedNewerCount: 0,
  };
}

/** Human-readable note when the only history available is from another slot. */
export function positionCaveat(slotDelta: number): string {
  const later = slotDelta > 0;
  return later
    ? `That was ${Math.abs(slotDelta)} slot${Math.abs(slotDelta) === 1 ? '' : 's'} earlier in the session — you'll be more fatigued today, so expect a bit less.`
    : `That was ${Math.abs(slotDelta)} slot${Math.abs(slotDelta) === 1 ? '' : 's'} later in the session — you're fresher today, so you may have more in you.`;
}
