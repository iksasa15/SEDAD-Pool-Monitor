import { test } from "node:test";
import assert from "node:assert/strict";
import { verifiedGrantIdentity, issuerFromKey } from "../src/services/grant-identity.ts";
import { allowedOrigins, publicOrigin, productionBoundary } from "../src/config/public-origin.ts";
import { requestLimit } from "../src/middleware/request-limits.ts";

const key = type => `pk_${type}_${Buffer.from("clerk.pool.example.org$").toString("base64")}`;
test("verified identity is bound to issuer, subject and key environment", () => {
  const expected = "https://clerk.pool.example.org";
  assert.equal(issuerFromKey(key("test")), expected);
  assert.deepEqual(verifiedGrantIdentity("user_fixture", expected, key("test"), false),
    { subject: "user_fixture", issuer: expected, environment: "development" });
  assert.equal(verifiedGrantIdentity("user_fixture", expected, key("test"), true), null);
  assert.equal(verifiedGrantIdentity("user_fixture", expected, key("live"), false), null);
  assert.equal(verifiedGrantIdentity("user_fixture", "https://other.example.org", key("live"), true), null);
  assert.equal(verifiedGrantIdentity(null, expected, key("live"), true), null);
  assert.equal(verifiedGrantIdentity("user_fixture", expected + "/", key("live"), true), null);
});
test("production origins never fall back to development or accept unsafe URLs", () => {
  assert.throws(() => allowedOrigins({ NODE_ENV: "production", REPLIT_DEV_DOMAIN: "demo.replit.dev" }));
  assert.deepEqual(allowedOrigins({ NODE_ENV: "production", REPLIT_DOMAINS: "pool.example.org" }),
    ["https://pool.example.org"]);
  for (const value of ["http://pool.example.org", "demo.replit.dev", "127.0.0.1",
    "https://pool.example.org/a", "https://u:p@pool.example.org", "https://pool.example.org?x=1"]) {
    assert.throws(() => publicOrigin(value));
  }
});
test("production validates host, origin, forwarded protocol and health exemption", () => {
  const boundary = productionBoundary(["https://pool.example.org"], true);
  const run = (headers, path = "/api/alerts") => {
    const result = { next: false, status: 200 };
    boundary({ headers, method: "GET", path, get: name => headers[name] }, {
      status: n => { result.status = n; return { json() {} }; },
    }, () => result.next = true);
    return result;
  };
  assert.equal(run({host:"pool.example.org"}) .next, true);
  assert.equal(run({host:"internal", "x-forwarded-host":"pool.example.org","x-forwarded-proto":"https"}).next, true);
  for (const headers of [{host:"other.example.org"}, {host:"pool.example.org",origin:"https://evil.example.org"},
    {host:"pool.example.org","x-forwarded-host":"pool.example.org,evil.example.org"},
    {host:"pool.example.org","x-forwarded-proto":"http"}]) assert.equal(run(headers).status, 403);
  assert.equal(run({host:"127.0.0.1"}, "/api/healthz").next, true);
});
test("rate windows expire, retry header is present, and key storage is bounded", () => {
  let now = 0;
  const limiter = requestLimit(2, 1000, req => req.id, () => now, 1);
  const run = id => {
    const result = { next: false, status: 200, retry: null };
    const response = { setHeader: (_n, v) => result.retry = v,
      status: n => { result.status = n; return { json() {} }; } };
    limiter({id}, response, () => result.next = true);
    return result;
  };
  assert.equal(run("a").next, true);
  assert.equal(run("a").next, true);
  assert.equal(run("a").status, 429);
  assert.equal(run("b").status, 429);
  assert.equal(run("b").retry, 1);
  now = 1001;
  assert.equal(run("b").next, true);
});
