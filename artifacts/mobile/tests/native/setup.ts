/// <reference types="jest" />

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
}));
jest.mock('react-native-keyboard-controller', () => ({
  KeyboardAwareScrollView: require('react-native').ScrollView,
}));
jest.mock('@expo/vector-icons', () => ({
  Feather: require('react-native').Text,
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn() } }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn().mockResolvedValue(undefined) }));
jest.mock('expo-audio', () => {
  const player = { pause: jest.fn(), play: jest.fn(), seekTo: jest.fn(), volume: 0, loop: false };
  return { useAudioPlayer: () => player };
});
jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn().mockResolvedValue(undefined),
  NotificationFeedbackType: { Error: 'error' },
}));

// Real generated hooks + QueryClient, fake transport. Nothing can reach a server.
jest.mock('../../../../lib/api-client-react/src/custom-fetch', () => ({
  customFetch: jest.fn(),
  setBaseUrl: jest.fn(),
  setAuthTokenGetter: jest.fn(),
  setAuthFailureHandler: jest.fn(),
}));
