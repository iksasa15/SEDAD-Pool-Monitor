import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import {
  getGetEsp32TelemetryQueryKey,
  useGetEsp32Telemetry,
  type Esp32Telemetry,
  type PoolDevice,
} from '@workspace/api-client-react';
import { mockPoolStatus } from '@/data/mock-data';

// Display-only age warning, not a water-safety threshold. Poll every 15 seconds.
export const TELEMETRY_STALE_MS = 60_000;
const QUERY_KEY = getGetEsp32TelemetryQueryKey();

function isTelemetry(value: unknown): value is Esp32Telemetry {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  return ['id', 'deviceId', 'recordedAt', 'temperature_status', 'tds_status',
    'distance_status', 'ai_status', 'net_status'].every(key => typeof row[key] === 'string')
    && Number.isFinite(Date.parse(String(row.recordedAt)))
    && finite(row.temperature) && finite(row.tds) && finite(row.voltage)
    && (row.distance === null || finite(row.distance))
    && (row.water_depth === null || finite(row.water_depth));
}

export function latestTelemetry(data: unknown, deviceId: string | null): Esp32Telemetry | null {
  if (!deviceId || !Array.isArray(data)) return null;
  return data.filter(isTelemetry).filter(row => row.deviceId === deviceId)
    .reduce<Esp32Telemetry | null>((latest, row) =>
      !latest || Date.parse(row.recordedAt) > Date.parse(latest.recordedAt) ? row : latest, null);
}

export function telemetryIsStale(row: Esp32Telemetry, now: number): boolean {
  const age = now - Date.parse(row.recordedAt);
  // A future timestamp is not evidence of freshness.
  return age < 0 || age >= TELEMETRY_STALE_MS;
}

export function formatTelemetryTimestamp(timestamp: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Riyadh', year: 'numeric', month: 'short', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(new Date(timestamp)) + ' (Asia/Riyadh)';
}

export function useEsp32Telemetry({
  devices, enabled, devicesUsingMock,
}: { devices: PoolDevice[]; enabled: boolean; devicesUsingMock: boolean }) {
  const pis = devices.filter(device => device.type === 'Raspberry Pi');
  const deviceId = !devicesUsingMock && pis.length === 1 ? pis[0].id : null;
  const query = useGetEsp32Telemetry({
    query: {
      queryKey: QUERY_KEY,
      enabled: enabled && deviceId !== null,
      refetchInterval: 15_000,
      retry: false,
    },
  });
  const [saved, setSaved] = useState<{ deviceId: string; row: Esp32Telemetry } | null>(null);
  const [now, setNow] = useState(Date.now);
  const candidate = latestTelemetry(query.data, deviceId);
  const status = Number((query.error as { status?: number } | null)?.status);
  const denied = status === 401 || status === 403;
  const retained = saved?.deviceId === deviceId ? saved.row : null;
  const row = !enabled || denied ? null : candidate && (
    !retained || Date.parse(candidate.recordedAt) >= Date.parse(retained.recordedAt)
  ) ? candidate : retained;

  useEffect(() => {
    if (!enabled || denied || !deviceId) {
      setSaved(null);
    } else if (candidate) {
      setSaved(previous => previous?.deviceId === deviceId
        && Date.parse(previous.row.recordedAt) >= Date.parse(candidate.recordedAt)
        ? previous : { deviceId, row: candidate });
    }
  }, [enabled, denied, deviceId, candidate]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') setNow(Date.now());
    });
    return () => { clearInterval(timer); subscription.remove(); };
  }, []);

  const stale = row !== null && telemetryIsStale(row, Math.max(now, Date.now()));
  const unavailable = query.isError || query.fetchStatus === 'paused'
    || (!candidate && row !== null);
  const demo = enabled && !denied && !row && (devicesUsingMock
    || (deviceId !== null && (query.isSuccess || query.isError)));
  const title = denied ? (status === 401 ? 'Sign in to view telemetry' : 'Pool access pending')
    : row ? (stale ? 'Saved ESP32 readings · Stale'
      : unavailable ? 'Saved ESP32 readings · Refresh unavailable' : 'ESP32 readings · API')
      : demo ? 'Demo fallback · No usable ESP32 readings'
        : !deviceId ? 'ESP32 readings · Device not identified' : 'Loading ESP32 readings…';
  return {
    row, stale, demo, denied, title,
    temperature: row ? String(row.temperature)
      : demo ? String(mockPoolStatus.sensorReading.temperature) : '—',
    // There is no defined demo TDS value. Never derive one from salinity.
    tds: row ? String(row.tds) : '—',
    recordedAt: row ? formatTelemetryTimestamp(row.recordedAt) : null,
    refetch: query.refetch,
  };
}
