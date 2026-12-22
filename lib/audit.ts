import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

const SENSITIVE_KEY_PATTERN = /password|otp|token|secret|authorization|cookie|captcha/i;

export type AuditLogInput = {
  userId?: string | null;
  action: string;
  request?: Request;
  metadata?: Record<string, unknown>;
};

function readClientIp(request?: Request): string | null {
  if (!request) return null;

  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const firstIp = forwardedFor.split(",")[0]?.trim();
    if (firstIp) {
      return firstIp.slice(0, 100);
    }
  }

  const realIp = request.headers.get("x-real-ip")?.trim();
  return realIp ? realIp.slice(0, 100) : null;
}

function readUserAgent(request?: Request): string | null {
  if (!request) return null;
  const userAgent = request.headers.get("user-agent")?.trim();
  return userAgent ? userAgent.slice(0, 512) : null;
}

function sanitizeMetadata(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => {
      const cleaned = sanitizeMetadata(item);
      return cleaned === undefined ? null : cleaned;
    });
  }
  if (typeof value === "object") {
    const cleaned: Record<string, Prisma.InputJsonValue> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        continue;
      }
      const sanitized = sanitizeMetadata(entry);
      if (sanitized !== undefined) {
        cleaned[key] = sanitized;
      }
    }
    return cleaned;
  }
  return String(value);
}

export function logAudit(input: AuditLogInput): void {
  try {
    const ip = readClientIp(input.request);
    const userAgent = readUserAgent(input.request);
    const metadata = input.metadata
      ? (sanitizeMetadata(input.metadata) as Prisma.InputJsonObject | undefined)
      : undefined;

    void prisma.auditLog
      .create({
        data: {
          userId: input.userId ?? null,
          action: input.action.slice(0, 100),
          ip,
          userAgent,
          metadata,
        },
        select: { id: true },
      })
      .catch((error: unknown) => {
        console.error("Audit log write failed:", error instanceof Error ? error.name : "Error");
      });
  } catch {
    console.error("Audit log failed");
  }
}
