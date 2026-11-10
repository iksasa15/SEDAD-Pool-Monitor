import React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { customFetch, setAuthTokenGetter } from '@workspace/api-client-react';
import { SessionBoundary } from '@/components/SessionBoundary';

let mockAuth: any;
let mockSignIn: any;
let mockSignUp: any;
jest.mock('@clerk/expo', () => ({
  useAuth: () => mockAuth,
  useClerk: () => ({ signOut: jest.fn() }),
  useUser: () => ({ user: null }),
  useSignIn: () => ({ signIn: mockSignIn }),
  useSignUp: () => ({ signUp: mockSignUp }),
}));
jest.mock('@clerk/expo/experimental', () => ({
  useSSO: () => ({ startSSOFlow: jest.fn() }),
}));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn() }));
jest.mock('@expo/vector-icons', () => ({
  Feather: require('react-native').Text,
  FontAwesome5: require('react-native').Text,
}));
jest.mock('@/components/BrandMark', () => ({ BrandMark: () => null }));
jest.mock('@/screens/SplashScreen', () => {
  const React = require('react');
  return { SplashScreen: () => React.createElement(require('react-native').Text, null, 'Checking session') };
});

beforeEach(() => {
  mockAuth = { isLoaded: true, isSignedIn: false, userId: null, sessionId: null, getToken: jest.fn(async () => null) };
  mockSignIn = { status: 'needs_identifier', password: jest.fn(), finalize: jest.fn() };
  mockSignUp = {
    status: 'missing_requirements', missingFields: [], unverifiedFields: ['email_address'],
    password: jest.fn(), finalize: jest.fn(),
    verifications: { sendEmailCode: jest.fn(), verifyEmailCode: jest.fn() },
  };
});

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const content = () => (
    <QueryClientProvider client={client}>
      <SessionBoundary><Text>Approved dashboard</Text></SessionBoundary>
    </QueryClientProvider>
  );
  const screen = await render(content());
  return { ...screen, rerenderSession: () => screen.rerender(content()) };
}

test.each([
  ['signin', 'thrown'], ['signup', 'thrown'],
  ['signin', 'returned'], ['signup', 'returned'],
])('%s keeps input and the actual %s rejection across a Clerk callback refresh', async (mode, failure) => {
  let settle!: () => void;
  const request = new Promise((resolve, reject) => {
    const error = { errors: [{ longMessage: 'Clerk rejected these credentials.' }] };
    settle = () => failure === 'thrown' ? reject(error) : resolve({ error });
  });
  const resource = mode === 'signup' ? mockSignUp : mockSignIn;
  resource.password.mockReturnValue(request);
  const screen = await mount();
  await waitFor(() => expect(screen.getByTestId('login-email')).toBeTruthy());
  if (mode === 'signup') await fireEvent.press(screen.getByTestId('create-account'));
  await fireEvent.changeText(screen.getByTestId('login-email'), 'fixture@example.com');
  await fireEvent.changeText(screen.getByTestId('login-password'), 'synthetic-password-only');
  await fireEvent.press(screen.getByTestId('login-submit'));
  // Expo's useAuth wraps getToken in a fresh function on render. This is not a
  // session/identity change and must not unmount an in-flight authentication form.
  mockAuth = { ...mockAuth, getToken: jest.fn(async () => null) };
  await screen.rerenderSession();
  await act(async () => { settle(); });
  await waitFor(() => expect(screen.getByTestId('login-email').props.value).toBe('fixture@example.com'));
  expect(screen.getByTestId('login-password').props.value).toBe('synthetic-password-only');
  expect(screen.getByText('Clerk rejected these credentials.')).toBeTruthy();
  expect(resource.password).toHaveBeenCalledTimes(1);
  expect(resource.finalize).not.toHaveBeenCalled();
  expect(customFetch).not.toHaveBeenCalled();
  // Subsequent provider renders must preserve the displayed error too.
  mockAuth = { ...mockAuth, getToken: jest.fn(async () => null) };
  await screen.rerenderSession();
  await waitFor(() => expect(screen.getByText('Clerk rejected these credentials.')).toBeTruthy());
  screen.unmount();
});

test('token callback refresh preserves the form and uses the latest native token getter', async () => {
  const screen = await mount();
  await waitFor(() => expect(screen.getByTestId('login-email')).toBeTruthy());
  await fireEvent.changeText(screen.getByTestId('login-email'), 'fixture@example.com');
  const bridge = (setAuthTokenGetter as jest.Mock).mock.calls.find(([fn]) => typeof fn === 'function')?.[0];
  const latest = jest.fn(async () => 'synthetic-fresh-token');
  mockAuth = { ...mockAuth, getToken: latest };
  await screen.rerenderSession();
  await waitFor(() => expect(screen.getByTestId('login-email').props.value).toBe('fixture@example.com'));
  expect(await bridge()).toBe('synthetic-fresh-token');
  expect(latest).toHaveBeenCalledTimes(1);
  screen.unmount();
});

test('completed Clerk sign-in with a real session transition checks API access and shows denial, not Home', async () => {
  (customFetch as jest.Mock).mockRejectedValue({ status: 403 });
  mockSignIn.password.mockImplementation(async () => {
    mockSignIn.status = 'complete';
    return { error: null };
  });
  mockSignIn.finalize.mockResolvedValue({ error: null });
  const screen = await mount();
  await waitFor(() => expect(screen.getByTestId('login-email')).toBeTruthy());
  await fireEvent.changeText(screen.getByTestId('login-email'), 'fixture@example.com');
  await fireEvent.changeText(screen.getByTestId('login-password'), 'synthetic-password-only');
  await fireEvent.press(screen.getByTestId('login-submit'));
  await waitFor(() => expect(mockSignIn.finalize).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByText('Waiting for session confirmation. Pool access still requires approval.')).toBeTruthy());
  expect(customFetch).not.toHaveBeenCalled();
  expect(screen.queryByText('Approved dashboard')).toBeNull();
  mockAuth = { ...mockAuth, isSignedIn: true, userId: 'fixture-subject', sessionId: 'fixture-session' };
  await screen.rerenderSession();
  await waitFor(() => expect(screen.getByText('Pool access pending')).toBeTruthy());
  expect(customFetch).toHaveBeenCalledWith('/api/auth/me', { responseType: 'json' });
  expect(screen.queryByText('Approved dashboard')).toBeNull();
  screen.unmount();
});
