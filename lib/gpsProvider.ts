// Abstracted GPS provider so the Live Run Tracker works identically on Web/PWA
// today and uses the Capacitor Android Foreground Service when running inside the
// native APK (`ZoreanNativePlugin.kt`).

import { getNativeBridge } from './nativeBridge';

export type GpsFix = {
  lat: number;
  lon: number;
  ele: number | null;
  accuracy: number | null;
  speed: number | null;
  timeMs: number;
};

export type GpsWatchHandle = {
  stop: () => void;
};

export type GpsProvider = {
  isNative: boolean;
  watch: (onFix: (fix: GpsFix) => void, onError: (msg: string) => void) => GpsWatchHandle;
};

const MAX_ACCEPTED_ACCURACY_METERS = 65;

export function getGpsProvider(): GpsProvider {
  const bridge = getNativeBridge();
  if (bridge) {
    return {
      isNative: true,
      watch: (onFix, onError) => {
        let stopped = false;
        let fixSub: { remove: () => Promise<void> } | null = null;
        let errSub: { remove: () => Promise<void> } | null = null;

        // In Capacitor 7 Android, Plugins.<Name>.addListener returns { remove }
        // synchronously (NOT a Promise). Wrap with Promise.resolve so both sync
        // native handles and async wrappers work without throwing.
        try {
          Promise.resolve(
            bridge.addListener('gpsFix', (data) => {
              if (stopped || !data || typeof data !== 'object') return;
              const lat = Number(data.lat);
              const lon = Number(data.lon);
              if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
              const acc = data.accuracy != null ? Number(data.accuracy) : null;
              if (acc != null && Number.isFinite(acc) && acc > MAX_ACCEPTED_ACCURACY_METERS) return;
              onFix({
                lat,
                lon,
                ele: data.ele != null && Number.isFinite(Number(data.ele)) ? Number(data.ele) : null,
                accuracy: acc != null && Number.isFinite(acc) ? acc : null,
                speed: data.speed != null && Number.isFinite(Number(data.speed)) ? Number(data.speed) : null,
                timeMs: Number(data.timeMs) || Date.now(),
              });
            }),
          )
            .then((h) => {
              if (stopped) {
                try {
                  Promise.resolve(h?.remove?.()).catch(() => {});
                } catch {
                  // ignore
                }
              } else if (h) {
                fixSub = h;
              }
            })
            .catch(() => {});
        } catch (e) {
          if (!stopped) onError(e instanceof Error ? e.message : 'Failed to listen for GPS fixes.');
        }

        try {
          Promise.resolve(
            bridge.addListener('gpsError', (data) => {
              if (stopped) return;
              const msg =
                data && typeof data === 'object' && typeof data.message === 'string'
                  ? data.message
                  : 'Unable to acquire GPS signal.';
              onError(msg);
            }),
          )
            .then((h) => {
              if (stopped) {
                try {
                  Promise.resolve(h?.remove?.()).catch(() => {});
                } catch {
                  // ignore
                }
              } else if (h) {
                errSub = h;
              }
            })
            .catch(() => {});
        } catch {
          // Non-fatal: GPS error listener failed to attach
        }

        try {
          Promise.resolve(bridge.startGpsRun({ title: 'Run Active', subtitle: 'Tracking GPS…' })).catch(
            (e) => {
              if (!stopped) onError(e instanceof Error ? e.message : 'Failed to start native GPS');
            },
          );
        } catch (e) {
          if (!stopped) onError(e instanceof Error ? e.message : 'Failed to start native GPS');
        }

        return {
          stop: () => {
            stopped = true;
            try {
              Promise.resolve(fixSub?.remove?.()).catch(() => {});
            } catch {
              // ignore
            }
            try {
              Promise.resolve(errSub?.remove?.()).catch(() => {});
            } catch {
              // ignore
            }
            try {
              Promise.resolve(bridge.stopGpsRun()).catch(() => {});
            } catch {
              // ignore
            }
          },
        };
      },
    };
  }

  if (typeof window !== 'undefined') {
    const native = (window as unknown as Record<string, unknown>).__ZOREAN_NATIVE_GPS__ as
      | GpsProvider
      | undefined;
    if (native && typeof native.watch === 'function') {
      return {
        isNative: true,
        watch: (onFix, onError) => native.watch(onFix, onError),
      };
    }
  }

  return {
    isNative: false,
    watch: (onFix, onError) => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        onError('Geolocation is not supported by this browser.');
        return { stop: () => {} };
      }

      const id = navigator.geolocation.watchPosition(
        (pos) => {
          const { latitude, longitude, altitude, accuracy, speed } = pos.coords;
          if (accuracy != null && Number.isFinite(accuracy) && accuracy > MAX_ACCEPTED_ACCURACY_METERS) {
            return;
          }
          onFix({
            lat: latitude,
            lon: longitude,
            ele: altitude != null && Number.isFinite(altitude) ? altitude : null,
            accuracy: accuracy != null && Number.isFinite(accuracy) ? accuracy : null,
            speed: speed != null && Number.isFinite(speed) ? speed : null,
            timeMs: pos.timestamp || Date.now(),
          });
        },
        (err) => {
          onError(err.message || 'Unable to acquire GPS signal.');
        },
        {
          enableHighAccuracy: true,
          maximumAge: 1000,
          timeout: 15000,
        },
      );

      return {
        stop: () => {
          try {
            navigator.geolocation.clearWatch(id);
          } catch {
            // ignore
          }
        },
      };
    },
  };
}
