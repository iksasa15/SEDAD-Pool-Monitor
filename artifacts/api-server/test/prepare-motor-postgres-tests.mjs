import { build } from "esbuild";
import { realpath, stat, writeFile, copyFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
const api = fileURLToPath(new URL("../", import.meta.url));
const root = resolve(api, "../..");
const directory = await realpath(process.argv[2] ?? "");
const owned = await stat(directory);
if (process.argv.length !== 3 || !/^\/tmp\/sedad-motor-repo-[^/]+$/.test(directory) ||
    (owned.mode & 0o077) || owned.uid !== process.getuid()) throw Error("Owned private directory required.");
const require = createRequire(import.meta.url);
const sources = ["motor-postgres-options.ts", "motor-row-mappers.ts", "postgres-motor-repository.ts", "schema/motor-storage.ts"]
  .map(n => join(api, "src/repositories/motors", n));
// Stage 5 is a facade, not a new repository implementation. Keep the exact
// dependency allowlist: app.ts and the operational @workspace/db client remain
// forbidden in this disposable bundle.
const apiSources = [
  "src/services/motors/api/access.ts", "src/services/motors/api/service.ts",
  "src/routes/safety-net-commands.ts", "src/middleware/user-authorization.ts",
  "src/services/grant-identity.ts",
  "src/services/principal-lookup.ts", "src/middleware/motor-session-authorization.ts",
  "src/services/motors/api/runtime-slot.ts", "src/services/motors/api/runtime.ts",
].map(n => join(api, n));
const config = join(directory, "typecheck.json");
await writeFile(config, JSON.stringify({
  compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler", types: ["node"],
    typeRoots: [join(api, "node_modules/@types")], strict: true, skipLibCheck: true,
    noEmit: true, incremental: false }, files: [...sources, ...apiSources],
}));
const check = spawnSync(process.execPath, [require.resolve("typescript/bin/tsc"), "-p", config],
  { env: { PATH: process.env.PATH, HOME: directory, NODE_ENV: "test" }, encoding: "utf8", timeout: 60000 });
if (check.status !== 0) { process.stdout.write(check.stdout ?? ""); process.stderr.write(check.stderr ?? ""); process.exit(1); }
const result = await build({
  entryPoints: [join(api, "test/motor-postgres-integration.test.mjs")], bundle: true, platform: "node",
  format: "esm", target: "node22", write: false, metafile: true,
  outfile: join(directory, "motor-tests.mjs"), external: ["pg-native"],
  banner: { js: 'import { createRequire as _createRequire } from "node:module"; const require = _createRequire(import.meta.url);' },
});
const allowed = new Set([...sources, ...apiSources,
  join(api, "test/motor-postgres-integration.test.mjs"),
  join(api, "test/safety-net-command-api.test.mjs"),
  join(api, "test/motor-runtime-api.test.mjs")]);
for (const input of Object.keys(result.metafile.inputs)) {
  const p = resolve(input);
  if (!p.includes("/node_modules/") && !allowed.has(p) &&
      !p.startsWith(join(api, "src/services/motors/simulation/")) &&
      !p.startsWith(join(api, "src/services/motors/simulated-backend/")) &&
      !p.startsWith(join(root, "lib/api-zod/src/")))
    throw Error("Unexpected operational import in test bundle.");
}
for (const file of result.outputFiles) await writeFile(file.path, file.contents, { mode: 0o600 });
await copyFile(join(api, "test/fixtures/motor-persistence-v1.sql"), join(directory, "motor-fixture.sql"));
await copyFile(join(api, "test/fixtures/motor-runtime-grants.sql"), join(directory, "motor-runtime-grants.sql"));
