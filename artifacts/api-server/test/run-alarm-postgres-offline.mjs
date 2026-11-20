/**
 * PREPARED ONLY: not executed as part of the initial seven-file increment.
 * Future explicit invocation runs ONLY the new offline mapper/boundary tests
 * and an isolated typecheck. No SQL, database driver, package scripts or builds.
 * Allowlisted test graph + fetch guard are NOT an OS security sandbox.
 */
import { build } from "esbuild";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const api = resolve(root, "artifacts/api-server");
const directory = await mkdtemp(join(tmpdir(), "sedad-alarm-pg-offline-"));
const require = createRequire(import.meta.url);
// No spread/copy of inherited credentials, preload hooks or configuration.
const env = { HOME: directory, NODE_ENV: "test", SEDAD_ALARM_SOURCE_ROOT: root };
const pure = [
  "src/repositories/alarms/postgres-types.ts",
  "src/repositories/alarms/postgres-row-mappers.ts",
  "src/services/alarms/persistence-types.ts",
  "src/services/alarms/persistence-codecs.ts",
  "src/services/alarms/policy-validation.ts",
  "src/services/alarms/types.ts",
  "src/services/alarms/foundation.ts",
];
const tests = [
  "test/alarm-postgres-mappers-offline.test.mjs",
  "test/alarm-postgres-boundaries-offline.test.mjs",
];
const allowedInputs = new Set([...pure, ...tests].map(path => resolve(api, path)));
const allowedExternals = new Set(["node:test", "node:assert/strict", "node:fs/promises", "node:path"]);
function run(args) {
  const result = spawnSync(process.execPath, args, {
    cwd: directory, env, stdio: "inherit", timeout: 60_000,
  });
  if (result.error || result.status !== 0) throw new Error("Isolated offline alarm check failed.");
}
try {
  // No workspace tsconfig, references, incremental files or declaration output.
  const config = join(directory, "tsconfig.json");
  await writeFile(config, JSON.stringify({
    compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler",
      lib: ["ES2022", "DOM"], types: [], strict: true, skipLibCheck: true,
      noEmit: true, incremental: false, allowImportingTsExtensions: true },
    files: pure.map(path => resolve(api, path)),
  }));
  run([require.resolve("typescript/lib/tsc.js"), "--project", config]);
  const output = await build({
    absWorkingDir: api, entryPoints: tests.map(path => resolve(api, path)),
    outdir: directory, outExtension: { ".js": ".mjs" },
    bundle: true, platform: "node", format: "esm", write: false, metafile: true,
    banner: { js: 'globalThis.fetch = () => { throw new Error("Network disabled in offline alarm tests."); };' },
    plugins: [{
      name: "offline-alarm-capability-boundary",
      setup(builder) {
        builder.onLoad({ filter: /\.[cm]?[jt]s$/ }, args => {
          if (!allowedInputs.has(resolve(args.path))) throw new Error("Unexpected dependency.");
          return undefined;
        });
        builder.onResolve({ filter: /^[^./]/ }, args => {
          if (!allowedExternals.has(args.path)) throw new Error("Unexpected external.");
          return { path: args.path, external: true };
        });
      },
    }],
  });
  if (Object.keys(output.metafile.inputs).some(path => !allowedInputs.has(resolve(api, path))))
    throw new Error("Unexpected dependency.");
  if (Object.values(output.metafile.outputs).some(file =>
    file.imports.some(item => !allowedExternals.has(item.path))))
    throw new Error("Unexpected external.");
  for (const file of output.outputFiles) {
    if (resolve(file.path) !== resolve(directory, file.path.split("/").at(-1)))
      throw new Error("Unexpected output path.");
    await writeFile(file.path, file.contents);
  }
  console.log("Running only synthetic alarm row-mapper and static boundary tests.");
  run(["--test", ...output.outputFiles.map(file => file.path)]);
} finally {
  await rm(directory, { recursive: true, force: true });
}
