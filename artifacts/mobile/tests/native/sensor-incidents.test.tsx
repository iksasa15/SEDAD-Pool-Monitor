import React from 'react';
import { Pressable, Text } from 'react-native';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { SensorIncident, SensorIncidentActionInput, SensorIncidentActionReceipt } from '@workspace/api-client-react';
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';
import { UserSessionContext, type UserSession } from '@/context/UserSession';
import {
  useSensorIncidents, useSensorIncidentActions, useSensorIncidentDetails,
  type SensorIncidentScope,
} from '@/hooks/use-sensor-incidents';
import {
  decodeSensorIncidentDetails, decodeSensorIncidentHistory, decodeSensorIncidentPage,
  formatSensorIncidentTime, severityLabel, validSensorSelector,
} from '@/utils/sensor-incidents';
import { SensorIncidentsPanel } from '@/components/SensorIncidentsPanel';
import { SensorIncidentScreen } from '@/screens/SensorIncidentScreen';
import { HistoryScreen } from '@/screens/HistoryScreen';
import EmergencyRoute from '@/app/emergency';
import { router } from 'expo-router';

jest.mock('expo-crypto', () => ({ randomUUID: () => `synthetic-key-${++mockKeyCounter}` }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => mockRouteParams,
  useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]),
}));
jest.mock('@/context/AppContext', () => ({ useAppData: () => mockContext }));

let mockKeyCounter = 0;
let mockRouteParams: Record<string, string | string[]> = {};
const scope: SensorIncidentScope = { deviceId: 'test-pi', ruleKey: 'approved-fixture-rule' };
const instant = Date.parse('2026-11-27T21:30:00.000Z');
const incident: SensorIncident = {
  source: 'sensor-incident', id: 'incident-one', ...scope, status: 'Active', version: 1,
  policyId: 'historical-policy', policyRevision: 2, activatedAtMs: instant,
  acknowledgedAtMs: null, closedAtMs: null, lastEventAtMs: instant,
};

const session: UserSession = {
  userId: 'fixture-user',
  name: 'Fixture user',
  role: 'Member',
  setName: jest.fn(),
  signOut: jest.fn(async () => {}),
};

const monitoring = {
  assessment: 'Unknown', engineState: 'disabled', scope: 'configured-sensor-monitoring',
  evaluatedAt: null, reasons: ['Fixture monitoring is disabled.'],
  physicalSampleFreshnessVerified: false, manualTestAlertsAvailable: true,
};
const device = { id: scope.deviceId, name: 'Registered fixture Pi', type: 'Raspberry Pi' };
const mockContext = {
  poolDevices: [device], poolDevicesUsingMock: false,
  alerts: [], alertsLoading: false, alertsError: false, filter: 'All',
  refreshAlerts: jest.fn(async () => {}), setFilter: jest.fn(),
  safetyNetActivity: [], safetyNetActivityLoading: false, safetyNetActivityError: false,
  refreshSafetyNetActivity: jest.fn(async () => {}),
  currentAlert: null, responded: false, safetyNetDeviceStatus: 'Unknown',
  respondToAlert: jest.fn(), reportFalseAlarm: jest.fn(),
};
const initialTransition = { source: 'sensor-incident', id: 'transition-one', incidentId: incident.id,
  fromStatus: null, status: 'Active', incidentVersion: 1, atMs: instant, reason: 'Synthetic incident' };
let listResponse: unknown;
let detailResponse: unknown;
let historyResponse: unknown;
let failure: { status: number; data?: { code: string } } | Error | null;
let posts: SensorIncidentActionInput[];
let post: (input: SensorIncidentActionInput) => Promise<unknown>;
let postSignal: AbortSignal | null;
let listPage: ((cursor: string | null) => unknown) | null;
let historyPage: ((cursor: string | null) => unknown) | null;
let client: QueryClient;

