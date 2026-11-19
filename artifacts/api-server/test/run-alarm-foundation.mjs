/** Offline bundle runner. No DB module, credentials, HTTP requests or real fixtures. */
import { build } from "esbuild";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const dir = await mkdtemp(join(tmpdir(), "sedad-alarm-offline-"));
try {
  const result = await build({
    entryPoints: [new URL("./alarm-foundation.test.mjs", import.meta.url).pathname],
    bundle: true, platform: "node", format: "esm", write: false, metafile: true,
    banner: { js: "import {createRequire} from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  if (Object.keys(result.metafile.inputs).some(path => /lib\/db\/|node_modules\/.*\/(pg|clerk)\//.test(path)))
    throw new Error("Offline alarm test unexpectedly imports a database or authentication provider.");
  const path = join(dir, "alarm.test.mjs");
  await writeFile(path, result.outputFiles[0].contents);
  const run = spawnSync(process.execPath, ["--test", path], {
    stdio: "inherit", env: { PATH: process.env.PATH, HOME: dir, NODE_ENV: "test" },
    timeout: 60_000,
  });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
} finally {
  await rm(dir, { recursive: true, force: true });
}
