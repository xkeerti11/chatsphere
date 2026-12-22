import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyToken } from "@/lib/jwt";
import { safeUserSelect } from "@/lib/relations";
import type { SafeUser } from "@/lib/types";

const SALT_ROUNDS = 12;

export async function hashPassword(password: string) {
  return bcrypt.hash(password, SALT_ROUNDS);
}

export async function verifyPassword(password: string, hashedPassword: string) {
  return bcrypt.compare(password, hashedPassword);
}

export function generateRandomToken() {
  return crypto.randomBytes(32).toString("hex");
}

export const OTP_PURPOSE = {
  emailVerify: "email_verify",
  passwordReset: "password_reset",
} as const;

export type OtpPurpose = (typeof OTP_PURPOSE)[keyof typeof OTP_PURPOSE];

export const OTP_EXPIRY_MINUTES = 10;
export const OTP_MAX_ATTEMPTS = 5;

function getOtpSecret(): string {
  const secret = process.env.OTP_SECRET;

  if (!secret || secret.trim().length < 32) {
    throw new Error("OTP_SECRET environment variable must be set and at least 32 characters long");
  }

  return secret;
}

export function generateOtp(): string {
  return `${crypto.randomInt(100000, 1000000)}`;
}

export function hashOtp(otp: string, purpose: OtpPurpose = OTP_PURPOSE.emailVerify): string {
  return crypto
    .createHmac("sha256", getOtpSecret())
    .update(`${purpose}:${otp}`)
    .digest("hex");
}

export function verifyOtpHash(
  otp: string,
  storedHash: string,
  purpose: OtpPurpose,
): boolean {
  if (!/^[0-9a-f]{64}$/i.test(storedHash)) {
    return false;
  }

  const expectedBuf = Buffer.from(hashOtp(otp, purpose), "hex");
  const storedBuf = Buffer.from(storedHash, "hex");

  if (expectedBuf.length !== storedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, storedBuf);
}

export function sanitizeText(text: string) {
  return text.replace(/[<>]/g, "").trim();
}

export function serializeUser(user: {
  id: string;
  email: string;
  username: string;
  displayName: string | null;
  profilePic: string | null;
  bio: string | null;
  isVerified: boolean;
  isOnline: boolean;
  lastSeen: Date | null;
  createdAt?: Date;
}): SafeUser {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    displayName: user.displayName,
    profilePic: user.profilePic,
    bio: user.bio,
    isVerified: user.isVerified,
    isOnline: user.isOnline,
    lastSeen: user.lastSeen?.toISOString() ?? null,
    createdAt: user.createdAt?.toISOString(),
  };
}

export type AuthUser = {
  id: string;
  email: string;
  username: string;
  displayName: string | null;
  profilePic: string | null;
  bio: string | null;
  isVerified: boolean;
  isOnline: boolean;
  lastSeen: Date | null;
  createdAt: Date;
};

export type AuthResult = { user: AuthUser } | { error: string; status: number };

export async function authenticateRequest(request: NextRequest): Promise<AuthResult> {
  const header = request.headers.get("authorization");

  if (!header?.startsWith("Bearer ")) {
    return { error: "No token provided", status: 401 as const };
  }

  const decoded = verifyToken(header.slice(7).trim());

  if (!decoded) {
    return { error: "Invalid or expired token", status: 401 as const };
  }

  const user = await prisma.user.findUnique({
    where: { id: decoded.userId },
    select: safeUserSelect,
  });

  if (!user) {
    return { error: "User not found", status: 401 as const };
  }

  if (!user.isVerified) {
    return { error: "Email not verified", status: 403 as const };
  }

  return { user };
}

export function unauthorized(error: string, status = 401) {
  return NextResponse.json({ success: false, error }, { status });
}
