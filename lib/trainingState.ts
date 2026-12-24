// Training state — how a session should be interpreted by progression and
// flagging.
//
// The problem this solves: the app used to treat every lighter session as a
// failure. A deliberate deload, or the first session back after two weeks off,
// would trip the "unexplained decline" detector and recommend a deload the
// lifter was already doing. Marking the session's intent up front lets the
// summary stay quiet when lower numbers are expected.

export type TrainingState = 'NORMAL' | 'DELOAD' | 'RETURNING';

/**
 * A break is measured from the last logged WORKING SET, never from the planned
 * calendar. Shuffling sessions around within a week (Mon/Tue/Wed -> Tue/Wed/Fri)
 * is normal training, not a layoff, and must never trigger return mode. Real
 * breaks show up as a clear outlier gap.
 */
export const RETURNING_GAP_DAYS = 7;

/** How many sessions return mode stays active before normal progression resumes. */
export const RETURNING_SESSIONS = 2;

/**
 * Fraction of previous working load to suggest coming back, scaled to how long
 * the break actually was.
 *
 * A single week off is not detraining: muscle mass is largely preserved (losses
 * generally begin around 2-3 weeks) and the early drop is mostly neural and
 * glycogen/water, so loads come back fast. The steep reductions quoted for
 * return-to-training protocols (50-60%) are for injury and multi-week layoffs,
 * and applying them to a one-week break leaves a lot on the table.
 */
export function returnLoadFactor(gapDays: number): number {
  if (gapDays < RETURNING_GAP_DAYS) return 1;
  if (gapDays <= 10) return 0.9;
  if (gapDays <= 14) return 0.825;
  if (gapDays <= 21) return 0.75;
  if (gapDays <= 35) return 0.65;
  return 0.55;
}

/** Extra RIR to leave on the first sessions back — stop short, rebuild fast. */
export function returnExtraRir(gapDays: number): number {
  if (gapDays < RETURNING_GAP_DAYS) return 0;
  return gapDays <= 10 ? 1 : 2;
}

/**
 * Evidence-based deload multipliers:
 *  - Bell et al. (2022–2023) International Delphi consensus on deloading:
 *    cut volume ~30–50%, drop effort sharply (3–5+ RIR), keep load moderate-to-high
 *    on compounds rather than slashing it in half, and do not add reps.
 *  - Coleman, Schoenfeld et al. (2024, PeerJ 12:e16777): complete week-long
 *    cessation preserves hypertrophy but hurts strength; active deloads preserve
 *    mechanical tension and neural output.
 *  - Pritchard et al. (2015): volume reduction (30–50%) with ~85–90% load and
 *    3–5 RIR dissipates fatigue while maintaining strength.
 */
export const DELOAD_LOAD_FACTOR = 0.85;
export const DELOAD_REP_FACTOR = 0.8;
export const DELOAD_SET_FACTOR = 0.5;
export const DELOAD_EXTRA_RIR = 3;
export const DELOAD_RIR_RANGE = '4–5';

/** Whole days between two instants. */
export function daysBetween(earlier: Date, later: Date): number {
  return Math.floor((later.getTime() - earlier.getTime()) / 86400000);
}

export type LoadAdvice = {
  weight: number;
  reps: number | null;
  sets: number | null;
  extraRir: number;
  rirRange: string | null;
  reason: string;
};

/**
 * Suggested load (and reps/sets/RIR for deloads) for an exercise given the
 * session's state. Returns null when nothing should change (normal training),
 * so callers can leave the existing progression logic untouched.
 */
export function suggestedLoad(
  state: TrainingState,
  lastWeight: number,
  gapDays: number | null,
  opts?: { lastReps?: number | null; targetSets?: number | null },
): LoadAdvice | null {
  if (state === 'DELOAD') {
    let reps: number | null = null;
    if (opts?.lastReps != null && opts.lastReps > 0) {
      const scaled = Math.round(opts.lastReps * DELOAD_REP_FACTOR);
      reps = opts.lastReps >= 5
        ? Math.max(4, Math.min(opts.lastReps - 1, scaled))
        : Math.max(2, opts.lastReps - 1);
    }
    const sets = opts?.targetSets != null && opts.targetSets > 0
      ? Math.max(1, Math.ceil(opts.targetSets * DELOAD_SET_FACTOR))
      : null;

    return {
      weight: roundToNearest(lastWeight * DELOAD_LOAD_FACTOR, 2.5),
      reps,
      sets,
      extraRir: DELOAD_EXTRA_RIR,
      rirRange: DELOAD_RIR_RANGE,
      reason: 'Deload — ~85% load, ~50% sets, well short of failure to clear fatigue while retaining strength.',
    };
  }
  if (state === 'RETURNING' && gapDays != null) {
    const factor = returnLoadFactor(gapDays);
    if (factor >= 1) return null;
    return {
      weight: roundToNearest(lastWeight * factor, 2.5),
      reps: null,
      sets: null,
      extraRir: returnExtraRir(gapDays),
      rirRange: null,
      reason: `${gapDays} days off — start around ${Math.round(factor * 100)}% and rebuild.`,
    };
  }
  return null;
}

