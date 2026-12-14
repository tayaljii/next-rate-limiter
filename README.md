# next-rate-limiter

Rate limiting for Next.js route handlers (and anything else that speaks `Request`/`Response`): stop login brute forcing, OTP spamming and contact form floods with a couple of lines.

No dependencies. Uses memory by default and Redis when you have more than one server.

## Install

```bash
npm install next-rate-limiter
```

## Wrap a route

```ts
// app/api/login/route.ts
import { withRateLimit, presets } from "next-rate-limiter";

async function login(req: Request) {
  // ...
  return Response.json({ ok: true });
}

export const POST = withRateLimit(login, presets.login); // 5 tries per 5 minutes per IP
```

Over the limit, the caller gets a `429` with a JSON body and a `Retry-After` header. Every response carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`.

Limit by something other than IP:

```ts
export const POST = withRateLimit(sendOtp, {
  limit: 3,
  windowMs: 15 * 60_000,
  key: async (req) => (await req.clone().json()).phone,
  message: "Too many OTP requests. Try again in 15 minutes.",
});
```

## Use it directly

```ts
import { rateLimit, getClientIp, tooManyRequests } from "next-rate-limiter";

const limiter = rateLimit({ limit: 60, windowMs: 60_000 });

export async function GET(req: Request) {
  const result = await limiter.check(getClientIp(req));
  if (!result.ok) return tooManyRequests(result);
  // ...
}
```

## Redis / Upstash

Memory only works when there's a single server process. On serverless or with several instances, share the counts in Redis. Any client with `incr`, `pexpire` and `pttl` works, including `@upstash/redis` and `ioredis`:

```ts
import { Redis } from "@upstash/redis";
import { rateLimit, redisStore } from "next-rate-limiter";

const store = redisStore(Redis.fromEnv());
const limiter = rateLimit({ limit: 10, windowMs: 60_000, store });
```

For `node-redis`, pass `{ incr: (k) => c.incr(k), pexpire: (k, ms) => c.pExpire(k, ms), pttl: (k) => c.pTTL(k) }`.

## Presets

| Preset | Limit |
| --- | --- |
| `login` | 5 per 5 min |
| `signup` | 3 per 10 min |
| `otp` | 3 per 15 min |
| `contactForm` | 5 per hour |
| `api` | 60 per minute |

## How it counts

Fixed windows: the first request starts a window of `windowMs`, and the count resets when it ends. The memory store cleans out expired windows as it goes, so it doesn't grow forever.

Behind a proxy, make sure it sets `X-Forwarded-For` (Vercel and most hosts do), otherwise every visitor looks like the same IP.

## Tests

```bash
npm install
npm test
```

## License

MIT
