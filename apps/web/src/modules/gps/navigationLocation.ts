import type { NavigationLocationSample } from './navigationEngine';

export type NavigationLocationSourceKind = 'browser-geolocation' | 'apple-native-bridge';

export type NavigationLocationSource = {
  kind: NavigationLocationSourceKind;
  start(
    onSample: (sample: NavigationLocationSample) => void,
    onError: (error: string) => void
  ): () => void;
};

type NativeBridgePayload = {
  event?: string;
  latitude?: number;
  longitude?: number;
  horizontal_accuracy_m?: number | null;
  course_deg?: number | null;
  speed_mps?: number | null;
  timestamp_ms?: number;
  error?: string;
};

type AtlasNativeWindow = Window & {
  __atlasNavigationReceive?: (payload: NativeBridgePayload) => void;
  webkit?: {
    messageHandlers?: {
      atlasNavigation?: {
        postMessage(message: unknown): void;
      };
    };
  };
};

function finiteOrNull(value: unknown, min = -Infinity, max = Infinity) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null;
}

function validatedSample(lat: unknown, lon: unknown, accuracy: unknown, heading: unknown, speed: unknown, timestamp: unknown): NavigationLocationSample | null {
  const latitude = finiteOrNull(lat, -90, 90);
  const longitude = finiteOrNull(lon, -180, 180);
  const observedAt = finiteOrNull(timestamp, 1);
  if (latitude === null || longitude === null || observedAt === null) return null;
  return { lat: latitude, lon: longitude, accuracy_m: finiteOrNull(accuracy, 0), heading_deg: finiteOrNull(heading, 0, 360), speed_mps: finiteOrNull(speed, 0), timestamp: observedAt };
}

const activeNativeSessions = new WeakMap<AtlasNativeWindow, () => void>();

function nativeBridgeSource(nativeWindow: AtlasNativeWindow): NavigationLocationSource | null {
  const handler = nativeWindow.webkit?.messageHandlers?.atlasNavigation;
  if (!handler) return null;

  return {
    kind: 'apple-native-bridge',
    start(onSample, onError) {
      activeNativeSessions.get(nativeWindow)?.();
      let stopped = false;
      const receive = (payload: NativeBridgePayload) => {
        if (stopped || nativeWindow.__atlasNavigationReceive !== receive) return;
        if (payload?.event === 'error') {
          onError(String(payload.error || 'native_location_error'));
          return;
        }
        if (payload?.event !== 'location') return;
        const sample = validatedSample(payload.latitude, payload.longitude, payload.horizontal_accuracy_m, payload.course_deg, payload.speed_mps, payload.timestamp_ms);
        if (sample) onSample(sample);
      };
      const stop = () => {
        if (stopped) return;
        stopped = true;
        if (activeNativeSessions.get(nativeWindow) !== stop) return;
        activeNativeSessions.delete(nativeWindow);
        if (nativeWindow.__atlasNavigationReceive === receive) delete nativeWindow.__atlasNavigationReceive;
        try { handler.postMessage({ operation: 'stop' }); } catch {}
      };
      activeNativeSessions.set(nativeWindow, stop);
      nativeWindow.__atlasNavigationReceive = receive;
      try {
        handler.postMessage({
          operation: 'start',
          desired_accuracy: 'best_for_navigation',
          activity_type: 'automotive_navigation'
        });
      } catch {
        stop();
        onError('native_location_unavailable');
      }
      return stop;
    }
  };
}

function browserSource(): NavigationLocationSource {
  return {
    kind: 'browser-geolocation',
    start(onSample, onError) {
      const geolocation = typeof navigator !== 'undefined' ? navigator.geolocation : undefined;
      if (!geolocation) {
        onError('geolocation_unavailable');
        return () => {};
      }
      let stopped = false;
      let id: number;
      try {
        id = geolocation.watchPosition((position) => {
          if (stopped) return;
          const sample = validatedSample(position.coords.latitude, position.coords.longitude, position.coords.accuracy, position.coords.heading, position.coords.speed, position.timestamp);
          if (sample) onSample(sample);
        }, (error) => {
          if (!stopped) onError(error.code === 1 ? 'geolocation_permission_denied' : 'geolocation_unavailable');
        }, {
          enableHighAccuracy: true,
          maximumAge: 0,
          timeout: 10_000
        });
      } catch {
        stopped = true;
        onError('geolocation_unavailable');
        return () => {};
      }
      return () => {
        if (stopped) return;
        stopped = true;
        try { geolocation.clearWatch(id); } catch {}
      };
    }
  };
}

export function createNavigationLocationSource(): NavigationLocationSource {
  if (typeof window !== 'undefined') {
    const native = nativeBridgeSource(window as AtlasNativeWindow);
    if (native) return native;
  }
  return browserSource();
}