function receipt(input: SensorIncidentActionInput): SensorIncidentActionReceipt {
  return { idempotencyKey: input.idempotencyKey, receipt: {
    source: 'sensor-incident', id: 'transition-two', incidentId: incident.id, fromStatus: 'Active',
    status: input.action === 'acknowledge' ? 'Acknowledged' : 'False alarm',
    incidentVersion: input.expectedIncidentVersion + 1, atMs: instant + 1000, reason: input.reason,
  } };
}
function acknowledged() {
  return { ...incident, status: 'Acknowledged' as const, version: 2,
    acknowledgedAtMs: instant + 1000, lastEventAtMs: instant + 1000 };
}
function wrapper(child: React.ReactNode, identity: UserSession | null = session) {
  return <QueryClientProvider client={client}><UserSessionContext.Provider value={identity}>
    {child}
  </UserSessionContext.Provider></QueryClientProvider>;
}
async function mount(child: React.ReactNode, identity: UserSession | null = session) {
  client = new QueryClient({ defaultOptions: {
    queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity },
  } });
  return render(wrapper(child, identity));
}
function ListProbe({ target = scope }: { target?: SensorIncidentScope | null }) {
  const result = useSensorIncidents(target);
  return <Text testID="list-result">{JSON.stringify({
    state: result.state, stale: result.stale, records: result.records,
  })}</Text>;
}
function ActionProbe({ reason = 'Reviewed sensor incident' }: { reason?: string }) {
  const details = useSensorIncidentDetails(scope, incident.id);
  const action = useSensorIncidentActions(scope, incident.id, details);
  return <>
    <Text testID="action-result">{JSON.stringify({
      blocked: action.blocked, busy: action.busy, ambiguous: action.ambiguous,
      conflict: action.conflict, message: action.message, status: details.details?.incident.status,
      receipt: action.receipt, state: details.state,
    })}</Text>
    <Pressable testID="ack" onPress={() => void action.submit('acknowledge', reason)}><Text>Ack</Text></Pressable>
    <Pressable testID="double-ack" onPress={() => {
      void action.submit('acknowledge', reason);
      void action.submit('acknowledge', reason);
    }}><Text>Double Ack</Text></Pressable>
    <Pressable testID="false" onPress={() => void action.submit('false-alarm', reason)}><Text>False</Text></Pressable>
    <Pressable testID="retry" onPress={() => void action.retry()}><Text>Retry</Text></Pressable>
    <Pressable testID="review" onPress={() => void action.reviewLatest()}><Text>Review</Text></Pressable>
  </>;
}
function state(view: Awaited<ReturnType<typeof mount>>, id: string) {
  return JSON.parse(view.getByTestId(id).props.children);
}
async function ready(view: Awaited<ReturnType<typeof mount>>) {
  await waitFor(() => expect(state(view, 'action-result').blocked).toBe(false));
}
async function loadPanel(view: Awaited<ReturnType<typeof mount>>, prefix = 'sensor-incidents') {
  await fireEvent.changeText(view.getByTestId(`${prefix}-rule-input`), scope.ruleKey);
  await fireEvent.press(view.getByTestId(`${prefix}-load`));
}

beforeEach(() => {
  onlineManager.setOnline(true);
  mockRouteParams = {};
  mockContext.poolDevices = [device]; mockContext.poolDevicesUsingMock = false;
  listResponse = { records: [incident], nextCursor: null };
  detailResponse = { incident, stateVersion: 3 };
  historyResponse = { records: [initialTransition], nextCursor: null };
  failure = null; posts = []; listPage = null; historyPage = null; postSignal = null;
  post = async body => {
    detailResponse = { incident: acknowledged(), stateVersion: 4 };
    return receipt(body);
  };
  jest.mocked(customFetch).mockImplementation(async (input, options) => {
    const url = new URL(String(input), 'https://fixture.invalid');
    if (url.pathname === '/api/pool/monitoring-status') return monitoring as never;
    if (options?.method === 'POST') {
      if (!url.pathname.endsWith('/incidents/incident-one/actions'))
        throw new Error('Unexpected POST in isolated test');
      const body = JSON.parse(String(options.body)) as SensorIncidentActionInput;
      posts.push(body);
      postSignal = options.signal ?? null;
      return await post(body) as never;
    }
    if (!url.pathname.includes('/sensor-rules/')) throw new Error('Unexpected request in isolated test');
    if (failure) throw failure;
    if (url.pathname.endsWith('/history'))
      return (historyPage ? historyPage(url.searchParams.get('cursor')) : historyResponse) as never;
    if (url.pathname.endsWith('/incidents'))
      return (listPage ? listPage(url.searchParams.get('cursor')) : listResponse) as never;
    return detailResponse as never;
  });
});
afterEach(async () => {
  await cleanup();
  await client?.cancelQueries();
  client?.clear();
  onlineManager.setOnline(true);
  jest.useRealTimers();
});

