// Safe, zero-dependency bridge to the Capacitor Android native plugin
// (`ZoreanNativePlugin.kt`). Every helper cleanly no-ops on web / iOS browsers.

import type { GpsFix } from './gpsProvider';

export type CueTone = 'tick' | 'go' | 'split' | 'goal';

export type ZoreanNativeBridge = {
  ensureRunPermissions?: () => Promise<{ granted: boolean }>;
  startGpsRun(opts: { title: string; subtitle: string }): Promise<void>;
  updateRunBanner(opts: { title: string; subtitle: string }): Promise<void>;
  stopGpsRun(): Promise<void>;
  drainBufferedFixes(): Promise<{ fixes: GpsFix[] }>;
  addListener(
    event: 'gpsFix' | 'gpsError',
    cb: (data: Record<string, unknown>) => void,
  ): { remove: () => Promise<void> } | Promise<{ remove: () => Promise<void> }>;
  startWorkoutBanner(opts: {
    focus: string;
    startedAtMs: number;
    restEndTimeMs?: number;
  }): Promise<void>;
  updateWorkoutBanner(opts: {
    focus: string;
    startedAtMs: number;
    restEndTimeMs?: number;
  }): Promise<void>;
  stopWorkoutBanner(): Promise<void>;
  scheduleRestAlarm(opts: {
    fireAtMs: number;
    title?: string;
    body?: string;
  }): Promise<void>;
  cancelRestAlarm(): Promise<void>;
  speakCue(opts: {
    text: string;
    tone?: CueTone;
    interrupt?: boolean;
  }): Promise<void>;
};

type CapacitorGlobal = {
  isNativePlatform?: () => boolean;
  Plugins?: Record<string, unknown>;
};

export function getNativeBridge(): ZoreanNativeBridge | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap) return null;
  const plugin = cap.Plugins?.ZoreanNative as ZoreanNativeBridge | undefined;
  if (!plugin || typeof plugin.startGpsRun !== 'function') return null;
  return plugin;
}

export function isNativeAndroid(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  return Boolean(cap?.isNativePlatform?.() && getNativeBridge());
}

export async function ensureNativeRunPermissions(): Promise<boolean> {
  const bridge = getNativeBridge();
  if (!bridge || typeof bridge.ensureRunPermissions !== 'function') return true;
  try {
    const res = await Promise.resolve(bridge.ensureRunPermissions());
    return Boolean(res?.granted);
  } catch {
    return false;
  }
}

export function startNativeGpsRun(title: string, subtitle: string): Promise<void> {
  const bridge = getNativeBridge();
  if (!bridge) return Promise.resolve();
  try {
    return Promise.resolve(bridge.startGpsRun({ title, subtitle })).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

export function updateNativeRunBanner(title: string, subtitle: string): Promise<void> {
  const bridge = getNativeBridge();
  if (!bridge) return Promise.resolve();
  try {
    return Promise.resolve(bridge.updateRunBanner({ title, subtitle })).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

export function stopNativeGpsRun(): Promise<void> {
  const bridge = getNativeBridge();
  if (!bridge) return Promise.resolve();
  try {
    return Promise.resolve(bridge.stopGpsRun()).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

export async function drainNativeGpsFixes(): Promise<GpsFix[]> {
  const bridge = getNativeBridge();
  if (!bridge) return [];
  try {
    const res = await Promise.resolve(bridge.drainBufferedFixes());
    return Array.isArray(res?.fixes) ? res.fixes : [];
  } catch {
    return [];
  }
}

export function startNativeWorkoutBanner(
  focus: string,
  startedAtMs: number,
  restEndTimeMs?: number,
): Promise<void> {
  const bridge = getNativeBridge();
  if (!bridge) return Promise.resolve();
  try {
    return Promise.resolve(
      bridge.startWorkoutBanner({ focus, startedAtMs, restEndTimeMs: restEndTimeMs ?? 0 }),
    ).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

export function updateNativeWorkoutBanner(
  focus: string,
  startedAtMs: number,
  restEndTimeMs?: number,
): Promise<void> {
  const bridge = getNativeBridge();
  if (!bridge) return Promise.resolve();
  try {
    return Promise.resolve(
      bridge.updateWorkoutBanner({ focus, startedAtMs, restEndTimeMs: restEndTimeMs ?? 0 }),
    ).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

export function stopNativeWorkoutBanner(): Promise<void> {
  const bridge = getNativeBridge();
  if (!bridge) return Promise.resolve();
  try {
    return Promise.resolve(bridge.stopWorkoutBanner()).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

export function scheduleNativeRestAlarm(
  fireAtMs: number,
  title = 'Rest Complete',
  body = 'Time for your next set!',
): Promise<void> {
  const bridge = getNativeBridge();
  if (!bridge) return Promise.resolve();
  try {
    return Promise.resolve(bridge.scheduleRestAlarm({ fireAtMs, title, body })).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

export function cancelNativeRestAlarm(): Promise<void> {
  const bridge = getNativeBridge();
  if (!bridge) return Promise.resolve();
  try {
    return Promise.resolve(bridge.cancelRestAlarm()).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

export function speakNativeAudioCue(
  text: string,
  tone?: CueTone,
  interrupt?: boolean,
): Promise<void> {
  const bridge = getNativeBridge();
  if (!bridge) return Promise.resolve();
  try {
    return Promise.resolve(bridge.speakCue({ text, tone, interrupt })).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}
