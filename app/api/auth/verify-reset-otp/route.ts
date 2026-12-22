import { NextRequest, NextResponse } from "next/server";
import { logAudit } from "@/lib/audit";
import { OTP_MAX_ATTEMPTS, OTP_PURPOSE, verifyOtpHash } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { limit, rateLimitResponse } from "@/lib/rate-limit";
import { verifyResetOtpSchema } from "@/lib/validators";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "Invalid input" },
        { status: 400 },
      );
    }

    const parsed = verifyResetOtpSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "Invalid input" },
        { status: 400 },
      );
    }

    const { email, otp } = parsed.data;

    const rate = await limit("verify-reset-otp", email, 5, 600);
    if (!rate.ok) {
      logAudit({
        userId: null,
        action: "rate_limit.hit",
        request,
        metadata: { limiter: "verify-reset-otp" },
      });
      return rateLimitResponse(rate.retryAfter);
    }

    const user = await prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        isVerified: true,
        verifyToken: true,
        verifyTokenExpiry: true,
        verifyAttempts: true,
        verifyPurpose: true,
      },
    });

    if (!user) {
      logAudit({
        userId: null,
        action: "otp.verify_failed",
        request,
        metadata: { purpose: OTP_PURPOSE.passwordReset, reason: "user_not_found" },
      });
      return NextResponse.json(
        { success: false, error: "User not found" },
        { status: 404 },
      );
    }

    if (!user.isVerified) {
      logAudit({
        userId: user.id,
        action: "otp.verify_failed",
        request,
        metadata: { purpose: OTP_PURPOSE.passwordReset, reason: "email_not_verified" },
      });
      return NextResponse.json(
        {
          success: false,
          error: "Verify email first",
        },
        { status: 403 },
      );
    }

    if (!user.verifyToken || user.verifyPurpose !== OTP_PURPOSE.passwordReset) {
      logAudit({
        userId: user.id,
        action: "otp.verify_failed",
        request,
        metadata: { purpose: OTP_PURPOSE.passwordReset, reason: "invalid_or_wrong_purpose" },
      });
      return NextResponse.json(
        { success: false, error: "Invalid OTP" },
        { status: 400 },
      );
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
      return NextResponse.json(
        { success: false, error: "Too many invalid attempts. Request a new OTP." },
        { status: 400 },
      );
    }

    if (!user.verifyTokenExpiry || user.verifyTokenExpiry <= new Date()) {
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
      return NextResponse.json(
        { success: false, error: "OTP expired" },
        { status: 400 },
      );
    }

    if (!verifyOtpHash(otp, user.verifyToken, OTP_PURPOSE.passwordReset)) {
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
        return NextResponse.json(
          { success: false, error: "Too many invalid attempts. Request a new OTP." },
          { status: 400 },
        );
      }

      logAudit({
        userId: user.id,
        action: "otp.verify_failed",
        request,
        metadata: { purpose: OTP_PURPOSE.passwordReset, reason: "invalid_otp" },
      });
      return NextResponse.json(
        { success: false, error: "Invalid OTP" },
        { status: 400 },
      );
    }

    logAudit({
      userId: user.id,
      action: "otp.verify_success",
      request,
      metadata: { purpose: OTP_PURPOSE.passwordReset },
    });

    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json(
      { success: false, error: "Server error" },
      { status: 500 },
    );
  }
}
