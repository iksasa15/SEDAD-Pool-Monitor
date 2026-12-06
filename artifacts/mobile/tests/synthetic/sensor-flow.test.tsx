/** Consumes actual HTTP DTOs captured by the disposable backend flow.
 * Not discovered by the ordinary native glob; the private orchestrator supplies
 * a fresh transcript. No fallback hand-written success fixture or real transport.
 */
import React from 'react';
import { Pressable, Text } from 'react-native';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';
import { UserSessionContext } from '@/context/UserSession';
import { useSensorIncidents, useSensorIncidentDetails, useSensorIncidentHistory,
  useSensorIncidentActions } from '@/hooks/use-sensor-incidents';
import { SensorIncidentScreen } from '@/screens/SensorIncidentScreen';
import { formatSensorIncidentTime } from '@/utils/sensor-incidents';

jest.mock('expo-crypto', () => ({ randomUUID: () => mockContract.actionInput.idempotencyKey }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false },
}));

const file = process.env.SEDAD_SYNTHETIC_CONTRACT_FILE;
if (!file || !/^\/tmp\/sedad-synthetic-flow-[^/]+\/contract\.json$/.test(file))
  throw Error('Fresh orchestrator-owned synthetic HTTP transcript required.');
if (realpathSync(file) !== file || (statSync(dirname(file)).mode & 0o077) || (statSync(file).mode & 0o077))
  throw Error('Private non-symlink transcript required.');
const mockContract = JSON.parse(readFileSync(file, 'utf8'));
if (mockContract.schemaVersion !== 1 || mockContract.source !== 'disposable-synthetic-http-only')
  throw Error('Not a synthetic backend transcript.');
const scope = mockContract.scope;
const id = mockContract.incidentId;
const root = `/api/pool/devices/${encodeURIComponent(scope.deviceId)}/sensor-rules/${encodeURIComponent(scope.ruleKey)}/incidents`;
const session = {
  userId: 'synthetic-user',
  name: 'Synthetic',
  role: 'Member' as const,
  setName: jest.fn(),
  signOut: jest.fn(async () => {}),
};
let client: QueryClient;
let stage: 'active' | 'resolved';
let failure: number | null;
let loseReply: boolean;
let requests: unknown[];

function Probe() {
  const list = useSensorIncidents(scope);
  const details = useSensorIncidentDetails(scope, id);
  const history = useSensorIncidentHistory(scope, id);
  const actions = useSensorIncidentActions(scope, id, details);
  return <>
    <Text testID="flow">{JSON.stringify({ list: list.state, details: details.state, history: history.state,
      status: details.details?.incident.status, records: list.records.length,
      blocked: actions.blocked, ambiguous: actions.ambiguous, receipt: actions.receipt })}</Text>
    <Pressable testID="send" onPress={() => void actions.submit('acknowledge', mockContract.actionInput.reason)}><Text>Send</Text></Pressable>
    <Pressable testID="retry" onPress={() => void actions.retry()}><Text>Retry</Text></Pressable>
    <Pressable testID="refresh" onPress={() => void details.refresh()}><Text>Refresh</Text></Pressable>
  </>;
}
async function mount(screen = false) {
  return render(<QueryClientProvider client={client}><UserSessionContext.Provider value={session}>
    <Probe />
    {screen ? <SensorIncidentScreen scope={scope} incidentId={id} /> : null}
  </UserSessionContext.Provider></QueryClientProvider>);
}
const state = (view: Awaited<ReturnType<typeof mount>>) => JSON.parse(view.getByTestId('flow').props.children);

beforeEach(() => {
  stage = 'active'; failure = null; loseReply = false; requests = [];
  onlineManager.setOnline(true);
  client = new QueryClient({ defaultOptions: {
    queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity },
  } });
  jest.mocked(customFetch).mockImplementation(async (input, options) => {
    const url = new URL(String(input), 'https://synthetic.invalid');
    if (url.pathname === '/api/pool/monitoring-status') return structuredClone(mockContract.monitoring) as never;
    if (failure) throw { status: failure, data: { code: failure === 503 ? 'ALARM_STORAGE_NOT_CONFIGURED' : 'ACCESS_DENIED' } };
    if (options?.method === 'POST') {
      if (url.pathname !== `${root}/${id}/actions`) throw Error('Unexpected synthetic POST');
      const body = JSON.parse(String(options.body));
      expect(body).toEqual(mockContract.actionInput);
      requests.push(body);
      stage = 'resolved'; // Backend transcript already proves ack then recovery.
      if (loseReply) { loseReply = false; throw Error('Synthetic uncertain delivery'); }
      return structuredClone(mockContract.receipt) as never;
    }
    const prefix = stage === 'active' ? 'active' : 'resolved';
    if (url.pathname === root) return structuredClone(mockContract[`${prefix}List`]) as never;
    if (url.pathname === `${root}/${id}`) return structuredClone(mockContract[`${prefix}Details`]) as never;
    if (url.pathname === `${root}/${id}/history`) return structuredClone(mockContract[`${prefix}History`]) as never;
    throw Error('Unexpected transport request; no real fallback exists.');
  });
});
afterEach(async () => {
  await cleanup(); await client.cancelQueries(); client.clear();
  onlineManager.setOnline(true);
});

test('actual HTTP list/details/history DTOs render through generated hooks and real screen', async () => {
  const view = await mount(true);
  await waitFor(() => expect(state(view)).toMatchObject({ list: 'ready', details: 'ready', history: 'ready', status: 'Active', records: 1 }));
  expect(view.getByText('Not a manual test alert')).toBeTruthy();
  expect(view.getByText('Pool assessment: Unknown')).toBeTruthy();
  expect(view.getAllByText(formatSensorIncidentTime(mockContract.activeDetails.incident.activatedAtMs)).length).toBeGreaterThan(0);
  expect(formatSensorIncidentTime(mockContract.activeDetails.incident.activatedAtMs)).toContain('21:30');
  expect(requests).toHaveLength(0);
});
test('uncertain delivery retries the original request and old receipt never replaces resolved state', async () => {
  loseReply = true;
  const view = await mount(true);
  await waitFor(() => expect(state(view).blocked).toBe(false));
  await fireEvent.press(view.getByTestId('send'));
  await waitFor(() => expect(state(view).ambiguous).toBe(true));
  await fireEvent.press(view.getByTestId('refresh'));
  await waitFor(() => expect(state(view).status).toBe('Resolved'));
  await fireEvent.press(view.getByTestId('retry'));
  await waitFor(() => expect(state(view).receipt).toEqual(mockContract.receipt));
  expect(requests).toEqual([mockContract.actionInput, mockContract.actionInput]);
  expect(state(view).status).toBe('Resolved');
  expect(state(view).receipt.receipt.status).toBe('Acknowledged');
});
test('offline API snapshots remain explicit and cannot submit an action', async () => {
  const view = await mount();
  await waitFor(() => expect(state(view).list).toBe('ready'));
  await act(async () => onlineManager.setOnline(false));
  await waitFor(() => expect(state(view).list).toBe('offline'));
  await fireEvent.press(view.getByTestId('send'));
  expect(requests).toHaveLength(0);
});
for (const status of [401, 403, 503]) {
  test(`actual hooks do not turn ${status} into an empty success`, async () => {
    failure = status;
    const view = await mount();
    await waitFor(() => expect(state(view).details).toBe(status === 503 ? 'unavailable' : 'unauthorized'));
    expect(state(view).list).not.toBe('empty');
    expect(state(view).blocked).toBe(true);
    expect(requests).toHaveLength(0);
  });
}
