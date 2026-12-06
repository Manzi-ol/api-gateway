// Gateway configuration. Project #98.
export function defaultConfig(env = process.env) {
  const keys = (env.GATEWAY_KEYS || "dev-key")
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
  return {
    routes: [
      {
        prefix: "/api",
        target: env.UPSTREAM_URL || "http://127.0.0.1:4000",
        timeoutMs: Number(env.UPSTREAM_TIMEOUT_MS) || 2000
      }
    ],
    apiKeys: keys.map((key, index) => ({
      key,
      name: index === 0 ? "demo" : "key-" + (index + 1),
      capacity: Number(env.RATE_CAPACITY) || 30,
      refillPerSec: Number(env.RATE_REFILL) || 1
    }))
  };
}

// Constant-time-ish comparison for short API keys.
export function safeEqual(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  if (!left || !right) return false;
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}