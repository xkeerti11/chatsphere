import { NextRequest, NextResponse } from "next/server";
import { fail, ok, readJson } from "@/lib/api";
import { generateToken } from "@/lib/jwt";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/audit";
import { serializeUser, verifyPassword } from "@/lib/auth";
import { verifyCaptcha } from "@/lib/captcha";
import { safeUserSelect } from "@/lib/relations";
import { loginSchema } from "@/lib/validators";
import {
  checkFailureLimit,
  getClientIp,
  rateLimitResponse,
  recordFailure,
  resetFailureLimit,
} from "@/lib/rate-limit";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    let body: unknown;
    try {
      body = await readJson(request);
    } catch {
      return fail("Invalid input", 400);
    }

    const ip = getClientIp(request);
    const captchaToken =
      body && typeof body === "object"
        ? (body as { captchaToken?: unknown }).captchaToken
        : undefined;
    if (!(await verifyCaptcha(captchaToken, ip ?? undefined))) {
      return fail("Captcha failed", 400);
    }

    const parsed = loginSchema.safeParse(body);

    if (!parsed.success) {
      return fail("Invalid input", 400);
    }

    const normalizedEmail = parsed.data.email.trim().toLowerCase();

    const ipRate = await checkFailureLimit("login-ip", ip, 30, 900);
    if (!ipRate.ok) {
      logAudit({
        userId: null,
        action: "rate_limit.hit",
        request,
        metadata: { limiter: "login-ip" },
      });
      return rateLimitResponse(ipRate.retryAfter);
    }

    const emailRate = await checkFailureLimit("login-email", normalizedEmail, 5, 900);
    if (!emailRate.ok) {
      logAudit({
        userId: null,
        action: "rate_limit.hit",
        request,
        metadata: { limiter: "login-email" },
      });
      return rateLimitResponse(emailRate.retryAfter);
    }

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: {
        ...safeUserSelect,
        password: true,
      },
    });

    if (!user) {
      const [ipFailure, emailFailure] = await Promise.all([
        recordFailure("login-ip", ip, 30, 900),
        recordFailure("login-email", normalizedEmail, 5, 900),
      ]);
      logAudit({
        userId: null,
        action: "auth.login_failed",
        request,
        metadata: { reason: "user_not_found" },
      });
      if (!ipFailure.ok) {
        logAudit({
          userId: null,
          action: "rate_limit.hit",
          request,
          metadata: { limiter: "login-ip" },
        });
        return rateLimitResponse(ipFailure.retryAfter);
      }
      if (!emailFailure.ok) {
        logAudit({
          userId: null,
          action: "rate_limit.hit",
          request,
          metadata: { limiter: "login-email" },
        });
        return rateLimitResponse(emailFailure.retryAfter);
      }
      return fail("This email is not registered", 404);
    }

    if (!user.isVerified) {
      logAudit({
        userId: user.id,
        action: "auth.login_failed",
        request,
        metadata: { reason: "email_not_verified" },
      });
      return NextResponse.json(
        {
          success: false,
          error: "Email not verified",
          email: user.email,
          needsVerification: true,
        },
        { status: 403 },
      );
    }

    const isValid = await verifyPassword(parsed.data.password, user.password);

    if (!isValid) {
      const [ipFailure, emailFailure] = await Promise.all([
        recordFailure("login-ip", ip, 30, 900),
        recordFailure("login-email", normalizedEmail, 5, 900),
      ]);
      logAudit({
        userId: user.id,
        action: "auth.login_failed",
        request,
        metadata: { reason: "invalid_password" },
      });
      if (!ipFailure.ok) {
        logAudit({
          userId: user.id,
          action: "rate_limit.hit",
          request,
          metadata: { limiter: "login-ip" },
        });
        return rateLimitResponse(ipFailure.retryAfter);
      }
      if (!emailFailure.ok) {
        logAudit({
          userId: user.id,
          action: "rate_limit.hit",
          request,
          metadata: { limiter: "login-email" },
        });
        return rateLimitResponse(emailFailure.retryAfter);
      }
      return fail("Your password is incorrect", 401);
    }

    await resetFailureLimit("login-email", normalizedEmail);

    const token = generateToken(user.id);
    const safeUser = serializeUser(user);

    logAudit({
      userId: user.id,
      action: "auth.login_success",
      request,
    });

    return ok({
      success: true,
      token,
      user: {
        ...safeUser,
        id: user.id,
      },
    });
  } catch (error) {
    console.error("Login error:", error);
    return fail("Something went wrong", 500);
  }
}
