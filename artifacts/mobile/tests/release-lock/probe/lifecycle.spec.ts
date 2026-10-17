import { writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '../../settings/fixtures';
import { openEvidenceRun, evidenceSummary } from '../../settings/release-evidence';

test('fault probe holds the lock with disposable records', async ({ databaseReady, owned }, info) => {
  const run = openEvidenceRun(String(info.config.metadata.settingsEvidenceRoot), String(info.config.metadata.settingsEvidenceRunId));
  const suffix = run.runId.slice(-36);
  const memberId = `test-lock-member-${suffix}`;
  const contactId = `test-lock-contact-${suffix}`;
  const deviceId = `test-lock-net-${suffix}`;
  const email = `${memberId}@example.test`;
  const contactName = `Settings lock contact ${contactId}`;
  owned.emails.add(email); owned.contacts.add(contactName); owned.devices.add(deviceId);
  const { db, familyMembers, emergencyContacts, poolDevices } = databaseReady;
  await db.transaction(async (tx) => {
    await tx.insert(familyMembers).values({ id: memberId, name: 'Lock probe member', email, role: 'Family Member' });
    await tx.insert(emergencyContacts).values({ id: contactId, name: contactName, phone: '+966500000000', relation: 'Test', priority: 99 });
    await tx.insert(poolDevices).values({ id: deviceId, name: 'Lock probe net', type: 'Safety Net', status: 'Lowered', lastSeen: new Date() });
  });
  const ready = join(run.runDir, 'probe-ready.json');
  writeFileSync(`${ready}.tmp`, JSON.stringify({ runId: run.runId, memberId, contactId, deviceId }));
  renameSync(`${ready}.tmp`, ready);
  await new Promise<void>(() => {}); // Controller drops only this run's lock session.
});

test('fault probe must not continue after connection loss', async ({}, info) => {
  const run = openEvidenceRun(String(info.config.metadata.settingsEvidenceRoot), String(info.config.metadata.settingsEvidenceRunId));
  writeFileSync(join(run.runDir, 'unexpected-progress.json'), '{}');
  throw new Error('The release run continued after losing its lock.');
});

test('fresh lock is available to a later run', async ({ databaseReady }, info) => {
  const run = openEvidenceRun(String(info.config.metadata.settingsEvidenceRoot), String(info.config.metadata.settingsEvidenceRunId));
  expect(evidenceSummary(run).coordination?.state).toBe('held');
  await databaseReady.pool.query('SELECT 1');
});
