import { NextRequest, NextResponse } from "next/server";
import { logAudit } from "@/lib/audit";
import { OTP_MAX_ATTEMPTS, OTP_PURPOSE, verifyOtpHash } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getClientIp, limit, rateLimitResponse } from "@/lib/rate-limit";
import { verifyOtpSchema } from "@/lib/validators";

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

    const parsed = verifyOtpSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "Invalid input" },
        { status: 400 },
      );
    }

    const normalizedEmail = parsed.data.email.trim().toLowerCase();
    const ip = getClientIp(request);

    // Flood guards only; the strict 5 wrong guesses limit is enforced by DB verifyAttempts.
    const emailRate = await limit("verify-otp-email", normalizedEmail, 20, 600);
    if (!emailRate.ok) {
      logAudit({
        userId: null,
        action: "rate_limit.hit",
        request,
        metadata: { limiter: "verify-otp-email" },
      });
      return rateLimitResponse(emailRate.retryAfter);
    }

    const ipRate = await limit("verify-otp-ip", ip, 60, 600);
    if (!ipRate.ok) {
      logAudit({
        userId: null,
        action: "rate_limit.hit",
        request,
        metadata: { limiter: "verify-otp-ip" },
      });
      return rateLimitResponse(ipRate.retryAfter);
    }

    const { otp } = parsed.data;

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: {
        id: true,
        email: true,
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
        metadata: { purpose: OTP_PURPOSE.emailVerify, reason: "user_not_found" },
      });
      return NextResponse.json({ success: false, error: "User not found" }, { status: 404 });
    }

    if (user.isVerified) {
      return NextResponse.json({ success: true, message: "Already verified" });
    }

    if (!user.verifyToken || user.verifyPurpose !== OTP_PURPOSE.emailVerify) {
      logAudit({
        userId: user.id,
        action: "otp.verify_failed",
        request,
        metadata: { purpose: OTP_PURPOSE.emailVerify, reason: "invalid_or_wrong_purpose" },
      });
      return NextResponse.json({ success: false, error: "Invalid OTP" }, { status: 400 });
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
        metadata: { purpose: OTP_PURPOSE.emailVerify, reason: "max_attempts" },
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
        metadata: { purpose: OTP_PURPOSE.emailVerify, reason: "expired" },
      });
      return NextResponse.json(
        { success: false, error: "OTP expired. Request new one." },
        { status: 400 },
      );
    }

    if (!verifyOtpHash(otp, user.verifyToken, OTP_PURPOSE.emailVerify)) {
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
          metadata: { purpose: OTP_PURPOSE.emailVerify, reason: "max_attempts" },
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
        metadata: { purpose: OTP_PURPOSE.emailVerify, reason: "invalid_otp" },
      });
      return NextResponse.json({ success: false, error: "Invalid OTP" }, { status: 400 });
    }

    const consumed = await prisma.user.updateMany({
      where: {
        id: user.id,
        verifyToken: user.verifyToken,
        verifyPurpose: OTP_PURPOSE.emailVerify,
        verifyAttempts: { lt: OTP_MAX_ATTEMPTS },
        verifyTokenExpiry: { gt: new Date() },
      },
      data: {
        isVerified: true,
        verifyToken: null,
        verifyTokenExpiry: null,
        verifyAttempts: 0,
        verifyPurpose: null,
      },
    });

    if (consumed.count === 0) {
      logAudit({
        userId: user.id,
        action: "otp.verify_failed",
        request,
        metadata: { purpose: OTP_PURPOSE.emailVerify, reason: "race_conflict" },
      });
      return NextResponse.json({ success: false, error: "Invalid OTP" }, { status: 400 });
    }

    logAudit({
      userId: user.id,
      action: "otp.verify_success",
      request,
      metadata: { purpose: OTP_PURPOSE.emailVerify },
    });

    return NextResponse.json({
      success: true,
      message: "Email verified! You can now login.",
    });
  } catch (error) {
    console.error("Verify error:", error);
    return NextResponse.json(
      { success: false, error: "Verification failed" },
      { status: 500 },
    );
  }
}