test('no session, unknown scope or invalid selectors issue no incident request', async () => {
  const view = await mount(<ListProbe />, null);
  expect(state(view, 'list-result').state).toBe('unauthorized');
  await view.rerender(wrapper(<ListProbe target={null} />));
  expect(state(view, 'list-result').state).toBe('unconfigured');
  await view.rerender(wrapper(<ListProbe target={{ ...scope, ruleKey: '\ud800' }} />));
  expect(state(view, 'list-result').state).toBe('unconfigured');
  expect(customFetch).not.toHaveBeenCalled();
});

test('configured list uses generated endpoint and a separate owner-scoped cache', async () => {
  const view = await mount(<ListProbe />);
  await waitFor(() => expect(state(view, 'list-result').state).toBe('ready'));
  expect(state(view, 'list-result').records[0].source).toBe('sensor-incident');
  expect(customFetch).toHaveBeenCalledWith(
    `/api/pool/devices/${scope.deviceId}/sensor-rules/${scope.ruleKey}/incidents?limit=25`,
    expect.objectContaining({ method: 'GET' }));
  expect(client.getQueryCache().getAll()[0].queryKey.slice(0, 4))
    .toEqual(['sensor-incidents', session.userId, scope.deviceId, scope.ruleKey]);
});

test.each([401, 403, 404, 503])('HTTP %s is explicit and never becomes an empty list', async status => {
  failure = { status, data: { code: 'ALARM_STORAGE_NOT_CONFIGURED' } };
  const view = await mount(<SensorIncidentsPanel />);
  await loadPanel(view);
  await waitFor(() => expect(view.getByTestId('sensor-incidents-state')).toBeTruthy());
  await waitFor(() => expect(view.queryByText(/Loading sensor incidents/)).toBeNull());
  expect(view.queryByText(/No sensor incidents on this page/)).toBeNull();
  expect(view.queryByTestId(`sensor-incidents-item-${incident.id}`)).toBeNull();
  if (status === 503) expect(view.getByText(/ALARM_STORAGE_NOT_CONFIGURED/)).toBeTruthy();
});

test('genuine empty API response does not claim safety', async () => {
  listResponse = { records: [], nextCursor: null };
  const view = await mount(<ListProbe />);
  await waitFor(() => expect(state(view, 'list-result').state).toBe('empty'));
  expect(state(view, 'list-result').records).toEqual([]);
});

test('cached list survives 503 only as stale/unavailable, but disappears on access denial', async () => {
  const view = await mount(<ListProbe />);
  await waitFor(() => expect(state(view, 'list-result').records).toHaveLength(1));
  failure = { status: 503 };
  await act(async () => { await client.invalidateQueries({ queryKey: ['sensor-incidents'] }); });
  await waitFor(() => expect(state(view, 'list-result').state).toBe('unavailable'));
  expect(state(view, 'list-result').stale).toBe(true);
  expect(state(view, 'list-result').records).toHaveLength(1);
  failure = { status: 403 };
  await act(async () => { await client.invalidateQueries({ queryKey: ['sensor-incidents'] }); });
  await waitFor(() => expect(state(view, 'list-result').state).toBe('unauthorized'));
  expect(state(view, 'list-result').records).toEqual([]);
});

