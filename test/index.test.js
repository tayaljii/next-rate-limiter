import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore, rateLimit, redisStore, withRateLimit, getClientIp } from "../dist/index.js";

test("allows up to the limit then blocks", async () => {
  const limiter = rateLimit({ limit: 3, windowMs: 60_000 });
  const results = [];
  for (let i = 0; i < 4; i++) results.push(await limiter.check("ip-1"));
  assert.deepEqual(results.map((r) => r.ok), [true, true, true, false]);
  assert.deepEqual(results.map((r) => r.remaining), [2, 1, 0, 0]);
  assert.equal(results[3].headers["Retry-After"], "60");
  assert.equal((await limiter.check("ip-2")).ok, true);
});

test("window resets and old keys are swept", async () => {
  let now = 0;
  const store = new MemoryStore(() => now);
  const limiter = rateLimit({ limit: 1, windowMs: 1000, store });

  assert.equal((await limiter.check("a")).ok, true);
  assert.equal((await limiter.check("a")).ok, false);
  await limiter.check("b");
  assert.equal(store.size, 2);

  now = 1500;
  assert.equal((await limiter.check("a")).ok, true);
  assert.equal(store.size, 1);
});

test("reset clears a key", async () => {
  const limiter = rateLimit({ limit: 1, windowMs: 60_000 });
  await limiter.check("x");
  await limiter.reset("x");
  assert.equal((await limiter.check("x")).ok, true);
});

test("redis store with a fake client", async () => {
  const data = new Map();
  const client = {
    async incr(k) { data.set(k, (data.get(k) ?? 0) + 1); return data.get(k); },
    async pexpire() { return 1; },
    async pttl(k) { return data.has(k) ? 30_000 : -2; },
    async del(k) { data.delete(k); },
  };
  const limiter = rateLimit({ limit: 2, windowMs: 30_000, store: redisStore(client) });
  await limiter.check("u");
  await limiter.check("u");
  const third = await limiter.check("u");
  assert.equal(third.ok, false);
  assert.equal(third.retryAfter, 30);
  assert.ok(data.has("rl:u"));
});

test("route wrapper returns 429 and adds headers", async () => {
  const handler = withRateLimit(() => Response.json({ hello: "world" }), { limit: 1, windowMs: 60_000 });
  const req = () => new Request("http://x/api", { headers: { "x-forwarded-for": "1.2.3.4, 10.0.0.1" } });

  const first = await handler(req());
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("RateLimit-Remaining"), "0");

  const second = await handler(req());
  assert.equal(second.status, 429);
  assert.equal((await second.json()).retryAfter, 60);
});

test("client ip", () => {
  assert.equal(getClientIp(new Request("http://x", { headers: { "x-real-ip": "5.6.7.8" } })), "5.6.7.8");
  assert.equal(getClientIp(new Request("http://x")), "unknown");
});
