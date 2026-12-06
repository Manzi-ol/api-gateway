// Token bucket rate limiter. Project #98.
export class TokenBucket {
  constructor({ capacity = 30, refillPerSec = 1, now = Date.now } = {}) {
    this.capacity = Math.max(1, Number(capacity) || 30);
    this.refillPerSec = Math.max(0, Number(refillPerSec) || 0);
    this.now = now;
    this.tokens = this.capacity;
    this.last = now();
  }

  refill() {
    const current = this.now();
    const elapsed = Math.max(0, current - this.last) / 1000;
    if (elapsed > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerSec);
      this.last = current;
    }
  }

  take(cost = 1) {
    this.refill();
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return { allowed: true, remaining: Math.floor(this.tokens) };
    }
    const deficit = cost - this.tokens;
    const retryAfter = this.refillPerSec > 0 ? Math.ceil(deficit / this.refillPerSec) : null;
    return { allowed: false, remaining: 0, retryAfter };
  }
}

export class KeyedRateLimiter {
  constructor({ capacity = 30, refillPerSec = 1, now = Date.now } = {}) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.now = now;
    this.buckets = new Map();
  }

  check(keyId, cost = 1) {
    let bucket = this.buckets.get(keyId);
    if (!bucket) {
      bucket = new TokenBucket({
        capacity: this.capacity,
        refillPerSec: this.refillPerSec,
        now: this.now
      });
      // A brand new key gets a full bucket only if capacity was not consumed yet.
      this.buckets.set(keyId, bucket);
    }
    return bucket.take(cost);
  }
}