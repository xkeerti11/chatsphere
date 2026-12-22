import { NextRequest, NextResponse } from "next/server";
import { logAudit } from "./audit";
import { verifyToken } from "./jwt";
import { prisma } from "./prisma";
import { safeUserSelect } from "./relations";

export type AuthenticatedUser = {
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

export type AdminUser = AuthenticatedUser & {
  role: string;
};

export type AuthCheckResult =
  | { user: AuthenticatedUser; error: null; status: 200 }
  | { user: null; error: string; status: number };

export type AdminCheckResult =
  | { ok: true; user: AdminUser; error: null; status: 200 }
  | { ok: false; user: null; error: string; status: number };

export async function authenticate(request: NextRequest): Promise<AuthCheckResult> {
  try {
    const authHeader =
      request.headers.get("authorization") ||
      request.headers.get("Authorization");

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return { error: "No token provided", status: 401, user: null };
    }

    const token = authHeader.substring(7).trim();

    if (!token) {
      return { error: "Token is empty", status: 401, user: null };
    }

    const decoded = verifyToken(token);

    if (!decoded) {
      return { error: "Invalid or expired token", status: 401, user: null };
    }

    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: safeUserSelect,
    });

    if (!user) {
      return { error: "User not found", status: 401, user: null };
    }

    if (!user.isVerified) {
      return { error: "Email not verified", status: 403, user: null };
    }

    return { user, error: null, status: 200 };
  } catch (error) {
    console.error("Auth error:", error);
    return { error: "Authentication failed", status: 500, user: null };
  }
}

export function withAuth(
  handler: (
    request: NextRequest,
    user: AuthenticatedUser,
  ) => Promise<NextResponse | Response> | NextResponse | Response,
): (request: NextRequest) => Promise<NextResponse | Response>;
export function withAuth<TContext>(
  handler: (
    request: NextRequest,
    user: AuthenticatedUser,
    context: TContext,
  ) => Promise<NextResponse | Response> | NextResponse | Response,
): (request: NextRequest, context: TContext) => Promise<NextResponse | Response>;
export function withAuth<TContext>(
  handler: (
    request: NextRequest,
    user: AuthenticatedUser,
    context: TContext,
  ) => Promise<NextResponse | Response> | NextResponse | Response,
) {
  return async (request: NextRequest, context: TContext): Promise<NextResponse | Response> => {
    const auth = await authenticate(request);

    if (!auth.user || auth.error) {
      return NextResponse.json(
        { success: false, error: auth.error ?? "Unauthorized" },
        { status: auth.status || 401 },
      );
    }

    try {
      return await handler(request, auth.user, context);
    } catch (error) {
      console.error("API route error:", error);
      return NextResponse.json(
        { success: false, error: "Internal server error" },
        { status: 500 },
      );
    }
  };
}

/**
 * Checks admin authorization strictly from the database `User.role` column,
 * never trusting token claims or frontend-supplied values.
 */
export async function requireAdmin(request: NextRequest): Promise<AdminCheckResult> {
  const auth = await authenticate(request);

  if (!auth.user || auth.error) {
    return {
      ok: false,
      user: null,
      error: auth.error ?? "Unauthorized",
      status: auth.status || 401,
    };
  }

  try {
    const dbUser = await prisma.user.findUnique({
      where: { id: auth.user.id },
      select: {
        id: true,
        role: true,
      },
    });

    if (!dbUser || dbUser.role !== "admin") {
      logAudit({
        userId: auth.user.id,
        action: "admin.access_denied",
        request,
      });

      return {
        ok: false,
        user: null,
        error: "Forbidden",
        status: 403,
      };
    }

    return {
      ok: true,
      user: { ...auth.user, role: dbUser.role },
      error: null,
      status: 200,
    };
  } catch (error) {
    console.error("Admin check error:", error);
    return {
      ok: false,
      user: null,
      error: "Authentication failed",
      status: 500,
    };
  }
}

export function withAdmin(
  handler: (
    request: NextRequest,
    user: AdminUser,
  ) => Promise<NextResponse | Response> | NextResponse | Response,
): (request: NextRequest) => Promise<NextResponse | Response>;
export function withAdmin<TContext>(
  handler: (
    request: NextRequest,
    user: AdminUser,
    context: TContext,
  ) => Promise<NextResponse | Response> | NextResponse | Response,
): (request: NextRequest, context: TContext) => Promise<NextResponse | Response>;
export function withAdmin<TContext>(
  handler: (
    request: NextRequest,
    user: AdminUser,
    context: TContext,
  ) => Promise<NextResponse | Response> | NextResponse | Response,
) {
  return async (request: NextRequest, context: TContext): Promise<NextResponse | Response> => {
    const admin = await requireAdmin(request);

    if (!admin.ok || !admin.user) {
      return NextResponse.json(
        { success: false, error: admin.error ?? "Forbidden" },
        { status: admin.status || 403 },
      );
    }

    try {
      return await handler(request, admin.user, context);
    } catch (error) {
      console.error("Admin API route error:", error);
      return NextResponse.json(
        { success: false, error: "Internal server error" },
        { status: 500 },
      );
    }
  };
}
