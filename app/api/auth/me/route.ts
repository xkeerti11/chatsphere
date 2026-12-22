import { serializeUser } from "@/lib/auth";
import { ok } from "@/lib/api";
import { withAuth } from "@/lib/middleware";

export const runtime = "nodejs";

export const GET = withAuth(async (_request, user) => {
  return ok({
    success: true,
    user: serializeUser(user),
  });
});
