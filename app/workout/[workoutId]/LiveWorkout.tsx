'use client';

import { useState, useEffect, useRef, Fragment } from 'react';
import { useRouter } from 'next/navigation';
import { logSet, deleteSet, getSubstituteExercises, getExerciseHistory, cancelWorkout, shareWorkoutWithFollowers } from '../../actions/workout-session';
import { EXERCISE_SCIENCE_NOTES } from '../../routines/new/exerciseNotes';
import Tooltip from '../../components/Tooltip';
import { GLOSSARY } from '../../components/glossary';
import { validateSet } from '../../../lib/setValidation';
import { positionCaveat } from '../../../lib/positionHistory';
import { assessRestDropoff, expectedRetention, STEEP_MARGIN, EFFECTIVE_REP_FLOOR } from '../../../lib/restQuality';
import { countsForRepRange } from '../../../lib/setQuality';
import { setTrainingState } from '../../actions/training-state';
import {
  TrainingState, suggestedLoad, stateLabel, returnLoadFactor, returnExtraRir, roundToNearest,
  postDeloadAdvice, PostDeloadPhase,
} from '../../../lib/trainingState';
import {
  isNativeAndroid,
  startNativeWorkoutBanner,
  updateNativeWorkoutBanner,
  stopNativeWorkoutBanner,
  scheduleNativeRestAlarm,
  cancelNativeRestAlarm,
} from '../../../lib/nativeBridge';

// Compact labeled −/+ stepper used in the add-exercise config panel.
function AdHocStepper({ label, value, onDec, onInc }: {
  label: string; value: number; onDec: () => void; onInc: () => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[10px] uppercase tracking-wide text-zinc-500">{label}</span>
      <div className="flex items-center gap-1 rounded-md border border-zinc-700">
        <button type="button" onClick={onDec} className="px-2 py-1 text-zinc-400 hover:text-white">−</button>
        <span className="w-7 text-center text-sm text-white">{value}</span>
        <button type="button" onClick={onInc} className="px-2 py-1 text-zinc-400 hover:text-white">+</button>
      </div>
    </div>
  );
}

// ── Types ─────────────────────────────────────────────────────────────────

type PlannedExercise = {
  routineExerciseId: string;
  exerciseId: string;
  exerciseName: string;
  primaryMuscle: string;
  movementPattern: string;
  equipment: string;
  isUnilateral: boolean;
  isAssisted: boolean;
  isBodyweight: boolean;
  isTimeBased: boolean;
  weightIsPerSide?: boolean;
  targetSets: number;
  targetRepMin: number;
  targetRepMax: number;
  targetRir: number;
  restTimerSecs: number;
  progressionStyle: string;
  plannedOrder: number;
  history: {
    lastWeight: number;
    lastReps: number | null;
    lastRir: number;
    lastDate: string;
    lastExecutionOrder: number;
    // Top-set load from the session BEFORE last, so progression can tell a real
    // advance from a rebound after a lighter day.
    prevWeight?: number | null;
    topLoad?: number | null;
    prevTopLoad?: number | null;
    samePosition?: boolean;
    slotDelta?: number;
    skippedNewerCount?: number;
    allSets: { weight: number; reps: number | null; rir: number; durationSeconds: number | null }[];
  } | null;
};

type LoggedSet = {
  id: string;
  exerciseId: string;
  weightLbs: number;
  reps: number | null;
  rir: number;
  durationSeconds: number | null;
  isWarmup: boolean;
  executionOrder: number;
  setType: string;
  setGroupId: string | null;
  side: string | null;
};

type Summary = {
  exerciseSummaries: any[];
  deloadRecommended: boolean;
  totalSets: number;
  durationMins: number;
  suggestedSwaps?: any[];
};

type Substitute = {
  id: string;
  name: string;
  primaryMuscle: string;
  movementPattern: string;
  equipment: string;
  isUnilateral: boolean;
  isTimeBased: boolean;
  isBodyweight: boolean;
  isAssisted: boolean;
};

type SwapRecord = {
  originalId: string;
  originalName: string;
  replacement: Substitute;
};

type ExerciseOption = {
  id: string;
  name: string;
  primaryMuscle: string;
  movementPattern: string;
  equipment: string;
  isUnilateral: boolean;
  isAssisted: boolean;
  isBodyweight: boolean;
  weightIsPerSide?: boolean;
  isTimeBased?: boolean;
};

type SetMode = 'STRAIGHT' | 'SUPERSET' | 'MYOREP' | 'DROPSET';

// ── Helpers ───────────────────────────────────────────────────────────────

function generateGroupId() {
  return Math.random().toString(36).substring(2, 10);
}

// VAPID public key is base64url; PushManager.subscribe needs a Uint8Array.
function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const arr = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

// Equipment label, with a glossary tooltip for the machine types people mix up.
// Not for use inside a <button> — the tooltip toggle would bubble to the button.
function EquipmentLabel({ equipment, className }: { equipment: string; className?: string }) {
  const label = equipment.replace(/_/g, ' ').toLowerCase();
  const def = equipment === 'MACHINE_SELECTORIZED' ? GLOSSARY.selectorized
    : equipment === 'MACHINE_PLATE_LOADED' ? GLOSSARY['plate loaded']
    : null;
  return (
    <span className={className}>
      {def ? <Tooltip definition={def}>{label}</Tooltip> : label}
    </span>
  );
}

// ── Component ─────────────────────────────────────────────────────────────

