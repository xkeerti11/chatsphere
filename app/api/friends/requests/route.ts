import { ok } from "@/lib/api";
import { withAuth } from "@/lib/middleware";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export const GET = withAuth(async (_request, user) => {
  const requests = await prisma.friendRequest.findMany({
    where: {
      receiverId: user.id,
      status: "pending",
    },
    include: {
      sender: {
        select: {
          id: true,
          username: true,
          displayName: true,
          profilePic: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return ok({
    success: true,
    requests,
  });
});
