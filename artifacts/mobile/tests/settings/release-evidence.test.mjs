import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, symlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Reporter, {
  createEvidenceRun, evidenceSummary, finishEvidence, openEvidenceRun, pruneEvidence, updateEvidence,
  retainReleaseLockSession,
} from './release-evidence.ts';
import { checkSettingsPrerequisites } from './release-prerequisites.ts';

function sandbox(fn) {
  return async () => {
    const root = mkdtempSync(join(tmpdir(), 'settings-evidence-'));
    try { await fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
  };
}

test('each run has a unique output folder and latest points to its live summary', sandbox(async (root) => {
  const first = createEvidenceRun(root);
  const second = createEvidenceRun(root);
  assert.notEqual(first.outputDir, second.outputDir);
  const latest = JSON.parse(readFileSync(join(root, 'latest.json'), 'utf8'));
  assert.equal(latest.runId, second.runId);
  assert.equal(join(root, latest.summary), join(second.runDir, 'summary.json'));
  finishEvidence(first, 'failed');
  assert.equal(JSON.parse(readFileSync(join(root, 'latest.json'), 'utf8')).runId, second.runId);
  assert.equal(evidenceSummary(second).status, 'running');
}));

test('failed preflight evidence and phase survive a later run', sandbox(async (root) => {
  const failed = createEvidenceRun(root);
  updateEvidence(failed, { phase: 'preflight' });
  await assert.rejects(checkSettingsPrerequisites([{
    name: 'Browser', remedy: 'Install a working Chromium.',
    check: async () => { throw new Error('PRIVATE password/API response'); },
  }], failed.outputDir));
  const reporter = new Reporter({ rootDir: root, runId: failed.runId });
  reporter.onBegin?.(); // Playwright can report collection even after failed setup.
  reporter.onEnd({ status: 'failed' });
  const diagnostic = join(failed.outputDir, 'preflight-failure.txt');
  const retained = readFileSync(diagnostic, 'utf8');
  const later = createEvidenceRun(root);
  finishEvidence(later, 'passed');
  assert.equal(readFileSync(diagnostic, 'utf8'), retained);
  assert.ok(!retained.includes('PRIVATE'));
  assert.equal(evidenceSummary(failed).phase, 'preflight');
  assert.equal(evidenceSummary(failed).status, 'failed');
  assert.equal(evidenceSummary(failed).counts.total, 0);
}));

test('browser reporter preserves screenshot/trace paths and sanitizes summaries across reruns', sandbox(async (root) => {
  const run = createEvidenceRun(root);
  const caseDir = join(run.outputDir, 'existing-settings-case');
  mkdirSync(caseDir, { recursive: true });
  // Storage fixtures: these bytes test preservation, not screenshot/ZIP decoding.
  const screenshot = join(caseDir, 'test-failed-1.png');
  const trace = join(caseDir, 'trace.zip');
  writeFileSync(screenshot, 'SCREENSHOT fixture');
  writeFileSync(trace, 'TRACE fixture');
  const reporter = new Reporter({ rootDir: root, runId: run.runId });
  reporter.onTestBegin();
  reporter.onTestEnd({ id: 'existing-case', location: { file: '/workspace/settings.spec.ts', line: 3 } }, {
    status: 'failed', duration: 40, errors: [{ message: 'PRIVATE credentials/API response' }],
    stdout: ['PRIVATE body'], stderr: ['PRIVATE body'],
    attachments: [{ path: screenshot }, { path: trace }, { path: '/tmp/private-outside-run.txt' },
      { body: Buffer.from('PRIVATE inline response') }],
  });
  reporter.onEnd({ status: 'failed' });
  const next = createEvidenceRun(root);
  finishEvidence(next, 'passed');
  const summary = evidenceSummary(run);
  assert.equal(summary.status, 'failed');
  assert.equal(summary.phase, 'browser-tests');
  assert.deepEqual(summary.counts, { total: 1, passed: 0, failed: 1, skipped: 0 });
  assert.equal(summary.tests[0].attachments.length, 2);
  for (const path of summary.tests[0].attachments) assert.ok(existsSync(join(run.runDir, path)));
  assert.equal(readFileSync(screenshot, 'utf8'), 'SCREENSHOT fixture');
  assert.equal(readFileSync(trace, 'utf8'), 'TRACE fixture');
  assert.ok(!JSON.stringify(summary).includes('PRIVATE'));
  assert.ok(!JSON.stringify(summary).includes('private-outside'));
}));

test('Playwright output cleanup cannot erase run metadata or earlier evidence', sandbox(async (root) => {
  const old = createEvidenceRun(root); finishEvidence(old, 'failed');
  const next = createEvidenceRun(root);
  mkdirSync(next.outputDir);
  rmSync(next.outputDir, { recursive: true });
  assert.equal(evidenceSummary(next).status, 'running');
  assert.equal(evidenceSummary(old).status, 'failed');
}));

test('retains only five completed runs plus active runs and protects the latest pointer', sandbox(async (root) => {
  const active = createEvidenceRun(root);
  for (let i = 0; i < 8; i++) finishEvidence(createEvidenceRun(root), i % 2 ? 'passed' : 'failed');
  const dirs = readdirSync(join(root, 'runs'));
  assert.equal(dirs.length, 6);
  assert.ok(dirs.includes(active.runId));
  const latest = JSON.parse(readFileSync(join(root, 'latest.json'), 'utf8'));
  assert.ok(existsSync(join(root, latest.summary)));
  assert.equal(dirs.filter((id) => evidenceSummary(openEvidenceRun(root, id)).status !== 'running').length, 5);
}));

test('abandoned running records become interrupted and eligible for retention', sandbox(async (root) => {
  const abandoned = createEvidenceRun(root);
  const summary = evidenceSummary(abandoned);
  writeFileSync(join(abandoned.runDir, 'summary.json'), JSON.stringify({ ...summary, pid: -1 }));
  pruneEvidence(root);
  assert.equal(evidenceSummary(abandoned).status, 'interrupted');
  assert.equal(evidenceSummary(abandoned).phase, 'launcher-ended');
}));

test('does not delete legacy files, foreign folders, or symlink targets', sandbox(async (root) => {
  createEvidenceRun(root);
  writeFileSync(join(root, 'legacy-trace.zip'), 'original');
  const foreign = join(root, 'runs', 'foreign-folder');
  mkdirSync(foreign); writeFileSync(join(foreign, 'keep.txt'), 'original');
  const external = mkdtempSync(join(tmpdir(), 'settings-foreign-'));
  try {
    writeFileSync(join(external, 'keep.txt'), 'original');
    symlinkSync(external, join(root, 'runs', 'symlink'));
    pruneEvidence(root);
    assert.ok(existsSync(join(foreign, 'keep.txt')));
    assert.ok(existsSync(join(external, 'keep.txt')));
    assert.ok(existsSync(join(root, 'legacy-trace.zip')));
  } finally { rmSync(external, { recursive: true, force: true }); }
}));

test('rejects traversal IDs and invalid retention limits', sandbox(async (root) => {
  createEvidenceRun(root);
  assert.throws(() => openEvidenceRun(root, '../../outside'));
  assert.throws(() => pruneEvidence(root, 0));
  assert.throws(() => pruneEvidence(root, Infinity));
}));

test('lock-session evidence is whitelisted, run-owned, and linked from the summary', sandbox(async (root) => {
  const run = createEvidenceRun(root);
  const session = { backendPid: 123, applicationName: `sedad-release-${run.runId.slice(-36)}`, state: 'held', password: 'PRIVATE' };
  retainReleaseLockSession(run, session);
  retainReleaseLockSession(run, { ...session, state: 'lost' });
  const text = readFileSync(join(run.runDir, 'lock-session.json'), 'utf8');
  assert.ok(!text.includes('PRIVATE'));
  assert.equal(JSON.parse(text).state, 'lost');
  finishEvidence(run, 'interrupted');
  assert.deepEqual(evidenceSummary(run).coordination, { sessionFile: 'lock-session.json', state: 'lost' });
  assert.throws(() => retainReleaseLockSession(run, { ...session, backendPid: -1 }));
  assert.throws(() => retainReleaseLockSession(run, { ...session, applicationName: 'another-session' }));
}));
