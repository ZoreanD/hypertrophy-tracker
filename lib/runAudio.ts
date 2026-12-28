// Audio coaching engine for Live Run Tracker:
//   - 3-2-1-Run headphone countdown tones & speech
//   - Strava-style mile / half-mile announcements ("1 mile in 9 minutes 20 seconds")
//   - Goal-pace comparison (ahead / behind / on target)
//   - Goal-crossing celebration cue ("Goal reached! ...")
// All browser AudioContext / speechSynthesis calls are safely guarded so muted,
// older, or headless browsers never throw. On Capacitor Android, audio routes
// through ZoreanNativePlugin with AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK.

import { isNativeAndroid, speakNativeAudioCue, type CueTone } from './nativeBridge';

export function formatSpokenDuration(totalSecs: number): string {
  const safe = Math.max(0, Math.round(totalSecs));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;

  const parts: string[] = [];
  if (h > 0) parts.push(`${h} ${h === 1 ? 'hour' : 'hours'}`);
  if (m > 0) parts.push(`${m} ${m === 1 ? 'minute' : 'minutes'}`);
  if (s > 0 || parts.length === 0) parts.push(`${s} ${s === 1 ? 'second' : 'seconds'}`);
  return parts.join(' ');
}

function formatSpokenMiles(distanceMiles: number): string {
  const rounded = Math.round(distanceMiles * 100) / 100;
  if (rounded === 1) return '1 mile';
  return `${rounded} miles`;
}

export function buildSplitAnnouncement(opts: {
  distanceMiles: number;
  totalMovingSecs: number;
  splitSecs: number;
  isFirstSplit: boolean;
  targetPaceSecsPerMi?: number | null;
}): string {
  const distLabel = formatSpokenMiles(opts.distanceMiles);
  const isSingle = opts.isFirstSplit || (opts.distanceMiles === 1 && Math.abs(opts.totalMovingSecs - opts.splitSecs) <= 2);

  let msg = isSingle
    ? `${distLabel} in ${formatSpokenDuration(opts.totalMovingSecs)}`
    : `${distLabel} in ${formatSpokenDuration(opts.totalMovingSecs)}, split ${formatSpokenDuration(opts.splitSecs)}`;

  if (opts.targetPaceSecsPerMi != null && opts.targetPaceSecsPerMi > 0) {
    const expected = Math.round(opts.targetPaceSecsPerMi * opts.distanceMiles);
    const diff = Math.round(opts.totalMovingSecs) - expected;
    if (Math.abs(diff) <= 2) {
      msg += ', right on goal pace';
    } else if (diff < -2) {
      msg += `, ${formatSpokenDuration(Math.abs(diff))} ahead of goal pace`;
    } else {
      msg += `, ${formatSpokenDuration(diff)} behind goal pace`;
    }
  }

  return msg;
}

export function buildGoalReachedAnnouncement(
  goalLabel: string,
  totalMovingSecs: number,
  targetDurationSecs?: number | null,
): string {
  let msg = `Goal reached! ${goalLabel} completed in ${formatSpokenDuration(totalMovingSecs)}`;
  if (targetDurationSecs != null && targetDurationSecs > 0) {
    const diff = Math.round(totalMovingSecs) - Math.round(targetDurationSecs);
    if (diff === 0) {
      msg += ', right on target time';
    } else if (diff < 0) {
      msg += `, ${formatSpokenDuration(Math.abs(diff))} under target`;
    } else {
      msg += `, ${formatSpokenDuration(diff)} over target`;
    }
  }
  return `${msg}!`;
}

export function playCueTone(kind: 'tick' | 'go' | 'split' | 'goal') {
  if (isNativeAndroid()) return;
  try {
    if (typeof window === 'undefined') return;
    const w = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Ctx = w.AudioContext ?? w.webkitAudioContext;
    if (!Ctx) return;

    const ctx = new Ctx();
    const now = ctx.currentTime;

    const beep = (freq: number, startOffset: number, dur: number, gainPeak = 0.14) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === 'tick' ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + startOffset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + dur + 0.02);
    };

    if (kind === 'tick') beep(440, 0, 0.11, 0.12);
    else if (kind === 'go') beep(880, 0, 0.24, 0.18);
    else if (kind === 'split') beep(660, 0, 0.15, 0.16);
    else if (kind === 'goal') {
      beep(660, 0, 0.14, 0.18);
      beep(880, 0.18, 0.28, 0.2);
    }

    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 900);
  } catch {
    // Audio playback is best-effort only
  }
}

export function speakCue(
  text: string,
  opts?: { interrupt?: boolean; tone?: CueTone; onCue?: (text: string) => void },
) {
  opts?.onCue?.(text);
  try {
    if (typeof window === 'undefined') return;
    const w = window as unknown as Record<string, unknown>;
    const existing = Array.isArray(w.__ZOREAN_LAST_CUES__) ? (w.__ZOREAN_LAST_CUES__ as string[]) : [];
    w.__ZOREAN_LAST_CUES__ = [...existing, text].slice(-10);

    if (isNativeAndroid()) {
      speakNativeAudioCue(text, opts?.tone, opts?.interrupt);
      return;
    }

    if ('speechSynthesis' in window) {
      if (opts?.interrupt) {
        window.speechSynthesis.cancel();
      }
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.05;
      window.speechSynthesis.speak(utter);
    }
  } catch {
    // Speech synthesis is best-effort only
  }
}
