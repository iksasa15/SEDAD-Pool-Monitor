import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react-native';
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';
import { AppDataProvider, useAppData } from '@/context/AppContext';
import { SettingsScreen } from '@/screens/SettingsScreen';
import { PoolDataNotice } from '@/components/PoolDataNotice';
import { mockPoolStatus } from '@/data/mock-data';

export const member = {
  id: 'native-member', name: 'Native test member', email: 'native-member@example.test', role: 'Family Member',
};
export const contact = {
  id: 'native-contact', name: 'Native test contact', phone: '+966500000099',
  relation: 'Emergency contact', priority: 1,
};
export const net = {
  id: 'native-net', name: 'Native test net', type: 'Safety Net', status: 'Lowered',
  lastSeen: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

export function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

export function installTransport(initialStatus: 'Raised' | 'Lowered' = 'Lowered') {
  const responses = new Map<string, unknown>([
    ['GET /api/family-members', [member]],
    ['GET /api/emergency-contacts', [contact]],
    ['GET /api/pool/devices', [{ ...net, status: initialStatus }]],
    ['GET /api/pool/status', mockPoolStatus],
    ['GET /api/alerts', []],
    ['GET /api/pool/safety-net-activity', []],
    ['GET /api/users/user-sara/notification-preferences',
      { emergencyAlerts: false, safetyNetUpdates: false, waterConditionAlerts: false }],
  ]);
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const overrides = new Map<string, () => unknown>();
  (customFetch as jest.Mock).mockImplementation((path: string, init?: RequestInit) => {
    const method = init?.method?.toUpperCase() ?? 'GET';
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const key = `${method} ${path}`;
    const override = overrides.get(key);
    if (override) return Promise.resolve().then(override);
    if (!responses.has(key)) return Promise.reject(new Error(`Unexpected native test request: ${key}`));
    return Promise.resolve(JSON.parse(JSON.stringify(responses.get(key))));
  });
  return {
    calls, responses, overrides,
    hold(method: string, path: string) {
      const pending = deferred();
      overrides.set(`${method} ${path}`, () => pending.promise);
      return pending;
    },
  };
}

function createNativeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false, gcTime: Infinity },
    },
  });
}

export async function mountPoolNotice() {
  const client = createNativeClient();
  let current!: ReturnType<typeof useAppData>;
  function Probe() {
    current = useAppData();
    return <PoolDataNotice
      source={current.poolDataSource}
      safetyNetUsingMock={current.safetyNetUsingMock}
      poolFreshness={current.poolFreshness}
      deviceFreshness={current.deviceFreshness}
    />;
  }
  const view = await render(
    <QueryClientProvider client={client}>
      <AppDataProvider userId="user-sara" responderName="Sara"><Probe /></AppDataProvider>
    </QueryClientProvider>,
  );
  return { ...view, client, current: () => current };
}

export async function mountSettings() {
  const client = createNativeClient();
  let current!: ReturnType<typeof useAppData>;
  function Probe() {
    current = useAppData();
    return null;
  }
  const view = await render(
    <QueryClientProvider client={client}>
      <AppDataProvider userId="user-sara" responderName="Sara"><SettingsScreen /><Probe /></AppDataProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(view.getByLabelText(`Edit ${member.name}`)).toBeTruthy();
    expect(current.poolDevicesLoading).toBe(false);
  });
  return { ...view, client, current: () => current };
}
