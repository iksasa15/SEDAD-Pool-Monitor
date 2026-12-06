import React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { customFetch, setAuthFailureHandler, setAuthTokenGetter } from '@workspace/api-client-react';
import { SessionBoundary } from '@/components/SessionBoundary';
import { LoginScreen } from '@/screens/LoginScreen';

// Synthetic Supabase client: no project, network or real accounts are used.
type Listener = (event: string, session: unknown) => void;
let mockSession: any = null;
let mockListeners: Listener[] = [];
const mockAuth = {
  getSession: jest.fn(async () => ({ data: { session: mockSession } })),
  onAuthStateChange: jest.fn((listener: Listener) => {
    mockListeners.push(listener);
    return { data: { subscription: { unsubscribe: jest.fn() } } };
  }),
  signUp: jest.fn(),
  signInWithPassword: jest.fn(),
  resend: jest.fn(),
  resetPasswordForEmail: jest.fn(),
  signOut: jest.fn(async () => ({ error: null })),
};
jest.mock('@/lib/supabase', () => ({
  supabase: {
    auth: mockAuth,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { full_name: 'Fixture Name' } }) }) }) }),
  },
}));
jest.mock('@/components/BrandMark', () => ({ BrandMark: () => null }));
jest.mock('@/screens/SplashScreen', () => {
  const React = require('react');
  return { SplashScreen: () => React.createElement(require('react-native').Text, null, 'Checking session') };
});
jest.mock('@/components/AppScreen', () => {
  const React = require('react');
  return { AppScreen: ({ children }: React.PropsWithChildren) => React.createElement(React.Fragment, null, children) };
});

const transport = customFetch as jest.Mock;
const session = { access_token: 'synthetic-access-token', user: { id: 'user-1', email: 'owner@example.com' } };
const emit = (next: unknown) => act(() => { mockListeners.forEach((listener) => listener('SIGNED_IN', next)); });

beforeEach(() => {
  mockSession = null;
  mockListeners = [];
  transport.mockResolvedValue({ userId: 'u1', name: 'Server Name', role: 'Owner', poolScope: 'sedad-existing-pool' });
});

describe('LoginScreen', () => {
  test('empty submit shows validation and never calls Supabase', async () => {
    const screen = await render(<LoginScreen />);
    await fireEvent.press(screen.getByTestId('login-submit'));
    expect(screen.getByText('Enter your email and password to continue.')).toBeTruthy();
    expect(mockAuth.signInWithPassword).not.toHaveBeenCalled();
  });

  test('sign-up sends a confirmation email and asks the user to confirm before logging in', async () => {
    mockAuth.signUp.mockResolvedValue({ data: { session: null, user: { id: 'new' } }, error: null });
    const screen = await render(<LoginScreen />);
    await fireEvent.press(screen.getByTestId('create-account'));
    await fireEvent.changeText(screen.getByTestId('login-email'), ' new@example.com ');
    await fireEvent.changeText(screen.getByTestId('login-password'), 'long-password');
    await fireEvent.changeText(screen.getByTestId('signup-full-name'), 'New Person');
    await fireEvent.press(screen.getByTestId('login-submit'));
    await waitFor(() => expect(screen.getByText(/We sent a confirmation link to new@example.com/)).toBeTruthy());
    expect(mockAuth.signUp).toHaveBeenCalledWith({
      email: 'new@example.com', password: 'long-password', options: { data: { full_name: 'New Person' } },
    });
    expect(screen.getByTestId('resend-confirmation')).toBeTruthy();
  });

  test('unconfirmed sign-in is explained and the confirmation email can be resent', async () => {
    mockAuth.signInWithPassword.mockResolvedValue({ data: {}, error: { code: 'email_not_confirmed', message: 'Email not confirmed' } });
    mockAuth.resend.mockResolvedValue({ error: null });
    const screen = await render(<LoginScreen />);
    await fireEvent.changeText(screen.getByTestId('login-email'), 'new@example.com');
    await fireEvent.changeText(screen.getByTestId('login-password'), 'long-password');
    await fireEvent.press(screen.getByTestId('login-submit'));
    await waitFor(() => expect(screen.getByText(/Confirm your email first/)).toBeTruthy());
    await fireEvent.press(screen.getByTestId('resend-confirmation'));
    await waitFor(() => expect(mockAuth.resend).toHaveBeenCalledWith({ type: 'signup', email: 'new@example.com' }));
  });

  test('Supabase errors are shown, not swallowed', async () => {
    mockAuth.signInWithPassword.mockResolvedValue({ data: {}, error: { message: 'Invalid login credentials' } });
    const screen = await render(<LoginScreen />);
    await fireEvent.changeText(screen.getByTestId('login-email'), 'x@example.com');
    await fireEvent.changeText(screen.getByTestId('login-password'), 'wrong');
    await fireEvent.press(screen.getByTestId('login-submit'));
    await waitFor(() => expect(screen.getByText('Invalid login credentials')).toBeTruthy());
  });
});

describe('SessionBoundary', () => {
  const mount = () => render(<SessionBoundary><Text>Approved pool dashboard</Text></SessionBoundary>);

  test('signed out shows the sign-in form; signing in sends the Supabase token and mounts after approval', async () => {
    const screen = await mount();
    await waitFor(() => expect(screen.getByTestId('login-submit')).toBeTruthy());
    mockSession = session;
    await emit(session);
    await waitFor(() => expect(screen.getByText('Approved pool dashboard')).toBeTruthy());
    const getter = (setAuthTokenGetter as jest.Mock).mock.calls.find(([value]) => typeof value === 'function')?.[0];
    expect(await getter()).toBe('synthetic-access-token');
    expect(transport).toHaveBeenCalledWith('/api/auth/me', { responseType: 'json' });
    screen.unmount();
  });

  test.each([401, 403])('HTTP %s unmounts protected content', async (status) => {
    mockSession = session;
    const screen = await mount();
    await waitFor(() => expect(screen.getByText('Approved pool dashboard')).toBeTruthy());
    const handler = (setAuthFailureHandler as jest.Mock).mock.calls.filter(([value]) => typeof value === 'function').at(-1)?.[0];
    await act(() => handler(status));
    expect(screen.queryByText('Approved pool dashboard')).toBeNull();
    expect(screen.getByText(status === 403 ? 'Pool access pending' : 'Please sign in again')).toBeTruthy();
    screen.unmount();
  });

  test('unapproved account never mounts records; sign-out clears preferences and ends the Supabase session', async () => {
    mockSession = session;
    transport.mockRejectedValue({ status: 403 });
    const screen = await mount();
    await waitFor(() => expect(screen.getByText('Pool access pending')).toBeTruthy());
    await AsyncStorage.setItem('@sedad/notification-preferences/fixture', '{"emergencyAlerts":true}');
    await fireEvent.press(screen.getByTestId('auth-sign-out'));
    await waitFor(() => expect(mockAuth.signOut).toHaveBeenCalledTimes(1));
    expect(await AsyncStorage.getItem('@sedad/notification-preferences/fixture')).toBeNull();
    mockSession = null;
    await emit(null);
    await waitFor(() => expect(screen.getByTestId('login-submit')).toBeTruthy());
    expect(screen.queryByText('Approved pool dashboard')).toBeNull();
    screen.unmount();
  });
});
