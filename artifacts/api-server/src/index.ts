
import app from "./app";
import { logger } from "./lib/logger";
import { createMotorSimulationRuntime } from "./services/motors/api/runtime";
import { installMotorRuntime, closeMotorRuntime } from "./services/motors/api/runtime-slot";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const runtime = await createMotorSimulationRuntime({
  mode: process.env.SEDAD_MOTOR_SIMULATION_MODE,
  configurationFile: process.env.SEDAD_MOTOR_SIMULATION_CONFIG,
  nodeEnvironment: process.env.NODE_ENV,
  deployed: Boolean(process.env.REPLIT_DEPLOYMENT),
  publishableKey: process.env.CLERK_PUBLISHABLE_KEY,
});
if (runtime) installMotorRuntime(runtime);

const server = app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
});
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  server.close(); // Stop new connections before asynchronous storage shutdown.
  // Stop executor eligibility immediately, before waiting for HTTP keep-alives.
  await closeMotorRuntime();
}
if (runtime) {
  // Preserve the pre-existing default signal behavior when simulation is off.
  // A configured process first cancels/fences its executor, then terminates;
  // unrelated legacy pool idle sockets must not keep it alive indefinitely.
  const stop = () => { void shutdown().then(() => process.exit(0), () => {
    logger.error("Simulation runtime shutdown could not be confirmed");
    process.exit(1);
  }); };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