test('offline query is paused without any transport, and unknown network errors remain offline/unreachable', async () => {
  onlineManager.setOnline(false);
  const view = await mount(<ListProbe />);
  expect(state(view, 'list-result').state).toBe('offline');
  expect(customFetch).not.toHaveBeenCalled();
  failure = new TypeError('Mocked network failure');
  await act(async () => { onlineManager.setOnline(true); });
  await waitFor(() => expect(state(view, 'list-result').state).toBe('offline'));
  expect(state(view, 'list-result').records).toEqual([]);
});

test('changing account cannot expose prior cached incidents', async () => {
  const view = await mount(<ListProbe />);
  await waitFor(() => expect(state(view, 'list-result').records).toHaveLength(1));
  failure = { status: 403 };
  await view.rerender(wrapper(<ListProbe />, { ...session, userId: 'other-fixture-user' }));
  expect(state(view, 'list-result').records).toEqual([]);
  await waitFor(() => expect(state(view, 'list-result').state).toBe('unauthorized'));
});

test('real device and explicit rule selection are required; no querying while typing', async () => {
  const view = await mount(<SensorIncidentsPanel />);
  await fireEvent.changeText(view.getByTestId('sensor-incidents-rule-input'), scope.ruleKey);
  expect(jest.mocked(customFetch).mock.calls.filter(([url]) => String(url).includes('/sensor-rules/'))).toHaveLength(0);
  await fireEvent.press(view.getByTestId('sensor-incidents-load'));
  await waitFor(() => expect(view.getByTestId(`sensor-incidents-item-${incident.id}`)).toBeTruthy());
  expect(view.getByText(/not supplied by API/)).toBeTruthy();
  await fireEvent.press(view.getByTestId(`sensor-incidents-item-${incident.id}`));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/emergency',
    params: { source: 'sensor-incident', ...scope, incidentId: incident.id } });
});

test('demo devices never query or display sensor incident records', async () => {
  mockContext.poolDevicesUsingMock = true;
  const view = await mount(<SensorIncidentsPanel />);
  expect(view.getByTestId('sensor-incidents-mock')).toBeTruthy();
  expect(view.queryByTestId('sensor-incidents-load')).toBeNull();
  expect(jest.mocked(customFetch).mock.calls.filter(([url]) => String(url).includes('/sensor-rules/'))).toHaveLength(0);
});

test('losing the real device source immediately hides previously loaded incidents', async () => {
  const view = await mount(<SensorIncidentsPanel />);
  await loadPanel(view);
  await waitFor(() => expect(view.getByTestId('sensor-incidents-item-incident-one')).toBeTruthy());
  mockContext.poolDevicesUsingMock = true;
  await view.rerender(wrapper(<SensorIncidentsPanel />));
  expect(view.queryByTestId('sensor-incidents-item-incident-one')).toBeNull();
  expect(view.getByTestId('sensor-incidents-mock')).toBeTruthy();
});

test('incident pagination uses API cursor and Previous returns to the first page', async () => {
  const second = { ...incident, id: 'incident-two' };
  listPage = cursor => cursor
    ? { records: [second], nextCursor: null } : { records: [incident], nextCursor: incident.id };
  const view = await mount(<SensorIncidentsPanel />);
  await loadPanel(view);
  await waitFor(() => expect(view.getByTestId('sensor-incidents-next')).toBeTruthy());
  await fireEvent.press(view.getByTestId('sensor-incidents-next'));
  await waitFor(() => expect(view.getByTestId('sensor-incidents-item-incident-two')).toBeTruthy());
  expect(jest.mocked(customFetch).mock.calls.some(([url]) => String(url).includes('cursor=incident-one'))).toBe(true);
  await fireEvent.press(view.getByTestId('sensor-incidents-prev'));
  await waitFor(() => expect(view.getByTestId('sensor-incidents-item-incident-one')).toBeTruthy());
});

