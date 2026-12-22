import { NextRequest } from "next/server";
import { fail, ok, readJson } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import {
  hashPassword,
  OTP_MAX_ATTEMPTS,
  OTP_PURPOSE,
  verifyOtpHash,
} from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { limit, rateLimitResponse } from "@/lib/rate-limit";
import { resetPasswordSchema } from "@/lib/validators";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    let body: unknown;
    try {
      body = await readJson(request);
    } catch {
      return fail("Invalid input", 400);
    }

    const parsed = resetPasswordSchema.safeParse(body);

    if (!parsed.success) {
      return fail("Invalid input", 400);
    }

    const rate = await limit("reset-password", parsed.data.email, 5, 600);
    if (!rate.ok) {
      logAudit({
        userId: null,
        action: "rate_limit.hit",
        request,
        metadata: { limiter: "reset-password" },
      });
      return rateLimitResponse(rate.retryAfter);
    }

    const user = await prisma.user.findUnique({
      where: { email: parsed.data.email },
      select: {
        id: true,
        verifyToken: true,
        verifyTokenExpiry: true,
        verifyAttempts: true,
        verifyPurpose: true,
      },
    });

    if (
      !user ||
      !user.verifyToken ||
      !user.verifyTokenExpiry ||
      user.verifyPurpose !== OTP_PURPOSE.passwordReset
    ) {
      logAudit({
        userId: user?.id ?? null,
        action: "otp.verify_failed",
        request,
        metadata: {
          purpose: OTP_PURPOSE.passwordReset,
          reason: user ? "invalid_or_wrong_purpose" : "user_not_found",
        },
      });
      return fail("Invalid or expired reset code");
    }

    if (user.verifyAttempts >= OTP_MAX_ATTEMPTS) {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          verifyToken: null,
          verifyTokenExpiry: null,
          verifyAttempts: 0,
          verifyPurpose: null,
        },
        select: { id: true },
      });
      logAudit({
        userId: user.id,
        action: "otp.verify_failed",
        request,
        metadata: { purpose: OTP_PURPOSE.passwordReset, reason: "max_attempts" },
      });
      return fail("Too many invalid OTP attempts. Please request a new code.", 429);
    }

    if (user.verifyTokenExpiry <= new Date()) {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          verifyToken: null,
          verifyTokenExpiry: null,
          verifyAttempts: 0,
          verifyPurpose: null,
        },
        select: { id: true },
      });
      logAudit({
        userId: user.id,
        action: "otp.verify_failed",
        request,
        metadata: { purpose: OTP_PURPOSE.passwordReset, reason: "expired" },
      });
      return fail("Invalid or expired reset code");
    }

    if (!verifyOtpHash(parsed.data.otp, user.verifyToken, OTP_PURPOSE.passwordReset)) {
      const updated = await prisma.user.update({
        where: { id: user.id },
        data: { verifyAttempts: { increment: 1 } },
        select: { verifyAttempts: true },
      });

      if (updated.verifyAttempts >= OTP_MAX_ATTEMPTS) {
        await prisma.user.updateMany({
          where: { id: user.id, verifyAttempts: { gte: OTP_MAX_ATTEMPTS } },
          data: {
            verifyToken: null,
            verifyTokenExpiry: null,
            verifyAttempts: 0,
            verifyPurpose: null,
          },
        });
        logAudit({
          userId: user.id,
          action: "otp.verify_failed",
          request,
          metadata: { purpose: OTP_PURPOSE.passwordReset, reason: "max_attempts" },
        });
        return fail("Too many invalid OTP attempts. Please request a new code.", 429);
      }

      logAudit({
        userId: user.id,
        action: "otp.verify_failed",
        request,
        metadata: { purpose: OTP_PURPOSE.passwordReset, reason: "invalid_otp" },
      });
      return fail("Invalid or expired reset code");
    }

    const newPasswordHash = await hashPassword(parsed.data.newPassword);
    const consumed = await prisma.user.updateMany({
      where: {
        id: user.id,
        verifyToken: user.verifyToken,
        verifyPurpose: OTP_PURPOSE.passwordReset,
        verifyAttempts: { lt: OTP_MAX_ATTEMPTS },
        verifyTokenExpiry: { gt: new Date() },
      },
      data: {
        password: newPasswordHash,
        verifyToken: null,
        verifyTokenExpiry: null,
        verifyAttempts: 0,
        verifyPurpose: null,
        resetOtpHash: null,
        resetOtpExpiry: null,
        resetOtpAttempts: 0,
      },
    });

    if (consumed.count === 0) {
      logAudit({
        userId: user.id,
        action: "otp.verify_failed",
        request,
        metadata: { purpose: OTP_PURPOSE.passwordReset, reason: "race_conflict" },
      });
      return fail("Invalid or expired reset code");
    }

    logAudit({
      userId: user.id,
      action: "auth.password_reset",
      request,
    });

    return ok({
      success: true,
      message: "Password reset successfully.",
    });
  } catch (error) {
    console.error("Reset password error:", error);
    return fail("Something went wrong", 500);
  }
}
