import {
  existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';

const KEEP_FINISHED_RUNS = 5;
const RUN_ID = /^\d{4}-\d{2}-\d{2}T[\d-]+Z-[a-f0-9-]{36}$/;
type Status = 'running' | 'passed' | 'failed' | 'interrupted' | 'listed';
type LockState = 'held' | 'lost' | 'released' | 'release-failed';
export type ReleaseLockSession = { backendPid: number; applicationName: string; state: LockState };
type Result = {
  testId: string; file: string; line: number; status: string; durationMs: number;
  attachments: string[];
};
type Summary = {
  version: 1; runId: string; startedAt: string; finishedAt?: string; pid: number;
  status: Status; phase: string; tests: Result[];
  counts?: { total: number; passed: number; failed: number; skipped: number };
  coordination?: { sessionFile: string; state: LockState };
};
export type EvidenceRun = { rootDir: string; runId: string; runDir: string; outputDir: string };

function atomicJSON(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(temporary, path);
}

export function openEvidenceRun(rootDir: string, runId: string): EvidenceRun {
  if (!RUN_ID.test(runId)) throw new Error('Use pnpm --filter @workspace/mobile run test:settings to create a Settings evidence run.');
  const runDir = join(resolve(rootDir), 'runs', runId);
  if (!existsSync(join(runDir, 'summary.json'))) throw new Error('Settings evidence run is missing. Use pnpm --filter @workspace/mobile run test:settings.');
  return { rootDir: resolve(rootDir), runId, runDir, outputDir: join(runDir, 'artifacts') };
}

export function evidenceSummary(run: EvidenceRun): Summary {
  const summary = JSON.parse(readFileSync(join(run.runDir, 'summary.json'), 'utf8'));
  if (summary.version !== 1 || summary.runId !== run.runId ||
      !Number.isFinite(Date.parse(summary.startedAt)) || !Array.isArray(summary.tests) ||
      !['running', 'passed', 'failed', 'interrupted', 'listed'].includes(summary.status)) {
    throw new Error('Settings evidence metadata is invalid; it will not be pruned automatically.');
  }
  return summary;
}

function launcherAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function pruneEvidence(rootDir: string, keep = KEEP_FINISHED_RUNS) {
  if (!Number.isInteger(keep) || keep < 1 || keep > 20) throw new Error('Invalid evidence retention limit.');
  const runsDir = join(rootDir, 'runs');
  if (!existsSync(runsDir)) return;
  let latestId: string | undefined;
  if (existsSync(join(rootDir, 'latest.json'))) {
    latestId = JSON.parse(readFileSync(join(rootDir, 'latest.json'), 'utf8')).runId;
  }
  const finished: Array<{ run: EvidenceRun; summary: Summary }> = [];
  for (const entry of readdirSync(runsDir, { withFileTypes: true })) {
    // Never traverse symlinks or delete unknown/legacy folders.
    if (!entry.isDirectory() || !RUN_ID.test(entry.name)) continue;
    if (!existsSync(join(runsDir, entry.name, 'summary.json'))) continue;
    const run = openEvidenceRun(rootDir, entry.name);
    let summary: Summary;
    try { summary = evidenceSummary(run); }
    catch {
      console.warn(`[settings-release] Leaving invalid evidence metadata untouched: ${entry.name}`);
      continue;
    }
    if (summary.status === 'running') {
      if (launcherAlive(summary.pid)) continue;
      summary.status = 'interrupted';
      summary.finishedAt = new Date().toISOString();
      summary.phase = 'launcher-ended';
      atomicJSON(join(run.runDir, 'summary.json'), summary);
    }
    finished.push({ run, summary });
  }
  finished.sort((a, b) =>
    Number(b.run.runId === latestId) - Number(a.run.runId === latestId) ||
    b.summary.startedAt.localeCompare(a.summary.startedAt) ||
    b.run.runId.localeCompare(a.run.runId));
  for (const { run } of finished.slice(keep)) rmSync(run.runDir, { recursive: true });
}

export function createEvidenceRun(rootDir: string, keep = KEEP_FINISHED_RUNS): EvidenceRun {
  rootDir = resolve(rootDir);
  const startedAt = new Date().toISOString();
  const runId = `${startedAt.replace(/[:.]/g, '-')}-${randomUUID()}`;
  mkdirSync(join(rootDir, 'runs'), { recursive: true });
  const runDir = join(rootDir, 'runs', runId);
  mkdirSync(runDir);
  atomicJSON(join(runDir, 'summary.json'), {
    version: 1, runId, startedAt, pid: process.pid,
    status: 'running', phase: 'configuration', tests: [],
  } satisfies Summary);
  // A pointer, not a copied summary: finishing an older run cannot replace it.
  atomicJSON(join(rootDir, 'latest.json'), {
    runId, startedAt, summary: `runs/${runId}/summary.json`, artifacts: `runs/${runId}/artifacts`,
  });
  pruneEvidence(rootDir, keep);
  return openEvidenceRun(rootDir, runId);
}

export function updateEvidence(run: EvidenceRun, patch: Partial<Pick<Summary, 'phase' | 'tests' | 'coordination'>>) {
  atomicJSON(join(run.runDir, 'summary.json'), { ...evidenceSummary(run), ...patch });
}

export function retainReleaseLockSession(run: EvidenceRun, session: ReleaseLockSession) {
  if (!Number.isSafeInteger(session.backendPid) || session.backendPid <= 0 ||
      session.applicationName !== `sedad-release-${run.runId.slice(-36)}` ||
      !['held', 'lost', 'released', 'release-failed'].includes(session.state)) {
    throw new Error('Invalid test-owned release-lock session identity.');
  }
  atomicJSON(join(run.runDir, 'lock-session.json'), {
    runId: run.runId, backendPid: session.backendPid,
    applicationName: session.applicationName, state: session.state,
    updatedAt: new Date().toISOString(),
  });
  updateEvidence(run, { coordination: { sessionFile: 'lock-session.json', state: session.state } });
}

export function finishEvidence(run: EvidenceRun, status: Exclude<Status, 'running'>, phase?: string) {
  const summary = evidenceSummary(run);
  atomicJSON(join(run.runDir, 'summary.json'), {
    ...summary, status, ...(phase ? { phase } : {}), finishedAt: new Date().toISOString(),
    counts: {
      total: summary.tests.length,
      passed: summary.tests.filter((test) => test.status === 'passed').length,
      failed: summary.tests.filter((test) => ['failed', 'timedOut', 'interrupted'].includes(test.status)).length,
      skipped: summary.tests.filter((test) => test.status === 'skipped').length,
    },
  });
  pruneEvidence(run.rootDir);
}

/** Thin reporter: never copy error messages, stdout, API bodies, or URLs. */
export default class SettingsEvidenceReporter implements Reporter {
  private run: EvidenceRun;
  private results = new Map<string, Result>();
  constructor(options: { rootDir: string; runId: string }) {
    this.run = openEvidenceRun(options.rootDir, options.runId);
  }
  onTestBegin() {
    updateEvidence(this.run, { phase: 'browser-tests' });
  }
  onTestEnd(test: TestCase, result: TestResult) {
    const attachments = result.attachments.flatMap((attachment) => {
      if (!attachment.path) return [];
      const path = relative(this.run.runDir, attachment.path);
      return path.startsWith('..') || isAbsolute(path) || !path ? [] : [path];
    });
    this.results.set(test.id, {
      testId: test.id, file: basename(test.location.file), line: test.location.line,
      status: result.status, durationMs: result.duration, attachments,
    });
    updateEvidence(this.run, { phase: 'browser-tests', tests: [...this.results.values()] });
  }
  onEnd(result: FullResult) {
    finishEvidence(this.run,
      result.status === 'passed' ? 'passed' : result.status === 'interrupted' ? 'interrupted' : 'failed');
  }
  printsToStdio() { return false; }
}
