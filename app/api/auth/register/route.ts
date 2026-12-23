import bcrypt from "bcryptjs";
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
import prisma from "@/lib/prisma";
import { getClientIp, limit, rateLimitResponse } from "@/lib/rate-limit";
import { registerSchema } from "@/lib/validators";

export async function POST(request: NextRequest) {
  try {
    const ip = getClientIp(request);
    const rate = await limit("register", ip, 10, 3600);
    if (!rate.ok) {
      logAudit({
        userId: null,
        action: "rate_limit.hit",
        request,
        metadata: { limiter: "register" },
      });
      return rateLimitResponse(rate.retryAfter, { includeMessage: true });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "Invalid input",
          message: "Invalid input",
        },
        { status: 400 },
      );
    }

    const captchaToken =
      body && typeof body === "object"
        ? (body as { captchaToken?: unknown }).captchaToken
        : undefined;
    if (!(await verifyCaptcha(captchaToken, ip ?? undefined))) {
      return NextResponse.json(
        {
          success: false,
          error: "Captcha failed",
          message: "Captcha failed",
        },
        { status: 400 },
      );
    }

    const parsed = registerSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: "Invalid input",
          message: "Invalid input",
        },
        { status: 400 },
      );
    }

    const { email, username, password } = parsed.data;

    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [{ email }, { username }],
      },
      select: {
        id: true,
        email: true,
        username: true,
      },
    });

    if (existingUser) {
      const duplicateError =
        existingUser.email === email ? "Email already registered" : "Username already taken";

      return NextResponse.json(
        {
          success: false,
          error: duplicateError,
          message: duplicateError,
        },
        { status: 409 },
      );
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    const otp = generateOtp();
    const otpExpiry = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000);

    const user = await prisma.user.create({
      data: {
        email,
        username,
        password: hashedPassword,
        isVerified: false,
        verifyToken: hashOtp(otp, OTP_PURPOSE.emailVerify),
        verifyTokenExpiry: otpExpiry,
        verifyAttempts: 0,
        verifyPurpose: OTP_PURPOSE.emailVerify,
      },
      select: {
        id: true,
        email: true,
        username: true,
      },
    });

    await sendOTPEmail(user.email, otp, user.username);

    logAudit({
      userId: user.id,
      action: "auth.register",
      request,
      metadata: { username: user.username },
    });

    return NextResponse.json(
      {
        success: true,
        message: "OTP sent to your email",
        redirectTo: `/verify-email?email=${encodeURIComponent(user.email)}`,
      },
      { status: 201 },
    );
  } catch (error) {
    console.error("Register error:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Unable to create account. Try again.",
        message: "Unable to create account. Try again.",
      },
      { status: 500 },
    );
  }
}
