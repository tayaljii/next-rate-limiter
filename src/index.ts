export type Hit = { count: number; resetAt: number };

export interface Store {
  hit(key: string, windowMs: number): Promise<Hit>;
  reset?(key: string): Promise<void>;
}

export class MemoryStore implements Store {
  private windows = new Map<string, Hit>();
  private lastSweep = 0;

  constructor(private now: () => number = Date.now) {}

  async hit(key: string, windowMs: number): Promise<Hit> {
    const now = this.now();
    this.sweep(now, windowMs);

    let entry = this.windows.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      this.windows.set(key, entry);
    }
    entry.count++;
    return { ...entry };
  }

  async reset(key: string): Promise<void> {
    this.windows.delete(key);
  }

  get size(): number {
    return this.windows.size;
  }

  private sweep(now: number, windowMs: number) {
    if (now - this.lastSweep < windowMs) return;
    this.lastSweep = now;
    for (const [key, entry] of this.windows) {
      if (entry.resetAt <= now) this.windows.delete(key);
    }
  }
}

type RedisLike = {
  incr(key: string): Promise<number>;
  pexpire(key: string, ms: number): Promise<unknown>;
  pttl(key: string): Promise<number>;
  del?(key: string): Promise<unknown>;
};

export function redisStore(client: RedisLike, prefix = 'rl:'): Store {
  return {
    async hit(key, windowMs) {
      const k = prefix + key;
      const count = await client.incr(k);
      let ttl = await client.pttl(k);
      if (count === 1 || ttl < 0) {
        await client.pexpire(k, windowMs);
        ttl = windowMs;
      }
      return { count, resetAt: Date.now() + ttl };
    },
    async reset(key) {
      await client.del?.(prefix + key);
    },
  };
}

export type LimitOptions = {
  limit: number;
  windowMs: number;
  store?: Store;
  prefix?: string;
};

export type LimitResult = {
  ok: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfter: number;
  headers: Record<string, string>;
};

export function rateLimit({ limit, windowMs, store = new MemoryStore(), prefix = '' }: LimitOptions) {
  if (!(limit > 0) || !(windowMs > 0)) throw new RangeError('limit and windowMs must be positive');

  return {
    async check(key: string): Promise<LimitResult> {
      const { count, resetAt } = await store.hit(prefix + key, windowMs);
      const ok = count <= limit;
      const retryAfter = Math.max(0, Math.ceil((resetAt - Date.now()) / 1000));
      const headers: Record<string, string> = {
        'RateLimit-Limit': String(limit),
        'RateLimit-Remaining': String(Math.max(0, limit - count)),
        'RateLimit-Reset': String(retryAfter),
      };
      if (!ok) headers['Retry-After'] = String(retryAfter);
      return { ok, limit, remaining: Math.max(0, limit - count), resetAt, retryAfter, headers };
    },
    reset(key: string) {
      return store.reset?.(prefix + key);
    },
  };
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return req.headers.get('x-real-ip') ?? req.headers.get('cf-connecting-ip') ?? 'unknown';
}

export function tooManyRequests(result: LimitResult, message = 'Too many requests, please try again later.'): Response {
  return new Response(JSON.stringify({ error: message, retryAfter: result.retryAfter }), {
    status: 429,
    headers: { 'Content-Type': 'application/json', ...result.headers },
  });
}

type Handler<C> = (req: Request, ctx: C) => Response | Promise<Response>;

export function withRateLimit<C = unknown>(
  handler: Handler<C>,
  options: LimitOptions & { key?: (req: Request) => string | Promise<string>; message?: string }
): Handler<C> {
  const limiter = rateLimit(options);
  const keyOf = options.key ?? getClientIp;

  return async (req, ctx) => {
    const result = await limiter.check(await keyOf(req));
    if (!result.ok) return tooManyRequests(result, options.message);

    const res = await handler(req, ctx);
    try {
      for (const [k, v] of Object.entries(result.headers)) res.headers.set(k, v);
      return res;
    } catch {
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(result.headers)) headers.set(k, v);
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }
  };
}

export const presets = {
  login: { limit: 5, windowMs: 5 * 60_000 },
  signup: { limit: 3, windowMs: 10 * 60_000 },
  otp: { limit: 3, windowMs: 15 * 60_000 },
  contactForm: { limit: 5, windowMs: 60 * 60_000 },
  api: { limit: 60, windowMs: 60_000 },
} satisfies Record<string, Omit<LimitOptions, 'store'>>;