export function roundToNearest(value: number, step: number): number {
  return Math.round(value / step) * step;
}

/** States where lower numbers are expected, so declines must not be flagged. */
export function suppressesDeclineFlags(state: TrainingState): boolean {
  return state === 'DELOAD' || state === 'RETURNING';
}

export function stateLabel(state: TrainingState): string {
  return state === 'DELOAD' ? 'Deload'
    : state === 'RETURNING' ? 'Returning'
    : 'Normal';
}

// ── Post-deload ramp (Week 1 CNS intro → Week 2 PR window) ──────────────────
// Evidence basis:
//  - Week 1 (Israetel/RP, Helms, Coleman et al. 2024 PeerJ): ease back into
//    working loads (~95%) at 2–3 RIR to clear technical rust and avoid early DOMS.
//  - Week 2 (Pritchard et al. 2015, Mujika tapering): fatigue is dissipated and
//    CNS readiness peaks ~10–16 days post-deload — ideal for a working-set PR.
export const POST_DELOAD_W1_LOAD_FACTOR = 0.95;
export const POST_DELOAD_W1_RIR_RANGE = '2–3';
export const POST_DELOAD_W2_RIR_RANGE = '0–1';

export type PostDeloadPhase = 1 | 2;

export type PostDeloadAdvice = {
  phase: PostDeloadPhase;
  effectiveWeight: number;
  targetRepsLabel: string | null;
  rirRange: string;
  isLoadPR: boolean;
  headline: string;
  reason: string;
};

export function postDeloadAdvice(
  phase: PostDeloadPhase,
  effectiveLoad: number,
  opts: { lastReps?: number | null; targetRepMin?: number | null; targetRepMax?: number | null },
): PostDeloadAdvice {
  if (phase === 1) {
    return {
      phase: 1,
      effectiveWeight: roundToNearest(effectiveLoad * POST_DELOAD_W1_LOAD_FACTOR, 2.5),
      targetRepsLabel: opts.targetRepMin && opts.targetRepMax
        ? `${opts.targetRepMin}–${opts.targetRepMax} reps`
        : null,
      rirRange: POST_DELOAD_W1_RIR_RANGE,
      isLoadPR: false,
      headline: 'Post-Deload Week 1 · CNS Intro',
      reason: 'Ease back into working loads after your deload — re-groove CNS coordination and stay 2–3 reps shy of failure to avoid early DOMS.',
    };
  }

  const nearTop = opts.lastReps != null && opts.targetRepMax != null && opts.lastReps >= opts.targetRepMax - 1;
  let effectiveWeight: number;
  let targetRepsLabel: string | null;
  let isLoadPR: boolean;

  if (nearTop) {
    const bump = effectiveLoad >= 100 ? 5 : 2.5;
    effectiveWeight = roundToNearest(effectiveLoad + bump, 2.5);
    targetRepsLabel = opts.targetRepMin && opts.targetRepMax
      ? `${opts.targetRepMin}–${opts.targetRepMax} reps`
      : null;
    isLoadPR = true;
  } else {
    effectiveWeight = roundToNearest(effectiveLoad, 2.5);
    const nextLow = opts.lastReps != null ? opts.lastReps + 1 : null;
    const nextHigh = opts.lastReps != null
      ? (opts.targetRepMax ? Math.min(opts.targetRepMax, opts.lastReps + 2) : opts.lastReps + 2)
      : null;
    targetRepsLabel = nextLow != null
      ? (nextHigh != null && nextHigh > nextLow ? `${nextLow}–${nextHigh} reps` : `${nextLow} reps`)
      : null;
    isLoadPR = false;
  }

  return {
    phase: 2,
    effectiveWeight,
    targetRepsLabel,
    rirRange: POST_DELOAD_W2_RIR_RANGE,
    isLoadPR,
    headline: 'Post-Deload Week 2 · PR Window',
    reason: 'Fatigue is cleared and CNS readiness peaks now (days 10–16 post-deload) — ideal window for a working-set PR.',
  };
}
