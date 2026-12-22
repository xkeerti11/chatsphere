import { fail, ok, readJson } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { withAuth } from "@/lib/middleware";
import { prisma } from "@/lib/prisma";
import { blockActionSchema, blockQuerySchema } from "@/lib/validators";

export const runtime = "nodejs";

export const GET = withAuth(async (request, user) => {
  const parsed = blockQuerySchema.safeParse({
    userId: request.nextUrl.searchParams.get("userId"),
  });
  if (!parsed.success) return fail("Invalid input", 400);

  const userId = parsed.data.userId;
  if (userId === user.id) return fail("You cannot block yourself");

  const existingBlock = await prisma.block.findUnique({
    where: {
      blockerId_blockedId: {
        blockerId: user.id,
        blockedId: userId,
      },
    },
    select: { id: true },
  });

  return ok({
    success: true,
    isBlocked: Boolean(existingBlock),
  });
});

export const POST = withAuth(async (request, user) => {
  let body: unknown;
  try {
    body = await readJson(request);
  } catch {
    return fail("Invalid input", 400);
  }

  const parsed = blockActionSchema.safeParse(body);
  if (!parsed.success) return fail("Invalid input", 400);

  const { userId, action } = parsed.data;
  if (userId === user.id) return fail("You cannot block yourself");

  const targetUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true },
  });

  if (!targetUser) return fail("User not found", 404);

  if (action === "block") {
    const existingBlock = await prisma.block.findUnique({
      where: {
        blockerId_blockedId: {
          blockerId: user.id,
          blockedId: userId,
        },
      },
      select: { id: true },
    });

    if (!existingBlock) {
      await prisma.block.create({
        data: {
          blockerId: user.id,
          blockedId: userId,
        },
        select: { id: true },
      });
    }

    logAudit({
      userId: user.id,
      action: "user.block",
      request,
      metadata: { targetUserId: userId },
    });

    return ok({
      success: true,
      isBlocked: true,
    });
  }

  await prisma.block.deleteMany({
    where: {
      blockerId: user.id,
      blockedId: userId,
    },
  });

  logAudit({
    userId: user.id,
    action: "user.unblock",
    request,
    metadata: { targetUserId: userId },
  });

  return ok({
    success: true,
    isBlocked: false,
  });
});
