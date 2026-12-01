import React from 'react';
import { Text } from 'react-native';
import { render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
const { createMobileTestClient, createMockTransport } = require('./client.cjs');

let queryClient: QueryClient;
function Probe({ client }: { client: ReturnType<typeof createMobileTestClient> }) {
  const query = useQuery({ queryKey: client.key, queryFn: () => client.read(), retry: false });
  return <Text>{query.isPending ? 'LOADING' : query.isError ? 'UNAVAILABLE' :
    `SIMULATED TEST ONLY: ${query.data.probes.length}`}</Text>;
}
beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});
afterEach(() => queryClient.clear());
const mount = (client: ReturnType<typeof createMobileTestClient>) =>
  render(<QueryClientProvider client={queryClient}><Probe client={client} /></QueryClientProvider>);

test('real React Native rendering and React Query consume only explicitly mocked transport', async () => {
  const request = jest.fn(async () => ({ source: 'SIMULATED', probes: [{ marker: 'synthetic-probe' }] }));
  mount(createMobileTestClient(createMockTransport(request)));
  await screen.findByText('SIMULATED TEST ONLY: 1');
  expect(request).toHaveBeenCalledWith('/isolation/probes');
});
test('loading is visible until the owned mock responds', async () => {
  let finish: (value: unknown) => void = () => {};
  mount(createMobileTestClient(createMockTransport(() => new Promise(resolve => { finish = resolve; }))));
  expect(screen.getByText('LOADING')).toBeTruthy();
  await waitFor(() => expect(typeof finish).toBe('function'));
  finish({ source: 'SIMULATED', probes: [] });
  await screen.findByText('SIMULATED TEST ONLY: 0');
});
test('unavailable mocked transport does not fall back to a server', async () => {
  mount(createMobileTestClient(createMockTransport(async () => { throw Error('disconnected'); })));
  await screen.findByText('UNAVAILABLE');
});
test('a missing or arbitrary transport is rejected before requests', () => {
  expect(() => createMobileTestClient()).toThrow('ISOLATION_MOCK_REQUIRED');
  expect(() => createMobileTestClient({ request: fetch })).toThrow('ISOLATION_MOCK_REQUIRED');
});
test('non-simulated responses and unrecognized values are rejected', async () => {
  for (const reply of [{ source: 'REAL', probes: [] }, {}, { source: 'SIMULATED', probes: [{ marker: 'real' }] }]) {
    await expect(createMobileTestClient(createMockTransport(async () => reply)).read())
      .rejects.toThrow('ISOLATION_RESPONSE_REJECTED');
  }
});
test('different test identities get different query cache namespaces', () => {
  const transport = createMockTransport(async () => ({ source: 'SIMULATED', probes: [] }));
  expect(createMobileTestClient(transport).key).not.toEqual(createMobileTestClient(transport).key);
});
test('fetch, HTTP, WebSocket, DNS, device files and subprocess escapes are denied', async () => {
  await expect(fetch('https://example.invalid')).rejects.toThrow('ISOLATION_NETWORK_OR_HARDWARE_DENIED');
  for (const fn of [
    () => new WebSocket('wss://example.invalid'),
    () => require('node:net').connect(443, 'example.invalid'),
    () => require('node:dns').lookup('example.invalid', () => {}),
    () => require('node:fs').openSync('/dev/serial0', 'r'),
    () => require('node:child_process').spawn('echo', ['forbidden']),
  ]) expect(fn).toThrow('ISOLATION_NETWORK_OR_HARDWARE_DENIED');
});
test('database, production auth, video and hardware modules cannot be imported', () => {
  for (const name of ['pg', '@workspace/db', '@workspace/api-client-react', '@clerk/expo',
    'expo-camera', 'expo-video', 'expo-location', 'serialport', 'react-native-ble-plx']) {
    expect(() => require(name)).toThrow('ISOLATION_PRODUCTION_OR_HARDWARE_MODULE_DENIED');
  }
});