export default function LiveWorkout({
  workout,
  plannedExercises,
  loggedSets: initialLoggedSets,
  profileId,
  currentBodyweight,
  allExercises,
  isAdHoc,
  trainingState: initialTrainingState,
  suggestedReturn,
  postDeload = null,
}: {
  workout: { id: string; focus: string; date: string; routineId?: string | null; startedAt?: string };
  plannedExercises: PlannedExercise[];
  loggedSets: LoggedSet[];
  profileId: string;
  currentBodyweight: number | null;
  allExercises: ExerciseOption[];
  isAdHoc: boolean;
  trainingState: TrainingState;
  suggestedReturn: { gapDays: number; sessionIndex: number } | null;
  postDeload?: { phase: PostDeloadPhase; daysSinceDeload: number } | null;
}) {
  const router = useRouter();
  const startTime = useRef(workout.startedAt ? new Date(workout.startedAt).getTime() : Date.now());
  const [sessionElapsed, setSessionElapsed] = useState<number>(0);

  useEffect(() => {
    const update = () => setSessionElapsed(Math.max(0, Math.floor((Date.now() - startTime.current) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, []);

  function formatElapsed(secs: number): string {
    const hrs = Math.floor(secs / 3600);
    const mins = Math.floor((secs % 3600) / 60);
    const remSecs = secs % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(remSecs).padStart(2, '0')}`;
    }
    return `${mins}:${String(remSecs).padStart(2, '0')}`;
  }
  // Tracks how many logSet calls are still in flight. Used to gate Finish Workout.
  const pendingLogs = useRef(0);
  // Temp IDs that were deleted before the server confirmed them. On confirmation
  // we immediately delete the now-orphaned DB row instead of swapping the ID.
  const cancelledTempIds = useRef<Set<string>>(new Set());
  // Timestamp of the last doLogSet call per exerciseId. Guards against double-taps
  // without holding a lock across the server round-trip (which would block L→R
  // unilateral logging and multi-call superset handlers).
  const lastLoggedAt = useRef<Record<string, number>>({});

  const [loggedSets, setLoggedSets] = useState<LoggedSet[]>(initialLoggedSets);
  const [expandedExercise, setExpandedExercise] = useState<string | null>(
    plannedExercises[0]?.exerciseId ?? null
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);

  // Reorderable exercise list
  const [exerciseOrder, setExerciseOrder] = useState<string[]>(
    plannedExercises.map((e) => e.exerciseId)
  );
  const [activeExercises, setActiveExercises] = useState<PlannedExercise[]>(plannedExercises);
  // Exercises the user dropped from THIS session (routine is never modified).
  // Passed to finishWorkout so they're excluded from the summary instead of
  // showing as "skipped".
  const [removedExerciseIds, setRemovedExerciseIds] = useState<string[]>([]);
  // Exercises the user deliberately stopped short on ("2 sets was enough today").
  // Distinct from removing: every logged set is kept, the card just stops asking
  // for more, and the summary reports it as intentional rather than a shortfall.
  const [endedEarlyIds, setEndedEarlyIds] = useState<string[]>([]);

  // Transient between-sets coaching. Auto-dismisses; never blocks logging.
  const [restToast, setRestToast] = useState<string | null>(null);
  const restToastTimer = useRef<NodeJS.Timeout | null>(null);
  // When the previous set of each exercise was logged, so actual rest taken can
  // be measured live rather than only reconstructed after the workout.
  const lastSetAtRef = useRef<Record<string, number>>({});

  function showRestToast(message: string) {
    if (restToastTimer.current) clearTimeout(restToastTimer.current);
    setRestToast(message);
    restToastTimer.current = setTimeout(() => setRestToast(null), 8000);
  }
  useEffect(() => () => { if (restToastTimer.current) clearTimeout(restToastTimer.current); }, []);

  // How this session should be read by progression + flagging. Persisted on the
  // workout so the summary (server-side) sees the same intent.
  const [trainingState, setTrainingStateLocal] = useState<TrainingState>(initialTrainingState);
  const [returnDismissed, setReturnDismissed] = useState(false);
  const [sharedAdHoc, setSharedAdHoc] = useState(false);
  const [sharingAdHoc, setSharingAdHoc] = useState(false);
  const gapDays = suggestedReturn?.gapDays ?? null;

  function applyTrainingState(next: TrainingState) {
    setTrainingStateLocal(next);
    void setTrainingState(workout.id, next, next === 'RETURNING' ? gapDays : null);
  }

  // Load/rep/set/RIR guidance for this session, if the state calls for it.
  // Converts through effective load so assisted/bodyweight lifts scale in the
  // right direction (deload = MORE assistance, not less).
  function stateAdvice(ex: PlannedExercise) {
    if (!ex.history || ex.history.lastWeight == null || ex.isTimeBased) return null;
    const effectiveLoad = effectiveOf(ex, ex.history.lastWeight);
    const advice = suggestedLoad(trainingState, effectiveLoad, gapDays, {
      lastReps: ex.history.lastReps,
      targetSets: ex.targetSets,
    });
    if (!advice) return null;
    if (ex.isAssisted && currentBodyweight == null) {
      return { ...advice, selectWeight: null as number | null };
    }
    const selectWeight = roundToNearest(selectForEffective(ex, advice.weight), 2.5);
    return { ...advice, selectWeight };
  }

  function getPostDeloadGuidance(ex: PlannedExercise) {
    if (trainingState !== 'NORMAL' || !postDeload) return null;
    if (!ex.history || ex.history.lastWeight == null || ex.isTimeBased) return null;
    const effectiveLoad = effectiveOf(ex, ex.history.lastWeight);
    const advice = postDeloadAdvice(postDeload.phase, effectiveLoad, {
      lastReps: ex.history.lastReps,
      targetRepMin: ex.targetRepMin,
      targetRepMax: ex.targetRepMax,
    });
    if (ex.isAssisted && currentBodyweight == null) {
      return { ...advice, selectWeight: null as number | null };
    }
    const selectWeight = roundToNearest(selectForEffective(ex, advice.effectiveWeight), 2.5);
    return { ...advice, selectWeight };
  }
  const exMap = Object.fromEntries(activeExercises.map((e) => [e.exerciseId, e]));

  const [showAddExercise, setShowAddExercise] = useState(false);
  const [addExerciseSearch, setAddExerciseSearch] = useState('');
  // The search result currently expanded for target config (sets/reps/RIR)
  // before it's added. Null = list is collapsed to plain rows.
  const [configuringId, setConfiguringId] = useState<string | null>(null);
  type AdHocConfig = { sets: number; repMin: number; repMax: number; rir: number; restTimerSecs: number };
  const [adHocConfigs, setAdHocConfigs] = useState<Record<string, AdHocConfig>>({});

  function getAdHocConfig(exId: string, seed?: AdHocConfig): AdHocConfig {
    return adHocConfigs[exId] ?? seed ?? { sets: 3, repMin: 8, repMax: 12, rir: 1, restTimerSecs: 90 };
  }

  function adjustAdHocConfig(exId: string, field: keyof AdHocConfig, delta: number, seed?: AdHocConfig) {
    setAdHocConfigs((prev) => {
      const cur = prev[exId] ?? seed ?? { sets: 3, repMin: 8, repMax: 12, rir: 1, restTimerSecs: 90 };
      const next = { ...cur };
      if (field === 'sets') next.sets = Math.min(10, Math.max(1, cur.sets + delta));
      else if (field === 'rir') next.rir = Math.min(6, Math.max(0, cur.rir + delta));
      else if (field === 'repMin') next.repMin = Math.min(next.repMax, Math.max(1, cur.repMin + delta));
      else if (field === 'repMax') next.repMax = Math.max(next.repMin, Math.min(300, cur.repMax + delta));
      else if (field === 'restTimerSecs') next.restTimerSecs = Math.max(0, Math.min(600, cur.restTimerSecs + delta));
      return { ...prev, [exId]: next };
    });
  }
  const filteredAddExercises = allExercises
    .filter((e) =>
      e.name.toLowerCase().includes(addExerciseSearch.toLowerCase()) &&
      !exerciseOrder.includes(e.id)
    )
    .slice(0, 20);

  function addAdHocExercise(ex: ExerciseOption) {
    const cfg = getAdHocConfig(ex.id);
    const newEntry: PlannedExercise = {
      routineExerciseId: `adhoc-${ex.id}`,
      exerciseId: ex.id,
      exerciseName: ex.name,
      primaryMuscle: ex.primaryMuscle,
      movementPattern: ex.movementPattern,
      equipment: ex.equipment,
      isUnilateral: ex.isUnilateral,
      isAssisted: ex.isAssisted,
      isBodyweight: ex.isBodyweight,
      isTimeBased: ex.isTimeBased ?? false,
      targetSets: cfg.sets,
      // Time-based exercises store their target as a seconds range in the same
      // rep fields (matching how routines persist time-based targets).
      targetRepMin: cfg.repMin,
      targetRepMax: cfg.repMax,
      targetRir: cfg.rir,
      restTimerSecs: cfg.restTimerSecs,
      progressionStyle: 'DOUBLE_PROGRESSION',
      plannedOrder: activeExercises.length,
      history: null,
    };
    setActiveExercises((prev) => [...prev, newEntry]);
    setExerciseOrder((prev) => [...prev, ex.id]);
    setExpandedExercise(ex.id);
    setAddExerciseSearch('');
    setConfiguringId(null);
    setShowAddExercise(false);

    // Backfill this exercise's own prior history, the same way a swap does.
    // Without it an exercise added mid-session starts blank — no weight prefill
    // and no "last time" reference — even when it's been trained for months.
    void (async () => {
      const fetched = await getExerciseHistory(ex.id, profileId, newEntry.plannedOrder);
      if (!fetched) return;
      const history = {
        lastWeight: fetched.lastWeight,
        lastReps: fetched.lastReps,
        lastRir: fetched.lastRir,
        lastDate: String(fetched.lastDate),
        lastExecutionOrder: fetched.lastExecutionOrder,
        prevWeight: fetched.prevWeight,
        topLoad: fetched.topLoad,
        prevTopLoad: fetched.prevTopLoad,
        samePosition: fetched.samePosition,
        slotDelta: fetched.slotDelta,
        skippedNewerCount: fetched.skippedNewerCount,
        allSets: fetched.allSets.map((s) => ({
          weight: s.weight, reps: s.reps, rir: s.rir, durationSeconds: s.durationSeconds,
        })),
      };
      setActiveExercises((prev) => prev.map((e) =>
        e.exerciseId === ex.id ? { ...e, history } : e
      ));
    })();
  }

  // Drop an exercise from the current session only. Deletes any sets logged for
  // it; never touches the saved routine.
  function handleRemoveExercise(ex: PlannedExercise) {
    const ownSets = loggedSets.filter((s) => s.exerciseId === ex.exerciseId);
    const msg = ownSets.length > 0
      ? `Remove ${ex.exerciseName} from this workout? This deletes the ${ownSets.length} set${ownSets.length === 1 ? '' : 's'} you logged for it. Your routine is not changed.`
      : `Remove ${ex.exerciseName} from this workout? Your routine is not changed.`;
    if (!confirm(msg)) return;

    ownSets.forEach((s) => handleDeleteSet(s.id));
    setActiveExercises((prev) => prev.filter((e) => e.exerciseId !== ex.exerciseId));
    setExerciseOrder((prev) => prev.filter((id) => id !== ex.exerciseId));
    setRemovedExerciseIds((prev) => prev.includes(ex.exerciseId) ? prev : [...prev, ex.exerciseId]);
    // Clear any superset pairing that referenced this exercise as source.
    setSupersetPartners((prev) => {
      if (!(ex.exerciseId in prev)) return prev;
      const next = { ...prev }; delete next[ex.exerciseId]; return next;
    });
    if (expandedExercise === ex.exerciseId) setExpandedExercise(null);
  }

  // Rest timer
  const [restTimer, setRestTimer] = useState<number | null>(null);
  const [restTarget, setRestTarget] = useState(120);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const restEndTimeRef = useRef<number | null>(null);
  const [stopwatches, setStopwatches] = useState<Record<string, { running: boolean; elapsedSec: number; startedAt: number | null }>>({});

  // Per-exercise input state
  const [inputs, setInputs] = useState<Record<string, {
    weight: string; reps: string; rir: string; isWarmup: boolean;
  }>>({});

  // Set mode per exercise — derived from already-logged sets so a mid-workout
  // reload/remount doesn't silently revert supersets/myo-reps/dropsets to STRAIGHT.
  const [setModes, setSetModes] = useState<Record<string, SetMode>>(() => {
    const modes: Record<string, SetMode> = {};
    for (const s of initialLoggedSets) {
      if (s.isWarmup) continue;
      if (s.setType === 'SUPERSET_A') modes[s.exerciseId] = 'SUPERSET';
      else if (s.setType === 'MYOREP_ACTIVATION') modes[s.exerciseId] = 'MYOREP';
      else if (s.setType === 'DROPSET_PRIMARY') modes[s.exerciseId] = 'DROPSET';
    }
    return modes;
  });

  // Superset partner per exercise — not restored from logged sets because
  // marking an exercise as a B-partner hides its standalone logging UI
  // (including L/R selector), which breaks independent use after reload.
  // Mode (SUPERSET) is restored via setModes above; user re-selects partner.
  const [supersetPartners, setSupersetPartners] = useState<Record<string, Substitute | null>>({});
  const [supersetInputs, setSupersetInputs] = useState<Record<string, {
    weight: string; reps: string; rir: string;
  }>>({});
  const [showPartnerSearch, setShowPartnerSearch] = useState<Record<string, boolean>>({});
  const [partnerSubstitutes, setPartnerSubstitutes] = useState<Record<string, Substitute[]>>({});

  // Myo-rep state
  const [myorepPhase, setMyorepPhase] = useState<Record<string, 'activation' | 'mini'>>({});
  const [myorepGroupIds, setMyorepGroupIds] = useState<Record<string, string>>({});

  // Drop set state
  const [dropGroupIds, setDropGroupIds] = useState<Record<string, string>>({});
  const [dropPhase, setDropPhase] = useState<Record<string, boolean>>({});

  // Pivot/swap state
  const [pivotingExerciseId, setPivotingExerciseId] = useState<string | null>(null);
  const [substitutes, setSubstitutes] = useState<Substitute[]>([]);
  const [loadingSubstitutes, setLoadingSubstitutes] = useState(false);
  const [swaps, setSwaps] = useState<SwapRecord[]>([]);

  // Flashing on click
  const [flashingExercise, setFlashingExercise] = useState<string | null>(null);

  const [unilateralPhase, setUnilateralPhase] = useState<Record<string, 'LEFT' | 'RIGHT'>>({});
  const [unilateralPendingSide, setUnilateralPendingSide] = useState<Record<string, 'LEFT' | 'RIGHT'>>({});
  const [activeDropForSet, setActiveDropForSet] = useState<string | null>(null);
  const [inlineDropInputs, setInlineDropInputs] = useState<Record<string, { weight: string; reps: string; rir: string }>>({});
  const [activeSupersetPairDrop, setActiveSupersetPairDrop] = useState<string | null>(null);
  const [supersetDropInputs, setSupersetDropInputs] = useState<Record<string, { weightA: string; repsA: string; rirA: string; weightB: string; repsB: string; rirB: string }>>({});

  useEffect(() => {
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, []);

  // ── Resume support ──────────────────────────────────────────────────────────
  // Persist the in-progress client state (swaps, modes, inputs, order) to
  // localStorage so "Leave & resume later" returns you exactly where you were.
  // Logged sets already persist server-side; this covers the unsaved bits.
  const STATE_KEY = `zh-workout-${workout.id}`;
  // Must be state, not a ref. A ref flipped at the end of the restore effect is
  // already true when the persist effect runs in the SAME commit — but the
  // restored values are still queued, so persist would write the initial (empty)
  // state straight over the snapshot. For an ad-hoc workout the server supplies
  // no exercises, so that wipe was unrecoverable: reopening one showed no
  // exercises at all. Flipping state forces a re-render first, so persist only
  // ever runs once the restored values are actually in state.
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        if (s.activeExercises && s.activeExercises.length > 0) {
          setActiveExercises(s.activeExercises);
          setExpandedExercise((prev) => prev ?? s.activeExercises[0].exerciseId);
        }
        if (s.exerciseOrder) setExerciseOrder(s.exerciseOrder);
        if (s.swaps) setSwaps(s.swaps);
        if (s.setModes) setSetModes(s.setModes);
        if (s.supersetPartners) setSupersetPartners(s.supersetPartners);
        if (s.removedExerciseIds) setRemovedExerciseIds(s.removedExerciseIds);
        if (s.endedEarlyIds) setEndedEarlyIds(s.endedEarlyIds);
        if (s.returnDismissed) setReturnDismissed(true);
        if (s.inputs) setInputs(s.inputs);
        if (s.supersetInputs) setSupersetInputs(s.supersetInputs);
        if (s.unilateralPhase) setUnilateralPhase(s.unilateralPhase);
        if (s.stopwatches) setStopwatches(s.stopwatches);
      }
    } catch { /* ignore corrupt snapshot */ }
    setRestored(true);

    try {
      const rawRest = localStorage.getItem('zh-active-rest-timer');
      if (rawRest) {
        const saved = JSON.parse(rawRest);
        if (saved && saved.workoutId === workout.id && typeof saved.endTime === 'number') {
          const remaining = Math.round((saved.endTime - Date.now()) / 1000);
          if (remaining > 0) {
            startRestTimer(saved.targetSecs || 120, saved.endTime);
          } else {
            localStorage.removeItem('zh-active-rest-timer');
          }
        }
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (!restored) return; // don't clobber the snapshot before restore lands
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify({
        activeExercises, exerciseOrder, swaps, setModes, supersetPartners,
        removedExerciseIds, endedEarlyIds, returnDismissed, inputs, supersetInputs, unilateralPhase, stopwatches,
      }));
    } catch { /* storage full / unavailable */ }
  }, [restored, activeExercises, exerciseOrder, swaps, setModes, supersetPartners, removedExerciseIds, endedEarlyIds, returnDismissed, inputs, supersetInputs, unilateralPhase, stopwatches]);

  // Start live native lock-screen workout banner when inside the Capacitor Android APK.
  useEffect(() => {
    if (!isNativeAndroid()) return;
    startNativeWorkoutBanner(workout.focus, startTime.current, restEndTimeRef.current ?? 0);
    return () => {
      stopNativeWorkoutBanner();
      cancelNativeRestAlarm();
    };
  }, [workout.focus]);

  // Tell the service worker to (de)schedule the background rest-complete
  // notification. The SW fires it only if no window is visible when time's up.
  function messageRestTimerSW(message: { type: 'START_REST_TIMER'; endTime: number } | { type: 'CANCEL_REST_TIMER' }) {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage(message)).catch(() => {});
  }

  // The push is armed when the rest starts (see startRestTimer). Returning to
  // the app cancels it — the page interval owns the countdown again — so leaving
  // a second time has to re-arm it with the recomputed remaining time.
  useEffect(() => {
  function onVisibilityChange() {
    if (restEndTimeRef.current === null) return;
    const remaining = Math.round((restEndTimeRef.current - Date.now()) / 1000);

    if (document.visibilityState === 'hidden') {
      schedulePush(remaining);
      if (remaining > 0 && isNativeAndroid()) {
        scheduleNativeRestAlarm(
          restEndTimeRef.current,
          'Rest Complete',
          `Time for your next set on ${workout.focus}!`,
        );
        updateNativeWorkoutBanner(workout.focus, startTime.current, restEndTimeRef.current);
      }
      return;
    }

    // Became visible — the page interval owns the rest of the countdown again.
    cancelPush();
    if (remaining <= 0) {
      clearInterval(timerRef.current!);
      timerRef.current = null;
      restEndTimeRef.current = null;
      setRestTimer(null);
      try { localStorage.removeItem('zh-active-rest-timer'); } catch {}
      messageRestTimerSW({ type: 'CANCEL_REST_TIMER' });
      if (isNativeAndroid()) {
        cancelNativeRestAlarm();
        updateNativeWorkoutBanner(workout.focus, startTime.current, 0);
      }
    }
  }

  document.addEventListener('visibilitychange', onVisibilityChange);
  return () => document.removeEventListener('visibilitychange', onVisibilityChange);
}, [workout.focus]);

  // Ask for permission and register a Web Push subscription so the server can
  // deliver the rest-complete notification even after the SW is frozen/killed
  // (the only reliable path for rests longer than ~2 min on Android Chrome).
  useEffect(() => {
    let cancelled = false;
    async function setupPush() {
      if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) return;
      if (Notification.permission === 'default') {
        await Notification.requestPermission().catch(() => {});
      }
      if (Notification.permission !== 'granted') return;
      const vapid = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      if (!vapid) return;
      try {
        const reg = await navigator.serviceWorker.ready;
        const sub =
          (await reg.pushManager.getSubscription()) ??
          (await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(vapid),
          }));
        if (cancelled) return;
        await fetch('/api/push/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(sub),
        });
      } catch (e) {
        // No push (e.g. permission denied or unsupported) — local SW timer still
        // covers short rests.
      }
    }
    setupPush();
    return () => { cancelled = true; };
  }, []);

  // Server-scheduled push: armed only while the app is backgrounded mid-rest
  // (so a foreground rest never produces a notification), cancelled on return.
  function schedulePush(remainingSecs: number) {
    if (remainingSecs <= 0) return;
    fetch('/api/push/schedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ durationSecs: remainingSecs }),
      keepalive: true,
    }).catch(() => {});
  }
  function cancelPush() {
    fetch('/api/push/cancel', { method: 'POST', keepalive: true }).catch(() => {});
  }

  function startRestTimer(secs: number, customEndTime?: number) {
    if (timerRef.current) clearInterval(timerRef.current);
    const endTime = customEndTime ?? (Date.now() + secs * 1000);
    restEndTimeRef.current = endTime;
    setRestTarget(secs);
    const remainingNow = Math.max(0, Math.round((endTime - Date.now()) / 1000));
    setRestTimer(remainingNow);

    try {
      localStorage.setItem('zh-active-rest-timer', JSON.stringify({
        endTime,
        targetSecs: secs,
        workoutId: workout.id,
      }));
    } catch {}

    if (!customEndTime) {
      // The SW fires the notification at endTime even if this page is frozen.
      messageRestTimerSW({ type: 'START_REST_TIMER', endTime });
      // Arm the server push NOW rather than waiting until the app is backgrounded.
      // Android can freeze the page during the switch away, losing the scheduling
      // request entirely — which showed up as rest notifications that fired only
      // sometimes. Queuing it up front means the safety net is already in place;
      // it's cancelled if the rest finishes while the app is in the foreground.
      schedulePush(secs);
    }

    if (isNativeAndroid() && endTime > Date.now()) {
      scheduleNativeRestAlarm(endTime, 'Rest Complete', `Time for your next set on ${workout.focus}!`);
      updateNativeWorkoutBanner(workout.focus, startTime.current, endTime);
    }

    timerRef.current = setInterval(() => {
      const remaining = Math.round((restEndTimeRef.current! - Date.now()) / 1000);
      if (remaining <= 0) {
        clearInterval(timerRef.current!);
        timerRef.current = null;
        restEndTimeRef.current = null;
        setRestTimer(null);
        try { localStorage.removeItem('zh-active-rest-timer'); } catch {}
        if (isNativeAndroid()) {
          updateNativeWorkoutBanner(workout.focus, startTime.current, 0);
        }
        // Only suppress the notification if the app is genuinely in the
        // foreground. A backgrounded tab's interval is throttled (not frozen),
        // so it can tick late while hidden — cancelling here would kill the
        // very notification we want to deliver.
        if (document.visibilityState === 'visible') {
          messageRestTimerSW({ type: 'CANCEL_REST_TIMER' });
          // Also cancel the QStash-scheduled server push. Without this the
          // local SW notification is suppressed but the server push still
          // lands, buzzing while the user is looking at the workout.
          cancelPush();
          if (isNativeAndroid()) {
            cancelNativeRestAlarm();
          }
        }
      } else {
        setRestTimer(remaining);
      }
    }, 1000);
  }

  function stopRestTimer() {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    restEndTimeRef.current = null;
    setRestTimer(null);
    try { localStorage.removeItem('zh-active-rest-timer'); } catch {}
    messageRestTimerSW({ type: 'CANCEL_REST_TIMER' });
    cancelPush();
    if (isNativeAndroid()) {
      cancelNativeRestAlarm();
      updateNativeWorkoutBanner(workout.focus, startTime.current, 0);
    }
  }

  function getInput(exerciseId: string, history: PlannedExercise['history'], side?: string) {
  const key = side ? `${exerciseId}-${side}` : exerciseId;
  if (inputs[key]) return inputs[key];
  return { weight: history ? String(history.lastWeight) : '', reps: '', rir: '', isWarmup: false };
}

function updateInput(exerciseId: string, field: string, value: string | boolean, side?: string) {
  const key = side ? `${exerciseId}-${side}` : exerciseId;
  // Seed the base from the exercise's real history so the pre-populated weight
  // isn't wiped when the first edit is to reps/RIR (prev[key] doesn't exist yet).
  const history = exMap[exerciseId]?.history ?? null;
  setInputs((prev) => ({
    ...prev,
    [key]: { ...getInput(exerciseId, history, side), ...prev[key], [field]: value },
  }));
}

  // ── Stopwatch (time-based exercises) ────────────────────────────────────
  const [stopwatchTick, setStopwatchTick] = useState(0);

  useEffect(() => {
    const anyRunning = Object.values(stopwatches).some((s) => s.running);
    if (!anyRunning) return;
    const interval = setInterval(() => setStopwatchTick((t) => t + 1), 1000);
    return () => clearInterval(interval);
  }, [stopwatches]);

  function getStopwatchSeconds(key: string): number {
    const sw = stopwatches[key];
    if (!sw) return 0;
    if (sw.running && sw.startedAt) {
      return sw.elapsedSec + Math.floor((Date.now() - sw.startedAt) / 1000);
    }
    return sw.elapsedSec;
  }

  function toggleStopwatch(key: string) {
    setStopwatches((prev) => {
      const sw = prev[key] ?? { running: false, elapsedSec: 0, startedAt: null };
      if (sw.running) {
        const elapsed = sw.elapsedSec + Math.floor((Date.now() - (sw.startedAt ?? Date.now())) / 1000);
        return { ...prev, [key]: { running: false, elapsedSec: elapsed, startedAt: null } };
      }
      return { ...prev, [key]: { running: true, elapsedSec: sw.elapsedSec, startedAt: Date.now() } };
    });
  }

  function resetStopwatch(key: string) {
    setStopwatches((prev) => ({ ...prev, [key]: { running: false, elapsedSec: 0, startedAt: null } }));
  }

  function formatDuration(totalSec: number): string {
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  function formatSetDisplay(weight: number, reps: number | null, rir: number, durationSeconds?: number | null): string {
    if (durationSeconds != null && durationSeconds > 0) {
      return weight > 0 ? `${weight}lbs, ${formatDuration(durationSeconds)}` : formatDuration(durationSeconds);
    }
    return `${weight}lbs × ${reps} @ ${rir} RIR`;
  }

  function getMode(exerciseId: string): SetMode {
    return setModes[exerciseId] ?? 'STRAIGHT';
  }

  function setMode(exerciseId: string, mode: SetMode) {
    setSetModes((prev) => ({ ...prev, [exerciseId]: mode }));
    setSupersetPartners((prev) => ({ ...prev, [exerciseId]: null }));
    setMyorepPhase((prev) => ({ ...prev, [exerciseId]: 'activation' }));
    setDropPhase((prev) => ({ ...prev, [exerciseId]: false }));
  }

  // ── Reorder ──────────────────────────────────────────────────────────────

  // When an unstarted exercise is moved to a different slot, re-resolve its
  // position-aware history for the new slot so the reference & prefilled weight
  // reflect what the lifter actually did at that position (e.g. moving dips from
  // slot 5 up to slot 2 pulls the fresh slot-2 weight instead of stale slot-5).
  function refreshHistoryForSlot(exId: string, newSlot: number) {
    if (loggedSets.some((s) => s.exerciseId === exId)) return;
    const prevEx = activeExercises.find((e) => e.exerciseId === exId);
    const oldLastWeight = prevEx?.history?.lastWeight != null ? String(prevEx.history.lastWeight) : '';
    void (async () => {
      const fetched = await getExerciseHistory(exId, profileId, newSlot);
      if (!fetched) return;
      const history = {
        lastWeight: fetched.lastWeight,
        lastReps: fetched.lastReps,
        lastRir: fetched.lastRir,
        lastDate: String(fetched.lastDate),
        lastExecutionOrder: fetched.lastExecutionOrder,
        prevWeight: fetched.prevWeight,
        topLoad: fetched.topLoad,
        prevTopLoad: fetched.prevTopLoad,
        samePosition: fetched.samePosition,
        slotDelta: fetched.slotDelta,
        skippedNewerCount: fetched.skippedNewerCount,
        allSets: fetched.allSets.map((s) => ({
          weight: s.weight, reps: s.reps, rir: s.rir, durationSeconds: s.durationSeconds,
        })),
      };
      setActiveExercises((prev) => prev.map((e) =>
        e.exerciseId === exId ? { ...e, history } : e
      ));
      // Update pre-filled weight if the user hasn't manually typed a different value.
      const newWeight = String(fetched.lastWeight);
      if (newWeight !== oldLastWeight) {
        setInputs((prev) => {
          const cur = prev[exId];
          if (cur && cur.weight !== '' && cur.weight !== oldLastWeight) return prev;
          return {
            ...prev,
            [exId]: { ...(cur ?? { reps: '', rir: '', isWarmup: false }), weight: newWeight },
          };
        });
      }
    })();
  }

  function moveUp(exId: string) {
    let movedTo: number | null = null;
    setExerciseOrder((prev) => {
      const i = prev.indexOf(exId);
      if (i <= 0) return prev;
      const next = [...prev];
      [next[i - 1], next[i]] = [next[i], next[i - 1]];
      movedTo = i - 1;
      return next;
    });
    if (movedTo !== null) refreshHistoryForSlot(exId, movedTo);
  }

  function moveDown(exId: string) {
    let movedTo: number | null = null;
    setExerciseOrder((prev) => {
      const i = prev.indexOf(exId);
      if (i >= prev.length - 1) return prev;
      const next = [...prev];
      [next[i], next[i + 1]] = [next[i + 1], next[i]];
      movedTo = i + 1;
      return next;
    });
    if (movedTo !== null) refreshHistoryForSlot(exId, movedTo);
  }

  // ── Drag-to-reorder (pointer-based; works on touch + mouse) ────────────────
  // Grab the grip handle; the card lifts and follows the finger while an emerald
  // indicator shows where it will drop. The reorder is committed on release
  // (deferred), so the list doesn't reflow under the finger mid-drag. Completed
  // (green) cards can't be dragged and nothing can be dropped above them — the
  // workflow completes top-to-bottom.
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const draggingRef = useRef<string | null>(null);
  const dragOverIndexRef = useRef<number | null>(null);
  const dragStartYRef = useRef(0);
  const draggedElRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const exerciseOrderRef = useRef(exerciseOrder);
  useEffect(() => { exerciseOrderRef.current = exerciseOrder; }, [exerciseOrder]);

  // Index just past the last completed card — nothing incomplete may drop above
  // it. Read from the DOM (data-complete) so we don't duplicate the (nontrivial)
  // completion math that lives in the render loop.
  function completedFloor(ids: string[]): number {
    let floor = 0;
    ids.forEach((id, i) => {
      if (cardRefs.current[id]?.dataset.complete === 'true') floor = i + 1;
    });
    return floor;
  }

  function handleDragStart(e: React.PointerEvent, exId: string) {
    // Completed cards are locked.
    if (cardRefs.current[exId]?.dataset.complete === 'true') return;
    e.preventDefault();
    draggingRef.current = exId;
    setDraggingId(exId);
    const startIndex = exerciseOrderRef.current.indexOf(exId);
    dragOverIndexRef.current = startIndex;
    setDragOverIndex(startIndex);
    dragStartYRef.current = e.clientY;
    draggedElRef.current = cardRefs.current[exId];
    // Collapse any open card so all rows are short and easy to drop between.
    setExpandedExercise(null);
    try { (e.target as HTMLElement).setPointerCapture(e.pointerId); } catch {}
  }

  function handleDragMove(e: React.PointerEvent) {
    const id = draggingRef.current;
    if (!id) return;
    const ids = exerciseOrderRef.current;
    // Card follows the finger (imperative transform → no re-render per move).
    const dy = e.clientY - dragStartYRef.current;
    if (draggedElRef.current) {
      draggedElRef.current.style.transform = `translateY(${dy}px) scale(1.02)`;
    }
    // Drop index = number of *other* cards whose midpoint sits above the pointer.
    let target = 0;
    ids.forEach((otherId) => {
      if (otherId === id) return;
      const el = cardRefs.current[otherId];
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (e.clientY > r.top + r.height / 2) target += 1;
    });
    target = Math.max(target, completedFloor(ids));
    if (target !== dragOverIndexRef.current) {
      dragOverIndexRef.current = target;
      setDragOverIndex(target);
    }
  }

  function handleDragEnd(e: React.PointerEvent) {
    const id = draggingRef.current;
    if (!id) return;
    try { (e.target as HTMLElement).releasePointerCapture(e.pointerId); } catch {}
    if (draggedElRef.current) draggedElRef.current.style.transform = '';
    const ids = exerciseOrderRef.current;
    const from = ids.indexOf(id);
    const target = dragOverIndexRef.current;
    if (from !== -1 && target != null && target !== from) {
      const next = ids.filter((x) => x !== id);
      next.splice(target, 0, id);
      setExerciseOrder(next);
      refreshHistoryForSlot(id, target);
    }
    draggingRef.current = null;
    draggedElRef.current = null;
    dragOverIndexRef.current = null;
    setDraggingId(null);
    setDragOverIndex(null);
  }

  // Where to render the drop indicator: just before this exId (or at the end).
  const dragReduced = draggingId ? exerciseOrder.filter((x) => x !== draggingId) : [];
  const dropBeforeId = draggingId && dragOverIndex != null && dragOverIndex < dragReduced.length
    ? dragReduced[dragOverIndex] : null;
  const dropAtEnd = draggingId != null && dragOverIndex != null && dragOverIndex >= dragReduced.length;

  // ── Log set helpers ──────────────────────────────────────────────────────

  function doLogSet(params: {
    exerciseId: string;
    weight: number;
    reps: number;
    rir: number;
    isWarmup: boolean;
    setType: string;
    setGroupId: string | null;
    restSecs: number;
    side?: string | null;
    assistanceWeightLbs?: number | null;
    bodyweightLbs?: number | null;
    durationSeconds?: number | null;
    skipTimer?: boolean;
  }) {
    // Guard against double-taps: ignore calls within 300ms for the same
    // exercise + side combination. Keying on side (not just exerciseId) lets
    // programmatic L+R calls in the same superset handler fire without conflict,
    // while still catching a human tapping the same button twice.
    const now = Date.now();
    const debounceKey = `${params.exerciseId}-${params.side ?? ''}`;
    if (now - (lastLoggedAt.current[debounceKey] ?? 0) < 300) return false;
    lastLoggedAt.current[debounceKey] = now;

    const targetEx = exMap[params.exerciseId] ?? Object.values(supersetPartners).find((p) => p?.id === params.exerciseId);
    const resolvedAssist = params.assistanceWeightLbs !== undefined
      ? params.assistanceWeightLbs
      : (targetEx?.isAssisted ? params.weight : null);
    const resolvedBw = params.bodyweightLbs !== undefined
      ? params.bodyweightLbs
      : ((targetEx?.isAssisted || targetEx?.isBodyweight) ? currentBodyweight : null);

    // Catch out-of-range values before the optimistic insert, so a typo never
    // flashes into the list and then vanishes. The server re-checks regardless.
    const invalid = validateSet({
      weightLbs: params.weight,
      reps: params.reps,
      rir: params.rir,
      durationSeconds: params.durationSeconds ?? null,
      assistanceWeightLbs: resolvedAssist,
      bodyweightLbs: resolvedBw,
    });
    if (invalid) { alert(invalid); return false; }

    const execOrder = exerciseOrder.indexOf(params.exerciseId);
    const tempId = `opt-${generateGroupId()}`;

    setLoggedSets((prev) => [...prev, {
      id: tempId,
      exerciseId: params.exerciseId,
      weightLbs: params.weight,
      reps: params.reps,
      rir: params.rir,
      durationSeconds: params.durationSeconds ?? null,
      isWarmup: params.isWarmup,
      executionOrder: execOrder >= 0 ? execOrder : 0,
      setType: params.setType,
      setGroupId: params.setGroupId,
      side: params.side ?? null,
    }]);
    // Between-sets rest check, before the rest timer restarts the clock.
    // Only for straight-style working sets: drop sets and myo-reps are SUPPOSED
    // to be short-rested with collapsing reps, so nudging there is nonsense.
    if (trainingState === 'NORMAL' && !params.isWarmup && countsForRepRange(params.setType) && params.setType !== 'SUPERSET_B') {
      const priorStraight = loggedSets.filter(
        (st) => st.exerciseId === params.exerciseId && !st.isWarmup && countsForRepRange(st.setType),
      );
      const ex = exMap[params.exerciseId];
      const prevAt = lastSetAtRef.current[params.exerciseId];
      const first = priorStraight[0];
      if (first?.reps != null && prevAt != null) {
        const shape = {
          isAssisted: ex?.isAssisted,
          isBodyweight: ex?.isBodyweight,
          weightIsPerSide: ex?.weightIsPerSide,
        };
        const verdict = assessRestDropoff({
          firstSetReps: first.reps,
          firstSetWeightLbs: first.weightLbs,
          currentSetReps: params.reps,
          currentSetWeightLbs: params.weight,
          setNumber: priorStraight.length + 1,
          actualRestSecs: (now - prevAt) / 1000,
          plannedRestSecs: params.restSecs,
          targetRepMin: ex?.targetRepMin,
          targetRepMax: ex?.targetRepMax,
          shape,
          bodyweightLbs: currentBodyweight,
          firstAssistanceWeightLbs: ex?.isAssisted ? first.weightLbs : null,
          currentAssistanceWeightLbs: resolvedAssist,
        });
        if (verdict.steep) showRestToast(verdict.message);
      }
      lastSetAtRef.current[params.exerciseId] = now;
    }

    if (!params.isWarmup && !params.skipTimer) startRestTimer(params.restSecs);

    // Guard #1: increment pending count so Finish is blocked until this resolves
    pendingLogs.current += 1;

    logSet({
      workoutId: workout.id,
      exerciseId: params.exerciseId,
      weightLbs: params.weight,
      reps: params.reps,
      rir: params.rir,
      isWarmup: params.isWarmup,
      executionOrder: execOrder >= 0 ? execOrder : 0,
      setType: params.setType,
      setGroupId: params.setGroupId,
      side: params.side ?? null,
      assistanceWeightLbs: resolvedAssist,
      bodyweightLbs: resolvedBw,
      durationSeconds: params.durationSeconds ?? null,
    }).then((result) => {
      pendingLogs.current -= 1;
      if (result.success && result.setId) {
        if (cancelledTempIds.current.has(tempId)) {
          // User deleted while in flight — clean up the now-orphaned DB row
          cancelledTempIds.current.delete(tempId);
          deleteSet(result.setId);
        } else {
          setLoggedSets((prev) => prev.map((s) => s.id === tempId ? { ...s, id: result.setId! } : s));
        }
      } else {
        setLoggedSets((prev) => prev.filter((s) => s.id !== tempId));
        // A rejected set is usually out-of-range input, not a network problem —
        // say which so the fix is obvious.
        alert(result.error ?? 'Failed to save set — check your connection and try again.');
      }
    }).catch(() => {
      // Network error or server throw — roll back and unblock Finish Workout
      pendingLogs.current -= 1;
      setLoggedSets((prev) => prev.filter((s) => s.id !== tempId));
      alert('Failed to save set — check your connection and try again.');
    });

    return true;
  }

  // ── Straight set ─────────────────────────────────────────────────────────

  async function handleLogStraightSet(ex: PlannedExercise) {
    const currentSide = ex.isUnilateral ? (unilateralPhase[ex.exerciseId] ?? 'LEFT') : null;
    const input = getInput(ex.exerciseId, ex.history, currentSide ?? undefined);
    let rir = parseFloat(input.rir);

    let weight: number;
    let reps: number;
    let durationSeconds: number | null = null;

    if (ex.isTimeBased) {
      const swKey = currentSide ? `${ex.exerciseId}-${currentSide}` : ex.exerciseId;
      durationSeconds = getStopwatchSeconds(swKey);
      if (durationSeconds <= 0) return alert('Start and stop the timer to record a duration.');
      weight = input.weight ? parseFloat(input.weight) : 0;
      if (isNaN(weight)) weight = 0;
      // Stored as 0 (reps column is non-nullable); time-based sets are identified
      // by durationSeconds in history/chart/progression logic, not by reps.
      reps = 0;
      rir = 0;
    } else {
      weight = parseFloat(input.weight);
      reps = parseInt(input.reps);
      if (isNaN(weight) || isNaN(reps) || isNaN(rir)) return alert('Fill in weight, reps, and RIR.');
    }

    const ok = await doLogSet({
      exerciseId: ex.exerciseId,
      weight, reps, rir,
      durationSeconds,
      isWarmup: input.isWarmup,
      setType: 'STRAIGHT',
      setGroupId: null,
      restSecs: ex.restTimerSecs,
      side: currentSide,
      skipTimer: ex.isUnilateral && !unilateralPendingSide[ex.exerciseId],
      assistanceWeightLbs: ex.isAssisted ? weight : null,
      bodyweightLbs: (ex.isAssisted || ex.isBodyweight) ? currentBodyweight : null,
    });
    if (ok && ex.isTimeBased) {
      const swKey = currentSide ? `${ex.exerciseId}-${currentSide}` : ex.exerciseId;
      resetStopwatch(swKey);
    }

    if (ok) {
      if (ex.isUnilateral) {
        if (!unilateralPendingSide[ex.exerciseId]) {
          // First side logged — mark as pending, switch to other side, no timer
          const nextSide = currentSide === 'LEFT' ? 'RIGHT' : 'LEFT';
          updateInput(ex.exerciseId, 'weight', input.weight, nextSide);
          setUnilateralPhase((prev) => ({ ...prev, [ex.exerciseId]: nextSide }));
          setUnilateralPendingSide((prev) => ({ ...prev, [ex.exerciseId]: currentSide! }));
        } else {
          // Second side logged — clear pending, reset to LEFT, start timer
          setUnilateralPhase((prev) => ({ ...prev, [ex.exerciseId]: 'LEFT' }));
          setUnilateralPendingSide((prev) => { const n = { ...prev }; delete n[ex.exerciseId]; return n; });
          startRestTimer(ex.restTimerSecs);
        }
      } else {
        setInputs((prev) => ({
          ...prev,
          [ex.exerciseId]: { ...prev[ex.exerciseId], weight: input.weight, reps: '', rir: '', isWarmup: false },
        }));
      }
      setFlashingExercise(ex.exerciseId);
      setTimeout(() => setFlashingExercise(null), 600);
    }
  }

  // ── Superset ─────────────────────────────────────────────────────────────

  async function handleSearchSupersetPartner(ex: PlannedExercise) {
    setShowPartnerSearch((prev) => ({ ...prev, [ex.exerciseId]: true }));
    const result = await getSubstituteExercises(ex.exerciseId, ex.primaryMuscle, ex.movementPattern);
    setPartnerSubstitutes((prev) => ({ ...prev, [ex.exerciseId]: result.substitutes ?? [] }));
  }

  function handleSelectSupersetPartner(exerciseId: string, partner: Substitute) {
    setSupersetPartners((prev) => ({ ...prev, [exerciseId]: partner }));
    setShowPartnerSearch((prev) => ({ ...prev, [exerciseId]: false }));
  }

  async function handleLogSupersetPair(ex: PlannedExercise) {
    const partner = supersetPartners[ex.exerciseId];
    if (!partner) return alert('Select a superset partner first.');

    const inputA = getInput(ex.exerciseId, ex.history);
    const inputB = supersetInputs[ex.exerciseId] ?? { weight: '', reps: '', rir: '' };

    const wA = parseFloat(inputA.weight), rA = parseInt(inputA.reps), rirA = parseFloat(inputA.rir);
    const wB = parseFloat(inputB.weight), rB = parseInt(inputB.reps), rirB = parseFloat(inputB.rir);
    const sideA = exMap[ex.exerciseId]?.isUnilateral ? (unilateralPhase[ex.exerciseId] ?? 'LEFT') : null;
    // Use the partner's own flag — a partner pulled from substitutes isn't in exMap.
    const sideB = partner && partner.isUnilateral ? (unilateralPhase[partner.id] ?? 'LEFT') : null;

    const groupId = generateGroupId();
    const isSameMuscle = ex.primaryMuscle === partner.primaryMuscle;

    if (partner.isUnilateral) {
      const bLeftKey = `${ex.exerciseId}-B-LEFT`;
      const bRightKey = `${ex.exerciseId}-B-RIGHT`;
      const inputBLeft = supersetInputs[bLeftKey] ?? { weight: '', reps: '', rir: '' };
      const inputBRight = supersetInputs[bRightKey] ?? { weight: '', reps: '', rir: '' };
      const wBL = parseFloat(inputBLeft.weight), rBL = parseInt(inputBLeft.reps), rirBL = parseFloat(inputBLeft.rir);
      const wBR = parseFloat(inputBRight.weight), rBR = parseInt(inputBRight.reps), rirBR = parseFloat(inputBRight.rir);

      if (ex.isUnilateral) {
        const aLeftInput = getInput(ex.exerciseId, ex.history, 'LEFT');
        const aRightInput = getInput(ex.exerciseId, ex.history, 'RIGHT');
        const wAL = parseFloat(aLeftInput.weight), rAL = parseInt(aLeftInput.reps), rirAL = parseFloat(aLeftInput.rir);
        const wAR = parseFloat(aRightInput.weight), rAR = parseInt(aRightInput.reps), rirAR = parseFloat(aRightInput.rir);
        if (isNaN(wAL) || isNaN(rAL) || isNaN(rirAL) || isNaN(wAR) || isNaN(rAR) || isNaN(rirAR) || isNaN(wBL) || isNaN(rBL) || isNaN(rirBL) || isNaN(wBR) || isNaN(rBR) || isNaN(rirBR)) {
          return alert('Fill in weight, reps, and RIR for all inputs.');
        }
        await doLogSet({ exerciseId: ex.exerciseId, weight: wAL, reps: rAL, rir: rirAL, isWarmup: false, setType: 'SUPERSET_A', setGroupId: groupId, restSecs: ex.restTimerSecs, side: 'LEFT' });
        await doLogSet({ exerciseId: ex.exerciseId, weight: wAR, reps: rAR, rir: rirAR, isWarmup: false, setType: 'SUPERSET_A', setGroupId: groupId, restSecs: ex.restTimerSecs, side: 'RIGHT' });
        updateInput(ex.exerciseId, 'reps', '', 'LEFT');
        updateInput(ex.exerciseId, 'rir', '', 'LEFT');
        updateInput(ex.exerciseId, 'reps', '', 'RIGHT');
        updateInput(ex.exerciseId, 'rir', '', 'RIGHT');
      } else {
        if (isNaN(wA) || isNaN(rA) || isNaN(rirA) || isNaN(wBL) || isNaN(rBL) || isNaN(rirBL) || isNaN(wBR) || isNaN(rBR) || isNaN(rirBR)) {
          return alert('Fill in weight, reps, and RIR for all inputs.');
        }
        await doLogSet({ exerciseId: ex.exerciseId, weight: wA, reps: rA, rir: rirA, isWarmup: false, setType: 'SUPERSET_A', setGroupId: groupId, restSecs: ex.restTimerSecs, side: sideA });
        setInputs((prev) => ({ ...prev, [ex.exerciseId]: { ...prev[ex.exerciseId], reps: '', rir: '' } }));
      }
      await doLogSet({ exerciseId: partner.id, weight: wBL, reps: rBL, rir: rirBL, isWarmup: false, setType: 'SUPERSET_B', setGroupId: groupId, restSecs: ex.restTimerSecs, side: 'LEFT' });
      await doLogSet({ exerciseId: partner.id, weight: wBR, reps: rBR, rir: rirBR, isWarmup: false, setType: 'SUPERSET_B', setGroupId: groupId, restSecs: ex.restTimerSecs, side: 'RIGHT' });
      setSupersetInputs((prev) => ({ ...prev, [bLeftKey]: { weight: inputBLeft.weight, reps: '', rir: '' }, [bRightKey]: { weight: inputBRight.weight, reps: '', rir: '' } }));
    } else {
      if (ex.isUnilateral) {
        const aLeftInput = getInput(ex.exerciseId, ex.history, 'LEFT');
        const aRightInput = getInput(ex.exerciseId, ex.history, 'RIGHT');
        const wAL = parseFloat(aLeftInput.weight), rAL = parseInt(aLeftInput.reps), rirAL = parseFloat(aLeftInput.rir);
        const wAR = parseFloat(aRightInput.weight), rAR = parseInt(aRightInput.reps), rirAR = parseFloat(aRightInput.rir);
        if (isNaN(wAL) || isNaN(rAL) || isNaN(rirAL) || isNaN(wAR) || isNaN(rAR) || isNaN(rirAR) || isNaN(wB) || isNaN(rB) || isNaN(rirB)) {
          return alert('Fill in weight, reps, and RIR for all inputs.');
        }
        await doLogSet({ exerciseId: ex.exerciseId, weight: wAL, reps: rAL, rir: rirAL, isWarmup: false, setType: 'SUPERSET_A', setGroupId: groupId, restSecs: ex.restTimerSecs, side: 'LEFT' });
        await doLogSet({ exerciseId: ex.exerciseId, weight: wAR, reps: rAR, rir: rirAR, isWarmup: false, setType: 'SUPERSET_A', setGroupId: groupId, restSecs: ex.restTimerSecs, side: 'RIGHT' });
        await doLogSet({ exerciseId: partner.id, weight: wB, reps: rB, rir: rirB, isWarmup: false, setType: 'SUPERSET_B', setGroupId: groupId, restSecs: ex.restTimerSecs, side: sideB });
        updateInput(ex.exerciseId, 'reps', '', 'LEFT');
        updateInput(ex.exerciseId, 'rir', '', 'LEFT');
        updateInput(ex.exerciseId, 'reps', '', 'RIGHT');
        updateInput(ex.exerciseId, 'rir', '', 'RIGHT');
        setSupersetInputs((prev) => ({ ...prev, [ex.exerciseId]: { weight: inputB.weight, reps: '', rir: '' } }));
      } else {
        if (isNaN(wA) || isNaN(rA) || isNaN(rirA) || isNaN(wB) || isNaN(rB) || isNaN(rirB)) {
          return alert('Fill in weight, reps, and RIR for both exercises.');
        }
        await doLogSet({ exerciseId: ex.exerciseId, weight: wA, reps: rA, rir: rirA, isWarmup: false, setType: 'SUPERSET_A', setGroupId: groupId, restSecs: ex.restTimerSecs, side: sideA });
        await doLogSet({ exerciseId: partner.id, weight: wB, reps: rB, rir: rirB, isWarmup: false, setType: 'SUPERSET_B', setGroupId: groupId, restSecs: ex.restTimerSecs, side: sideB });
        setInputs((prev) => ({ ...prev, [ex.exerciseId]: { ...prev[ex.exerciseId], reps: '', rir: '' } }));
        setSupersetInputs((prev) => ({ ...prev, [ex.exerciseId]: { weight: inputB.weight, reps: '', rir: '' } }));
      }
    }

    setFlashingExercise(ex.exerciseId);
    setTimeout(() => setFlashingExercise(null), 600);

    if (isSameMuscle) startRestTimer(ex.restTimerSecs * 1.5);
  }

  async function handleLogSupersetDrop(ex: PlannedExercise, groupId: string) {
    const partner = supersetPartners[ex.exerciseId];
    if (!partner) return;
    const d = supersetDropInputs[groupId] ?? { weightA: '', repsA: '', rirA: '', weightB: '', repsB: '', rirB: '' };
    const wA = parseFloat(d.weightA), rA = parseInt(d.repsA), rirA = parseFloat(d.rirA);
    const wB = parseFloat(d.weightB), rB = parseInt(d.repsB), rirB = parseFloat(d.rirB);
    if (isNaN(wA) || isNaN(rA) || isNaN(rirA) || isNaN(wB) || isNaN(rB) || isNaN(rirB)) {
      return alert('Fill in weight, reps, and RIR for both exercises.');
    }
    await doLogSet({ exerciseId: ex.exerciseId, weight: wA, reps: rA, rir: rirA, isWarmup: false, setType: 'SS_DROP_A', setGroupId: groupId, restSecs: 10 });
    await doLogSet({ exerciseId: partner.id, weight: wB, reps: rB, rir: rirB, isWarmup: false, setType: 'SS_DROP_B', setGroupId: groupId, restSecs: 10 });
    setSupersetDropInputs((prev) => ({ ...prev, [groupId]: { ...d, repsA: '', rirA: '', repsB: '', rirB: '' } }));
    setActiveSupersetPairDrop(null);
    setFlashingExercise(ex.exerciseId);
    setTimeout(() => setFlashingExercise(null), 600);
  }

  // ── Myo-reps ─────────────────────────────────────────────────────────────

  async function handleLogMyorep(ex: PlannedExercise) {
    const currentSide = ex.isUnilateral ? (unilateralPhase[ex.exerciseId] ?? 'LEFT') : null;
    const input = getInput(ex.exerciseId, ex.history, currentSide ?? undefined);
    const weight = parseFloat(input.weight);
    const reps = parseInt(input.reps);
    const rir = parseFloat(input.rir);
    if (isNaN(weight) || isNaN(reps) || isNaN(rir)) return alert('Fill in weight, reps, and RIR.');

    const phase = myorepPhase[ex.exerciseId] ?? 'activation';

    if (phase === 'activation') {
      const groupId = generateGroupId();
      setMyorepGroupIds((prev) => ({ ...prev, [ex.exerciseId]: groupId }));
      await doLogSet({ exerciseId: ex.exerciseId, weight, reps, rir, isWarmup: false, setType: 'MYOREP_ACTIVATION', setGroupId: groupId, restSecs: 25, side: currentSide });
      setMyorepPhase((prev) => ({ ...prev, [ex.exerciseId]: 'mini' }));
    } else {
      const groupId = myorepGroupIds[ex.exerciseId] ?? generateGroupId();
      await doLogSet({ exerciseId: ex.exerciseId, weight, reps, rir, isWarmup: false, setType: 'MYOREP_MINI', setGroupId: groupId, restSecs: 25, side: currentSide });
    }

    if (ex.isUnilateral) {
      const nextSide = currentSide === 'LEFT' ? 'RIGHT' : 'LEFT';
      updateInput(ex.exerciseId, 'weight', input.weight, nextSide);
      setUnilateralPhase((prev) => ({ ...prev, [ex.exerciseId]: nextSide }));
      if (nextSide === 'LEFT') startRestTimer(ex.restTimerSecs);
    } else {
      setInputs((prev) => ({ ...prev, [ex.exerciseId]: { ...prev[ex.exerciseId], reps: '', rir: '' } }));
    }
    setFlashingExercise(ex.exerciseId);
    setTimeout(() => setFlashingExercise(null), 600);
  }

  function handleEndMyorep(exerciseId: string) {
    setMyorepPhase((prev) => ({ ...prev, [exerciseId]: 'activation' }));
    setMyorepGroupIds((prev) => { const n = { ...prev }; delete n[exerciseId]; return n; });
  }

  // ── Drop sets ─────────────────────────────────────────────────────────────

  async function handleLogDropSet(ex: PlannedExercise) {
    const currentSide = ex.isUnilateral ? (unilateralPhase[ex.exerciseId] ?? 'LEFT') : null;
    const input = getInput(ex.exerciseId, ex.history, currentSide ?? undefined);
    const weight = parseFloat(input.weight);
    const reps = parseInt(input.reps);
    const rir = parseFloat(input.rir);
    if (isNaN(weight) || isNaN(reps) || isNaN(rir)) return alert('Fill in weight, reps, and RIR.');

    const isInDrop = dropPhase[ex.exerciseId] ?? false;

    if (!isInDrop) {
      const groupId = generateGroupId();
      setDropGroupIds((prev) => ({ ...prev, [ex.exerciseId]: groupId }));
      await doLogSet({ exerciseId: ex.exerciseId, weight, reps, rir, isWarmup: false, setType: 'DROPSET_PRIMARY', setGroupId: groupId, restSecs: 10, side: currentSide });
      setDropPhase((prev) => ({ ...prev, [ex.exerciseId]: true }));
    } else {
      const groupId = dropGroupIds[ex.exerciseId] ?? generateGroupId();
      await doLogSet({ exerciseId: ex.exerciseId, weight, reps, rir, isWarmup: false, setType: 'DROPSET_DROP', setGroupId: groupId, restSecs: 10, side: currentSide });
    }

    if (ex.isUnilateral) {
      const nextSide = currentSide === 'LEFT' ? 'RIGHT' : 'LEFT';
      updateInput(ex.exerciseId, 'weight', input.weight, nextSide);
      setUnilateralPhase((prev) => ({ ...prev, [ex.exerciseId]: nextSide }));
      if (nextSide === 'LEFT') startRestTimer(ex.restTimerSecs);
    } else {
      setInputs((prev) => ({ ...prev, [ex.exerciseId]: { ...prev[ex.exerciseId], weight: input.weight, reps: '', rir: '' } }));
    }
    setFlashingExercise(ex.exerciseId);
    setTimeout(() => setFlashingExercise(null), 600);
  }

  function handleEndDropSet(exerciseId: string) {
    setDropPhase((prev) => ({ ...prev, [exerciseId]: false }));
    setDropGroupIds((prev) => { const n = { ...prev }; delete n[exerciseId]; return n; });
    startRestTimer(exMap[exerciseId]?.restTimerSecs ?? 120);
  }

  async function handleInlineDrop(originalSetId: string, ex: PlannedExercise) {
    const dropInput = inlineDropInputs[originalSetId];
    if (!dropInput) return;

    const weight = parseFloat(dropInput.weight);
    const reps = parseInt(dropInput.reps);
    const rir = parseFloat(dropInput.rir);
    if (isNaN(weight) || isNaN(reps) || isNaN(rir)) return alert('Fill in weight, reps, and RIR for the drop.');

    const ok = await doLogSet({
      exerciseId: ex.exerciseId,
      weight, reps, rir,
      isWarmup: false,
      setType: 'DROPSET_DROP',
      setGroupId: originalSetId,
      restSecs: ex.restTimerSecs,
    });

    if (ok) {
      setInlineDropInputs((prev) => ({ ...prev, [originalSetId]: { weight: '', reps: '', rir: '' } }));
      setActiveDropForSet(null);
      setFlashingExercise(ex.exerciseId);
      setTimeout(() => setFlashingExercise(null), 600);
    }
  }

  // ── Swap ──────────────────────────────────────────────────────────────────

  async function handleOpenPivot(ex: PlannedExercise) {
    setPivotingExerciseId(ex.exerciseId);
    setLoadingSubstitutes(true);
    const result = await getSubstituteExercises(ex.exerciseId, ex.primaryMuscle, ex.movementPattern);
    setSubstitutes(result.substitutes ?? []);
    setLoadingSubstitutes(false);
  }

  async function handleConfirmSwap(originalEx: PlannedExercise, substitute: Substitute) {
    const seedConfig = { sets: originalEx.targetSets, repMin: originalEx.targetRepMin, repMax: originalEx.targetRepMax, rir: originalEx.targetRir, restTimerSecs: originalEx.restTimerSecs };
    const cfg = getAdHocConfig(substitute.id, seedConfig);

    setSwaps((prev) => [...prev, { originalId: originalEx.exerciseId, originalName: originalEx.exerciseName, replacement: substitute, config: cfg }]);
    setActiveExercises((prev) => prev.map((ex) =>
      ex.exerciseId === originalEx.exerciseId
        ? {
            ...ex,
            exerciseId: substitute.id,
            exerciseName: substitute.name,
            primaryMuscle: substitute.primaryMuscle,
            equipment: substitute.equipment,
            isUnilateral: substitute.isUnilateral,
            isTimeBased: substitute.isTimeBased ?? false,
            isBodyweight: substitute.isBodyweight,
            isAssisted: substitute.isAssisted,
            targetSets: cfg.sets,
            targetRepMin: cfg.repMin,
            targetRepMax: cfg.repMax,
            targetRir: cfg.rir,
            restTimerSecs: cfg.restTimerSecs,
            history: null
          }
        : ex
    ));
    // Update the order list too
    setExerciseOrder((prev) => prev.map((id) => id === originalEx.exerciseId ? substitute.id : id));
    setPivotingExerciseId(null);
    setSubstitutes([]);
    setExpandedExercise(substitute.id);
    setConfiguringId(null);

    // Backfill the substitute's own prior history so weight prefill and the
    // "last time" hints work after a swap (fetched async, patched in on arrival).
    const fetched = await getExerciseHistory(substitute.id, profileId, originalEx.plannedOrder);
    if (!fetched) return;
    const history = {
      lastWeight: fetched.lastWeight,
      lastReps: fetched.lastReps,
      lastRir: fetched.lastRir,
      lastDate: String(fetched.lastDate),
      lastExecutionOrder: fetched.lastExecutionOrder,
      prevWeight: fetched.prevWeight,
      topLoad: fetched.topLoad,
      prevTopLoad: fetched.prevTopLoad,
      samePosition: fetched.samePosition,
      slotDelta: fetched.slotDelta,
      skippedNewerCount: fetched.skippedNewerCount,
      allSets: fetched.allSets.map((s) => ({
        weight: s.weight, reps: s.reps, rir: s.rir, durationSeconds: s.durationSeconds,
      })),
    };
    setActiveExercises((prev) => prev.map((ex) =>
      ex.exerciseId === substitute.id ? { ...ex, history } : ex
    ));
  }

  function handleDeleteSet(setId: string) {
    setLoggedSets((prev) => prev.filter((s) => s.id !== setId));
    if (setId.startsWith('opt-')) {
      // Set is still in flight — register so doLogSet cleans up the DB row on confirmation
      cancelledTempIds.current.add(setId);
    } else {
      deleteSet(setId);
    }
  }

  // ── Finish (API route to avoid server action re-render) ──────────────────

  async function handleCancelWorkout() {
    const loggedCount = loggedSets.filter((s) => !s.isWarmup).length;
    const msg = loggedCount > 0
      ? `Discard this workout? The ${loggedCount} set${loggedCount === 1 ? '' : 's'} you logged will be deleted and it won't be saved.`
      : 'Discard this workout? It won\'t be saved.';
    if (!confirm(msg)) return;
    setIsSubmitting(true);
    stopRestTimer();
    try { localStorage.removeItem(STATE_KEY); } catch { /* ignore */ }
    const res = await cancelWorkout(workout.id);
    if (!res.success) {
      setIsSubmitting(false);
      alert(res.error || 'Could not cancel the workout.');
      return;
    }
    if (isNativeAndroid()) {
      stopNativeWorkoutBanner();
      cancelNativeRestAlarm();
    }
    router.push('/dashboard');
  }

  async function handleFinish() {
    setIsSubmitting(true);
    // Cancel any pending rest-timer notification so it can't fire after the
    // workout is already done.
    stopRestTimer();
    // Note: we intentionally keep the saved state (localStorage) on finish so a
    // "Reopen" (accidental completion) can restore swaps/modes/inputs. It's
    // cleared on Discard and keyed per workout id, so it can't leak into others.
    // Wait for any optimistic set saves still in flight so the DB is fully
    // up-to-date before finishWorkout queries it.
    if (pendingLogs.current > 0) {
      await new Promise<void>((resolve) => {
        const poll = setInterval(() => {
          if (pendingLogs.current === 0) { clearInterval(poll); resolve(); }
        }, 50);
      });
    }
    const durationMins = Math.max(1, Math.round((Date.now() - startTime.current) / 60000));
    try {
      const res = await fetch('/api/finish-workout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workoutId: workout.id, durationMins, removedExerciseIds, endedEarlyIds, swaps }),
      });
      const result = await res.json();
      if (result.success && result.summary) {
        if (isNativeAndroid()) {
          stopNativeWorkoutBanner();
          cancelNativeRestAlarm();
        }
        setSummary(result.summary);
      } else {
        alert('Failed to finish workout.');
        setIsSubmitting(false);
      }
    } catch {
      alert('Failed to finish workout.');
      setIsSubmitting(false);
    }
  }

  function getProgressionHint(ex: PlannedExercise, currentOrder: number) {
    if (!ex.history) return null;
    if (ex.isTimeBased) return null;
    const lastOrder = ex.history.lastExecutionOrder;
    const positionChanged = Math.abs(lastOrder - currentOrder) >= 2;
    if (ex.history.lastReps == null) return null;
    const hitTopOfRange = ex.history.lastReps >= ex.targetRepMax;
    const rirWasGood = ex.history.lastRir >= ex.targetRir;
    // Always keep the reference numbers visible — they're the thing you actually
    // need at the machine, and hiding them on a position change left the card
    // with no idea what you lifted last time.
    const ref = `Last: ${ex.history.lastReps} reps @ ${ex.history.lastWeight}lbs (${ex.history.lastRir} RIR)`;

    // The reference above is now drawn from the last session at a COMPARABLE
    // slot where one exists, so a position change no longer forces the app to
    // give up on comparing. It only caveats when no positional match was found.
    if (ex.history.samePosition === false && positionChanged) {
      return {
        type: 'context' as const,
        text: `${ref} · ${positionCaveat(ex.history.slotDelta ?? (currentOrder - lastOrder))}`,
      };
    }
    
    if (ex.history.samePosition === true && (ex.history.skippedNewerCount ?? 0) > 0) {
      const positionText = currentOrder <= 1 ? 'fresh' : `in this position (slot ${currentOrder + 1})`;
      return {
        type: 'context' as const,
        text: `${ref} · Last time you did this ${positionText}`,
      };
    }

    // A load drop last session means the top of the rep range was reached on a
    // LIGHTER weight — that's recovering ground, not new progress, so telling
    // the lifter to add weight would push them past where they actually are.
    // Compare EFFECTIVE load, not the number on the pin. On an assisted machine
    // a lower selection means less assistance — i.e. progress — so comparing raw
    // weights would read getting stronger as a regression and tell the lifter to
    // go back to an easier setting.
    // Compare the heaviest EFFECTIVE load touched in each session, not the best
    // set's weight. Going heavy on set 1, missing the rep range, then dropping
    // weight to hit it is autoregulation — the top-end load never moved, so it
    // must not read as a regression.
    const prevTop = ex.history.prevTopLoad ?? (ex.history.prevWeight != null ? effectiveOf(ex, ex.history.prevWeight) : null);
    const lastTop = ex.history.topLoad ?? effectiveOf(ex, ex.history.lastWeight);
    const prev = ex.history.prevWeight;
    if (prev != null && prevTop != null && lastTop < prevTop) {
      const backAtTop = hitTopOfRange && rirWasGood;
      return {
        type: 'context' as const,
        text: `${ref} · Load dropped from ${prev}lbs last time. ${
          backAtTop
            ? `Work back toward ${prev}lbs before adding.`
            : 'Rebuild here before pushing the weight up.'
        }`,
      };
    }

    if (hitTopOfRange && rirWasGood) {
      return {
        type: 'increase' as const,
        text: `Hit ${ex.history.lastReps} reps @ ${ex.history.lastWeight}lbs — ${ex.isAssisted ? 'ready to reduce assistance.' : 'ready to add weight.'}`,
      };
    }
    return { type: 'maintain' as const, text: ref };
  }

  // Convert between the weight you SELECT and the effective working load.
  // Assisted: select = the pin/stack; effective = bodyweight − pin (lighter =
  // MORE assistance = HIGHER pin). Bodyweight: select = added weight; effective
  // = bodyweight + added. Otherwise select === effective.
  function effectiveOf(ex: PlannedExercise, selectWeight: number): number {
    const bw = currentBodyweight;
    if (ex.isAssisted && bw != null) return bw - selectWeight;
    if (ex.isBodyweight && bw != null) return bw + selectWeight;
    return selectWeight;
  }
  function selectForEffective(ex: PlannedExercise, effective: number): number {
    const bw = currentBodyweight;
    if (ex.isAssisted && bw != null) return Math.max(0, bw - effective);
    if (ex.isBodyweight && bw != null) return Math.max(0, effective - bw);
    return effective;
  }
  const loadIsConverted = (ex: PlannedExercise) =>
    (ex.isAssisted || ex.isBodyweight) && currentBodyweight != null;

  function getWarmupSuggestions(ex: PlannedExercise, lastWeight: number, sessionIndex: number) {
    const round = (w: number) => Math.round(w / 2.5) * 2.5;
    const workingEff = effectiveOf(ex, lastWeight);
    // Suggestion is a % of the working EFFECTIVE load, then converted back to
    // the weight to actually select on the machine.
    const build = (pct: number, reps: number) => {
      const eff = (workingEff * pct) / 100;
      return { pct, weight: round(selectForEffective(ex, eff)), effective: round(eff), reps };
    };
    if (sessionIndex <= 1) return [build(40, 10), build(65, 5)];
    return [build(60, 5)];
  }

  // Suggested drop weight (~15% lighter effective) from the set being dropped.
  function getDropSuggestion(ex: PlannedExercise, lastStraightWeight: number): number {
    const round = (w: number) => Math.round(w / 2.5) * 2.5;
    return round(selectForEffective(ex, effectiveOf(ex, lastStraightWeight) * 0.85));
  }

  // ── Summary screen ────────────────────────────────────────────────────────
    const supersetPartnerOf = Object.entries(supersetPartners).reduce((acc, [sourceId, p]) => {
      if (p) acc[p.id] = sourceId;
      return acc;
    }, {} as Record<string, string>);
    
  if (summary) {
    const improved = summary.exerciseSummaries.filter((e) => e.progressionFlag === 'improved').length;
    const maintained = summary.exerciseSummaries.filter((e) => e.progressionFlag === 'maintained').length;
    const declined = summary.exerciseSummaries.filter((e) => e.progressionFlag === 'declined').length;
    const contextChange = summary.exerciseSummaries.filter((e) => e.progressionFlag === 'context_change').length;
    const notCompared = summary.exerciseSummaries.filter((e) => e.progressionFlag === 'not_compared').length;
    const skipped = summary.exerciseSummaries.filter((e) => e.status === 'skipped').length;

    let grade = '', gradeColor = '';
    if (declined === 0 && improved > 0) { grade = 'Strong session'; gradeColor = 'text-emerald-400'; }
    else if (declined === 0) { grade = 'Solid session — held your numbers'; gradeColor = 'text-zinc-200'; }
    else if (declined <= 1) { grade = 'Good session — minor dips noted'; gradeColor = 'text-yellow-400'; }
    else { grade = 'Tough session'; gradeColor = 'text-red-400'; }

    return (
      <div className="mx-auto max-w-2xl space-y-8 p-6 md:p-12">
        <header className="border-b border-zinc-800 pb-6">
          <h1 className="text-3xl font-bold text-white">Session Complete</h1>
          <p className="mt-1 text-zinc-400">{summary.durationMins} mins · {summary.totalSets} working sets</p>
        </header>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-6">
          <p className={`text-xl font-bold ${gradeColor}`}>{grade}</p>
          <div className="mt-3 flex flex-wrap gap-4 text-sm">
            {improved > 0 && <span className="text-emerald-400">↑ {improved} improved</span>}
            {maintained > 0 && <span className="text-zinc-400">→ {maintained} maintained</span>}
            {declined > 0 && <span className="text-red-400">↓ {declined} declined</span>}
            {contextChange > 0 && <span className="text-yellow-400">⇄ {contextChange} position change</span>}
            {notCompared > 0 && <span className="text-zinc-400">— {notCompared} not compared</span>}
            {skipped > 0 && <span className="text-zinc-600">○ {skipped} skipped</span>}
          </div>
        </div>

        {swaps.length > 0 && (
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
            <p className="mb-2 text-sm font-medium text-zinc-400">Exercise Swaps</p>
            <div className="space-y-1">
              {swaps.map((swap, i) => (
                <div key={i} className="flex items-center gap-2 text-xs text-zinc-500">
                  <span className="text-red-400/70 line-through">{swap.originalName}</span>
                  <span>→</span>
                  <span className="text-emerald-400">{swap.replacement.name}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {summary.deloadRecommended && (
          <div className="rounded-xl border border-yellow-700 bg-yellow-900/20 p-4">
            <p className="font-semibold text-yellow-400">Deload Recommended</p>
            <p className="mt-1 text-sm text-yellow-300/70">
              Multiple unexplained performance declines detected. Consider a <Tooltip definition={GLOSSARY.deload}>deload</Tooltip> week — reduce load by 40–50%, cut volume by half, keep <Tooltip definition={GLOSSARY.RIR}>RIR</Tooltip> high.
            </p>
          </div>
        )}

        {(summary.suggestedSwaps?.length ?? 0) > 0 && (
          <div className="rounded-xl border border-emerald-700 bg-emerald-900/20 p-4">
            <p className="font-semibold text-emerald-400">Update Routine?</p>
            <p className="mt-1 text-sm text-emerald-300/70 mb-3">
              You've consistently swapped these exercises for the past few workouts. Would you like to update the routine permanently?
            </p>
            <div className="space-y-2">
              {summary.suggestedSwaps!.map((s: any, i: number) => (
                <div key={i} className="flex flex-col gap-2 rounded-lg bg-emerald-950/40 p-3">
                  <div className="flex items-center gap-2 text-sm text-emerald-100">
                    <span className="line-through text-zinc-500">{s.originalName}</span>
                    <span>→</span>
                    <span className="font-medium">{s.replacement.name}</span>
                  </div>
                  <button 
                    onClick={async (e) => {
                      const btn = e.currentTarget;
                      btn.disabled = true;
                      btn.textContent = 'Updating...';
                      const { applyConsistentSwap } = await import('../../actions/routine');
                      const res = await applyConsistentSwap(workout.routineId!, s.originalId, s.replacement.id, s.config);
                      if (res.success) {
                        btn.textContent = 'Routine Updated ✓';
                        btn.className = 'w-full rounded bg-emerald-800/50 py-1.5 text-xs font-semibold text-emerald-300';
                      } else {
                        btn.textContent = 'Update Failed';
                        btn.className = 'w-full rounded bg-red-800/50 py-1.5 text-xs font-semibold text-red-300';
                      }
                    }}
                    className="w-full rounded bg-emerald-700 py-1.5 text-xs font-semibold text-white hover:bg-emerald-600 transition-colors"
                  >
                    Apply Update
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-3">
          <h2 className="text-lg font-semibold text-zinc-200">Exercise Breakdown</h2>
          {summary.exerciseSummaries.map((ex: any) => (
            <div key={ex.exerciseName} className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4">
              <div className="flex items-center justify-between">
                <p className="font-medium text-white">{ex.exerciseName}</p>
                <span className={`text-xs font-medium ${
                  ex.progressionFlag === 'improved' ? 'text-emerald-400'
                  : ex.progressionFlag === 'maintained' ? 'text-zinc-400'
                  : ex.progressionFlag === 'declined' ? 'text-red-400'
                  : ex.progressionFlag === 'context_change' ? 'text-yellow-400'
                  : ex.progressionFlag === 'not_compared' ? 'text-zinc-400'
                  : ex.progressionFlag === 'first_time' ? 'text-blue-400'
                  : 'text-zinc-600'
                }`}>
                  {ex.progressionFlag === 'improved' ? '↑ Improved'
                  : ex.progressionFlag === 'maintained' ? '→ Maintained'
                  : ex.progressionFlag === 'declined' ? '↓ Declined'
                  : ex.progressionFlag === 'context_change' ? '⇄ Position change'
                  : ex.progressionFlag === 'not_compared' ? '— Not compared'
                  : ex.progressionFlag === 'first_time' ? '★ First session'
                  : '○ Skipped'}
                </span>
              </div>

              {ex.planned && (
                <div className="mt-2 flex items-center gap-3 text-xs">
                  <span className="text-zinc-600">Planned:</span>
                  <span className="text-zinc-500">
                    {ex.planned.sets} sets · {ex.planned.repMin}–{ex.planned.repMax} reps · {ex.planned.rir} RIR
                  </span>
                  <span className="text-zinc-700">→</span>
                  <span className={ex.status === 'skipped' ? 'text-zinc-600' : ex.sets.length >= ex.planned.sets ? 'text-emerald-400' : 'text-yellow-400'}>
                    {ex.status === 'skipped' ? 'Skipped' : `${ex.sets.length} sets completed`}
                  </span>
                </div>
              )}

              {ex.restNote && (
                <p className={`mt-1 text-xs ${
                  ex.avgRestSecs < (ex.planned?.sets ?? 120) * 0.7
                    ? 'text-yellow-400'
                    : 'text-zinc-500'
                }`}>
                  ⏱ {ex.restNote}
                </p>
              )}

              {ex.asymmetryFlag && (
                <div className={`mt-2 rounded-lg px-3 py-2 text-xs ${
                  ex.asymmetryFlag.level === 'significant'
                    ? 'bg-red-900/20 text-red-400'
                    : 'bg-yellow-900/20 text-yellow-400'
                }`}>
                  {ex.asymmetryFlag.level === 'significant' ? '🔴' : '⚠'} {ex.asymmetryFlag.pct}% asymmetry — {ex.asymmetryFlag.weakSide} side is weaker.
                  {ex.asymmetryFlag.level === 'significant'
                    ? ' Address before progressing weight.'
                    : ' Monitor over coming sessions.'}
                </div>
              )}

              {ex.progressionNote && <p className="mt-1 text-xs text-zinc-500">{ex.progressionNote}</p>}
              {ex.sets?.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {ex.sets.map((s: any, i: number) => (
                    <span key={i} className="rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300">
                      {formatSetDisplay(s.weight, s.reps, s.rir, s.durationSeconds)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        {!workout.routineId && (
          <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-white">Want to share with followers?</p>
              <p className="text-xs text-zinc-400">
                Posts this ad-hoc lift to your followers&apos; feed and notifies friends who enabled Ad-hoc Lifts notifications.
              </p>
            </div>
            <button
              type="button"
              disabled={sharingAdHoc || sharedAdHoc}
              onClick={async () => {
                setSharingAdHoc(true);
                const res = await shareWorkoutWithFollowers(workout.id);
                setSharingAdHoc(false);
                if (!res.success) {
                  alert(res.error || 'Failed to share workout');
                  return;
                }
                setSharedAdHoc(true);
              }}
              className={`rounded-md px-4 py-2 text-xs font-semibold transition disabled:opacity-80 ${
                sharedAdHoc
                  ? 'border border-emerald-600 bg-emerald-950/50 text-emerald-300'
                  : 'bg-emerald-600 text-white hover:bg-emerald-500'
              }`}
            >
              {sharedAdHoc ? '✓ Shared with followers' : sharingAdHoc ? 'Sharing…' : 'Share with Followers'}
            </button>
          </div>
        )}

        <button onClick={() => router.push('/dashboard')} className="w-full rounded-md bg-emerald-600 py-3 font-semibold text-white hover:bg-emerald-500">
          Back to Dashboard
        </button>
      </div>
    );
  }

  // ── Live workout screen ───────────────────────────────────────────────────

  return (
    <div className="mx-auto max-w-2xl space-y-6 p-4 pb-32 md:p-8">

      <header className="flex items-center justify-between border-b border-zinc-800 pb-4">
        <div>
          <button onClick={() => router.push('/dashboard')} className="mb-1 text-sm text-zinc-500 hover:text-zinc-300">
            ← Dashboard
          </button>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-white">{workout.focus}</h1>
            <span className="flex items-center gap-1 rounded-md bg-zinc-800/80 px-2 py-0.5 text-xs font-mono font-medium text-zinc-300">
              ⏱ {formatElapsed(sessionElapsed)}
            </span>
          </div>
          <p className="text-sm text-zinc-400">
            {new Date(workout.date.slice(0, 10) + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}
          </p>
        </div>
        <button onClick={handleFinish} disabled={isSubmitting} className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
          {isSubmitting ? 'Saving...' : 'Finish'}
        </button>
      </header>

      {/* Returning from a real break — offered, never applied silently, since it
          changes the suggested weights. Detected from logged working sets, so
          rescheduling sessions within a week never triggers it. */}
      {suggestedReturn && trainingState === 'NORMAL' && !returnDismissed && (
        <div className="rounded-xl border border-blue-700 bg-blue-950/30 p-4">
          <p className="text-sm font-semibold text-blue-300">
            Coming back from a {gapDays}-day break
            {suggestedReturn && suggestedReturn.sessionIndex > 0
              && ` · session ${suggestedReturn.sessionIndex + 1} back`}
          </p>
          <p className="mt-1 text-xs text-zinc-400">
            {gapDays != null && gapDays <= 10
              ? 'Barely any loss at this point — ease in and you should be right back to it.'
              : gapDays != null && gapDays <= 14
              ? 'Some strength will have slipped, mostly nervous-system rust. It comes back fast.'
              : 'Expect real losses — and expect them to return quicker than they took to build.'}
            {' '}Start around{' '}
            <strong className="text-blue-300">
              {gapDays != null ? Math.round(returnLoadFactor(gapDays) * 100) : 100}%
            </strong>{' '}
            of your usual loads with{' '}
            <strong className="text-blue-300">
              +{gapDays != null ? returnExtraRir(gapDays) : 0} RIR
            </strong>.
          </p>
          <div className="mt-3 flex gap-2">
            <button
              onClick={() => applyTrainingState('RETURNING')}
              className="rounded-md bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-500"
            >
              Start in return mode
            </button>
            <button
              onClick={() => setReturnDismissed(true)}
              className="rounded-md border border-zinc-700 px-4 py-2 text-xs font-semibold text-zinc-400 hover:text-white"
            >
              No, train as normal
            </button>
          </div>
        </div>
      )}

      {/* Active state banner + deload toggle */}
      <div className="flex flex-wrap items-center gap-2">
        {trainingState !== 'NORMAL' && (
          <span className={`rounded-full border px-3 py-1 text-xs font-bold ${
            trainingState === 'DELOAD'
              ? 'border-yellow-600 bg-yellow-900/40 text-yellow-300'
              : 'border-blue-600 bg-blue-900/40 text-blue-300'
          }`}>
            {stateLabel(trainingState)} session
            {trainingState === 'RETURNING' && gapDays != null && ` · ${gapDays}d off`}
          </span>
        )}
        {trainingState === 'NORMAL' && postDeload && (
          <span className={`rounded-full border px-3 py-1 text-xs font-bold ${
            postDeload.phase === 1
              ? 'border-cyan-600 bg-cyan-900/40 text-cyan-300'
              : 'border-emerald-600 bg-emerald-900/40 text-emerald-300'
          }`}>
            {postDeload.phase === 1 ? 'Post-Deload · Week 1 (CNS Intro)' : 'Post-Deload · Week 2 (PR Window)'}
          </span>
        )}
        <button
          onClick={() => applyTrainingState(trainingState === 'DELOAD' ? 'NORMAL' : 'DELOAD')}
          className={`rounded-full border px-3 py-1 text-xs font-semibold ${
            trainingState === 'DELOAD'
              ? 'border-yellow-600 text-yellow-300'
              : 'border-zinc-700 text-zinc-500 hover:border-zinc-500 hover:text-zinc-300'
          }`}
        >
          {trainingState === 'DELOAD' ? '✓ Deload' : 'Mark as deload'}
        </button>
        {trainingState !== 'NORMAL' && (
          <span className="text-xs text-zinc-600">Declines won&apos;t be flagged.</span>
        )}
      </div>

      {swaps.length > 0 && (
        <div className="rounded-lg border border-zinc-700 bg-zinc-900/50 px-4 py-2">
          <p className="text-xs text-zinc-500">
            {swaps.length} swap{swaps.length > 1 ? 's' : ''} this session
            {swaps.map((s, i) => (
              <span key={i} className="ml-2 text-zinc-400">
                · <span className="line-through text-zinc-600">{s.originalName}</span> → {s.replacement.name}
              </span>
            ))}
          </p>
        </div>
      )}

      {restTimer !== null && (
        <div className="sticky top-0 z-20 rounded-xl border border-zinc-700 bg-zinc-900/95 p-4 backdrop-blur">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs text-zinc-500">Rest Timer</p>
              <p className="text-3xl font-bold tabular-nums text-emerald-400">
                {Math.floor(restTimer / 60)}:{String(restTimer % 60).padStart(2, '0')}
              </p>
            </div>
            <div className="flex gap-2">
              <button onClick={() => startRestTimer(restTarget)} className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-400 hover:border-zinc-500">Reset</button>
              <button onClick={stopRestTimer} className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-400 hover:border-zinc-500">Skip</button>
            </div>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
            <div className="h-full rounded-full bg-emerald-500 transition-all duration-1000" style={{ width: `${((restTarget - restTimer) / restTarget) * 100}%` }} />
          </div>
        </div>
      )}

      {exerciseOrder.map((exId, index) => {
        const ex = exMap[exId];
        if (!ex) return null;

        const mode = getMode(ex.exerciseId);
        const partnerForEx = supersetPartners[ex.exerciseId];
    
        
        const setsForExercise = loggedSets.filter((s) => 
          (s.exerciseId === ex.exerciseId || (mode === 'SUPERSET' && partnerForEx && s.exerciseId === partnerForEx.id)) 
          && !s.isWarmup
        );
        // Count completed sets across every mode the exercise participates in.
        // - STRAIGHT sets count individually (unilateral L+R = one set)
        // - Superset pairs count once per setGroupId (counts whether this exercise
        //   is the A source or the B partner, so both cards advance)
        // - Each dropset cluster (DROPSET_PRIMARY) and myo-rep cluster
        //   (MYOREP_ACTIVATION) counts as one set
        const ownSets = loggedSets.filter((s) => s.exerciseId === ex.exerciseId && !s.isWarmup);
        const aSetsOnly = ownSets.filter((s) => s.setType === 'STRAIGHT');
        const straightCount = ex.isUnilateral ? Math.floor(aSetsOnly.length / 2) : aSetsOnly.length;
        const supersetGroups = new Set(
          ownSets.filter((s) => s.setType === 'SUPERSET_A' || s.setType === 'SUPERSET_B').map((s) => s.setGroupId)
        ).size;
        const dropsetGroups = new Set(
          ownSets.filter((s) => s.setType === 'DROPSET_PRIMARY').map((s) => s.setGroupId)
        ).size;
        const myorepGroups = new Set(
          ownSets.filter((s) => s.setType === 'MYOREP_ACTIVATION').map((s) => s.setGroupId)
        ).size;
        const completedSetCount = straightCount + supersetGroups + dropsetGroups + myorepGroups;
        const endedEarly = endedEarlyIds.includes(ex.exerciseId);
        const isComplete = completedSetCount >= ex.targetSets || endedEarly;
        const isExpanded = expandedExercise === ex.exerciseId;
        const isPivoting = pivotingExerciseId === ex.exerciseId;
        const wasSwapped = swaps.some((s) => s.replacement.id === ex.exerciseId);
        const currentSide = ex.isUnilateral ? (unilateralPhase[ex.exerciseId] ?? 'LEFT') : null;
        const input = getInput(ex.exerciseId, ex.history, currentSide ?? undefined);
        const hint = getProgressionHint(ex, index);
        const partner = supersetPartners[ex.exerciseId];
        const supersetInput = supersetInputs[ex.exerciseId] ?? { weight: '', reps: '', rir: '' };
        const myoPhase = myorepPhase[ex.exerciseId] ?? 'activation';
        const inDrop = dropPhase[ex.exerciseId] ?? false;
        const dropSetsLogged = setsForExercise.filter((s) => s.setType === 'DROPSET_DROP').length;

        return (
          <Fragment key={exId}>
          {/* Drop indicator — where the dragged card will land */}
          {draggingId && dropBeforeId === exId && (
            <div className="mx-2 h-1.5 rounded-full bg-emerald-500 shadow-[0_0_10px] shadow-emerald-500/60 animate-pulse" />
          )}
          <div
            ref={(el) => { cardRefs.current[exId] = el; }}
            data-complete={isComplete ? 'true' : 'false'}
            className={`rounded-xl border ${draggingId === exId ? 'relative z-20 border-emerald-500 bg-zinc-900 shadow-2xl ring-2 ring-emerald-500 will-change-transform' : 'transition-all duration-300'} ${
            draggingId === exId ? ''
            : flashingExercise === ex.exerciseId ? 'border-emerald-400 bg-emerald-950/40 scale-[1.01]'
            : isComplete ? 'border-green-700 bg-green-950/25'
            : isPivoting ? 'border-yellow-600 bg-yellow-950/10'
            : isExpanded ? 'border-zinc-600 bg-zinc-900'
            : 'border-zinc-800 bg-zinc-900/30'
          }`}>

            {/* Exercise header with drag handle + step arrows */}
            <div className="flex items-center p-4 gap-2">
              {/* Drag to reorder (grip); arrows remain for single-step nudges.
                  Completed cards are locked — no reorder controls. */}
              {!isComplete && (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    aria-label="Drag to reorder"
                    onPointerDown={(e) => handleDragStart(e, exId)}
                    onPointerMove={handleDragMove}
                    onPointerUp={handleDragEnd}
                    onPointerCancel={handleDragEnd}
                    className={`flex h-10 w-7 touch-none select-none items-center justify-center rounded text-lg leading-none ${draggingId === exId ? 'cursor-grabbing bg-emerald-500/20 text-emerald-400' : 'cursor-grab text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300'}`}
                  >⠿</button>
                  <div className="flex flex-col gap-0.5">
                    <button onClick={() => moveUp(exId)} disabled={index === 0}
                      className="rounded px-1 py-0.5 text-[10px] text-zinc-600 hover:text-zinc-300 disabled:opacity-20">▲</button>
                    <button onClick={() => moveDown(exId)} disabled={index === exerciseOrder.length - 1}
                      className="rounded px-1 py-0.5 text-[10px] text-zinc-600 hover:text-zinc-300 disabled:opacity-20">▼</button>
                  </div>
                </div>
              )}

              <button className="flex flex-1 items-center gap-3 text-left" onClick={() => { setExpandedExercise(isExpanded ? null : ex.exerciseId); setPivotingExerciseId(null); }}>
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${isComplete ? 'bg-green-600 text-white' : 'bg-zinc-800 text-zinc-400'}`}>
                  {isComplete ? '✓' : index + 1}
                </span>
                <div>
                  <div className="flex items-center gap-2">
                    <p className={`font-semibold ${isComplete ? 'text-green-500' : 'text-white'}`}>{ex.exerciseName}</p>
                    {wasSwapped && <span className="rounded-full border border-orange-500/40 bg-orange-500/15 px-1.5 py-0.5 text-xs font-medium text-orange-400">swapped</span>}
                    {mode !== 'STRAIGHT' && <span className="rounded-full bg-zinc-700 px-1.5 py-0.5 text-xs text-zinc-400">{mode.toLowerCase()}</span>}
                  </div>
                  <p className="text-xs text-zinc-500">{completedSetCount}/{ex.targetSets} sets · {ex.targetRepMin}–{ex.targetRepMax} {ex.isTimeBased ? 'sec' : 'reps'} · {ex.targetRir} RIR</p>
                </div>
              </button>

              {setsForExercise.length === 0 && !isComplete && (
                <button
                  onClick={() => { if (isPivoting) { setPivotingExerciseId(null); setSubstitutes([]); } else { handleOpenPivot(ex); setExpandedExercise(null); } }}
                  className={`ml-2 shrink-0 rounded-md border px-2 py-1 text-xs ${isPivoting ? 'border-yellow-600 text-yellow-400' : 'border-zinc-700 text-zinc-500 hover:border-zinc-500 hover:text-zinc-300'}`}
                >
                  {isPivoting ? 'Cancel' : 'Swap'}
                </button>
              )}
              <span className="ml-1 text-sm text-zinc-600">{isExpanded ? '▲' : '▼'}</span>
            </div>

            {/* Swap panel */}
            {isPivoting && (
              <div className="border-t border-zinc-800 p-4 space-y-3">
                <p className="text-sm font-medium text-yellow-400">Find a substitute</p>
                {loadingSubstitutes ? <p className="text-xs text-zinc-500">Loading...</p>
                : substitutes.length === 0 ? <p className="text-xs text-zinc-500">No substitutes found for this exact muscle + movement combination.</p>
                : (
                  <div className="space-y-2">
                    {substitutes.map((sub) => {
                      const isConfiguring = configuringId === sub.id;
                      const timeBased = sub.isTimeBased ?? false;
                      const seedConfig = { sets: ex.targetSets, repMin: ex.targetRepMin, repMax: ex.targetRepMax, rir: ex.targetRir, restTimerSecs: ex.restTimerSecs };
                      const cfg = getAdHocConfig(sub.id, seedConfig);

                      return (
                        <div key={sub.id} className={`rounded-lg border border-zinc-700 ${isConfiguring ? 'bg-zinc-800' : 'bg-zinc-800/50'}`}>
                          <button onClick={() => setConfiguringId(isConfiguring ? null : sub.id)} className="flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left hover:border-emerald-600 hover:bg-emerald-950/20">
                            <div>
                              <p className="text-sm font-medium text-white">{sub.name}</p>
                              <p className="text-xs text-zinc-500">{sub.equipment.replace(/_/g, ' ').toLowerCase()}</p>
                            </div>
                            <span className="text-xs text-emerald-400">{isConfiguring ? '▼' : 'Configure →'}</span>
                          </button>
                          
                          {isConfiguring && (
                            <div className="space-y-3 border-t border-zinc-800 bg-zinc-950/40 px-4 py-3">
                              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                                <AdHocStepper label="Sets" value={cfg.sets}
                                  onDec={() => adjustAdHocConfig(sub.id, 'sets', -1, seedConfig)}
                                  onInc={() => adjustAdHocConfig(sub.id, 'sets', 1, seedConfig)} />
                                <AdHocStepper label={timeBased ? 'Min sec' : 'Min reps'} value={cfg.repMin}
                                  onDec={() => adjustAdHocConfig(sub.id, 'repMin', timeBased ? -5 : -1, seedConfig)}
                                  onInc={() => adjustAdHocConfig(sub.id, 'repMin', timeBased ? 5 : 1, seedConfig)} />
                                <AdHocStepper label={timeBased ? 'Max sec' : 'Max reps'} value={cfg.repMax}
                                  onDec={() => adjustAdHocConfig(sub.id, 'repMax', timeBased ? -5 : -1, seedConfig)}
                                  onInc={() => adjustAdHocConfig(sub.id, 'repMax', timeBased ? 5 : 1, seedConfig)} />
                                <AdHocStepper label="RIR" value={cfg.rir}
                                  onDec={() => adjustAdHocConfig(sub.id, 'rir', -1, seedConfig)}
                                  onInc={() => adjustAdHocConfig(sub.id, 'rir', 1, seedConfig)} />
                                <AdHocStepper label="Rest (s)" value={cfg.restTimerSecs}
                                  onDec={() => adjustAdHocConfig(sub.id, 'restTimerSecs', -15, seedConfig)}
                                  onInc={() => adjustAdHocConfig(sub.id, 'restTimerSecs', 15, seedConfig)} />
                              </div>
                              <button
                                type="button"
                                onClick={() => handleConfirmSwap(ex, sub)}
                                className="w-full rounded-md bg-emerald-600 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
                              >
                                Swap · {cfg.sets} × {cfg.repMin}–{cfg.repMax}{timeBased ? 's' : ''} · {cfg.rir} RIR · {cfg.restTimerSecs}s rest
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Expanded content */}
            {isExpanded && !isPivoting && (
              <div className="space-y-4 border-t border-zinc-800 p-4">

                <EquipmentLabel equipment={ex.equipment} className="text-xs text-zinc-500" />

                {/* Paired as superset partner — log from the source exercise */}
                {supersetPartnerOf[ex.exerciseId] && (
                  <div className="rounded-lg bg-zinc-800/50 px-4 py-3 text-xs text-zinc-400">
                    ⇄ Paired as superset with{' '}
                    <span className="text-white">
                      {exMap[supersetPartnerOf[ex.exerciseId]]?.exerciseName ?? 'another exercise'}
                    </span>
                    {' '}— log sets from that card.
                  </div>
                )}

                {/* Within-session read on the load itself.
                    Reps falling across sets is normal fatigue, not evidence the
                    weight was wrong — pooled data has set 3 landing near 55% of
                    set 1's reps, set 4 near 50%, set 5 near 45%, then levelling
                    off. So readiness is judged from SET 1, the only set taken
                    fresh: if that one lands under the range the load is above
                    the range; if it lands in range, later drop-off is expected. */}
                {(() => {
                  if (trainingState !== 'NORMAL') return null;
                  const straight = setsForExercise
                    .filter((st) => st.setType === 'STRAIGHT' && !st.isWarmup);
                  if (straight.length === 0 || ex.isTimeBased) return null;
                  const first = straight[0];
                  if (first.reps == null) return null;
                  const firstUnder = first.reps < ex.targetRepMin;

                  if (firstUnder) {
                    return (
                      <div className="rounded-lg bg-orange-900/25 p-3 text-xs text-orange-300">
                        Set 1 came in at {first.reps} (target {ex.targetRepMin}–{ex.targetRepMax}).
                        That load sits above this rep range — drop roughly 5–10% and
                        the remaining sets should land in range. Backing off to stay
                        in range is the right call, not lost progress.
                      </div>
                    );
                  }
                  // Only worth saying anything once a set falls BELOW the rep
                  // range. A drop that stays in range (10 -> 8 in an 8-12 range)
                  // needs no comment — the load is doing its job, and remarking
                  // on every small dip is just noise.
                  if (straight.length >= 2) {
                    const later = straight.slice(1)
                      .map((st, i) => ({ reps: st.reps, setNumber: i + 2 }))
                      .filter((x): x is { reps: number; setNumber: number } => x.reps != null);
                    const worst = later.reduce<{ reps: number; setNumber: number } | null>(
                      (acc, x) => (acc == null || x.reps < acc.reps ? x : acc), null);
                    // Falling out of the prescribed range is NOT a problem in
                    // itself: growth is comparable from roughly 5 to 30 reps when
                    // sets are near failure, and proximity to failure matters more
                    // than the range. So stay quiet unless the set drops below the
                    // effective floor, or the drop-off is steeper than typical.
                    const belowFloor = worst != null && worst.reps < EFFECTIVE_REP_FLOOR;
                    const steeper = worst != null
                      && (worst.reps / first.reps) < expectedRetention(worst.setNumber) - STEEP_MARGIN;
                    if (worst != null && (belowFloor || steeper)) {
                      // Is the drop itself typical? Pooled data has set 2 landing
                      // near 75% of set 1, set 3 near 55%, set 4 near 50%. Falling
                      // out of range on later sets is expected with a fixed load —
                      // the question is whether it's steeper than that curve.
                      return (
                        <div className={`rounded-lg p-3 text-xs ${belowFloor ? 'bg-orange-900/25 text-orange-300' : 'bg-zinc-800/50 text-zinc-400'}`}>
                          Set {worst.setNumber} fell to {worst.reps} rep{worst.reps === 1 ? '' : 's'}.{' '}
                          {belowFloor
                            ? `Under ${EFFECTIVE_REP_FLOOR} reps you're buying more fatigue than stimulus — drop the load so later sets land back in the ${ex.targetRepMin}–${ex.targetRepMax} range.`
                            : 'That drop is steeper than usual — try a longer rest before the next set.'}
                        </div>
                      );
                    }
                  }
                  return null;
                })()}

                {/* Deload / return guidance overrides the normal progression
                    hint: on these sessions "add weight" is the wrong advice. */}
                {(() => {
                  const advice = stateAdvice(ex);
                  if (!advice) return null;
                  const loadText = advice.selectWeight == null
                    ? (trainingState === 'DELOAD' ? 'Keep load light' : 'Start light')
                    : ex.isBodyweight
                    ? (advice.selectWeight === 0 ? 'Try bodyweight' : `Try +${advice.selectWeight} lbs`)
                    : ex.isAssisted
                    ? `Try ${advice.selectWeight} lbs assist`
                    : `Try ${advice.selectWeight} lbs`;
                  if (trainingState === 'DELOAD') {
                    return (
                      <div className="rounded-lg bg-yellow-900/30 p-3 text-xs text-yellow-300">
                        <span className="font-semibold">Deload: {loadText}</span>
                        {advice.reps != null && ` × ${advice.reps} reps`}
                        {` · ${advice.rirRange ?? `${ex.targetRir + advice.extraRir}`} RIR`}
                        {advice.sets != null && ` · ${advice.sets} ${advice.sets === 1 ? 'set' : 'sets'}`}
                        <span className="mt-1 block text-zinc-400">{advice.reason}</span>
                      </div>
                    );
                  }
                  return (
                    <div className="rounded-lg bg-blue-900/30 p-3 text-xs text-blue-300">
                      <span className="font-semibold">{loadText}</span>
                      {' '}· leave {ex.targetRir + advice.extraRir} RIR
                      <span className="mt-1 block text-zinc-400">{advice.reason}</span>
                    </div>
                  );
                })()}

                {/* Post-deload ramp guidance (Week 1 CNS intro / Week 2 PR window) */}
                {(() => {
                  const pd = getPostDeloadGuidance(ex);
                  if (pd) {
                    const pdLoadText = pd.selectWeight == null
                      ? 'Keep load moderate'
                      : ex.isBodyweight
                      ? (pd.selectWeight === 0 ? 'Bodyweight' : `+${pd.selectWeight} lbs`)
                      : ex.isAssisted
                      ? `${pd.selectWeight} lbs assist`
                      : `${pd.selectWeight} lbs`;
                    return (
                      <div className={`rounded-lg p-3 text-xs ${
                        pd.phase === 1
                          ? 'bg-cyan-900/30 text-cyan-300'
                          : 'bg-emerald-900/30 text-emerald-300'
                      }`}>
                        <span className="font-semibold">
                          {pd.headline}: Try {pdLoadText}
                        </span>
                        {pd.targetRepsLabel && ` × ${pd.targetRepsLabel}`}
                        {` · ${pd.rirRange} RIR`}
                        {pd.isLoadPR && ' · PR attempt'}
                        <span className="mt-1 block text-zinc-400">{pd.reason}</span>
                      </div>
                    );
                  }
                  if (hint && trainingState === 'NORMAL') {
                    return (
                      <div className={`rounded-lg p-3 text-xs ${hint.type === 'increase' ? 'bg-emerald-900/30 text-emerald-400' : hint.type === 'context' ? 'bg-yellow-900/30 text-yellow-400' : 'bg-zinc-800/50 text-zinc-400'}`}>
                        {hint.text}
                      </div>
                    );
                  }
                  return null;
                })()}

                {/* Science note */}
                {EXERCISE_SCIENCE_NOTES[ex.exerciseName] && (
                  <p className="text-xs text-blue-400/70">
                    ℹ {EXERCISE_SCIENCE_NOTES[ex.exerciseName]}
                  </p>
                )}

                {/* Last session */}
                {ex.history && (
                  <div className="flex flex-wrap gap-2">
                    <span className="text-xs text-zinc-600">Last session:</span>
                    {ex.history.allSets.map((s, i) => (
                      <span key={i} className="rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">{formatSetDisplay(s.weight, s.reps, s.rir, s.durationSeconds)}</span>
                    ))}
                  </div>
                )}

                {/* Warm-up suggestions */}
                {ex.history && setsForExercise.length === 0 && (
                  <div className="rounded-lg bg-zinc-800/50 px-3 py-2 space-y-1">
                    <p className="text-xs text-zinc-500 font-medium">
                      Suggested warm-up{ex.isAssisted ? ' (weight to select on the machine)' : ''}
                    </p>
                    {getWarmupSuggestions(ex, ex.history.lastWeight, index).map((s, i) => (
                      <p key={i} className="text-xs text-zinc-400">
                        {s.pct}% — {s.weight}lbs{loadIsConverted(ex) ? ` (→ ${s.effective} working)` : ''} × {s.reps} reps
                      </p>
                    ))}
                  </div>
                )}

                {/* Logged sets */}
                {setsForExercise.length > 0 && (
                  <div className="space-y-1">
                    {mode === 'SUPERSET' ? (
                      // Group superset sets by setGroupId; include drop sets per pair
                      (() => {
                        const groups: Record<string, LoggedSet[]> = {};
                        setsForExercise.forEach((s) => {
                          const key = s.setGroupId ?? s.id;
                          if (!groups[key]) groups[key] = [];
                          groups[key].push(s);
                        });
                        return Object.entries(groups).map(([groupId, groupSets], gi) => {
                          const aSets = groupSets.filter((s) => s.setType === 'SUPERSET_A');
                          const bSets = groupSets.filter((s) => s.setType === 'SUPERSET_B');
                          const aDropSets = groupSets.filter((s) => s.setType === 'SS_DROP_A');
                          const bDropSets = groupSets.filter((s) => s.setType === 'SS_DROP_B');
                          const isPairDropActive = activeSupersetPairDrop === groupId;
                          const dropInput = supersetDropInputs[groupId] ?? { weightA: '', repsA: '', rirA: '', weightB: '', repsB: '', rirB: '' };
                          return (
                            <div key={groupId} className="rounded-md bg-zinc-800/50 px-3 py-2 space-y-1">
                              <span className="text-xs text-zinc-500">Pair {gi + 1}</span>
                              <div className="space-y-0.5">
                                {aSets.map((s) => (
                                  <div key={s.id} className="flex items-center justify-between">
                                    <span className="text-xs text-zinc-500">SS-A{s.side ? ` ${s.side}` : ''}</span>
                                    <span className="text-xs font-medium text-white">{formatSetDisplay(s.weightLbs, s.reps, s.rir, s.durationSeconds)}</span>
                                    <button onClick={() => handleDeleteSet(s.id)} className="text-xs text-zinc-600 hover:text-red-400">✕</button>
                                  </div>
                                ))}
                                {bSets.map((s) => (
                                  <div key={s.id} className="flex items-center justify-between">
                                    <span className="text-xs text-zinc-500">SS-B{s.side ? ` ${s.side}` : ''}</span>
                                    <span className="text-xs font-medium text-white">{formatSetDisplay(s.weightLbs, s.reps, s.rir, s.durationSeconds)}</span>
                                    <button onClick={() => handleDeleteSet(s.id)} className="text-xs text-zinc-600 hover:text-red-400">✕</button>
                                  </div>
                                ))}
                                {aDropSets.map((s, di) => (
                                  <div key={s.id} className="flex items-center justify-between">
                                    <span className="text-xs text-orange-500">Drop {di + 1} A</span>
                                    <span className="text-xs font-medium text-white">{formatSetDisplay(s.weightLbs, s.reps, s.rir, s.durationSeconds)}</span>
                                    <button onClick={() => handleDeleteSet(s.id)} className="text-xs text-zinc-600 hover:text-red-400">✕</button>
                                  </div>
                                ))}
                                {bDropSets.map((s, di) => (
                                  <div key={s.id} className="flex items-center justify-between">
                                    <span className="text-xs text-orange-500">Drop {di + 1} B</span>
                                    <span className="text-xs font-medium text-white">{formatSetDisplay(s.weightLbs, s.reps, s.rir, s.durationSeconds)}</span>
                                    <button onClick={() => handleDeleteSet(s.id)} className="text-xs text-zinc-600 hover:text-red-400">✕</button>
                                  </div>
                                ))}
                              </div>
                              <button
                                onClick={() => setActiveSupersetPairDrop(isPairDropActive ? null : groupId)}
                                className={`text-xs px-1.5 py-0.5 rounded border transition-colors ${isPairDropActive ? 'border-orange-600 text-orange-400' : 'border-zinc-700 text-zinc-600 hover:border-orange-600 hover:text-orange-400'}`}
                              >
                                {isPairDropActive ? '✕' : '→ Drop pair'}
                              </button>
                              {isPairDropActive && (
                                <div className="rounded-md border border-orange-700/50 bg-orange-950/10 p-3 space-y-2">
                                  <p className="text-xs text-orange-400">Drop both — reduce weight 20–30%</p>
                                  <div className="space-y-1">
                                    <p className="text-xs text-zinc-500">{ex.exerciseName}</p>
                                    <div className="grid grid-cols-3 gap-2">
                                      <div><label className="mb-1 block text-xs text-zinc-500">Weight</label><input type="number" step="2.5" value={dropInput.weightA} onChange={e => setSupersetDropInputs(prev => ({ ...prev, [groupId]: { ...dropInput, weightA: e.target.value } }))} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-orange-500 focus:outline-none" /></div>
                                      <div><label className="mb-1 block text-xs text-zinc-500">Reps</label><input type="number" value={dropInput.repsA} onChange={e => setSupersetDropInputs(prev => ({ ...prev, [groupId]: { ...dropInput, repsA: e.target.value } }))} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-orange-500 focus:outline-none" /></div>
                                      <div><label className="mb-1 block text-xs text-zinc-500">RIR</label><input type="number" step="0.5" min="0" max="5" value={dropInput.rirA} onChange={e => setSupersetDropInputs(prev => ({ ...prev, [groupId]: { ...dropInput, rirA: e.target.value } }))} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-orange-500 focus:outline-none" /></div>
                                    </div>
                                  </div>
                                  <div className="space-y-1">
                                    <p className="text-xs text-zinc-500">{partner?.name}</p>
                                    <div className="grid grid-cols-3 gap-2">
                                      <div><label className="mb-1 block text-xs text-zinc-500">Weight</label><input type="number" step="2.5" value={dropInput.weightB} onChange={e => setSupersetDropInputs(prev => ({ ...prev, [groupId]: { ...dropInput, weightB: e.target.value } }))} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-orange-500 focus:outline-none" /></div>
                                      <div><label className="mb-1 block text-xs text-zinc-500">Reps</label><input type="number" value={dropInput.repsB} onChange={e => setSupersetDropInputs(prev => ({ ...prev, [groupId]: { ...dropInput, repsB: e.target.value } }))} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-orange-500 focus:outline-none" /></div>
                                      <div><label className="mb-1 block text-xs text-zinc-500">RIR</label><input type="number" step="0.5" min="0" max="5" value={dropInput.rirB} onChange={e => setSupersetDropInputs(prev => ({ ...prev, [groupId]: { ...dropInput, rirB: e.target.value } }))} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-orange-500 focus:outline-none" /></div>
                                    </div>
                                  </div>
                                  <button onClick={() => handleLogSupersetDrop(ex, groupId)} className="w-full rounded-md bg-orange-700/50 py-2 text-sm font-semibold text-orange-200 hover:bg-orange-700/70">Log Drop Pair</button>
                                </div>
                              )}
                            </div>
                          );
                        });
                      })()
                    ) : ex.isUnilateral ? (
                      // Unilateral straight sets: group consecutive L+R into one "Set N" block
                      (() => {
                        const straightSets = setsForExercise.filter(s => s.setType === 'STRAIGHT');
                        const otherSets = setsForExercise.filter(s => s.setType !== 'STRAIGHT');
                        // Group consecutive opposite-side sets into L/R pairs. Walking
                        // the list (rather than slicing in twos) keeps pairing aligned
                        // even if one side of an earlier set was deleted.
                        const pairs: LoggedSet[][] = [];
                        for (const s of straightSets) {
                          const last = pairs[pairs.length - 1];
                          if (last && last.length < 2 && !last.some(x => x.side === s.side)) last.push(s);
                          else pairs.push([s]);
                        }
                        return (
                          <>
                            {pairs.map((pair, pi) => (
                              <div key={pair[0].id} className="rounded-md bg-zinc-800/50 px-3 py-2 space-y-1">
                                <div className="flex items-center justify-between">
                                  <span className="text-xs text-zinc-500">Set {pi + 1}</span>
                                  {/* Unilateral drops run through DROPSET mode's L/R flow
                                      (works even after the exercise/workout is complete). */}
                                  {mode === 'STRAIGHT' && pi === pairs.length - 1 && (
                                    <button
                                      onClick={() => setMode(ex.exerciseId, 'DROPSET')}
                                      className="rounded border border-zinc-700 px-1.5 py-0.5 text-xs text-zinc-600 transition-colors hover:border-orange-600 hover:text-orange-400"
                                    >
                                      → Drop
                                    </button>
                                  )}
                                </div>
                                {pair.map(s => (
                                  <div key={s.id} className="flex items-center justify-between">
                                    <span className="text-xs text-zinc-500">{s.side}</span>
                                    <span className="text-sm font-medium text-white">{formatSetDisplay(s.weightLbs, s.reps, s.rir, s.durationSeconds)}</span>
                                    <button onClick={() => handleDeleteSet(s.id)} className="text-xs text-zinc-600 hover:text-red-400">✕</button>
                                  </div>
                                ))}
                                {pair.length === 1 && unilateralPendingSide[ex.exerciseId] && (
                                  <p className="text-xs text-yellow-400/70">Waiting for {pair[0].side === 'LEFT' ? 'RIGHT' : 'LEFT'} side…</p>
                                )}
                              </div>
                            ))}
                            {otherSets.map((s, i) => (
                              <div key={s.id} className="flex items-center justify-between rounded-md bg-zinc-800/50 px-3 py-2">
                                <span className="text-xs text-zinc-500">
                                  {s.setType === 'MYOREP_ACTIVATION' ? 'Activation'
                                  : s.setType === 'MYOREP_MINI' ? `Mini ${i + 1}`
                                  : s.setType === 'DROPSET_PRIMARY' ? `Primary${s.side ? ` ${s.side}` : ''}`
                                  : s.setType === 'DROPSET_DROP' ? `Drop${s.side ? ` ${s.side}` : ''}`
                                  : `Set ${i + 1}`}
                                </span>
                                <span className="text-sm font-medium text-white">{formatSetDisplay(s.weightLbs, s.reps, s.rir, s.durationSeconds)}</span>
                                <button onClick={() => handleDeleteSet(s.id)} className="text-xs text-zinc-600 hover:text-red-400">✕</button>
                              </div>
                            ))}
                          </>
                        );
                      })()
                    ) : (
                      setsForExercise.map((s, i) => (
                        <div key={s.id} className="space-y-1">
                          <div className="flex items-center justify-between rounded-md bg-zinc-800/50 px-3 py-2">
                            <span className="text-xs text-zinc-500">
                              {s.setType === 'STRAIGHT' ? `Set ${i + 1}`
                              : s.setType === 'MYOREP_ACTIVATION' ? 'Activation'
                              : s.setType === 'MYOREP_MINI' ? `Mini ${i}`
                              : s.setType === 'DROPSET_PRIMARY' ? `Primary${s.side ? ` ${s.side}` : ''}`
                              : s.setType === 'DROPSET_DROP' ? `Drop${s.side ? ` ${s.side}` : ''}`
                              : `Set ${i + 1}`}
                            </span>
                            <span className="text-sm font-medium text-white">
                              {formatSetDisplay(s.weightLbs, s.reps, s.rir, s.durationSeconds)}
                            </span>
                            <div className="flex items-center gap-2">
                              {s.setType === 'STRAIGHT' && mode === 'STRAIGHT' && (
                                <button
                                  onClick={() => {
                                    const opening = activeDropForSet !== s.id;
                                    setActiveDropForSet(opening ? s.id : null);
                                    if (opening) {
                                      const suggested = getDropSuggestion(ex, s.weightLbs);
                                      setInlineDropInputs((prev) => ({
                                        ...prev,
                                        [s.id]: { weight: String(suggested), reps: prev[s.id]?.reps ?? '', rir: prev[s.id]?.rir ?? '' },
                                      }));
                                    }
                                  }}
                                  className={`text-xs px-1.5 py-0.5 rounded border transition-colors ${
                                    activeDropForSet === s.id
                                      ? 'border-orange-600 text-orange-400'
                                      : 'border-zinc-700 text-zinc-600 hover:border-orange-600 hover:text-orange-400'
                                  }`}
                                >
                                  {activeDropForSet === s.id ? '✕' : '→ Drop'}
                                </button>
                              )}
                              <button onClick={() => handleDeleteSet(s.id)} className="text-xs text-zinc-600 hover:text-red-400">✕</button>
                            </div>
                          </div>

                          {/* Inline drop input */}
                          {activeDropForSet === s.id && (
                            <div className="ml-4 rounded-md border border-orange-700/50 bg-orange-950/10 p-3 space-y-2">
                              <p className="text-xs text-orange-400">
                                Drop set — suggested {getDropSuggestion(ex, s.weightLbs)}lbs ({'≈'}15% lighter{ex.isAssisted ? ' load' : ''}). Adjust and log.
                              </p>
                              <div className="grid grid-cols-3 gap-2">
                                <div>
                                  <label className="mb-1 block text-xs text-zinc-500">Weight</label>
                                  <input type="number" step="2.5"
                                    value={inlineDropInputs[s.id]?.weight ?? ''}
                                    onChange={(e) => setInlineDropInputs((prev) => ({ ...prev, [s.id]: { ...prev[s.id], weight: e.target.value } }))}
                                    className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-orange-500 focus:outline-none" />
                                </div>
                                <div>
                                  <label className="mb-1 block text-xs text-zinc-500">Reps</label>
                                  <input type="number"
                                    value={inlineDropInputs[s.id]?.reps ?? ''}
                                    onChange={(e) => setInlineDropInputs((prev) => ({ ...prev, [s.id]: { ...prev[s.id], reps: e.target.value } }))}
                                    className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-orange-500 focus:outline-none" />
                                </div>
                                <div>
                                  <label className="mb-1 block text-xs text-zinc-500"><Tooltip definition={GLOSSARY.RIR}>RIR</Tooltip></label>
                                  <input type="number" step="0.5" min="0" max="5"
                                    value={inlineDropInputs[s.id]?.rir ?? ''}
                                    onChange={(e) => setInlineDropInputs((prev) => ({ ...prev, [s.id]: { ...prev[s.id], rir: e.target.value } }))}
                                    className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-orange-500 focus:outline-none" />
                                </div>
                              </div>
                              <button onClick={() => handleInlineDrop(s.id, ex)}
                                className="w-full rounded-md bg-orange-700/50 py-2 text-sm font-semibold text-orange-200 hover:bg-orange-700/70">
                                Log Drop
                              </button>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}

                {/* Mode selector — always visible so the user can change mode even after logging */}
                {!supersetPartnerOf[ex.exerciseId] && (
                  <div className="flex gap-2">
                    {(ex.isTimeBased ? ['STRAIGHT'] : ['STRAIGHT', 'SUPERSET', 'MYOREP', 'DROPSET'] as SetMode[]).map((m) => (
                      <button key={m} onClick={() => setMode(ex.exerciseId, m as SetMode)}
                        className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${mode === m ? 'bg-emerald-600 text-white' : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700'}`}>
                        {m === 'STRAIGHT' ? 'Straight' : m === 'SUPERSET' ? 'Superset' : m === 'MYOREP' ? 'Myo-reps': 'Drop set'}
                      </button>
                    ))}
                  </div>
                )}

                {/* ── STRAIGHT set input ── */}
                {mode === 'STRAIGHT' && !isComplete && !supersetPartnerOf[ex.exerciseId] && (
                  <div className="space-y-3">
                    {ex.isUnilateral && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (!unilateralPendingSide[ex.exerciseId]) {
                              setUnilateralPhase((prev) => ({ ...prev, [ex.exerciseId]: 'LEFT' }));
                            }
                          }}
                          disabled={!!unilateralPendingSide[ex.exerciseId]}
                          className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                            (unilateralPhase[ex.exerciseId] ?? 'LEFT') === 'LEFT'
                              ? 'bg-emerald-600 text-white'
                              : 'bg-zinc-800 text-zinc-500 hover:bg-zinc-700 disabled:cursor-not-allowed'
                          }`}
                        >LEFT</button>
                        <span className="text-xs text-zinc-600">→</span>
                        <button
                          type="button"
                          onClick={() => {
                            if (!unilateralPendingSide[ex.exerciseId]) {
                              setUnilateralPhase((prev) => ({ ...prev, [ex.exerciseId]: 'RIGHT' }));
                            }
                          }}
                          disabled={!!unilateralPendingSide[ex.exerciseId]}
                          className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                            (unilateralPhase[ex.exerciseId] ?? 'LEFT') === 'RIGHT'
                              ? 'bg-emerald-600 text-white'
                              : 'bg-zinc-800 text-zinc-500 hover:bg-zinc-700 disabled:cursor-not-allowed'
                          }`}
                        >RIGHT</button>
                        <span className="ml-2 text-xs text-zinc-500">
                          logging {unilateralPhase[ex.exerciseId] ?? 'LEFT'} side
                          {unilateralPendingSide[ex.exerciseId] && (
                            <span className="ml-1 text-yellow-400">({unilateralPendingSide[ex.exerciseId]} pending)</span>
                          )}
                        </span>
                      </div>
                    )}
                    {ex.isAssisted && (
                      <div>
                        <label className="mb-1 block text-xs text-zinc-500">
                          Assistance Weight (lbs) — subtracted from bodyweight ({currentBodyweight ?? '?'}lbs)
                        </label>
                        <input type="number" step="5" value={input.weight}
                          onChange={(e) => updateInput(ex.exerciseId, 'weight', e.target.value, currentSide ?? undefined)}
                          className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" />
                        {currentBodyweight && input.weight && !isNaN(parseFloat(input.weight)) && (
                          <p className="mt-1 text-sm font-semibold text-emerald-400">
                            Working load: {Math.max(0, Math.round((currentBodyweight - parseFloat(input.weight)) * 10) / 10)} lbs
                            <span className="ml-1 text-xs font-normal text-zinc-500">({currentBodyweight} bw − {parseFloat(input.weight)} assist)</span>
                          </p>
                        )}
                        <p className="mt-1 text-[11px] text-zinc-500">
                          Machine leverage &amp; grip width can make assisted e1RM differ from free bodyweight reps — track progression on the same machine &amp; grip.
                        </p>
                      </div>
                    )}
                    {ex.isTimeBased ? (
                      <div className="space-y-2">
                        <div>
                          <label className="mb-1 block text-xs text-zinc-500">Weight (lbs, optional)</label>
                          <input type="number" step="2.5" value={input.weight} onChange={(e) => updateInput(ex.exerciseId, 'weight', e.target.value, currentSide ?? undefined)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" />
                        </div>
                        <div className="flex items-center justify-center gap-3 rounded-md border border-zinc-700 bg-zinc-950 p-3">
                          <span className="text-2xl font-mono text-white">
                            {formatDuration(getStopwatchSeconds(currentSide ? `${ex.exerciseId}-${currentSide}` : ex.exerciseId))}
                          </span>
                          <button
                            type="button"
                            onClick={() => toggleStopwatch(currentSide ? `${ex.exerciseId}-${currentSide}` : ex.exerciseId)}
                            className={`rounded-md px-4 py-2 text-sm font-semibold ${stopwatches[currentSide ? `${ex.exerciseId}-${currentSide}` : ex.exerciseId]?.running ? 'bg-red-600 text-white' : 'bg-emerald-600 text-white'}`}
                          >
                            {stopwatches[currentSide ? `${ex.exerciseId}-${currentSide}` : ex.exerciseId]?.running ? 'Stop' : 'Start'}
                          </button>
                          <button
                            type="button"
                            onClick={() => resetStopwatch(currentSide ? `${ex.exerciseId}-${currentSide}` : ex.exerciseId)}
                            className="rounded-md border border-zinc-700 px-3 py-2 text-xs text-zinc-400 hover:text-white"
                          >
                            Reset
                          </button>
                        </div>
                      </div>
                    ) : (
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="mb-1 block text-xs text-zinc-500">Weight (lbs)</label>
                        <input type="number" step="2.5" value={input.weight} onChange={(e) => updateInput(ex.exerciseId, 'weight', e.target.value, currentSide ?? undefined)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs text-zinc-500">Reps</label>
                        <input type="number" value={input.reps} onChange={(e) => updateInput(ex.exerciseId, 'reps', e.target.value, currentSide ?? undefined)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs text-zinc-500">RIR</label>
                        <input type="number" step="0.5" min="0" max="5" value={input.rir} onChange={(e) => updateInput(ex.exerciseId, 'rir', e.target.value, currentSide ?? undefined)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" />
                      </div>
                    </div>
                    )}
                    {ex.isBodyweight && currentBodyweight && input.weight && !isNaN(parseFloat(input.weight)) && (
                      <p className="text-sm font-semibold text-emerald-400">
                        Working load: {Math.round((currentBodyweight + parseFloat(input.weight)) * 10) / 10} lbs
                        <span className="ml-1 text-xs font-normal text-zinc-500">({currentBodyweight} bw + {parseFloat(input.weight)} added)</span>
                      </p>
                    )}
                    <button
                      onClick={() => updateInput(ex.exerciseId, 'isWarmup', !input.isWarmup, currentSide ?? undefined)}
                      className={`rounded px-3 py-1 text-xs font-medium transition ${input.isWarmup ? 'bg-yellow-600/30 text-yellow-300' : 'bg-zinc-800 text-zinc-500'}`}
                    >
                      Warmup
                    </button>
                    <button onClick={() => handleLogStraightSet(ex)} className="w-full rounded-md bg-zinc-700 py-2.5 text-sm font-semibold text-white hover:bg-zinc-600">
                      {ex.isUnilateral
                        ? `Log ${unilateralPhase[ex.exerciseId] ?? 'LEFT'} — Set ${completedSetCount + 1} of ${ex.targetSets}`
                        : `Log Set ${completedSetCount + 1} of ${ex.targetSets}`}
                    </button>
                  </div>
                )}

                {/* ── SUPERSET input ── */}
                {mode === 'SUPERSET' && !isComplete && !supersetPartnerOf[ex.exerciseId] && (
                  <div className="space-y-3">
                    {!partner ? (
                      <div className="space-y-2">
                        <p className="text-xs text-zinc-400">Select the exercise you're pairing with:</p>

                        {/* ── Session exercises ── */}
                        <div className="rounded-lg border border-zinc-700 bg-zinc-950 overflow-hidden">
                          <p className="px-3 py-1.5 text-xs text-zinc-600 border-b border-zinc-800">In this session</p>
                          {activeExercises
                            .filter((e) => e.exerciseId !== ex.exerciseId)
                            .map((e) => (
                              <button
                                key={e.exerciseId}
                                onClick={() => handleSelectSupersetPartner(ex.exerciseId, {
                                  id: e.exerciseId,
                                  name: e.exerciseName,
                                  primaryMuscle: e.primaryMuscle,
                                  movementPattern: e.movementPattern,
                                  equipment: e.equipment,
                                  isUnilateral: e.isUnilateral,
                                  isTimeBased: e.isTimeBased,
                                  isBodyweight: e.isBodyweight,
                                  isAssisted: e.isAssisted,
                                })}
                                className="flex w-full items-center justify-between px-3 py-2.5 text-left hover:bg-zinc-800"
                              >
                                <span className="text-sm text-white">{e.exerciseName}</span>
                                <span className="text-xs text-zinc-500">{e.primaryMuscle.replace(/_/g, ' ')}</span>
                              </button>
                            ))}
                          {activeExercises.filter((e) => e.exerciseId !== ex.exerciseId).length === 0 && (
                            <p className="px-3 py-2 text-xs text-zinc-600">No other exercises in this session.</p>
                          )}
                        </div>

                        {/* ── Other exercises ── */}
                        <div className="rounded-lg border border-zinc-700 bg-zinc-950 overflow-hidden">
                          <p className="px-3 py-1.5 text-xs text-zinc-600 border-b border-zinc-800">Add a different exercise</p>
                          <div className="p-2">
                            <input
                              type="text"
                              placeholder="Search exercises..."
                              onChange={(e) => {
                                setShowPartnerSearch((prev) => ({ ...prev, [ex.exerciseId]: true }));
                                handleSearchSupersetPartner(ex);
                              }}
                              className="w-full rounded-md border border-zinc-700 bg-zinc-900 p-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                            />
                          </div>
                          {showPartnerSearch[ex.exerciseId] && (
                            <div className="max-h-40 overflow-y-auto">
                              {(partnerSubstitutes[ex.exerciseId] ?? []).map((sub) => (
                                <button key={sub.id} onClick={() => handleSelectSupersetPartner(ex.exerciseId, sub)} className="flex w-full items-center justify-between px-3 py-2.5 text-left hover:bg-zinc-800">
                                  <span className="text-sm text-white">{sub.name}</span>
                                  <span className="text-xs text-zinc-500">{sub.primaryMuscle.replace(/_/g, ' ')}</span>
                                </button>
                              ))}
                              {(partnerSubstitutes[ex.exerciseId] ?? []).length === 0 && (
                                <p className="p-3 text-xs text-zinc-500">No exercises found.</p>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {ex.primaryMuscle === partner.primaryMuscle && (
                          <div className="rounded-lg bg-yellow-900/20 p-2 text-xs text-yellow-400">
                            Same-biomechanical superset — both exercises hit {ex.primaryMuscle.replace(/_/g, ' ')}. Expect reduced reps vs straight sets.
                          </div>
                        )}
                        {ex.primaryMuscle !== partner.primaryMuscle && (
                          <div className="rounded-lg bg-emerald-900/20 p-2 text-xs text-emerald-400">
                            Agonist-antagonist superset — volume maintained. Time-efficient pairing.
                          </div>
                        )}

                        <p className="text-xs font-medium text-zinc-400">{ex.exerciseName}</p>
                        {ex.isUnilateral ? (
                          <>
                            {(['LEFT', 'RIGHT'] as const).map((side) => {
                              const aInput = getInput(ex.exerciseId, ex.history, side);
                              return (
                                <div key={side} className="space-y-1">
                                  <p className="text-xs text-zinc-600">{side}</p>
                                  <div className="grid grid-cols-3 gap-2">
                                    <div><label className="mb-1 block text-xs text-zinc-500">Weight</label><input type="number" step="2.5" value={aInput.weight} onChange={(e) => updateInput(ex.exerciseId, 'weight', e.target.value, side)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                                    <div><label className="mb-1 block text-xs text-zinc-500">Reps</label><input type="number" value={aInput.reps} onChange={(e) => updateInput(ex.exerciseId, 'reps', e.target.value, side)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                                    <div><label className="mb-1 block text-xs text-zinc-500">RIR</label><input type="number" step="0.5" min="0" max="5" value={aInput.rir} onChange={(e) => updateInput(ex.exerciseId, 'rir', e.target.value, side)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                                  </div>
                                </div>
                              );
                            })}
                          </>
                        ) : (
                          <div className="grid grid-cols-3 gap-2">
                            <div><label className="mb-1 block text-xs text-zinc-500">Weight</label><input type="number" step="2.5" value={input.weight} onChange={(e) => updateInput(ex.exerciseId, 'weight', e.target.value)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                            <div><label className="mb-1 block text-xs text-zinc-500">Reps</label><input type="number" value={input.reps} onChange={(e) => updateInput(ex.exerciseId, 'reps', e.target.value)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                            <div><label className="mb-1 block text-xs text-zinc-500">RIR</label><input type="number" step="0.5" min="0" max="5" value={input.rir} onChange={(e) => updateInput(ex.exerciseId, 'rir', e.target.value)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                          </div>
                        )}

                        <p className="text-xs font-medium text-zinc-400">{partner.name}</p>
                        {partner.isUnilateral ? (
                          <>
                            {(['LEFT', 'RIGHT'] as const).map((side) => {
                              const bKey = `${ex.exerciseId}-B-${side}`;
                              const bInput = supersetInputs[bKey] ?? { weight: '', reps: '', rir: '' };
                              return (
                                <div key={side} className="space-y-1">
                                  <p className="text-xs text-zinc-600">{side}</p>
                                  <div className="grid grid-cols-3 gap-2">
                                    <div><label className="mb-1 block text-xs text-zinc-500">Weight</label><input type="number" step="2.5" value={bInput.weight} onChange={(e) => setSupersetInputs((prev) => ({ ...prev, [bKey]: { ...bInput, weight: e.target.value } }))} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                                    <div><label className="mb-1 block text-xs text-zinc-500">Reps</label><input type="number" value={bInput.reps} onChange={(e) => setSupersetInputs((prev) => ({ ...prev, [bKey]: { ...bInput, reps: e.target.value } }))} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                                    <div><label className="mb-1 block text-xs text-zinc-500">RIR</label><input type="number" step="0.5" min="0" max="5" value={bInput.rir} onChange={(e) => setSupersetInputs((prev) => ({ ...prev, [bKey]: { ...bInput, rir: e.target.value } }))} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                                  </div>
                                </div>
                              );
                            })}
                          </>
                        ) : (
                          <div className="grid grid-cols-3 gap-2">
                            <div><label className="mb-1 block text-xs text-zinc-500">Weight</label><input type="number" step="2.5" value={supersetInput.weight} onChange={(e) => setSupersetInputs((prev) => ({ ...prev, [ex.exerciseId]: { ...supersetInput, weight: e.target.value } }))} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                            <div><label className="mb-1 block text-xs text-zinc-500">Reps</label><input type="number" value={supersetInput.reps} onChange={(e) => setSupersetInputs((prev) => ({ ...prev, [ex.exerciseId]: { ...supersetInput, reps: e.target.value } }))} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                            <div><label className="mb-1 block text-xs text-zinc-500">RIR</label><input type="number" step="0.5" min="0" max="5" value={supersetInput.rir} onChange={(e) => setSupersetInputs((prev) => ({ ...prev, [ex.exerciseId]: { ...supersetInput, rir: e.target.value } }))} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                          </div>
                        )}

                        <div className="flex gap-2">
                          <button onClick={() => handleLogSupersetPair(ex)} className="flex-1 rounded-md bg-zinc-700 py-2.5 text-sm font-semibold text-white hover:bg-zinc-600">
                            Log Superset Pair {setsForExercise.filter((s) => s.setType === 'SUPERSET_A').length + 1}
                          </button>
                          <button onClick={() => setSupersetPartners((prev) => ({ ...prev, [ex.exerciseId]: null }))} className="rounded-md border border-zinc-700 px-3 text-xs text-zinc-500 hover:text-zinc-300">Change</button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* ── MYOREP input ── */}
                {mode === 'MYOREP' && !isComplete && !supersetPartnerOf[ex.exerciseId] && (
                  <div className="space-y-3">
                    {ex.isUnilateral && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => { if (myoPhase === 'activation') setUnilateralPhase((prev) => ({ ...prev, [ex.exerciseId]: 'LEFT' })); }}
                          disabled={myoPhase !== 'activation'}
                          className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                            (unilateralPhase[ex.exerciseId] ?? 'LEFT') === 'LEFT'
                              ? 'bg-emerald-600 text-white' : 'bg-zinc-800 text-zinc-500 hover:bg-zinc-700 disabled:cursor-not-allowed'
                          }`}
                        >LEFT</button>
                        <span className="text-xs text-zinc-600">→</span>
                        <button
                          type="button"
                          onClick={() => { if (myoPhase === 'activation') setUnilateralPhase((prev) => ({ ...prev, [ex.exerciseId]: 'RIGHT' })); }}
                          disabled={myoPhase !== 'activation'}
                          className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                            (unilateralPhase[ex.exerciseId] ?? 'LEFT') === 'RIGHT'
                              ? 'bg-emerald-600 text-white' : 'bg-zinc-800 text-zinc-500 hover:bg-zinc-700 disabled:cursor-not-allowed'
                          }`}
                        >RIGHT</button>
                        <span className="ml-2 text-xs text-zinc-500">
                          logging {unilateralPhase[ex.exerciseId] ?? 'LEFT'} side
                        </span>
                      </div>
                    )}
                    <div className={`rounded-lg p-3 text-xs ${myoPhase === 'activation' ? 'bg-blue-900/20 text-blue-400' : 'bg-purple-900/20 text-purple-400'}`}>
                      {myoPhase === 'activation'
                        ? 'Activation set: 12–30 reps, 0–1 RIR. Go close to failure.'
                        : 'Mini-set: 3–5 reps, 20–30s rest between. Stop when reps drop below 3.'}
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div><label className="mb-1 block text-xs text-zinc-500">Weight</label><input type="number" step="2.5" value={input.weight} onChange={(e) => updateInput(ex.exerciseId, 'weight', e.target.value, currentSide ?? undefined)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                      <div><label className="mb-1 block text-xs text-zinc-500">Reps</label><input type="number" value={input.reps} onChange={(e) => updateInput(ex.exerciseId, 'reps', e.target.value, currentSide ?? undefined)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                      <div><label className="mb-1 block text-xs text-zinc-500">RIR</label><input type="number" step="0.5" min="0" max="5" value={input.rir} onChange={(e) => updateInput(ex.exerciseId, 'rir', e.target.value, currentSide ?? undefined)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => handleLogMyorep(ex)} className="flex-1 rounded-md bg-zinc-700 py-2.5 text-sm font-semibold text-white hover:bg-zinc-600">
                        {myoPhase === 'activation' ? 'Log Activation Set' : `Log Mini-set ${setsForExercise.filter((s) => s.setType === 'MYOREP_MINI').length + 1}`}
                      </button>
                      {myoPhase === 'mini' && (
                        <button onClick={() => handleEndMyorep(ex.exerciseId)} className="rounded-md border border-zinc-700 px-3 text-xs text-zinc-400 hover:text-emerald-400 hover:border-emerald-700">Done</button>
                      )}
                    </div>
                    {myoPhase === 'mini' && (
                      <p className="text-xs text-zinc-600">
                        {setsForExercise.filter((s) => s.setType === 'MYOREP_MINI').length} mini-sets logged · tap Done when reps drop below 3
                      </p>
                    )}
                  </div>
                )}

                {/* ── DROP SET input ── */}
                {/* Drop sets stay available after the exercise is complete —
                    they're commonly a finisher after the working sets. */}
                {mode === 'DROPSET' && !supersetPartnerOf[ex.exerciseId] && (
                  <div className="space-y-3">
                    {ex.isUnilateral && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => { if (!inDrop) setUnilateralPhase((prev) => ({ ...prev, [ex.exerciseId]: 'LEFT' })); }}
                          disabled={inDrop}
                          className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                            (unilateralPhase[ex.exerciseId] ?? 'LEFT') === 'LEFT'
                              ? 'bg-emerald-600 text-white' : 'bg-zinc-800 text-zinc-500 hover:bg-zinc-700 disabled:cursor-not-allowed'
                          }`}
                        >LEFT</button>
                        <span className="text-xs text-zinc-600">→</span>
                        <button
                          type="button"
                          onClick={() => { if (!inDrop) setUnilateralPhase((prev) => ({ ...prev, [ex.exerciseId]: 'RIGHT' })); }}
                          disabled={inDrop}
                          className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                            (unilateralPhase[ex.exerciseId] ?? 'LEFT') === 'RIGHT'
                              ? 'bg-emerald-600 text-white' : 'bg-zinc-800 text-zinc-500 hover:bg-zinc-700 disabled:cursor-not-allowed'
                          }`}
                        >RIGHT</button>
                        <span className="ml-2 text-xs text-zinc-500">
                          logging {unilateralPhase[ex.exerciseId] ?? 'LEFT'} side
                        </span>
                      </div>
                    )}
                    <div className={`rounded-lg p-3 text-xs ${!inDrop ? 'bg-orange-900/20 text-orange-400' : 'bg-red-900/20 text-red-400'}`}>
                      {!inDrop
                        ? 'Primary set: go to failure or 0–1 RIR. Then immediately reduce weight.'
                        : `Drop ${dropSetsLogged + 1}: reduce weight 20–30% and go again.`}
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div><label className="mb-1 block text-xs text-zinc-500">Weight</label><input type="number" step="2.5" value={input.weight} onChange={(e) => updateInput(ex.exerciseId, 'weight', e.target.value, currentSide ?? undefined)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                      <div><label className="mb-1 block text-xs text-zinc-500">Reps</label><input type="number" value={input.reps} onChange={(e) => updateInput(ex.exerciseId, 'reps', e.target.value, currentSide ?? undefined)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                      <div><label className="mb-1 block text-xs text-zinc-500">RIR</label><input type="number" step="0.5" min="0" max="5" value={input.rir} onChange={(e) => updateInput(ex.exerciseId, 'rir', e.target.value, currentSide ?? undefined)} className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-center text-sm text-white focus:border-emerald-500 focus:outline-none" /></div>
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => handleLogDropSet(ex)} className="flex-1 rounded-md bg-zinc-700 py-2.5 text-sm font-semibold text-white hover:bg-zinc-600">
                        {!inDrop ? 'Log Primary Set' : `Log Drop ${dropSetsLogged + 1}`}
                      </button>
                      {inDrop && (
                        <button onClick={() => handleEndDropSet(ex.exerciseId)} className="rounded-md border border-zinc-700 px-3 text-xs text-zinc-400 hover:text-emerald-400 hover:border-emerald-700">Done</button>
                      )}
                    </div>
                    {inDrop && (
                      <p className="text-xs text-zinc-600">
                        {dropSetsLogged} drop{dropSetsLogged !== 1 ? 's' : ''} logged · tap Done when finished
                      </p>
                    )}
                  </div>
                )}

                {isComplete && (
                  endedEarly ? (
                    <div className="space-y-1 text-center">
                      <p className="text-sm text-emerald-400">
                        ✓ Done at {completedSetCount} of {ex.targetSets} sets
                      </p>
                      <button
                        onClick={() => setEndedEarlyIds((prev) => prev.filter((id) => id !== ex.exerciseId))}
                        className="text-xs text-zinc-500 hover:text-zinc-300"
                      >
                        Actually, keep going
                      </button>
                    </div>
                  ) : (
                    <p className="text-center text-sm text-emerald-400">✓ All {ex.targetSets} sets complete</p>
                  )
                )}

                <div className="space-y-2 border-t border-zinc-800 pt-3 text-center">
                  {/* Stop short but KEEP the sets — for a 2-set day. Removing,
                      below, deletes them instead. */}
                  {!isComplete && completedSetCount > 0 && (
                    <button
                      onClick={() => {
                        setEndedEarlyIds((prev) => prev.includes(ex.exerciseId) ? prev : [...prev, ex.exerciseId]);
                        setExpandedExercise(null);
                      }}
                      className="w-full rounded-md border border-emerald-800 py-2 text-xs font-semibold text-emerald-400 hover:border-emerald-600 hover:bg-emerald-950/30"
                    >
                      ✓ Done with this exercise ({completedSetCount} of {ex.targetSets} sets)
                    </button>
                  )}
                  <button
                    onClick={() => handleRemoveExercise(ex)}
                    className="text-xs text-zinc-600 hover:text-red-400"
                  >
                    Remove from this workout
                  </button>
                </div>
              </div>
            )}
          </div>
          {/* Drop indicator at the very bottom of the list */}
          {dropAtEnd && index === exerciseOrder.length - 1 && (
            <div className="mx-2 h-1.5 rounded-full bg-emerald-500 shadow-[0_0_10px] shadow-emerald-500/60 animate-pulse" />
          )}
          </Fragment>
        );
      })}

      {restToast && (
        <div className="pointer-events-none fixed bottom-24 left-1/2 z-50 w-[92%] max-w-md -translate-x-1/2 rounded-xl border border-yellow-700 bg-yellow-950/95 p-3 shadow-2xl backdrop-blur">
          <div className="flex items-start gap-2">
            <span aria-hidden className="text-base leading-none">⏱</span>
            <p className="flex-1 text-xs text-yellow-200">{restToast}</p>
            <button
              onClick={() => setRestToast(null)}
              aria-label="Dismiss"
              className="pointer-events-auto text-sm leading-none text-yellow-600 hover:text-yellow-300"
            >×</button>
          </div>
        </div>
      )}

      <div className="fixed bottom-0 left-0 right-0 border-t border-zinc-800 bg-zinc-950/95 p-4 backdrop-blur">
        <div className="mx-auto max-w-2xl space-y-2">

          {/* Add exercise search panel */}
          {showAddExercise && (
            <div className="rounded-xl border border-zinc-700 bg-zinc-900 shadow-xl mb-2">
              <div className="p-3">
                <input
                  type="text"
                  value={addExerciseSearch}
                  onChange={(e) => setAddExerciseSearch(e.target.value)}
                  placeholder="Search exercises..."
                  autoFocus
                  className="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <ul className="max-h-72 overflow-y-auto">
                {filteredAddExercises.length === 0 && (
                  <li className="p-3 text-center text-xs text-zinc-500">No exercises found.</li>
                )}
                {filteredAddExercises.map((ex) => {
                  const isConfiguring = configuringId === ex.id;
                  const cfg = getAdHocConfig(ex.id);
                  const timeBased = ex.isTimeBased ?? false;
                  return (
                    <li key={ex.id} className="border-b border-zinc-800 last:border-b-0">
                      <button
                        type="button"
                        onClick={() => setConfiguringId(isConfiguring ? null : ex.id)}
                        className={`flex w-full items-center justify-between px-4 py-2.5 text-left hover:bg-zinc-800 ${isConfiguring ? 'bg-zinc-800' : ''}`}
                      >
                        <span className="text-sm text-white">{ex.name}</span>
                        <span className="ml-2 text-xs text-zinc-500">{ex.primaryMuscle.replace(/_/g, ' ')}</span>
                      </button>

                      {isConfiguring && (
                        <div className="space-y-3 border-t border-zinc-800 bg-zinc-950/40 px-4 py-3">
                          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                            <AdHocStepper label="Sets" value={cfg.sets}
                              onDec={() => adjustAdHocConfig(ex.id, 'sets', -1)}
                              onInc={() => adjustAdHocConfig(ex.id, 'sets', 1)} />
                            <AdHocStepper label={timeBased ? 'Min sec' : 'Min reps'} value={cfg.repMin}
                              onDec={() => adjustAdHocConfig(ex.id, 'repMin', timeBased ? -5 : -1)}
                              onInc={() => adjustAdHocConfig(ex.id, 'repMin', timeBased ? 5 : 1)} />
                            <AdHocStepper label={timeBased ? 'Max sec' : 'Max reps'} value={cfg.repMax}
                              onDec={() => adjustAdHocConfig(ex.id, 'repMax', timeBased ? -5 : -1)}
                              onInc={() => adjustAdHocConfig(ex.id, 'repMax', timeBased ? 5 : 1)} />
                            <AdHocStepper label="RIR" value={cfg.rir}
                              onDec={() => adjustAdHocConfig(ex.id, 'rir', -1)}
                              onInc={() => adjustAdHocConfig(ex.id, 'rir', 1)} />
                            <AdHocStepper label="Rest (s)" value={cfg.restTimerSecs}
                              onDec={() => adjustAdHocConfig(ex.id, 'restTimerSecs', -15)}
                              onInc={() => adjustAdHocConfig(ex.id, 'restTimerSecs', 15)} />
                          </div>
                          <button
                            type="button"
                            onClick={() => addAdHocExercise(ex)}
                            className="w-full rounded-md bg-emerald-600 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
                          >
                            Add · {cfg.sets} × {cfg.repMin}–{cfg.repMax}{timeBased ? 's' : ''} · {cfg.rir} RIR · {cfg.restTimerSecs}s rest
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setShowAddExercise((v) => !v)}
              className="rounded-md border border-zinc-700 px-4 py-3 text-sm font-semibold text-zinc-400 hover:border-zinc-500 hover:text-white"
            >
              {showAddExercise ? '✕' : '+ Exercise'}
            </button>
            <button
              onClick={handleFinish}
              disabled={isSubmitting}
              className="flex-1 rounded-md bg-emerald-600 py-3 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {isSubmitting ? 'Saving...' : 'Finish Workout'}
            </button>
          </div>

          <div className="mt-2 flex items-center justify-center gap-6">
            <button
              type="button"
              onClick={() => router.push('/dashboard')}
              className="text-xs text-zinc-500 hover:text-zinc-300"
            >
              Leave &amp; resume later
            </button>
            <button
              type="button"
              onClick={handleCancelWorkout}
              disabled={isSubmitting}
              className="text-xs text-zinc-600 hover:text-red-400 disabled:opacity-50"
            >
              Discard workout
            </button>
          </div>

        </div>
      </div>
    </div>
  );
}
