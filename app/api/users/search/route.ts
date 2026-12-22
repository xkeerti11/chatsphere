import { ok, fail } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { withAuth } from "@/lib/middleware";
import { prisma } from "@/lib/prisma";
import { limit, rateLimitResponse } from "@/lib/rate-limit";
import { toFriendStatusView } from "@/lib/relations";
import { searchQuerySchema } from "@/lib/validators";

export const runtime = "nodejs";

export const GET = withAuth(async (request, user) => {
  const rate = await limit("users-search", user.id, 30, 60);
  if (!rate.ok) {
    logAudit({
      userId: user.id,
      action: "rate_limit.hit",
      request,
      metadata: { limiter: "users-search" },
    });
    return rateLimitResponse(rate.retryAfter);
  }

  const parsed = searchQuerySchema.safeParse(request.nextUrl.searchParams.get("username"));
  if (!parsed.success) {
    return fail("Invalid input", 400);
  }

  const query = parsed.data;
  if (query.length < 2) {
    return fail("Search query must be at least 2 characters", 400);
  }

  const users = await prisma.user.findMany({
    where: {
      id: { not: user.id },
      username: { contains: query.toLowerCase(), mode: "insensitive" },
    },
    select: {
      id: true,
      username: true,
      displayName: true,
      profilePic: true,
    },
    take: 10,
  });

  const ids = users.map((item) => item.id);
  const relationships = await prisma.friendRequest.findMany({
    where: {
      OR: [
        { senderId: user.id, receiverId: { in: ids } },
        { receiverId: user.id, senderId: { in: ids } },
      ],
    },
    select: {
      senderId: true,
      receiverId: true,
      status: true,
    },
  });

  return ok({
    success: true,
    users: users.map((item) => {
      const relation = relationships.find(
        (rel) =>
          (rel.senderId === user.id && rel.receiverId === item.id) ||
          (rel.receiverId === user.id && rel.senderId === item.id),
      );

      return {
        id: item.id,
        username: item.username,
        displayName: item.displayName,
        profilePic: item.profilePic,
        friendStatus: toFriendStatusView(relation, user.id),
      };
    }),
  });
});
