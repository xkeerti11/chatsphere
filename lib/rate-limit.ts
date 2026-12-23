import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { NextResponse } from "next/server";

export const RATE_LIMIT_MESSAGE = "Too many attempts, try again later";

export type RateLimitResult = {
  ok: boolean;
  retryAfter: number;
};

// Strict auth/OTP limiters fail closed when Redis is unavailable.
// Flood-guard limiters (verify-otp-email, verify-otp-ip) fail open because
// the database verifyAttempts counter enforces the strict 5-guess OTP limit.
const FAIL_CLOSED_LIMITERS = new Set([
  "login-email",
  "login-ip",
  "resend-otp-min",
  "resend-otp-hour",
  "resend-otp-ip",
  "forgot-password-email",
  "forgot-password-ip",
  "verify-reset-otp",
  "reset-password",
]);

let cachedRedis: Redis | null = null;
let cachedRedisKey: string | null = null;
const limiterCache = new Map<string, Ratelimit>();

function getEnvPrefix(): string {
  const vercelEnv = process.env.VERCEL_ENV?.trim();
  return `${vercelEnv && vercelEnv.length > 0 ? vercelEnv : "local"}:`;
}

function normalizeIdentifier(identifier: string | null | undefined): string | null {
  if (typeof identifier !== "string") {
    return null;
  }

  const trimmed = identifier.trim();
  if (!trimmed) {
    return null;
  }

  const lowered = trimmed.toLowerCase();
  if (lowered === "unknown" || lowered === "anonymous") {
    return null;
  }

  return trimmed;
}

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

  const envPrefix = getEnvPrefix();
  const key = `${envPrefix}${name}:${max}:${windowSeconds}`;
  const existing = limiterCache.get(key);
  if (existing) {
    return existing;
  }

  const limiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(max, `${windowSeconds} s`),
    prefix: `${envPrefix}rl:${name}`,
    timeout: 3000,
    analytics: false,
  });

  limiterCache.set(key, limiter);
  return limiter;
}

function getFailureKey(name: string, identifier: string): string {
  return `${getEnvPrefix()}rl:fail:${name}:${identifier}`;
}

function shouldFailClosed(name: string): boolean {
  return FAIL_CLOSED_LIMITERS.has(name);
}

function logRateLimitExceeded(limiter: string, remaining: number, reset: number): void {
  console.error("Rate limit exceeded", { limiter, remaining, reset });
}

export function getClientIp(request: Request): string | null {
  const forwardedFor = request.headers.get("x-forwarded-for");

  if (forwardedFor) {
    const firstIp = forwardedFor.split(",")[0]?.trim();
    if (firstIp && firstIp.toLowerCase() !== "unknown") {
      return firstIp;
    }
  }

  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp && realIp.toLowerCase() !== "unknown") {
    return realIp;
  }

  return null;
}

export async function limit(
  name: string,
  identifier: string | null | undefined,
  max: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const safeIdentifier = normalizeIdentifier(identifier);
  if (!safeIdentifier) {
    return { ok: true, retryAfter: 0 };
  }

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

    const result = await limiter.limit(safeIdentifier);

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
    logRateLimitExceeded(name, result.remaining, result.reset);
    return { ok: false, retryAfter };
  } catch (error) {
    console.error(
      `Rate limiter error for "${name}":`,
      error instanceof Error ? error.name : "Error",
    );
    return failClosed
      ? { ok: false, retryAfter: fallbackRetryAfter }
      : { ok: true, retryAfter: 0 };
  }
}

export async function checkFailureLimit(
  name: string,
  identifier: string | null | undefined,
  max: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const safeIdentifier = normalizeIdentifier(identifier);
  if (!safeIdentifier) {
    return { ok: true, retryAfter: 0 };
  }

  const safeWindow = Math.max(1, Math.floor(windowSeconds));
  const failClosed = shouldFailClosed(name);
  const fallbackRetryAfter = Math.min(safeWindow, 60);

  try {
    const redis = getRedis();
    if (!redis) {
      console.error(`Failure limiter unavailable for "${name}": Upstash Redis is not configured`);
      return failClosed
        ? { ok: false, retryAfter: fallbackRetryAfter }
        : { ok: true, retryAfter: 0 };
    }

    const key = getFailureKey(name, safeIdentifier);
    const rawCount = await redis.get<number | string>(key);
    const count = typeof rawCount === "number" ? rawCount : Number(rawCount ?? 0);

    if (Number.isFinite(count) && count >= max) {
      const ttl = await redis.ttl(key);
      const retryAfter = ttl > 0 ? ttl : safeWindow;
      const reset = Date.now() + retryAfter * 1000;
      logRateLimitExceeded(name, 0, reset);
      return { ok: false, retryAfter };
    }

    return { ok: true, retryAfter: 0 };
  } catch (error) {
    console.error(
      `Failure limiter check error for "${name}":`,
      error instanceof Error ? error.name : "Error",
    );
    return failClosed
      ? { ok: false, retryAfter: fallbackRetryAfter }
      : { ok: true, retryAfter: 0 };
  }
}

export async function recordFailure(
  name: string,
  identifier: string | null | undefined,
  max: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const safeIdentifier = normalizeIdentifier(identifier);
  if (!safeIdentifier) {
    return { ok: true, retryAfter: 0 };
  }

  const safeWindow = Math.max(1, Math.floor(windowSeconds));

  try {
    const redis = getRedis();
    if (!redis) {
      console.error(`Failure limiter unavailable for "${name}": Upstash Redis is not configured`);
      return { ok: true, retryAfter: 0 };
    }

    const key = getFailureKey(name, safeIdentifier);
    const count = await redis.incr(key);

    if (count === 1) {
      await redis.expire(key, safeWindow);
    } else {
      const ttl = await redis.ttl(key);
      if (ttl < 0) {
        await redis.expire(key, safeWindow);
      }
    }

    if (count > max) {
      const ttl = await redis.ttl(key);
      const retryAfter = ttl > 0 ? ttl : safeWindow;
      const reset = Date.now() + retryAfter * 1000;
      logRateLimitExceeded(name, 0, reset);
      return { ok: false, retryAfter };
    }

    return { ok: true, retryAfter: 0 };
  } catch (error) {
    console.error(
      `Failure limiter record error for "${name}":`,
      error instanceof Error ? error.name : "Error",
    );
    return { ok: true, retryAfter: 0 };
  }
}

export async function resetFailureLimit(
  name: string,
  identifier: string | null | undefined,
): Promise<void> {
  const safeIdentifier = normalizeIdentifier(identifier);
  if (!safeIdentifier) {
    return;
  }

  try {
    const redis = getRedis();
    if (!redis) {
      return;
    }

    await redis.del(getFailureKey(name, safeIdentifier));
  } catch (error) {
    console.error(
      `Failure limiter reset error for "${name}":`,
      error instanceof Error ? error.name : "Error",
    );
  }
}

export function rateLimitResponse(
  retryAfter: number,
  options?: { includeMessage?: boolean },
) {
  const retryAfterSeconds = Math.max(1, Math.ceil(retryAfter));
  const body = options?.includeMessage
    ? {
        success: false,
        error: RATE_LIMIT_MESSAGE,
        message: RATE_LIMIT_MESSAGE,
        retryAfter: retryAfterSeconds,
      }
    : {
        success: false,
        error: RATE_LIMIT_MESSAGE,
        retryAfter: retryAfterSeconds,
      };

  return NextResponse.json(body, {
    status: 429,
    headers: {
      "Retry-After": String(retryAfterSeconds),
    },
  });
}
