module.exports = {
  preset: 'jest-expo',
  testMatch: ['<rootDir>/tests/native/**/*.test.ts?(x)'],
  setupFilesAfterEnv: ['<rootDir>/tests/native/setup.ts'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
    '^@workspace/api-client-react$': '<rootDir>/../../lib/api-client-react/src/index.ts',
  },
  transformIgnorePatterns: [
    'node_modules/(?!\\.pnpm/|decode-uri-component/|(jest-)?react-native|@react-native(-community)?/|expo(nent)?|@expo(nent)?/|@react-native-async-storage/|react-native-safe-area-context/)',
  ],
  cacheDirectory: '../../generated-artifacts/native-jest-cache',
  clearMocks: true,
  testTimeout: 15_000,
};
