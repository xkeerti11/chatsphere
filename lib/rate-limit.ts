import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { NextResponse } from "next/server";

export const RATE_LIMIT_MESSAGE = "Too many attempts, try again later";

export type RateLimitResult = {
  ok: boolean;
  retryAfter: number;
};

// Login and OTP routes fail closed when Redis is missing, times out, or is unreachable.
const FAIL_CLOSED_LIMITERS = new Set([
  "login",
  "resend-otp-min",
  "resend-otp-hour",
  "verify-otp",
  "forgot-password-email",
  "forgot-password-ip",
  "verify-reset-otp",
  "reset-password",
]);

let cachedRedis: Redis | null = null;
let cachedRedisKey: string | null = null;
const limiterCache = new Map<string, Ratelimit>();

function getRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (!url || !token) {
    return null;
  }

  const configKey = `${url}\n${token}`;
  if (cachedRedis && cachedRedisKey === configKey) {
    return cachedRedis;
  }

  cachedRedis = new Redis({ url, token });
  cachedRedisKey = configKey;
  limiterCache.clear();
  return cachedRedis;
}

function getLimiter(name: string, max: number, windowSeconds: number): Ratelimit | null {
  const redis = getRedis();
  if (!redis) {
    return null;
  }

  const key = `${name}:${max}:${windowSeconds}`;
  const existing = limiterCache.get(key);
  if (existing) {
    return existing;
  }

  const limiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(max, `${windowSeconds} s`),
    prefix: `chatsphere:rl:${name}`,
    timeout: 2000,
    analytics: false,
  });

  limiterCache.set(key, limiter);
  return limiter;
}

function shouldFailClosed(name: string): boolean {
  return FAIL_CLOSED_LIMITERS.has(name);
}

export function getClientIp(request: Request): string {
  const forwardedFor = request.headers.get("x-forwarded-for");

  if (forwardedFor) {
    const firstIp = forwardedFor.split(",")[0]?.trim();
    if (firstIp) {
      return firstIp;
    }
  }

  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }

  return "unknown";
}

export async function limit(
  name: string,
  identifier: string,
  max: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const safeWindow = Math.max(1, Math.floor(windowSeconds));
  const failClosed = shouldFailClosed(name);
  const fallbackRetryAfter = Math.min(safeWindow, 60);

  try {
    const limiter = getLimiter(name, max, safeWindow);

    if (!limiter) {
      console.error(`Rate limiter unavailable for "${name}": Upstash Redis is not configured`);
      return failClosed
        ? { ok: false, retryAfter: fallbackRetryAfter }
        : { ok: true, retryAfter: 0 };
    }

    const result = await limiter.limit(identifier);

    if (result.reason === "timeout") {
      console.error(`Rate limiter timeout for "${name}"`);
      return failClosed
        ? { ok: false, retryAfter: fallbackRetryAfter }
        : { ok: true, retryAfter: 0 };
    }

    if (result.success) {
      return { ok: true, retryAfter: 0 };
    }

    const retryAfter = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000));
    return { ok: false, retryAfter };
  } catch (error) {
    console.error(`Rate limiter error for "${name}":`, error);
    return failClosed
      ? { ok: false, retryAfter: fallbackRetryAfter }
      : { ok: true, retryAfter: 0 };
  }
}

export function rateLimitResponse(
  retryAfter: number,
  options?: { includeMessage?: boolean },
) {
  const retryAfterSeconds = String(Math.max(1, Math.ceil(retryAfter)));
  const body = options?.includeMessage
    ? {
        success: false,
        error: RATE_LIMIT_MESSAGE,
        message: RATE_LIMIT_MESSAGE,
      }
    : {
        success: false,
        error: RATE_LIMIT_MESSAGE,
      };

  return NextResponse.json(body, {
    status: 429,
    headers: {
      "Retry-After": retryAfterSeconds,
    },
  });
}