test('Emergency sensor route renders real fields/history without any legacy mutation', async () => {
  mockRouteParams = { source: 'sensor-incident', ...scope, incidentId: incident.id };
  const view = await mount(<EmergencyRoute />);
  await waitFor(() => expect(view.getByTestId('sensor-incident-details')).toBeTruthy());
  expect(view.getByText('sensor-incident')).toBeTruthy();
  expect(view.getByText(severityLabel())).toBeTruthy();
  expect(view.getByText('Synthetic incident')).toBeTruthy();
  expect(view.getAllByText(/Asia\/Riyadh/).length).toBeGreaterThan(0);
  expect(mockContext.respondToAlert).not.toHaveBeenCalled();
  expect(mockContext.reportFalseAlarm).not.toHaveBeenCalled();
});

test('default Emergency route remains legacy and does not request sensor incidents', async () => {
  const view = await mount(<EmergencyRoute />);
  expect(view.getByText('There is no active alert.')).toBeTruthy();
  expect(customFetch).not.toHaveBeenCalled();
});

test('ambiguous array-valued sensor links make no incident request', async () => {
  mockRouteParams = { source: 'sensor-incident', deviceId: [scope.deviceId, 'other-pi'],
    ruleKey: scope.ruleKey, incidentId: incident.id };
  const view = await mount(<EmergencyRoute />);
  expect(view.getByTestId('sensor-incident-missing')).toBeTruthy();
  expect(jest.mocked(customFetch).mock.calls.filter(([url]) => String(url).includes('/sensor-rules/'))).toHaveLength(0);
});

test('revoked read access hides details and previously visible lifecycle history', async () => {
  const view = await mount(<SensorIncidentScreen scope={scope} incidentId={incident.id} />);
  await waitFor(() => expect(view.getByTestId('sensor-transition-transition-one')).toBeTruthy());
  failure = { status: 403 };
  await act(async () => { await client.invalidateQueries({ queryKey: ['sensor-incidents'] }); });
  await waitFor(() => expect(view.queryByTestId('sensor-incident-details')).toBeNull());
  expect(view.queryByTestId('sensor-transition-transition-one')).toBeNull();
  expect(view.queryByTestId('sensor-incident-actions')).toBeNull();
});

test('History sensor section leaves legacy filter and manual-alert workflow separate', async () => {
  const view = await mount(<HistoryScreen />);
  expect(view.getByTestId('history-filter-all')).toBeTruthy();
  expect(view.getByTestId('history-sensor-incidents')).toBeTruthy();
  await loadPanel(view, 'history-sensor-incidents');
  await waitFor(() => expect(view.getByTestId('history-sensor-incidents-item-incident-one')).toBeTruthy());
  expect(mockContext.setFilter).not.toHaveBeenCalled();
  expect(posts).toEqual([]);
});

test('history pagination uses its own cursor without replacing incident state', async () => {
  historyPage = cursor => ({ records: [cursor ? receipt({
    action: 'acknowledge', reason: 'Synthetic acknowledgment', idempotencyKey: 'fixture',
    expectedIncidentVersion: 1, expectedStateVersion: 3,
  }).receipt : initialTransition], nextCursor: cursor ? null : initialTransition.id });
  const view = await mount(<SensorIncidentScreen scope={scope} incidentId={incident.id} />);
  await waitFor(() => expect(view.getByTestId('sensor-history-next')).toBeTruthy());
  await fireEvent.press(view.getByTestId('sensor-history-next'));
  await waitFor(() => expect(view.getByText('Synthetic acknowledgment')).toBeTruthy());
  await fireEvent.press(view.getByTestId('sensor-history-prev'));
  await waitFor(() => expect(view.getByText('Synthetic incident')).toBeTruthy());
  expect(posts).toEqual([]);
});

test('acknowledgment submits only the generated action contract with exact CAS versions', async () => {
  const view = await mount(<ActionProbe />);
  await ready(view);
  await fireEvent.press(view.getByTestId('ack'));
  await waitFor(() => expect(state(view, 'action-result').receipt).toBeTruthy());
  expect(posts).toHaveLength(1);
  expect(posts[0]).toEqual({ action: 'acknowledge', reason: 'Reviewed sensor incident',
    idempotencyKey: expect.stringMatching(/^synthetic-key-/), expectedIncidentVersion: 1, expectedStateVersion: 3 });
  expect(state(view, 'action-result').status).toBe('Acknowledged');
});

