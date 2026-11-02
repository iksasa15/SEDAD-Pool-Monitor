import assert from "node:assert/strict";
import { test, afterEach } from "node:test";
import { customFetch, setAuthTokenGetter, setAuthFailureHandler } from "../../../lib/api-client-react/src/custom-fetch.ts";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  setAuthTokenGetter(null);
  setAuthFailureHandler(null);
});

test("native requests get current token and logout removes token transport", async () => {
  const authorization = [];
  globalThis.fetch = async (_url, options) => {
    authorization.push(options.headers.get("authorization"));
    return new Response('{"saved":true}', { headers: { "content-type": "application/json" } });
  };
  let token = "synthetic-session-one";
  setAuthTokenGetter(async () => token);
  await customFetch("/api/auth/me");
  token = "synthetic-refreshed-session";
  await customFetch("/api/auth/me");
  setAuthTokenGetter(null);
  await customFetch("/api/auth/me");
  assert.deepEqual(authorization, ["Bearer synthetic-session-one", "Bearer synthetic-refreshed-session", null]);
});

test("401 and 403 notify the auth boundary and still reject, never return mock success", async () => {
  for (const status of [401, 403]) {
    const failures = [];
    setAuthFailureHandler((code) => failures.push(code));
    globalThis.fetch = async () => new Response('{"error":"Denied"}', {
      status, headers: { "content-type": "application/json" },
    });
    await assert.rejects(customFetch("/api/family-members", { method: "POST", body: "{}" }),
      (error) => error.status === status);
    assert.deepEqual(failures, [status]);
  }
});
