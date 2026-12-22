import { logAudit } from "@/lib/audit";
import { verifyPassword, hashPassword } from "@/lib/auth";
import { fail, ok, readJson } from "@/lib/api";
import { withAuth } from "@/lib/middleware";
import { prisma } from "@/lib/prisma";
import { changePasswordSchema } from "@/lib/validators";

export const runtime = "nodejs";

export const PUT = withAuth(async (request, user) => {
  let body: unknown;
  try {
    body = await readJson(request);
  } catch {
    return fail("Invalid input", 400);
  }

  const parsed = changePasswordSchema.safeParse(body);

  if (!parsed.success) {
    return fail("Invalid input", 400);
  }

  const dbUser = await prisma.user.findUnique({
    where: { id: user.id },
    select: {
      id: true,
      password: true,
    },
  });

  if (!dbUser) {
    return fail("User not found", 404);
  }

  const isValid = await verifyPassword(parsed.data.currentPassword, dbUser.password);
  if (!isValid) {
    logAudit({
      userId: user.id,
      action: "auth.password_change_failed",
      request,
      metadata: { reason: "invalid_current_password" },
    });
    return fail("Current password is incorrect");
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { password: await hashPassword(parsed.data.newPassword) },
    select: { id: true },
  });

  logAudit({
    userId: user.id,
    action: "auth.password_change",
    request,
  });

  return ok({
    success: true,
    message: "Password changed successfully",
  });
});
