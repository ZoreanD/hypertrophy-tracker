// Abstracted GPS provider so the Live Run Tracker works identically on Web/PWA
// today and slots directly into Milestone 4's Capacitor Android Foreground Service
// when `window.__ZOREAN_NATIVE_GPS__` is injected by the native shell.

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
