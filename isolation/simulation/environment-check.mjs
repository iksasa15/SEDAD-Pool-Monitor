import { readTarget } from './runtime.mjs';
// Negative subprocess entry point: no connection is made by readTarget.
try {
  await readTarget(process.env.SEDAD_ISOLATION_TARGET);
  process.exitCode = 2;
} catch (error) {
  if (!error.message.startsWith('ISOLATION_ENVIRONMENT_REJECTED:') && error.message !== 'ISOLATION_TARGET_REJECTED') throw error;
  process.stdout.write(`${error.message}\n`);
}
