import { useRef, useState, useSyncExternalStore } from 'react';
import { onlineManager, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import {
  actOnSensorIncident, useActOnSensorIncident, useGetSensorIncident,
  useGetSensorIncidentHistory, useListSensorIncidents,
  getGetSensorIncidentQueryKey, getGetSensorIncidentHistoryQueryKey, getListSensorIncidentsQueryKey,
  type SensorIncidentActionInput, type SensorIncidentActionReceipt,
  type ActOnSensorIncidentMutationVariables,
} from '@workspace/api-client-react';
import { useUserSession } from '@/context/UserSession';
import {
  decodeSensorActionReceipt, decodeSensorIncidentDetails, decodeSensorIncidentHistory,
  decodeSensorIncidentPage, sensorError, validSensorScope, validSensorSelector,
  type SensorIncidentScope, type SensorQueryState,
} from '@/utils/sensor-incidents';
export type { SensorIncidentScope, SensorQueryState } from '@/utils/sensor-incidents';

// API-snapshot freshness only; this is NOT a sensor-health or safety threshold.
const staleTime = 15_000;
const base = { retry: false as const, staleTime, refetchInterval: staleTime,
  placeholderData: () => undefined };
const prefix = (owner: string, scope: SensorIncidentScope | null) =>
  ['sensor-incidents', owner, scope?.deviceId ?? '', scope?.ruleKey ?? ''] as const;
const encoded = (scope: SensorIncidentScope | null) => ({
  deviceId: validSensorSelector(scope?.deviceId) ? encodeURIComponent(scope.deviceId) : '',
  ruleKey: validSensorSelector(scope?.ruleKey) ? encodeURIComponent(scope.ruleKey) : '',
});
function useOnline() {
  return useSyncExternalStore(notify => onlineManager.subscribe(notify),
    () => onlineManager.isOnline(), () => true);
}

function snapshot(query: UseQueryResult<unknown, unknown>, owner: string | undefined,
  configured: boolean, empty: boolean, online: boolean) {
  let state: SensorQueryState;
  let message: string;
  if (!owner) { state = 'unauthorized'; message = 'Sign in to view sensor incidents.'; }
  else if (!configured) { state = 'unconfigured'; message = 'Select a registered device and enter a configured rule key.'; }
  else if (query.isError) ({ state, message } = sensorError(query.error));
  else if (query.fetchStatus === 'paused' || !online) {
    state = 'offline'; message = 'Offline. Only a saved API snapshot may be available.';
  } else if (query.isPending) { state = 'loading'; message = 'Loading sensor incidents…'; }
  else if (query.isStale) {
    state = 'stale'; message = 'Saved API snapshot · refresh required. This is not a sensor-health assessment.';
  } else {
    state = empty ? 'empty' : 'ready';
    message = empty ? 'No sensor incidents on this page. This does not verify pool safety.' : 'Sensor-incident API snapshot';
  }
  const hidden = !owner || !configured || state === 'unauthorized';
  return { state, message, stale: !hidden && query.data !== undefined
    && (query.isStale || query.isError || query.fetchStatus === 'paused' || !online),
  updatedAt: hidden ? 0 : query.dataUpdatedAt, isFetching: query.isFetching,
  refresh: () => owner && configured ? query.refetch() : Promise.resolve(undefined), hidden };
}

/** Dedicated wrappers delegate transport/cache fetching to the generated React Query hooks. */
export function useSensorIncidents(scope: SensorIncidentScope | null, cursor: string | null = null) {
  const session = useUserSession();
  const online = useOnline();
  const target = encoded(scope);
  const configured = validSensorScope(scope) && (cursor === null || validSensorSelector(cursor));
  const params = { limit: 25, ...(cursor ? { cursor } : {}) };
  const query = useListSensorIncidents(target.deviceId, target.ruleKey, params, { query: {
    ...base, queryKey: [...prefix(session?.userId ?? '', scope),
      ...getListSensorIncidentsQueryKey(target.deviceId, target.ruleKey, params)],
    enabled: !!session && configured,
    select: input => decodeSensorIncidentPage(input, scope!),
  } });
  const info = snapshot(query, session?.userId, configured, query.data?.records.length === 0, online);
  return { ...info, records: info.hidden ? [] : query.data?.records ?? [],
    nextCursor: info.hidden ? null : query.data?.nextCursor ?? null };
}

export function useSensorIncidentDetails(scope: SensorIncidentScope | null, id: string | null) {
  const session = useUserSession();
  const online = useOnline();
  const target = encoded(scope);
  const encodedId = validSensorSelector(id) ? encodeURIComponent(id) : '';
  const configured = validSensorScope(scope) && validSensorSelector(id);
  const query = useGetSensorIncident(target.deviceId, target.ruleKey, encodedId, { query: {
    ...base, queryKey: [...prefix(session?.userId ?? '', scope),
      ...getGetSensorIncidentQueryKey(target.deviceId, target.ruleKey, encodedId)],
    enabled: !!session && configured,
    select: input => decodeSensorIncidentDetails(input, scope!, id!),
  } });
  const info = snapshot(query, session?.userId, configured, false, online);
  return { ...info, details: info.hidden ? undefined : query.data };
}
export type SensorIncidentDetailsResult = ReturnType<typeof useSensorIncidentDetails>;

export function useSensorIncidentHistory(
  scope: SensorIncidentScope | null, id: string | null, cursor: string | null = null,
) {
  const session = useUserSession();
  const online = useOnline();
  const target = encoded(scope);
  const encodedId = validSensorSelector(id) ? encodeURIComponent(id) : '';
  const configured = validSensorScope(scope) && validSensorSelector(id)
    && (cursor === null || validSensorSelector(cursor));
  const params = { limit: 25, ...(cursor ? { cursor } : {}) };
  const query = useGetSensorIncidentHistory(target.deviceId, target.ruleKey, encodedId, params, { query: {
    ...base, queryKey: [...prefix(session?.userId ?? '', scope),
      ...getGetSensorIncidentHistoryQueryKey(target.deviceId, target.ruleKey, encodedId, params)],
    enabled: !!session && configured,
    select: input => decodeSensorIncidentHistory(input, id!),
  } });
  const info = snapshot(query, session?.userId, configured, query.data?.records.length === 0, online);
  return { ...info, records: info.hidden ? [] : query.data?.records ?? [],
    nextCursor: info.hidden ? null : query.data?.nextCursor ?? null };
}

type Attempt = {
  phase: 'pending' | 'ambiguous' | 'conflict' | 'denied' | 'error' | 'committed';
  request: Readonly<SensorIncidentActionInput>;
  message: string | null;
  receipt: SensorIncidentActionReceipt | null;
};
const noAttempt = Object.freeze({ phase: null, request: null, message: null, receipt: null });

export function useSensorIncidentActions(
  scope: SensorIncidentScope | null, id: string | null, detail: SensorIncidentDetailsResult,
) {
  const session = useUserSession();
  const online = useOnline();
  const client = useQueryClient();
  const owner = session?.userId ?? '';
  const key = ['sensor-incident-action', owner, scope?.deviceId ?? '', scope?.ruleKey ?? '', id ?? ''];
  const keyText = JSON.stringify(key);
  const [validation, setValidation] = useState<{ key: string; message: string } | null>(null);
  const current = useSyncExternalStore(
    notify => client.getQueryCache().subscribe(event => {
      if (JSON.stringify(event.query.queryKey) === keyText) notify();
    }),
    () => client.getQueryData<Attempt>(key) ?? noAttempt,
    () => noAttempt,
  );
  const inFlight = useRef(false);
  const mutation = useActOnSensorIncident({ mutation: {
    retry: false, networkMode: 'always',
    mutationFn: async (variables: ActOnSensorIncidentMutationVariables) => {
      const controller = new AbortController();
      // An abort is an ambiguous outcome, not proof that the server did not commit.
      const timer = setTimeout(() => controller.abort(), 20_000);
      try {
        return await actOnSensorIncident(variables.deviceId, variables.ruleKey, variables.incidentId,
          variables.data, { signal: controller.signal });
      } finally { clearTimeout(timer); }
    },
  } });
  const write = (attempt: Attempt) => {
    // Memory-only intent survives screen navigation, but belongs to this session's QueryClient.
    client.getQueryCache().build(client, { queryKey: key, gcTime: Infinity });
    client.setQueryData(key, attempt);
  };
  const busy = current.phase === 'pending' || mutation.isPending;
  const ambiguous = current.phase === 'ambiguous';
  const conflict = current.phase === 'conflict';
  const row = detail.details?.incident;
  const fresh = detail.state === 'ready' && !detail.stale && !detail.isFetching;
  const blocked = !owner || !online || !validSensorScope(scope) || !validSensorSelector(id) || !fresh
    || detail.details?.stateVersion == null || !row
    || row.version >= Number.MAX_SAFE_INTEGER
    || detail.details.stateVersion >= Number.MAX_SAFE_INTEGER
    || !['Active', 'Acknowledged'].includes(row.status) || busy || ambiguous || conflict
    || current.phase === 'denied';

  async function run(request: Readonly<SensorIncidentActionInput>) {
    if (!owner || !validSensorScope(scope) || !validSensorSelector(id) || inFlight.current) return;
    if (!onlineManager.isOnline()) return;
    inFlight.current = true;
    write({ phase: 'pending', request, message: null, receipt: null });
    try {
      const target = encoded(scope);
      const response = await mutation.mutateAsync({
        ...target, incidentId: encodeURIComponent(id), data: request,
      });
      const receipt = decodeSensorActionReceipt(response, id, request);
      write({ phase: 'committed', request, receipt,
        message: 'Original committed receipt received. Current incident status is shown separately.' });
      await client.invalidateQueries({ queryKey: prefix(owner, scope) });
    } catch (error) {
      const failure = sensorError(error);
      const uncertain = failure.status === 0 || failure.status >= 500 || failure.status === 408;
      write({ request, receipt: null,
        phase: uncertain ? 'ambiguous' : failure.status === 409 ? 'conflict'
          : [401, 403].includes(failure.status) ? 'denied' : 'error',
        message: uncertain
          ? 'Delivery is unconfirmed. Do not submit a new action. Retry only the same saved request.'
          : failure.message,
      });
    } finally { inFlight.current = false; }
  }
  return {
    busy, ambiguous, conflict, blocked,
    message: validation?.key === keyText ? validation.message : current.message,
    receipt: current.receipt,
    async submit(action: SensorIncidentActionInput['action'], reason: string) {
      if (blocked || inFlight.current || !row
        || (action === 'acknowledge' && row.status !== 'Active')) return;
      if (!onlineManager.isOnline()) {
        setValidation({ key: keyText, message: 'Offline. No new action was sent.' }); return;
      }
      const previous = client.getQueryData<Attempt>(key);
      if (previous && ['pending', 'ambiguous', 'conflict', 'denied'].includes(previous.phase)) return;
      const trimmed = reason.trim();
      if (!['acknowledge', 'false-alarm'].includes(action) || !trimmed || trimmed.length > 1000
        || /[\u0000-\u001f]/u.test(trimmed)) {
        setValidation({ key: keyText, message: 'Enter a reason of 1–1000 characters without control characters.' });
        return;
      }
      setValidation(null);
      await run(Object.freeze({ action, reason: trimmed, idempotencyKey: randomUUID(),
        expectedStateVersion: detail.details!.stateVersion!,
        expectedIncidentVersion: row.version }));
    },
    async retry() {
      const saved = client.getQueryData<Attempt>(key);
      // Deliberately ignores current versions for receipt replay; server authorization still runs.
      if (saved?.phase === 'ambiguous') await run(saved.request);
    },
    async reviewLatest() {
      if (busy || ambiguous || inFlight.current || !owner) return;
      await detail.refresh();
      const active = client.getQueryCache().findAll({ queryKey: prefix(owner, scope) });
      const detailQuery = active.find(query => query.queryKey.some(value =>
        typeof value === 'string' && value.endsWith(`/incidents/${encodeURIComponent(id ?? '')}`)));
      if (detailQuery?.state.status === 'success' && detailQuery.state.fetchStatus === 'idle')
        client.removeQueries({ queryKey: key, exact: true });
    },
  };
}
