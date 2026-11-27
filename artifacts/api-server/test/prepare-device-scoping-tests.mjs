/** Build only; no app imports, DB target, migration reader or SQL execution. */
import assert from "node:assert/strict";
import { build } from "esbuild";
import { realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const api = fileURLToPath(new URL("../", import.meta.url));
const home = await realpath(process.argv[2] ?? "");
assert.match(home, /^\/tmp\/sedad-scope-[^/]+$/);
assert.equal((await stat(home)).mode & 0o077, 0);
for (const name of ["sensor-device-scoping", "device-scoping-isolation"]) {
  const result = await build({
    absWorkingDir: api, entryPoints: [join(api, `test/${name}.test.mjs`)],
    outfile: join(home, `${name}.test.mjs`),
    bundle: true, platform: "node", format: "esm", external: ["pg-native"], metafile: true,
    alias: { pg: join(api, "../../lib/db/node_modules/pg/lib/index.js") },
    banner: { js: "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" },
  });
  const inputs = Object.keys(result.metafile.inputs);
  assert.ok(!inputs.some(path => /(?:^|\/)drizzle\/|migrator|dotenv/.test(path)),
    "No migrations, migrator or environment-file loading allowed.");
  if (name === "sensor-device-scoping")
    for (const path of ["src/app.ts", "src/repositories/database-records-repository.ts"])
      assert.ok(inputs.some(input => input.endsWith(path)), `Real execution path missing: ${path}`);
}
