const path = require('node:path');
module.exports = {
  rootDir: path.resolve(__dirname, '../../../artifacts/mobile'),
  preset: 'jest-expo',
  testMatch: ['<rootDir>/../../isolation/simulation/mobile/*.test.tsx'],
  setupFilesAfterEnv: ['<rootDir>/../../isolation/simulation/mobile/setup.cjs'],
  moduleNameMapper: {
    '^(@workspace/db|pg|@clerk/.*|expo-camera|expo-location|expo-notifications|expo-video|expo-image-picker|react-native-ble-plx|serialport|onoff|pigpio)$':
      '<rootDir>/../../isolation/simulation/mobile/forbidden.cjs',
    // There is no production API client in this infrastructure increment.
    '^@workspace/api-client-react$': '<rootDir>/../../isolation/simulation/mobile/forbidden.cjs',
  },
  transformIgnorePatterns: [
    'node_modules/(?!\\.pnpm/|(jest-)?react-native|@react-native(-community)?/|expo(nent)?|@expo(nent)?/)',
  ],
  cache: false,
  clearMocks: true,
  testTimeout: 5000,
  maxWorkers: 1,
};