test('actual detail form rejects control characters and submits a confirmed acknowledgment through generated hooks', async () => {
  const view = await mount(<SensorIncidentScreen scope={scope} incidentId={incident.id} />);
  await waitFor(() => expect(view.getByTestId('sensor-incident-choose-acknowledge').props.accessibilityState.disabled).toBe(false));
  await fireEvent.press(view.getByTestId('sensor-incident-choose-acknowledge'));
  await fireEvent.changeText(view.getByTestId('sensor-incident-reason'), 'Invalid\nreason');
  expect(view.getByTestId('sensor-incident-reason-invalid')).toBeTruthy();
  expect(view.getByTestId('sensor-incident-submit').props.accessibilityState.disabled).toBe(true);
  expect(posts).toHaveLength(0);
  await fireEvent.changeText(view.getByTestId('sensor-incident-reason'), 'Reviewed actual form fixture');
  await fireEvent.press(view.getByTestId('sensor-incident-submit'));
  await waitFor(() => expect(view.getByTestId('sensor-incident-receipt')).toBeTruthy());
  await waitFor(() => expect(view.getByTestId('sensor-incident-choose-false-alarm').props.accessibilityState.disabled).toBe(false));
  expect(posts).toHaveLength(1);
  expect(posts[0].reason).toBe('Reviewed actual form fixture');
  expect(mockContext.respondToAlert).not.toHaveBeenCalled();
});

test('false-alarm uses its own action and never mutates manual alerts', async () => {
  post = async body => {
    detailResponse = { incident: { ...incident, status: 'False alarm', version: 2,
      closedAtMs: instant + 1000, lastEventAtMs: instant + 1000 }, stateVersion: 4 };
    return receipt(body);
  };
  const view = await mount(<ActionProbe />);
  await ready(view);
  await fireEvent.press(view.getByTestId('false'));
  await waitFor(() => expect(state(view, 'action-result').status).toBe('False alarm'));
  expect(posts[0].action).toBe('false-alarm');
  expect(mockContext.reportFalseAlarm).not.toHaveBeenCalled();
});

test('going offline disables new actions immediately and never queues a background write', async () => {
  const view = await mount(<ActionProbe />);
  await ready(view);
  await act(async () => { onlineManager.setOnline(false); });
  await waitFor(() => expect(state(view, 'action-result').blocked).toBe(true));
  await fireEvent.press(view.getByTestId('ack'));
  expect(posts).toHaveLength(0);
  await act(async () => { onlineManager.setOnline(true); });
  await ready(view);
  expect(posts).toHaveLength(0);
});

test('double press sends one request and never optimistically changes incident status', async () => {
  let resolve!: (value: unknown) => void;
  post = () => new Promise(done => { resolve = done; });
  const view = await mount(<ActionProbe />);
  await ready(view);
  // One event issues both requests synchronously, without overlapping renderer act scopes.
  await fireEvent.press(view.getByTestId('double-ack'));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(state(view, 'action-result').status).toBe('Active');
  await act(async () => { detailResponse = { incident: acknowledged(), stateVersion: 4 }; resolve(receipt(posts[0])); });
  await waitFor(() => expect(state(view, 'action-result').status).toBe('Acknowledged'));
});

