import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { acquireSettingsReleaseLock, withReleaseCheckLifetime, releaseLockApplicationName } from './release-check-lock.ts';

function database() {
  let owner;
  class Client extends EventEmitter {
    released = 0;
    queries = [];
    failAcquire = false;
    failUnlock = false;
    async query(text, keys) {
      this.queries.push({ text, keys });
      if (text.includes('pg_try_advisory_lock')) {
        if (this.failAcquire) throw new Error('PRIVATE connection details');
        const acquired = owner === undefined;
        if (acquired) owner = this;
        return { rows: [{ acquired }] };
      }
      if (this.failUnlock) throw new Error('PRIVATE connection details');
      const released = owner === this;
      if (released) owner = undefined;
      return { rows: [{ released }] };
    }
    release(destroy) {
      assert.equal(destroy, true);
      this.released++;
      if (owner === this) owner = undefined;
    }
    disconnect() {
      if (owner === this) owner = undefined;
      this.emit('error', new Error('PRIVATE connection details'));
    }
  }
  return { client: () => new Client() };
}
const unexpectedLoss = () => assert.fail('Unexpected lock connection loss');

test('session identities fit PostgreSQL application_name without truncating the UUID', () => {
  const suffix = '12345678-1234-1234-1234-123456789abc';
  const name = releaseLockApplicationName(`2026-01-01T00-00-00-000Z-${suffix}`);
  assert.ok(Buffer.byteLength(name) < 64);
  assert.ok(name.endsWith(suffix));
  assert.throws(() => releaseLockApplicationName('invalid'));
});

test('second run stops before snapshots/fixtures; first holds lock until teardown; retry succeeds', async () => {
  const db = database();
  let release;
  let snapshots = 0;
  let fixtures = 0;
  const first = db.client();
  const teardown = await withReleaseCheckLifetime(async () => {
    release = await acquireSettingsReleaseLock(first, unexpectedLoss);
    snapshots++; fixtures++;
  }, async () => release?.());
  const second = db.client();
  await assert.rejects(withReleaseCheckLifetime(async () => {
    await acquireSettingsReleaseLock(second, unexpectedLoss);
    snapshots++; fixtures++;
  }, async () => {}), /already running.*Wait.*rerun/);
  assert.equal(snapshots, 1); assert.equal(fixtures, 1);
  assert.equal(first.released, 0);
  assert.equal(second.released, 1);
  await teardown(); await teardown();
  assert.equal(first.released, 1);
  const retry = await acquireSettingsReleaseLock(db.client(), unexpectedLoss);
  await retry();
});

test('setup/API snapshot failure releases lock without waiting for global teardown', async () => {
  const db = database();
  let release;
  await assert.rejects(withReleaseCheckLifetime(async () => {
    release = await acquireSettingsReleaseLock(db.client(), unexpectedLoss);
    throw new Error('API snapshot failed');
  }, async () => release?.()), /API snapshot failed/);
  await (await acquireSettingsReleaseLock(db.client(), unexpectedLoss))();
});

test('failed acquisition destroys its session and never exposes connection details', async () => {
  const client = database().client();
  client.failAcquire = true;
  await assert.rejects(acquireSettingsReleaseLock(client, unexpectedLoss), (error) => {
    assert.match(error.message, /Check the development database/);
    assert.ok(!error.message.includes('PRIVATE'));
    return true;
  });
  assert.equal(client.released, 1);
});

test('unlock failure still destroys session and makes the slot available; teardown is idempotent', async () => {
  const db = database();
  const client = db.client();
  const release = await acquireSettingsReleaseLock(client, unexpectedLoss);
  client.failUnlock = true;
  await assert.rejects(release(), /dedicated session is being destroyed/);
  await release();
  assert.equal(client.released, 1);
  await (await acquireSettingsReleaseLock(db.client(), unexpectedLoss))();
});

test('connection loss requests cancellation once and does not query the dead session during cleanup', async () => {
  const db = database();
  const client = db.client();
  let cancelled = 0;
  const release = await acquireSettingsReleaseLock(client, () => { cancelled++; });
  client.disconnect(); client.disconnect();
  assert.equal(cancelled, 1);
  await release();
  assert.equal(client.queries.length, 1);
  assert.equal(client.released, 1);
  await (await acquireSettingsReleaseLock(db.client(), unexpectedLoss))();
});

test('cleanup failure preserves the original setup error and sanitizes secondary output', async (t) => {
  const messages = [];
  t.mock.method(console, 'error', (message) => messages.push(message));
  await assert.rejects(withReleaseCheckLifetime(
    async () => { throw new Error('Original setup failure'); },
    async () => { throw new Error('PRIVATE teardown details'); },
  ), /Original setup failure/);
  assert.equal(messages.length, 1);
  assert.ok(!messages[0].includes('PRIVATE'));
});
