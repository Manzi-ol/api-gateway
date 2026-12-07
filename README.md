# API Gateway

> Project #98 - [Manzi's 100 GitHub Projects Roadmap](https://github.com/Manzi-ol)

A small reverse proxy built only on the Node.js standard library. It authenticates
API keys, applies per-key token-bucket rate limits, forwards matching routes to
upstream services, logs every request, and exposes a health endpoint plus a
minimal admin page.

## Features

- Route table with longest-prefix matching and per-route timeouts
- `x-api-key` authentication, constant-time key comparison
- Per-key token bucket (capacity and refill rate configurable)
- Structured request log with a 50-entry in-memory ring buffer
- `/health` for liveness and route counts
- `/admin` page plus `/admin/api` JSON for routes, keys (masked) and logs
- Upstream connection failure returns `502`; timeout returns `504`
- Request body limit and header forwarding
- Zero dependencies beyond Node stdlib

## How it works

The gateway matches the request path against the configured route prefixes. The
longest prefix wins. Protected routes require a valid `x-api-key`; the key is
looked up in the in-memory key table and charged one token from its bucket.
Buckets refill at a fixed rate, so bursts up to the capacity are allowed and
sustained traffic is capped. A request with no tokens gets `429` and a
`Retry-After` header. Valid requests are streamed with `http.request` to the
upstream target. Connection errors become `502 Bad Gateway`, and requests that
exceed the route timeout are destroyed and answered with `504 Gateway Timeout`.

## Install and run

```bash
npm start
```

Open http://localhost:3000/admin. The default API key is `dev-key` and points
`/api` at `http://127.0.0.1:4000`, which you can replace with `UPSTREAM_URL`.

```bash
curl -H "x-api-key: dev-key" http://localhost:3000/api/anything
```

## Configuration

Configuration is a plain object passed to `createGatewayServer`, also filled
from environment variables for the default instance:

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | `3000` | Gateway port |
| `UPSTREAM_URL` | `http://127.0.0.1:4000` | Default `/api` target |
| `GATEWAY_KEYS` | `dev-key` | Comma-separated API keys |
| `RATE_CAPACITY` | `30` | Tokens per bucket |
| `RATE_REFILL` | `1` | Tokens refilled per second |

## Test

```bash
npm test
```

Tests start a real upstream on port 0 and the gateway on port 0. They cover
authentication, rate limiting, proxy success, upstream failure and timeout, and
always close both servers.

## Layout

| File | Purpose |
|------|---------|
| `server.mjs` | Gateway server, proxy, admin endpoints |
| `lib/config.mjs` | Defaults and environment config |
| `lib/token-bucket.mjs` | Token bucket implementation |
| `lib/logger.mjs` | Request log ring buffer |
| `public/admin.html` | Admin dashboard |
| `tests/gateway.test.mjs` | Unit and integration tests |

## Roadmap

Project #98 of [Manzi's 100 Projects](https://github.com/Manzi-ol) - Phase 5: Flagship.

## Deploy

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Manzi-ol/api-gateway)

The repo ships a `render.yaml` blueprint, a `Procfile`, and a `Dockerfile`, so it can run on any container host:

```bash
docker build -t api-gateway .
docker run -p 3000:3000 -e PORT=3000 api-gateway
```
