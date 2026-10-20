import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeDeviceConnections } from '../src/config/device-connections.ts';

test('missing configuration is explicit and mock fallback cannot be disabled', () => {
  const data = describeDeviceConnections({ SEDAD_HARDWARE_ENABLED: 'true' });
  assert.equal(data.hardwareEnabled, false);
  assert.equal(data.mockFallbackEnabled, true);
  assert.equal(data.connections.length, 3);
  assert.ok(data.connections.every((row) => !row.configured && row.status === 'not-configured'));
});

test('configured URLs and credentials never leave the server boundary', () => {
  const env = {
    SEDAD_CAMERA_STREAM_URL: 'rtsp://synthetic-user:synthetic-password@192.0.2.1/live?token=synthetic-token',
    SEDAD_RASPBERRY_PI_API_URL: 'https://192.0.2.2/api?key=synthetic-key',
    SEDAD_SENSOR_API_URL: 'http://192.0.2.3/sensors',
  };
  const result = describeDeviceConnections(env);
  assert.ok(result.connections.every((row) => row.configured && row.status === 'not-connected'));
  const serialized = JSON.stringify(result);
  for (const secret of [...Object.values(env), 'synthetic-user', 'synthetic-password',
    'synthetic-token', 'synthetic-key', '192.0.2.']) assert.ok(!serialized.includes(secret));
  assert.equal(result.hardwareEnabled, false);
  assert.equal(result.mockFallbackEnabled, true);
});

test('invalid endpoints return fixed safe errors, not parser output or input', () => {
  const result = describeDeviceConnections({
    SEDAD_CAMERA_STREAM_URL: 'file:///synthetic-private-path',
    SEDAD_RASPBERRY_PI_API_URL: 'rtsp://192.0.2.2/private',
    SEDAD_SENSOR_API_URL: 'synthetic-secret-not-a-url',
  });
  assert.ok(result.connections.every((row) => row.status === 'invalid' && !row.configured));
  const serialized = JSON.stringify(result);
  for (const value of ['synthetic-private-path', '192.0.2.2', 'synthetic-secret-not-a-url'])
    assert.ok(!serialized.includes(value));
});

test('configuration inspection never uses the network', () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('Hardware network call is prohibited'); };
  try {
    assert.equal(describeDeviceConnections({
      SEDAD_CAMERA_STREAM_URL: 'https://192.0.2.1/live',
      SEDAD_RASPBERRY_PI_API_URL: 'http://192.0.2.2/',
      SEDAD_SENSOR_API_URL: 'https://192.0.2.3/',
    }).hardwareEnabled, false);
  } finally { globalThis.fetch = original; }
});
