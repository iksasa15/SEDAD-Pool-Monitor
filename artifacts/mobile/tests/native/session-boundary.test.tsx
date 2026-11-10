import React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { customFetch, setAuthFailureHandler, setAuthTokenGetter } from '@workspace/api-client-react';
import { SessionBoundary } from '@/components/SessionBoundary';

const mockGetToken = jest.fn(async () => 'synthetic-native-session');
const mockSignOut = jest.fn(async () => undefined);
let mockAuth = { isLoaded: true, isSignedIn: true, userId: 'clerk-fixture', getToken: mockGetToken };
jest.mock('@clerk/expo', () => ({
  useAuth: () => mockAuth,
  useClerk: () => ({ signOut: mockSignOut }),
  useUser: () => ({ user: null }),
}));
jest.mock('@/screens/LoginScreen', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return { LoginScreen: () => React.createElement(Text, null, 'Sign in form') };
});
jest.mock('@/screens/SplashScreen', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return { SplashScreen: () => React.createElement(Text, null, 'Checking session') };
});
jest.mock('@/components/BrandMark', () => ({ BrandMark: () => null }));
jest.mock('@/components/AppScreen', () => {
  const React = require('react');
  return { AppScreen: ({ children }: React.PropsWithChildren) => React.createElement(React.Fragment, null, children) };
});

const transport = customFetch as jest.Mock;
async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const content = () => (
    <QueryClientProvider client={client}>
      <SessionBoundary><Text>Approved pool dashboard</Text></SessionBoundary>
    </QueryClientProvider>
  );
  const screen = await render(content());
  return { ...screen, client, rerenderSession: () => screen.rerender(content()) };
}

beforeEach(() => {
  mockAuth = { isLoaded: true, isSignedIn: true, userId: 'clerk-fixture', getToken: mockGetToken };
  transport.mockResolvedValue({ userId: 'fixture-profile', name: 'Fixture', role: 'Owner', poolScope: 'sedad-existing-pool' });
});

test('native bridge uses fresh session getter and only mounts dashboard after approval', async () => {
  const screen = await mount();
  await waitFor(() => expect(screen.getByText('Approved pool dashboard')).toBeTruthy());
  const getter = (setAuthTokenGetter as jest.Mock).mock.calls.find(([value]) => typeof value === 'function')?.[0];
  expect(await getter()).toBe('synthetic-native-session');
  expect(transport).toHaveBeenCalledWith('/api/auth/me', { responseType: 'json' });
  screen.unmount();
});

test.each([401, 403])('HTTP %s unmounts protected content and clears private cache', async (status) => {
  const screen = await mount();
  await waitFor(() => expect(screen.getByText('Approved pool dashboard')).toBeTruthy());
  screen.client.setQueryData(['private-fixture'], { name: 'private data' });
  const handler = (setAuthFailureHandler as jest.Mock).mock.calls.filter(([value]) => typeof value === 'function').at(-1)?.[0];
  await act(() => handler(status));
  await waitFor(() => expect(screen.client.getQueryData(['private-fixture'])).toBeUndefined());
  expect(screen.queryByText('Approved pool dashboard')).toBeNull();
  expect(screen.getByText(status === 403 ? 'Pool access pending' : 'Please sign in again')).toBeTruthy();
  expect(screen.queryByText('Pool data is unavailable')).toBeNull();
  screen.unmount();
});

test('unapproved login never mounts records; sign-out clears local preference caches and calls Clerk', async () => {
  transport.mockRejectedValue({ status: 403 });
  const screen = await mount();
  await waitFor(() => expect(screen.getByText('Pool access pending')).toBeTruthy());
  screen.client.setQueryData(['private-fixture'], { private: true });
  await AsyncStorage.setItem('@sedad/notification-preferences/fixture', '{"emergencyAlerts":true}');
  await fireEvent.press(screen.getByTestId('auth-sign-out'));
  await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
  expect(screen.client.getQueryData(['private-fixture'])).toBeUndefined();
  expect(await AsyncStorage.getItem('@sedad/notification-preferences/fixture')).toBeNull();
  mockAuth = { ...mockAuth, isSignedIn: false, userId: '' };
  await screen.rerenderSession();
  await waitFor(() => expect(screen.getByText('Sign in form')).toBeTruthy());
  expect(screen.queryByText('Approved pool dashboard')).toBeNull();
  screen.unmount();
});
