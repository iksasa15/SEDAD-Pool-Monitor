import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createEvidenceRun, evidenceSummary, finishEvidence } from './release-evidence.ts';

const mobileDir = fileURLToPath(new URL('../../', import.meta.url));
const run = createEvidenceRun(resolve(mobileDir, '../../generated-artifacts/settings-tests'));
console.log(`[settings-release] Evidence: ${run.runDir}`);
const args = process.argv.slice(2);
const child = spawn('pnpm', ['exec', 'playwright', 'test', '--config', 'playwright.config.ts', ...args], {
  cwd: mobileDir,
  stdio: 'inherit',
  env: { ...process.env, SETTINGS_RELEASE_RUN_ID: run.runId },
});
let interrupted = false;
const forward = (signal) => { interrupted = true; child.kill(signal); };
process.once('SIGINT', forward);
process.once('SIGTERM', forward);
let finalized = false;
function finish(code) {
  if (finalized) return;
  finalized = true;
  process.removeListener('SIGINT', forward);
  process.removeListener('SIGTERM', forward);
  const summary = evidenceSummary(run);
  // Reporter may not load when configuration/setup fails. Always leave a result.
  if (summary.status === 'running' || interrupted || args.includes('--list') ||
      (code !== 0 && summary.status === 'passed')) {
    finishEvidence(run, interrupted ? 'interrupted' : code === 0
      ? args.includes('--list') ? 'listed' : 'passed' : 'failed',
      args.includes('--list') ? 'discovery' : undefined);
  }
  console.log(`[settings-release] ${evidenceSummary(run).status}. Summary: ${run.runDir}/summary.json`);
  process.exitCode = code;
}
child.once('error', () => {
  console.error('[settings-release] Could not start Playwright. Install workspace dependencies and retry.');
  finish(1);
});
child.once('close', (code) => finish(interrupted ? 130 : (code ?? 1)));
