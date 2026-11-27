/** Dedicated no-emit typecheck + test bundle. Never loads an application/DB entry point. */
import { build } from "esbuild";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { realpath, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const api = resolve(root, "artifacts/api-server");
const directory = await realpath(process.argv[2] ?? "");
if (!directory.startsWith(join(tmpdir(), "sedad-alarm-repo-")) ||
    (await stat(directory)).mode & 0o077) throw new Error("Private owned test directory required.");
const require = createRequire(import.meta.url);
const env = { HOME: directory, NODE_ENV: "test" };
const files = ["postgres-alarm-repository.ts", "postgres-alarm-validation.ts"]
  .map(name => join(api, "src/repositories/alarms", name));
files.push(join(api, "src/routes/sensor-incidents.ts"),
  join(api, "src/services/alarms/sensor-incidents.ts"),
  join(api, "src/services/alarms/sensor-incident-access.ts"));
const config = join(directory, "typecheck.json");
const contract = join(directory, "injected-pool-contract.ts");
await writeFile(contract, `
import type { Pool } from ${JSON.stringify(join(root, "lib/db/node_modules/@types/pg/index.d.ts"))};
import type { AlarmSqlPool } from ${JSON.stringify(join(api, "src/repositories/alarms/postgres-alarm-repository.ts"))};
declare const driver: Pool;
const injected: AlarmSqlPool = driver;
void injected;
`);
await writeFile(config, JSON.stringify({
  compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler",
    lib: ["ES2022", "DOM"], types: ["node"],
    typeRoots: [join(api, "node_modules/@types")], strict: true,
    skipLibCheck: true, noEmit: true, incremental: false, allowImportingTsExtensions: true },
  files: [...files, contract],
}));
const checked = spawnSync(process.execPath, [require.resolve("typescript/lib/tsc.js"), "-p", config],
  { env, cwd: directory, stdio: "inherit", timeout: 60_000 });
if (checked.error || checked.status !== 0) throw new Error("Isolated repository typecheck failed.");
const result = await build({
  absWorkingDir: api, entryPoints: [join(api, "test/alarm-postgres-integration.test.mjs")],
  outfile: join(directory, "alarm-postgres-integration.test.mjs"),
  platform: "node", format: "esm", bundle: true, metafile: true,
  alias: { pg: join(root, "lib/db/node_modules/pg/lib/index.js") },
  external: ["pg-native"],
  banner: { js: "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" },
  write: false,
});
const pure = new Set([
  "src/repositories/alarm-repository.ts",
  "src/routes/sensor-incidents.ts", "src/middleware/user-authorization.ts", "src/services/grant-identity.ts",
  ...["postgres-types.ts", "postgres-row-mappers.ts", "postgres-alarm-repository.ts",
    "postgres-alarm-validation.ts", "incident-action.ts"].map(n => `src/repositories/alarms/${n}`),
  ...["persistence-types.ts", "persistence-codecs.ts", "types.ts", "policy-validation.ts",
    "foundation.ts", "lifecycle.ts", "sensor-incidents.ts", "sensor-incident-access.ts",
    "evaluator.ts", "quality.ts"].map(n => `src/services/alarms/${n}`),
  "test/alarm-postgres-integration.test.mjs", "test/sensor-incident-api.test.mjs", "test/user-authorization.test.mjs",
  "test/alarm-postgres-test-schema.mjs", "test/alarm-postgres-security.test.mjs",
  "test/synthetic-sensor-flow.test.mjs",
].map(p => resolve(api, p)));
pure.add(join(root, "lib/db/src/schema/pool-devices.ts"));
pure.add(join(root, "lib/db/src/schema/pool-alerts.ts"));
for (const input of Object.keys(result.metafile.inputs)) {
  const path = resolve(api, input);
  if (!path.includes("/node_modules/") && !pure.has(path) &&
      !path.startsWith(join(root, "lib/api-zod/src/")))
    throw new Error("Unexpected application dependency in isolated test graph.");
}
for (const file of result.outputFiles) await writeFile(file.path, file.contents);