test('lost-response retry preserves the entire request even after subsequent incident changes and navigation', async () => {
  post = async () => { throw new TypeError('Synthetic lost response'); };
  const view = await mount(<ActionProbe />);
  await ready(view);
  await fireEvent.press(view.getByTestId('ack'));
  await waitFor(() => expect(state(view, 'action-result').ambiguous).toBe(true));
  await fireEvent.press(view.getByTestId('false'));
  expect(posts).toHaveLength(1);
  const original = { ...posts[0] };
  detailResponse = { incident: { ...acknowledged(), status: 'False alarm', version: 3,
    closedAtMs: instant + 2000, lastEventAtMs: instant + 2000 }, stateVersion: 5 };
  await view.rerender(wrapper(<Text>Another screen</Text>));
  post = async body => receipt(body);
  await view.rerender(wrapper(<ActionProbe reason="Changed UI reason must not change saved request" />));
  await waitFor(() => expect(state(view, 'action-result').ambiguous).toBe(true));
  await fireEvent.press(view.getByTestId('retry'));
  await waitFor(() => expect(state(view, 'action-result').receipt).toBeTruthy());
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual(original);
  await waitFor(() => expect(state(view, 'action-result').status).toBe('False alarm'));
  expect(state(view, 'action-result').receipt.receipt.status).toBe('Acknowledged');
});

test.each([401, 403])('action HTTP %s stays denied, never automatically retries or grants permissions', async status => {
  post = async () => { throw { status }; };
  const view = await mount(<ActionProbe />);
  await ready(view);
  await fireEvent.press(view.getByTestId('ack'));
  await waitFor(() => expect(state(view, 'action-result').message).toMatch(/Sign in|not authorized/));
  await fireEvent.press(view.getByTestId('retry'));
  await fireEvent.press(view.getByTestId('false'));
  expect(posts).toHaveLength(1);
  expect(state(view, 'action-result').blocked).toBe(true);
});

test('409 blocks new intents until explicit review; never automatically changes fingerprint or versions', async () => {
  post = async () => { throw { status: 409 }; };
  const view = await mount(<ActionProbe />);
  await ready(view);
  await fireEvent.press(view.getByTestId('ack'));
  await waitFor(() => expect(state(view, 'action-result').conflict).toBe(true));
  await fireEvent.press(view.getByTestId('retry'));
  expect(posts).toHaveLength(1);
  detailResponse = { incident: { ...incident, version: 2 }, stateVersion: 4 };
  await fireEvent.press(view.getByTestId('review'));
  await ready(view);
  post = async body => receipt(body);
  await fireEvent.press(view.getByTestId('ack'));
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1].idempotencyKey).not.toBe(posts[0].idempotencyKey);
  expect(posts[1].expectedStateVersion).toBe(4);
  expect(posts[1].expectedIncidentVersion).toBe(2);
});

test('unverified receipt is treated as ambiguous and cannot create a false success', async () => {
  post = async body => ({ ...receipt(body), idempotencyKey: 'wrong-key' });
  const view = await mount(<ActionProbe />);
  await ready(view);
  await fireEvent.press(view.getByTestId('ack'));
  await waitFor(() => expect(state(view, 'action-result').ambiguous).toBe(true));
  expect(state(view, 'action-result').receipt).toBeNull();
});

test('20-second request timeout is ambiguous and never automatically resends', async () => {
  jest.useFakeTimers();
  post = () => new Promise((_resolve, reject) => {
    postSignal?.addEventListener('abort', () => reject(new Error('Synthetic timeout')), { once: true });
  });
  const view = await mount(<ActionProbe />);
  await ready(view);
  await fireEvent.press(view.getByTestId('ack'));
  await waitFor(() => expect(posts).toHaveLength(1));
  await act(async () => { await jest.advanceTimersByTimeAsync(20_000); });
  await waitFor(() => expect(state(view, 'action-result').ambiguous).toBe(true));
  await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
  expect(posts).toHaveLength(1);
  expect(state(view, 'action-result').receipt).toBeNull();
});

test('a 503 action response remains unavailable/unconfirmed, not a successful action or an automatic retry', async () => {
  post = async () => { throw { status: 503, data: { code: 'COMMIT_OUTCOME_UNKNOWN' } }; };
  const view = await mount(<ActionProbe />);
  await ready(view);
  await fireEvent.press(view.getByTestId('ack'));
  await waitFor(() => expect(state(view, 'action-result').ambiguous).toBe(true));
  expect(state(view, 'action-result').message).toMatch(/Delivery is unconfirmed/);
  expect(state(view, 'action-result').receipt).toBeNull();
  expect(posts).toHaveLength(1);
});

