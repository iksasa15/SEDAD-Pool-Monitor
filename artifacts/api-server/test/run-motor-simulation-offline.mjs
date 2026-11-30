/** Only the synthetic test + three pure modules may enter this bundle.
 * No application imports, inherited credentials, services, DB or hardware. */
import { build } from "esbuild";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

if (process.argv.length !== 2) throw new Error("No target or additional arguments accepted.");
const testFile = fileURLToPath(new URL("./motor-simulation.test.mjs", import.meta.url));
const allowed = new Set([testFile, ...["model", "protocol", "arbiter"].map(name =>
  fileURLToPath(new URL(`../src/services/motors/simulation/${name}.ts`, import.meta.url)))]);
const dir = await mkdtemp(join(tmpdir(), "sedad-motor-simulation-"));
try {
  const result = await build({
    entryPoints: [testFile], bundle: true, platform: "node", format: "esm",
    write: false, metafile: true,
    plugins: [{
      name: "pure-motor-simulation-only",
      setup(builder) {
        builder.onResolve({ filter: /^node:/ }, args => {
          if (!["node:test", "node:assert/strict"].includes(args.path))
            throw new Error("I/O imports forbidden in motor simulation.");
          return { path: args.path, external: true };
        });
        builder.onLoad({ filter: /.*/ }, args => {
          if (!allowed.has(resolve(args.path))) throw new Error("Unexpected simulation dependency.");
          return undefined;
        });
      },
    }],
  });
  if (Object.keys(result.metafile.inputs).some(path => !allowed.has(resolve(path))))
    throw new Error("Unexpected simulation dependency.");
  const file = join(dir, "motor-simulation.test.mjs");
  await writeFile(file, result.outputFiles[0].contents, { mode: 0o600 });
  const child = spawnSync(process.execPath, ["--test", file], {
    stdio: "inherit", env: { PATH: process.env.PATH, HOME: dir, NODE_ENV: "test" },
    timeout: 60_000,
  });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} finally { await rm(dir, { recursive: true, force: true }); }
