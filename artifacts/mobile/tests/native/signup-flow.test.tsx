import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { LoginScreen } from '@/screens/LoginScreen';

let mockSignUp: any;
let mockSignIn: any;
jest.mock('@clerk/expo', () => ({
  useSignUp: () => ({ signUp: mockSignUp }),
  useSignIn: () => ({ signIn: mockSignIn }),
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

beforeEach(() => {
  mockSignUp = {
    status: 'missing_requirements',
    missingFields: [],
    unverifiedFields: ['email_address'],
    password: jest.fn(async () => ({ error: null })),
    update: jest.fn(async () => ({ error: null })),
    finalize: jest.fn(async () => ({ error: null })),
    verifications: {
      sendEmailCode: jest.fn(async () => ({ error: null })),
      verifyEmailCode: jest.fn(async () => {
        mockSignUp.status = 'complete';
        mockSignUp.unverifiedFields = [];
        return { error: null };
      }),
    },
  };
  mockSignIn = { password: jest.fn() };
});

async function openSignup() {
  const screen = await render(<LoginScreen />);
  await fireEvent.press(screen.getByTestId('create-account'));
  return screen;
}
async function enterDetails(screen: Awaited<ReturnType<typeof openSignup>>) {
  await fireEvent.changeText(screen.getByTestId('login-email'), 'fixture@example.com');
  await fireEvent.changeText(screen.getByTestId('login-password'), 'synthetic-password-only');
}

test('Create account opens a distinct, accessible signup form without requesting access', async () => {
  const screen = await openSignup();
  expect(screen.getByTestId('auth-heading').props.children).toBe('Create account');
  expect(screen.getByText('Back to sign in')).toBeTruthy();
  expect(screen.getByTestId('login-password').props.autoComplete).toBe('new-password');
  expect(screen.getByTestId('signup-captcha')).toBeTruthy();
  expect(mockSignUp.password).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('create-account'));
  expect(screen.getByTestId('auth-heading').props.children).toBe('Welcome home');
});

test('empty signup submit shows validation instead of silently returning', async () => {
  const screen = await openSignup();
  await fireEvent.press(screen.getByTestId('login-submit'));
  expect(screen.getByTestId('login-error').props.children).toBe('Enter your email and password to continue.');
  expect(mockSignUp.password).not.toHaveBeenCalled();
});

test('Clerk signup rejection is visibly rendered, including plain-object errors', async () => {
  mockSignUp.password.mockRejectedValue({ errors: [{ longMessage: 'Signup is disabled for this instance.' }] });
  const screen = await openSignup();
  await enterDetails(screen);
  await fireEvent.press(screen.getByTestId('login-submit'));
  await waitFor(() => expect(screen.getByText('Signup is disabled for this instance.')).toBeTruthy());
});

test('email-code request failures remain visible and do not pretend verification opened', async () => {
  mockSignUp.verifications.sendEmailCode.mockResolvedValue({ error: { longMessage: 'Email delivery is unavailable.' } });
  const screen = await openSignup();
  await enterDetails(screen);
  await fireEvent.press(screen.getByTestId('login-submit'));
  await waitFor(() => expect(screen.getByText('Email delivery is unavailable.')).toBeTruthy());
  expect(screen.queryByTestId('login-code')).toBeNull();
});

test('email verification opens, validates the code, and surfaces finalization errors', async () => {
  mockSignUp.finalize.mockResolvedValue({ error: { message: 'Session activation failed.' } });
  const screen = await openSignup();
  await enterDetails(screen);
  await fireEvent.press(screen.getByTestId('login-submit'));
  await waitFor(() => expect(screen.getByTestId('login-code')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('login-submit'));
  expect(screen.getByText('Enter the verification code to continue.')).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('login-code'), '123456');
  await fireEvent.press(screen.getByTestId('login-submit'));
  await waitFor(() => expect(screen.getByText('Session activation failed.')).toBeTruthy());
  expect(mockSignUp.verifications.verifyEmailCode).toHaveBeenCalledWith({ code: '123456' });
});

test('Clerk-required profile fields can be entered before email verification', async () => {
  mockSignUp.missingFields = ['first_name', 'last_name'];
  mockSignUp.update.mockImplementation(async () => {
    mockSignUp.missingFields = [];
    return { error: null };
  });
  const screen = await openSignup();
  await enterDetails(screen);
  await fireEvent.press(screen.getByTestId('login-submit'));
  await waitFor(() => expect(screen.getByTestId('signup-first_name')).toBeTruthy());
  await fireEvent.changeText(screen.getByTestId('signup-first_name'), 'Test');
  await fireEvent.changeText(screen.getByTestId('signup-last_name'), 'Account');
  await fireEvent.press(screen.getByTestId('login-submit'));
  await waitFor(() => expect(screen.getByTestId('login-code')).toBeTruthy());
  expect(mockSignUp.update).toHaveBeenCalledWith({ firstName: 'Test', lastName: 'Account' });
});

test('already-complete signup finalizes instead of unnecessarily sending another code', async () => {
  mockSignUp.password.mockImplementation(async () => {
    mockSignUp.status = 'complete';
    return { error: null };
  });
  const screen = await openSignup();
  await enterDetails(screen);
  await fireEvent.press(screen.getByTestId('login-submit'));
  await waitFor(() => expect(mockSignUp.finalize).toHaveBeenCalledTimes(1));
  expect(mockSignUp.verifications.sendEmailCode).not.toHaveBeenCalled();
});
