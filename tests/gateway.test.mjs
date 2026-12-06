import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createGatewayServer } from "../server.mjs";
import { TokenBucket } from "../lib/token-bucket.mjs";
import { safeEqual } from "../lib/config.mjs";

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, options, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function setup(t, { capacity = 30, refillPerSec = 1, timeoutMs = 500 } = {}) {
  const upstream = http.createServer((req, res) => {
    if (req.url === "/api/slow") {
      setTimeout(() => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ slow: true }));
      }, 400);
      return;
    }
    if (req.url === "/api/echo") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json", "x-upstream": "yes" });
        res.end(JSON.stringify({ method: req.method, url: req.url, body, key: req.headers["x-api-key"] || null }));
      });
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ path: req.url, ok: true }));
  });
  const upstreamPort = await listen(upstream);

  const gateway = await createGatewayServer({
    port: 0,
    config: {
      routes: [{ prefix: "/api", target: "http://127.0.0.1:" + upstreamPort, timeoutMs }],
      apiKeys: ["test-key", "other-key"].map((key) => ({ key, name: key, capacity, refillPerSec }))
    }
  });
  t.after(async () => {
    await gateway.close();
    await close(upstream);
  });
  return { gateway, upstream, upstreamPort };
}

test("token bucket refills over time", () => {
  let clock = 0;
  const bucket = new TokenBucket({ capacity: 2, refillPerSec: 10, now: () => clock });
  assert.equal(bucket.take().allowed, true);
  assert.equal(bucket.take().allowed, true);
  assert.equal(bucket.take().allowed, false);
  clock += 100;
  assert.equal(bucket.take().allowed, true);
});

test("safeEqual compares equal-length keys only", () => {
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abd"), false);
  assert.equal(safeEqual("abc", "abcd"), false);
  assert.equal(safeEqual(undefined, ""), false);
});

test("health and admin endpoints are public", async (t) => {
  const { gateway } = await setup(t);
  const health = await request(gateway.url + "/health");
  assert.equal(health.status, 200);
  assert.equal(JSON.parse(health.body).ok, true);

  const admin = await request(gateway.url + "/admin");
  assert.equal(admin.status, 200);
  assert.match(admin.body, /API Gateway/);

  const adminApi = await request(gateway.url + "/admin/api");
  const data = JSON.parse(adminApi.body);
  assert.equal(data.routes[0].prefix, "/api");
  assert.match(data.keys[0].key, /tes/);
});

test("rejects missing and invalid api keys", async (t) => {
  const { gateway } = await setup(t);
  const missing = await request(gateway.url + "/api/hello");
  assert.equal(missing.status, 401);

  const invalid = await request(gateway.url + "/api/hello", { headers: { "x-api-key": "nope" } });
  assert.equal(invalid.status, 401);

  const unknownRoute = await request(gateway.url + "/nothing");
  assert.equal(unknownRoute.status, 404);
});

test("proxies success and strips the api key", async (t) => {
  const { gateway } = await setup(t);
  const res = await request(gateway.url + "/api/echo", {
    method: "POST",
    headers: { "x-api-key": "test-key", "content-type": "text/plain" },
    body: "payload"
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers["x-upstream"], "yes");
  assert.ok(res.headers["x-gateway-request-id"]);
  const body = JSON.parse(res.body);
  assert.equal(body.method, "POST");
  assert.equal(body.body, "payload");
  assert.equal(body.key, null);
});

test("rate limits per key with retry-after", async (t) => {
  const { gateway } = await setup(t, { capacity: 2, refillPerSec: 0 });
  const first = await request(gateway.url + "/api/one", { headers: { "x-api-key": "test-key" } });
  const second = await request(gateway.url + "/api/two", { headers: { "x-api-key": "test-key" } });
  const third = await request(gateway.url + "/api/three", { headers: { "x-api-key": "test-key" } });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(third.status, 429);
  assert.equal(third.headers["retry-after"], undefined);

  const other = await request(gateway.url + "/api/ok", { headers: { "x-api-key": "other-key" } });
  assert.equal(other.status, 200);
});

test("bad gateway when upstream is unreachable", async (t) => {
  const dead = http.createServer();
  const deadPort = await listen(dead);
  await close(dead);
  const gateway = await createGatewayServer({
    port: 0,
    config: {
      routes: [{ prefix: "/api", target: "http://127.0.0.1:" + deadPort, timeoutMs: 500 }],
      apiKeys: [{ key: "k", name: "k", capacity: 10, refillPerSec: 1 }]
    }
  });
  t.after(async () => gateway.close());
  const res = await request(gateway.url + "/api/x", { headers: { "x-api-key": "k" } });
  assert.equal(res.status, 502);
  assert.match(JSON.parse(res.body).error, /bad gateway/);
});

test("gateway timeout returns 504", async (t) => {
  const { gateway } = await setup(t, { timeoutMs: 100 });
  const res = await request(gateway.url + "/api/slow", { headers: { "x-api-key": "test-key" } });
  assert.equal(res.status, 504);
  assert.match(JSON.parse(res.body).error, /timeout/);
});