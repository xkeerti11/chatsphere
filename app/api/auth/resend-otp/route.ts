import { NextRequest, NextResponse } from "next/server";
import {
  generateOtp,
  hashOtp,
  OTP_EXPIRY_MINUTES,
  OTP_PURPOSE,
} from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { verifyCaptcha } from "@/lib/captcha";
import { sendOTPEmail } from "@/lib/email";
import { prisma } from "@/lib/prisma";
import { getClientIp, limit, rateLimitResponse } from "@/lib/rate-limit";
import { resendOtpSchema } from "@/lib/validators";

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

    const ip = getClientIp(request);
    const captchaToken =
      body && typeof body === "object"
        ? (body as { captchaToken?: unknown }).captchaToken
        : undefined;
    if (!(await verifyCaptcha(captchaToken, ip ?? undefined))) {
      return NextResponse.json(
        { success: false, error: "Captcha failed" },
        { status: 400 },
      );
    }

    const parsed = resendOtpSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "Invalid input" },
        { status: 400 },
      );
    }

    const normalizedEmail = parsed.data.email.trim().toLowerCase();

    const ipRate = await limit("resend-otp-ip", ip, 20, 3600);
    if (!ipRate.ok) {
      logAudit({
        userId: null,
        action: "rate_limit.hit",
        request,
        metadata: { limiter: "resend-otp-ip" },
      });
      return rateLimitResponse(ipRate.retryAfter);
    }

    const minRate = await limit("resend-otp-min", normalizedEmail, 1, 60);
    if (!minRate.ok) {
      logAudit({
        userId: null,
        action: "rate_limit.hit",
        request,
        metadata: { limiter: "resend-otp-min" },
      });
      return rateLimitResponse(minRate.retryAfter);
    }

    const hourRate = await limit("resend-otp-hour", normalizedEmail, 5, 3600);
    if (!hourRate.ok) {
      logAudit({
        userId: null,
        action: "rate_limit.hit",
        request,
        metadata: { limiter: "resend-otp-hour" },
      });
      return rateLimitResponse(hourRate.retryAfter);
    }

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: {
        id: true,
        email: true,
        username: true,
        isVerified: true,
      },
    });

    if (!user) {
      return NextResponse.json(
        { success: false, error: "User not found" },
        { status: 400 },
      );
    }

    if (user.isVerified) {
      return NextResponse.json(
        { success: false, error: "Account is already verified" },
        { status: 400 },
      );
    }

    const otp = generateOtp();
    const otpExpiry = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000);

    await prisma.user.update({
      where: { email: normalizedEmail },
      data: {
        verifyToken: hashOtp(otp, OTP_PURPOSE.emailVerify),
        verifyTokenExpiry: otpExpiry,
        verifyAttempts: 0,
        verifyPurpose: OTP_PURPOSE.emailVerify,
      },
      select: { id: true },
    });

    await sendOTPEmail(user.email, otp, user.username);

    logAudit({
      userId: user.id,
      action: "auth.verification_resend",
      request,
      metadata: { channel: "otp" },
    });

    return NextResponse.json(
      {
        success: true,
        message: "New OTP sent to your email",
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("Resend OTP error:", error);
    return NextResponse.json(
      { success: false, error: "Server error" },
      { status: 500 },
    );
  }
}
