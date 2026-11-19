import React from 'react';
import { Text } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react-native';
import { usePoolMonitoringStatus } from '@/hooks/use-pool-monitoring-status';
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';

function Probe({ enabled = true }: { enabled?: boolean }) {
  const status = usePoolMonitoringStatus(enabled);
  return <Text testID="assessment">{status.assessment}|{status.riskScore}|{status.message}</Text>;
}
let client: QueryClient;
async function mount(enabled = true) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return render(<QueryClientProvider client={client}><Probe enabled={enabled} /></QueryClientProvider>);
}
afterEach(async () => { await cleanup(); client?.clear(); });

test('disabled monitoring remains Unknown without an invented numeric risk', async () => {
  jest.mocked(customFetch).mockResolvedValue({
    assessment: 'Unknown', engineState: 'disabled', evaluatedAt: null,
  });
  const view = await mount();
  await waitFor(() => expect(view.getByText(/disabled/)).toBeTruthy());
  expect(view.getByText(/Unknown\|—/)).toBeTruthy();
  expect(customFetch).toHaveBeenCalledWith('/api/pool/monitoring-status', expect.objectContaining({ method: 'GET' }));
});

test.each([401, 403, 404, 503])('HTTP %s never substitutes legacy Safe or demo safety', async status => {
  jest.mocked(customFetch).mockRejectedValue(Object.assign(new Error('Offline fixture'), { status }));
  const view = await mount();
  await waitFor(() => expect(customFetch).toHaveBeenCalled());
  expect(view.getByText(/Unknown\|—/)).toBeTruthy();
  expect(view.queryByText(/Safe|Normal/)).toBeNull();
});

test.each([null, {}, { assessment: 'Safe', riskScore: 0, engineState: 'enabled' }])(
  'missing/malformed/unsupported responses cannot activate monitoring: %p', async response => {
    jest.mocked(customFetch).mockResolvedValue(response);
    const view = await mount();
    await waitFor(() => expect(customFetch).toHaveBeenCalled());
    expect(view.getByText(/Unknown\|—/)).toBeTruthy();
    expect(view.queryByText(/Safe|Normal/)).toBeNull();
  },
);

test('signed-out monitoring makes no API request', async () => {
  const view = await mount(false);
  expect(view.getByText(/Unknown\|—/)).toBeTruthy();
  expect(customFetch).not.toHaveBeenCalled();
});
