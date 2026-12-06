// API gateway. Project #98 - Manzi's 100 GitHub Projects Roadmap.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defaultConfig, safeEqual } from "./lib/config.mjs";
import { KeyedRateLimiter } from "./lib/token-bucket.mjs";
import { RequestLog } from "./lib/logger.mjs";

const PUBLIC_DIR = fileURLToPath(new URL("./public/", import.meta.url));
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8" };
const BODY_LIMIT = 1024 * 1024;

function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
    ...headers
  });
  res.end(data);
}

function matchRoute(routes, pathname) {
  let matched = null;
  for (const route of routes) {
    if (pathname === route.prefix || pathname.startsWith(route.prefix + "/")) {
      if (!matched || route.prefix.length > matched.prefix.length) matched = route;
    }
  }
  return matched;
}

async function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function serveAdmin(res) {
  try {
    const body = await readFile(join(PUBLIC_DIR, "admin.html"));
    res.writeHead(200, { "Content-Type": MIME[".html"] });
    res.end(body);
  } catch {
    res.writeHead(500).end("Admin page missing");
  }
}

export async function createGatewayServer({
  port = 0,
  host = "127.0.0.1",
  config = defaultConfig(),
  now = Date.now
} = {}) {
  const log = new RequestLog(50);
  const buckets = new Map();
  let nextRequest = 1;

  function keyFor(request) {
    const provided = request.headers["x-api-key"];
    if (!provided) return null;
    return config.apiKeys.find((entry) => safeEqual(entry.key, provided)) || null;
  }

  function limit(keyInfo) {
    if (!buckets.has(keyInfo.key)) {
      buckets.set(keyInfo.key, new KeyedRateLimiter({
        capacity: keyInfo.capacity,
        refillPerSec: keyInfo.refillPerSec,
        now
      }));
    }
    return buckets.get(keyInfo.key).check(keyInfo.key);
  }

  function proxy(req, res, route, body) {
    const requestId = "req_" + String(nextRequest++).padStart(5, "0");
    const started = Date.now();
    let target;
    try {
      target = new URL(route.target);
    } catch {
      sendJson(res, 500, { error: "invalid upstream target" });
      return;
    }
    const upstreamPath = req.url;
    const options = {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === "https:" ? 443 : 80),
      method: req.method,
      path: upstreamPath,
      timeout: route.timeoutMs || 2000,
      headers: { ...req.headers, host: target.host }
    };
    delete options.headers["x-api-key"];

    const upstream = http.request(options, (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode || 502, {
        ...upstreamRes.headers,
        "x-gateway-request-id": requestId,
        "x-gateway-upstream": target.host
      });
      upstreamRes.pipe(res);
      upstreamRes.on("end", () => {
        log.add({
          id: requestId,
          method: req.method,
          path: req.url,
          status: upstreamRes.statusCode,
          ms: Date.now() - started,
          upstream: target.host
        });
      });
    });

    upstream.on("timeout", () => {
      upstream.destroy(new Error("upstream timeout"));
      if (!res.headersSent) {
        sendJson(res, 504, { error: "gateway timeout", requestId });
        log.add({ id: requestId, method: req.method, path: req.url, status: 504, ms: Date.now() - started, upstream: target.host });
      }
    });

    upstream.on("error", () => {
      if (!res.headersSent) {
        sendJson(res, 502, { error: "bad gateway", requestId });
        log.add({ id: requestId, method: req.method, path: req.url, status: 502, ms: Date.now() - started, upstream: target.host });
      }
    });

    res.on("close", () => {
      if (!res.writableEnded) upstream.destroy();
    });

    upstream.end(body);
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader("x-content-type-options", "nosniff");
    const url = new URL(req.url, "http://localhost");

    if (url.pathname === "/health") {
      sendJson(res, 200, {
        ok: true,
        routes: config.routes.length,
        keys: config.apiKeys.length,
        uptimeSec: Math.round(process.uptime())
      });
      return;
    }

    if (url.pathname === "/admin") {
      if (req.method !== "GET") return sendJson(res, 405, { error: "method not allowed" });
      await serveAdmin(res);
      return;
    }

    if (url.pathname === "/admin/api") {
      sendJson(res, 200, {
        routes: config.routes.map((route) => ({ prefix: route.prefix, target: route.target, timeoutMs: route.timeoutMs })),
        keys: config.apiKeys.map((key) => ({
          name: key.name,
          key: key.key.slice(0, 3) + "..." + key.key.slice(-2),
          capacity: key.capacity,
          refillPerSec: key.refillPerSec
        })),
        logs: log.list()
      });
      return;
    }

    const route = matchRoute(config.routes, url.pathname);
    if (!route) {
      sendJson(res, 404, { error: "no route matches " + url.pathname });
      return;
    }

    const keyInfo = keyFor(req);
    if (!keyInfo) {
      log.add({ id: "auth", method: req.method, path: req.url, status: 401, ms: 0, upstream: null });
      sendJson(res, 401, { error: "missing or invalid x-api-key" });
      return;
    }

    const result = limit(keyInfo);
    if (!result.allowed) {
      const headers = { "x-ratelimit-remaining": "0" };
      if (result.retryAfter) headers["retry-after"] = String(result.retryAfter);
      log.add({ id: "limit", method: req.method, path: req.url, status: 429, ms: 0, upstream: null });
      sendJson(res, 429, { error: "rate limit exceeded", retryAfter: result.retryAfter }, headers);
      return;
    }

    let body;
    try {
      body = await readBody(req);
    } catch {
      sendJson(res, 413, { error: "request body too large" });
      return;
    }

    res.setHeader("x-ratelimit-remaining", String(result.remaining));
    proxy(req, res, route, body);
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  return {
    server,
    config,
    log,
    port: server.address().port,
    url: "http://" + host + ":" + server.address().port,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const app = await createGatewayServer({ port: Number(process.env.PORT) || 3000, host: "0.0.0.0" });
  console.log("API gateway on http://localhost:" + app.port + " -> /admin");
}