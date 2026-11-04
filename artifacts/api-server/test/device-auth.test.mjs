import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceAuthentication } from '../src/middleware/device-auth.ts';

// Synthetic values only; no actual environment, database or network access.
const token = 'synthetic-device-token-for-unit-tests-only';
const deviceId = 'synthetic-raspberry-pi';
const configured = { SEDAD_DEVICE_TOKEN: token, SEDAD_DEVICE_ID: deviceId };

function attempt(env, provided, body = { deviceId }, extra = {}) {
  let nextCalls = 0;
  let status;
  let payload;
  const req = {
    body,
    get: (name) => name === 'X-SEDAD-Device-Token' ? provided : undefined,
    ...extra,
  };
  const res = {
    locals: {},
    status: (code) => { status = code; return res; },
    json: (value) => { payload = value; return res; },
  };
  deviceAuthentication(() => env)(req, res, () => { nextCalls += 1; });
  return { status, payload, nextCalls, ...(res.locals.authenticatedDevice
    ? { authenticatedDevice: res.locals.authenticatedDevice } : {}) };
}

test('unconfigured, partial and weak configuration fail closed', () => {
  for (const env of [{}, { SEDAD_DEVICE_TOKEN: token },
    { SEDAD_DEVICE_ID: deviceId }, { ...configured, SEDAD_DEVICE_TOKEN: 'short' },
    { ...configured, SEDAD_DEVICE_TOKEN: ` ${token}` }]) {
    assert.deepEqual(attempt(env, token), {
      status: 503, payload: { error: 'Device ingestion is not securely configured.' }, nextCalls: 0,
    });
  }
});

test('missing, wrong, duplicate and excessive header values never reach the writer', () => {
  for (const provided of [undefined, '', 'wrong', `${token}, ${token}`, 'x'.repeat(4097)]) {
    const result = attempt(configured, provided);
    assert.equal(result.status, 401);
    assert.equal(result.nextCalls, 0);
    assert.ok(!JSON.stringify(result).includes(token));
  }
});

test('the Replit platform token, body and query are not substitutes for device auth', () => {
  const result = attempt(configured, undefined, { deviceId, token }, {
    headers: { authorization: `Bearer ${token}` }, query: { token },
  });
  assert.equal(result.status, 401);
  assert.equal(result.nextCalls, 0);
});

test('valid token cannot impersonate another device or omit deviceId', () => {
  for (const body of [{ deviceId: 'other-device' }, {}, undefined]) {
    const result = attempt(configured, token, body === undefined ? null : body);
    assert.equal(result.status, 403);
    assert.equal(result.nextCalls, 0);
  }
});

test('valid token and bound device pass exactly once', () => {
  assert.deepEqual(attempt(configured, token), {
    status: undefined, payload: undefined, nextCalls: 1,
    authenticatedDevice: { deviceId },
  });
});

test('identity comes from verified configuration, not a client-supplied principal', () => {
  const result = attempt(configured, token, {
    deviceId, authenticatedDevice: { deviceId: 'attacker-device' },
  }, { query: { deviceId: 'attacker-device' } });
  assert.deepEqual(result.authenticatedDevice, { deviceId });
  assert.equal(result.nextCalls, 1);
  assert.equal(attempt(configured, 'invalid', { deviceId }).authenticatedDevice, undefined);
});

test('rotation rejects the previous token immediately', () => {
  const rotated = { ...configured, SEDAD_DEVICE_TOKEN: `${token}-rotated` };
  assert.equal(attempt(rotated, token).status, 401);
  assert.equal(attempt(rotated, rotated.SEDAD_DEVICE_TOKEN).nextCalls, 1);
});
