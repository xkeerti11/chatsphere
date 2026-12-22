import { fail, ok } from "@/lib/api";
import { withAuth } from "@/lib/middleware";
import { prisma } from "@/lib/prisma";
import { messageSeenParamsSchema } from "@/lib/validators";

export const runtime = "nodejs";

export const PUT = withAuth<{ params: Promise<{ senderId: string }> }>(
  async (_request, user, context) => {
    const params = await context.params;
    const parsed = messageSeenParamsSchema.safeParse(params);

    if (!parsed.success) {
      return fail("Invalid input", 400);
    }

    const friendId = parsed.data.senderId;

    const result = await prisma.message.updateMany({
      where: {
        senderId: friendId,
        receiverId: user.id,
        isRead: false,
      },
      data: {
        isRead: true,
        seenAt: new Date(),
      },
    });

    return ok({
      success: true,
      updatedCount: result.count,
    });
  },
);
