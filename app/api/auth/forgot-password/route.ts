import { NextRequest, NextResponse } from "next/server";
import {
  generateOtp,
  hashOtp,
  OTP_EXPIRY_MINUTES,
  OTP_PURPOSE,
} from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { verifyCaptcha } from "@/lib/captcha";
import { sendResetOTPEmail } from "@/lib/email";
import { prisma } from "@/lib/prisma";
import { getClientIp, limit, rateLimitResponse } from "@/lib/rate-limit";
import { forgotPasswordSchema } from "@/lib/validators";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const ip = getClientIp(request);
    const ipRate = await limit("forgot-password-ip", ip, 20, 3600);
    if (!ipRate.ok) {
      logAudit({
        userId: null,
        action: "rate_limit.hit",
        request,
        metadata: { limiter: "forgot-password-ip" },
      });
      return rateLimitResponse(ipRate.retryAfter);
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "Invalid input" },
        { status: 400 },
      );
    }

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

    const parsed = forgotPasswordSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "Invalid input" },
        { status: 400 },
      );
    }

    const normalizedEmail = parsed.data.email.trim().toLowerCase();
    const emailRate = await limit("forgot-password-email", normalizedEmail, 3, 3600);
    if (!emailRate.ok) {
      logAudit({
        userId: null,
        action: "rate_limit.hit",
        request,
        metadata: { limiter: "forgot-password-email" },
      });
      return rateLimitResponse(emailRate.retryAfter);
    }

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: {
        id: true,
        email: true,
        isVerified: true,
      },
    });

    if (!user) {
      return NextResponse.json(
        {
          success: false,
          error: "No account found with this email",
        },
        { status: 404 },
      );
    }

    if (!user.isVerified) {
      return NextResponse.json(
        {
          success: false,
          error: "Please verify your email first before resetting password",
          needsVerification: true,
          email: user.email,
        },
        { status: 403 },
      );
    }

    const otp = generateOtp();
    await prisma.user.update({
      where: { id: user.id },
      data: {
        verifyToken: hashOtp(otp, OTP_PURPOSE.passwordReset),
        verifyTokenExpiry: new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000),
        verifyAttempts: 0,
        verifyPurpose: OTP_PURPOSE.passwordReset,
        resetOtpHash: null,
        resetOtpExpiry: null,
        resetOtpAttempts: 0,
      },
      select: { id: true },
    });

    await sendResetOTPEmail(user.email, otp);

    logAudit({
      userId: user.id,
      action: "auth.password_reset_requested",
      request,
    });

    return NextResponse.json({
      success: true,
      message: "Password reset OTP sent to your email",
    });
  } catch (error) {
    console.error("Forgot password error:", error);
    return NextResponse.json(
      { success: false, error: "Something went wrong" },
      { status: 500 },
    );
  }
}
