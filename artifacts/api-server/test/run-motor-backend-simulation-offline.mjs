/** Stage 2 only: allowlisted pure Stage 1 + orchestration + synthetic tests. */
import { build } from "esbuild";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

if (process.argv.length !== 2) throw new Error("No target or additional arguments accepted.");
const testFile = fileURLToPath(new URL("./motor-backend-simulation.test.mjs", import.meta.url));
const sources = [
  ...["model", "protocol", "arbiter"].map(name => `simulation/${name}.ts`),
  ...["types", "memory-repository", "controller", "command-service"].map(name => `simulated-backend/${name}.ts`),
];
const allowed = new Set([testFile, ...sources.map(path =>
  fileURLToPath(new URL(`../src/services/motors/${path}`, import.meta.url)))]);
const dir = await mkdtemp(join(tmpdir(), "sedad-motor-backend-simulation-"));
try {
  const result = await build({
    entryPoints: [testFile], bundle: true, platform: "node", format: "esm",
    write: false, metafile: true,
    plugins: [{
      name: "simulation-only-no-operational-imports",
      setup(builder) {
        builder.onResolve({ filter: /^node:/ }, args => {
          if (!["node:test", "node:assert/strict"].includes(args.path))
            throw new Error("I/O import forbidden in backend simulation.");
          return { path: args.path, external: true };
        });
        builder.onLoad({ filter: /.*/ }, args => {
          if (!allowed.has(resolve(args.path))) throw new Error("Unexpected backend simulation dependency.");
          return undefined;
        });
      },
    }],
  });
  if (Object.keys(result.metafile.inputs).some(path => !allowed.has(resolve(path))))
    throw new Error("Unexpected backend simulation dependency.");
  const file = join(dir, "motor-backend-simulation.test.mjs");
  await writeFile(file, result.outputFiles[0].contents, { mode: 0o600 });
  const child = spawnSync(process.execPath, ["--test", file], {
    stdio: "inherit", env: { PATH: process.env.PATH, HOME: dir, NODE_ENV: "test" }, timeout: 60_000,
  });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} finally { await rm(dir, { recursive: true, force: true }); }
