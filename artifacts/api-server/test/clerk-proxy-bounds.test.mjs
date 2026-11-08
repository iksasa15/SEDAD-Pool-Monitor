import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { boundedClerkProxy } from "../src/middlewares/clerkProxyMiddleware.ts";

async function exercise(handler, check, options = {}) {
  const upstream = http.createServer(handler);
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const app = express();
  app.use("/api/__clerk", boundedClerkProxy(`http://127.0.0.1:${upstream.address().port}`,
    "synthetic-proxy-test-only", { responseBytes: 128, timeoutMs: 100, ...options }));
  const downstream = app.listen(0, "127.0.0.1");
  await new Promise(resolve => downstream.once("listening", resolve));
  try { await check(`http://127.0.0.1:${downstream.address().port}/api/__clerk/v1/test`); }
  finally {
    for (const server of [downstream, upstream]) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
}
test("Clerk proxy forwards small responses and sends the secret only to the fixed upstream", async () => {
  await exercise((req, res) => {
    assert.equal(req.headers["clerk-secret-key"], "synthetic-proxy-test-only");
    res.end('{"ok":true}');
  }, async url => {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {ok:true});
    assert.equal(response.headers.get("clerk-secret-key"), null);
  });
});
test("Clerk proxy rejects oversized declared and chunked responses", async () => {
  for (const length of [true, false]) {
    await exercise((_req, res) => {
      if (length) res.setHeader("content-length", 300);
      else res.writeHead(200);
      res.end("x".repeat(300));
    }, async url => {
      const response = await fetch(url);
      assert.equal(response.status, 502);
      assert.doesNotMatch(await response.text(), /synthetic-proxy-test-only|xxx/);
    });
  }
});
test("Clerk proxy times out a stalled upstream with a fixed safe error", async () => {
  await exercise((_req, _res) => {}, async url => {
    const response = await fetch(url, {signal:AbortSignal.timeout(3000)});
    assert.equal(response.status, 502);
    assert.match(await response.text(), /unavailable/);
  });
});
test("absolute deadline also stops a continuously trickling response", async () => {
  await exercise((_req, res) => {
    const timer = setInterval(() => res.write("x"), 20);
    res.once("close", () => clearInterval(timer));
  }, async url => {
    const response = await fetch(url, {signal:AbortSignal.timeout(3000)});
    assert.equal(response.status, 502);
    assert.match(await response.text(), /unavailable/);
  });
});