test('aged snapshots remain visibly stale during an unresolved refresh', async () => {
  jest.useFakeTimers();
  const view = await mount(<ListProbe />);
  await waitFor(() => expect(state(view, 'list-result').state).toBe('ready'));
  let resolve!: (value: unknown) => void;
  jest.mocked(customFetch).mockImplementation(() => new Promise(done => { resolve = done; }));
  await act(async () => { await jest.advanceTimersByTimeAsync(15_100); });
  await waitFor(() => expect(state(view, 'list-result').state).toBe('stale'));
  expect(state(view, 'list-result').records).toHaveLength(1);
  await act(async () => { resolve(listResponse); });
  await waitFor(() => expect(state(view, 'list-result').state).toBe('ready'));
});

test('loading is distinct from empty until the mocked request completes', async () => {
  let resolve!: (value: unknown) => void;
  jest.mocked(customFetch).mockImplementation(() => new Promise(done => { resolve = done; }));
  const view = await mount(<ListProbe />);
  expect(state(view, 'list-result').state).toBe('loading');
  await act(async () => { resolve({ records: [], nextCursor: null }); });
  await waitFor(() => expect(state(view, 'list-result').state).toBe('empty'));
});

test.each([null, Number.MAX_SAFE_INTEGER])('historical or exhausted state version %s cannot submit actions', async version => {
  detailResponse = { incident, stateVersion: version };
  const view = await mount(<ActionProbe />);
  await waitFor(() => expect(state(view, 'action-result').state).toBe('ready'));
  await fireEvent.press(view.getByTestId('ack'));
  expect(posts).toHaveLength(0);
  expect(state(view, 'action-result').blocked).toBe(true);
});

test.each(['', 'contains\ncontrol', 'x'.repeat(1001)])('invalid reason is rejected locally without a request', async reason => {
  const view = await mount(<ActionProbe reason={reason} />);
  await ready(view);
  await fireEvent.press(view.getByTestId('ack'));
  expect(posts).toHaveLength(0);
  expect(state(view, 'action-result').message).toMatch(/1–1000/);
});

test('invalid and cross-scope DTOs are rejected rather than displayed as legacy or empty data', () => {
  for (const malformed of [
    { ...incident, source: 'manual-alert' }, { ...incident, deviceId: 'other-pi' },
    { ...incident, ruleKey: 'other-rule' }, { ...incident, version: 1.1 },
    { ...incident, activatedAtMs: NaN }, { ...incident, status: 'Safe' },
    { ...incident, status: 'Resolved', closedAtMs: null },
    { ...incident, status: 'Active', acknowledgedAtMs: instant },
  ]) expect(() => decodeSensorIncidentPage({ records: [malformed], nextCursor: null }, scope)).toThrow();
  expect(() => decodeSensorIncidentDetails({ incident, stateVersion: -1 }, scope, incident.id)).toThrow();
  expect(() => decodeSensorIncidentHistory({ records: [{ ...initialTransition, status: 'Resolved' }], nextCursor: null }, incident.id)).toThrow();
  expect(() => decodeSensorIncidentPage({ records: [incident, incident], nextCursor: null }, scope)).toThrow();
});

test('selectors safely encode valid percent/spaces but reject path injection and malformed Unicode', () => {
  expect(validSensorSelector('rule % fixture')).toBe(true);
  for (const invalid of ['../rule', 'rule?actor=owner', '\ud800', '', ' padded '])
    expect(validSensorSelector(invalid)).toBe(false);
});

test('Riyadh display crosses the UTC day boundary without changing stored timestamps or inventing severity', () => {
  expect(formatSensorIncidentTime(instant)).toBe('28 Nov 2026, 00:30:00 · Asia/Riyadh');
  expect(formatSensorIncidentTime(NaN)).toBe('Time unavailable');
  expect(formatSensorIncidentTime(null)).toBe('Time unavailable');
  expect(incident.activatedAtMs).toBe(instant);
  expect(severityLabel()).toBe('Unavailable · not supplied by API');
});
