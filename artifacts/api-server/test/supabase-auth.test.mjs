import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";

// Synthetic keys only: no Supabase project, network or real tokens are used.
const here = path.dirname(fileURLToPath(import.meta.url));
const origin = "https://synthetic-ref.supabase.co";
const issuer = `${origin}/auth/v1`;

async function loadModule() {
  const result = await build({
    entryPoints: [path.join(here, "../src/middleware/supabase-auth.ts")],
    bundle: true, format: "esm", platform: "node", write: false, external: ["jose"],
  });
  const dir = await mkdtemp(path.join(here, ".tmp-supabase-auth-"));
  const file = path.join(dir, "supabase-auth.mjs");
  await writeFile(file, result.outputFiles[0].text);
  try { return await import(file); } finally { await rm(dir, { recursive: true, force: true }); }
}

const mod = await loadModule();
const { publicKey, privateKey } = await generateKeyPair("ES256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256" };
const verify = mod.supabaseTokenVerifier(origin, createLocalJWKSet({ keys: [jwk] }));

function token(claims = {}, { key = privateKey, iss = issuer, aud = "authenticated", exp = "1h" } = {}) {
  return new SignJWT({ email: "Owner@Example.com", role: "authenticated", ...claims })
    .setProtectedHeader({ alg: "ES256", kid: "k1" })
    .setSubject(claims.sub ?? "7d8f1c1e-0000-4000-8000-000000000001")
    .setIssuer(iss).setAudience(aud).setIssuedAt().setExpirationTime(exp)
    .sign(key);
}

test("accepts a valid Supabase session and normalizes the email", async () => {
  const identity = await verify(`Bearer ${await token()}`);
  assert.deepEqual(identity, { subject: "7d8f1c1e-0000-4000-8000-000000000001", email: "owner@example.com", issuer });
});

test("rejects missing, malformed and non-bearer headers", async () => {
  assert.equal(await verify(undefined), null);
  assert.equal(await verify("Bearer not-a-jwt"), null);
  assert.equal(await verify(`Basic ${await token()}`), null);
});

test("rejects tokens signed by another key, issuer or audience, or expired", async () => {
  const other = await generateKeyPair("ES256");
  assert.equal(await verify(`Bearer ${await token({}, { key: other.privateKey })}`), null);
  assert.equal(await verify(`Bearer ${await token({}, { iss: "https://evil.supabase.co/auth/v1" })}`), null);
  assert.equal(await verify(`Bearer ${await token({}, { aud: "anon" })}`), null);
  assert.equal(await verify(`Bearer ${await token({}, { exp: Math.floor(Date.now() / 1000) - 60 })}`), null);
});

test("rejects anonymous sessions, non-authenticated roles and missing email", async () => {
  assert.equal(await verify(`Bearer ${await token({ is_anonymous: true })}`), null);
  assert.equal(await verify(`Bearer ${await token({ role: "anon" })}`), null);
  assert.equal(await verify(`Bearer ${await token({ email: "" })}`), null);
});

test("pool access requires exactly one users row for the verified email", async () => {
  const db = (rows) => ({ query: async (_text, values) => { assert.deepEqual(values, ["owner@example.com"]); return { rows }; } });
  assert.deepEqual(await mod.principalForEmail(db([{ userId: "u1", name: "Owner", role: "Owner" }]), "owner@example.com"),
    { userId: "u1", name: "Owner", role: "Owner", poolScope: "sedad-existing-pool" });
  assert.equal(await mod.principalForEmail(db([]), "owner@example.com"), null);
  assert.equal(await mod.principalForEmail(db([{ userId: "a" }, { userId: "b" }]), "owner@example.com"), null);
});

test("SUPABASE_URL must be a bare HTTPS origin", () => {
  assert.equal(mod.supabaseOrigin({}), null);
  assert.equal(mod.supabaseOrigin({ SUPABASE_URL: "https://ref.supabase.co/" }), "https://ref.supabase.co");
  assert.throws(() => mod.supabaseOrigin({ SUPABASE_URL: "http://ref.supabase.co" }));
  assert.throws(() => mod.supabaseOrigin({ SUPABASE_URL: "https://ref.supabase.co/rest/v1" }));
});
