/**
 * Runs ONLY new Phase-1 tests + an isolated type-contract fixture.
 * No workspace tsconfig/references, DB runtime or inherited child credentials.
 * Import allowlists + fetch guard protect this pure test graph, not an OS sandbox.
 * Creates/removes only its own temporary directory. Does not change package scripts.
 */
import { build } from "esbuild";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const api = fileURLToPath(new URL("../", import.meta.url));
const dir = await mkdtemp(join(tmpdir(), "sedad-persistence-offline-"));
const env = { PATH: process.env.PATH, HOME: dir, NODE_ENV: "test" };
const require = createRequire(import.meta.url);
function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: dir, env, stdio: "inherit", timeout: 60_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Isolated persistence test failed.");
}
try {
  const types = join(api, "src/services/alarms/persistence-types.ts");
  const codecs = join(api, "src/services/alarms/persistence-codecs.ts");
  const repository = join(api, "src/repositories/alarm-repository.ts");
  const fixture = join(dir, "persistence-type-contract.ts");
  await writeFile(fixture, `
import { DEFAULT_APPROVAL_CAPABILITY } from ${JSON.stringify(types)};
import type { ActorProvenance, VerifiedActorProvenance, ApprovalCapability, RuleContext, ExpectedVersions,
  DeepReadonly, StoredApprovedPolicy, StoredRuleState, StoredTransition, StoredIncident } from ${JSON.stringify(types)};
import type { AlarmRepository, AlarmRuleTransaction, RuleStateLoad, AtomicRuleWrite } from ${JSON.stringify(repository)};
declare const storedActor: ActorProvenance;
// @ts-expect-error Stored provenance must never become a verified request identity.
const verified: VerifiedActorProvenance = storedActor;
// @ts-expect-error No positive approval capability exists in this phase.
const granted: ApprovalCapability = { allowed: true, reason: "approval-capability-not-configured" };
const denied: ApprovalCapability = DEFAULT_APPROVAL_CAPABILITY;
// @ts-expect-error Other pools cannot enter the storage contract.
const otherPool: RuleContext["poolScope"] = "other";
declare const repo: AlarmRepository;
// @ts-expect-error Unscoped record access is not an operation.
repo.getIncident("incident");
declare const tx: AlarmRuleTransaction;
// @ts-expect-error No independent history insertion may bypass atomic state persistence.
tx.appendTransition({});
const expected: ExpectedVersions = { state: { kind: "new" }, incidentVersion: null };
const existing: ExpectedVersions = { state: { kind: "existing", rowVersion: 2 }, incidentVersion: 1 };
declare const decodedPolicy: DeepReadonly<StoredApprovedPolicy>;
// @ts-expect-error Nested diagnostic arrays are readonly, not merely the envelope.
decodedPolicy.config.validDiagnostics.push("changed");
// @ts-expect-error Approval identity is deeply readonly.
decodedPolicy.approval.actor.subject = "changed";
declare const decodedState: DeepReadonly<StoredRuleState>;
// @ts-expect-error Incident metadata is deeply readonly.
decodedState.latestIncident!.incident.version = 99;
declare const candidate: StoredApprovedPolicy;
candidate.config.validDiagnostics.push("synthetic-working-copy"); // write DTO remains usable
const missing: RuleStateLoad = { kind: "missing" };
const present: RuleStateLoad = { kind: "present", state: decodedState };
// @ts-expect-error Missing is explicit, never null.
const notAState: RuleStateLoad = null;
// @ts-expect-error Corruption is a typed exception, not an empty/present read.
const corruptionAsMissing: RuleStateLoad = { kind: "present" };
declare const history: StoredTransition;
declare const incident: StoredIncident;
// @ts-expect-error A transition cannot be written without its incident.
const badWrite: AtomicRuleWrite = { kind: "incident-transition", state: decodedState, incident: null, transition: history };
// @ts-expect-error Observation-only writes cannot append history.
const detachedHistory: AtomicRuleWrite = { kind: "incident-update", state: decodedState, incident, transition: history };
const atomic: AtomicRuleWrite = { kind: "incident-transition", state: decodedState, incident, transition: history };
const stateOnly: AtomicRuleWrite = { kind: "state-only", state: decodedState, incident: null, transition: null };
`);
  const config = join(dir, "tsconfig.json");
  await writeFile(config, JSON.stringify({
    compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler",
      lib: ["ES2022", "DOM"], types: [], strict: true, skipLibCheck: true,
      noEmit: true, incremental: false, allowImportingTsExtensions: true },
    files: [types, codecs, repository, fixture],
  }));
  console.log("Isolated persistence type-contract test (no workspace build or project references):");
  run([require.resolve("typescript/lib/tsc.js"), "--project", config]);
  console.log("PASS isolated persistence type-contract test");

  const allowed = new Set([
    "test/alarm-persistence-offline.test.mjs", "src/services/alarms/persistence-types.ts",
    "src/services/alarms/persistence-codecs.ts", "src/services/alarms/types.ts",
    "src/services/alarms/policy-validation.ts", "src/services/alarms/foundation.ts",
  ].map(path => resolve(api, path)));
  const futureNamespace = "fixture-future-codec";
  const rulesNamespace = "fixture-future-rules";
  const virtualInputs = new Set([futureNamespace + ":" + codecs, rulesNamespace + ":eligibility"]);
  const result = await build({
    absWorkingDir: api, entryPoints: [join(api, "test/alarm-persistence-offline.test.mjs")],
    bundle: true, platform: "node", format: "esm", write: false, metafile: true,
    banner: { js: `globalThis.fetch = () => { throw new Error("Network disabled in isolated persistence tests."); };` },
    plugins: [{
      name: "stricter-current-eligibility-fixture",
      setup(builder) {
        builder.onResolve({ filter: /^test:future-policy-codecs$/ }, () =>
          ({ path: codecs, namespace: futureNamespace }));
        builder.onLoad({ filter: /.*/, namespace: futureNamespace }, async () =>
          ({ contents: await readFile(codecs, "utf8"), loader: "ts" }));
        builder.onResolve({ filter: /^[.]/, namespace: futureNamespace }, args =>
          args.path === "./policy-validation"
            ? { path: "eligibility", namespace: rulesNamespace }
            : { path: resolve(api, "src/services/alarms", args.path + ".ts") });
        builder.onLoad({ filter: /.*/, namespace: rulesNamespace }, () => ({
          contents: 'export function policyErrors() { return ["Synthetic stricter future eligibility"]; }',
          loader: "js",
        }));
      },
    }],
  });
  if (Object.keys(result.metafile.inputs).some(path => !allowed.has(resolve(api, path)) && !virtualInputs.has(path)))
    throw new Error("Unexpected dependency in isolated persistence tests.");
  const allowedExternals = new Set(["node:test", "node:assert/strict"]);
  if (Object.values(result.metafile.outputs).some(output =>
    output.imports.some(item => !allowedExternals.has(item.path))))
    throw new Error("Unexpected external capability in isolated persistence tests.");
  const bundle = join(dir, "persistence.test.mjs");
  await writeFile(bundle, result.outputFiles[0].contents);
  run(["--test", bundle]);
} finally {
  await rm(dir, { recursive: true, force: true });
}
