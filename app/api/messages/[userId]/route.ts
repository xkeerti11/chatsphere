import { fail, ok } from "@/lib/api";
import { resolveMediaUrl } from "@/lib/cloudinary";
import { withAuth } from "@/lib/middleware";
import { prisma } from "@/lib/prisma";
import { areFriends } from "@/lib/relations";

export const runtime = "nodejs";

type MessageRecord = {
  id: string;
  senderId: string;
  receiverId: string;
  text: string | null;
  fileUrl: string | null;
  fileType: string | null;
  isRead: boolean;
  seenAt: Date | null;
  createdAt: Date;
};

export const GET = withAuth<{ params: Promise<{ userId: string }> }>(
  async (request, user, context) => {
    const { userId } = await context.params;
    const targetUserId = userId?.trim();

    if (!targetUserId || targetUserId === user.id) {
      return fail("You can only view chat history with your friends", 403);
    }

    if (!(await areFriends(user.id, targetUserId))) {
      return fail("You can only view chat history with your friends", 403);
    }

    const rawPage = Number(request.nextUrl.searchParams.get("page") ?? 1);
    const rawLimit = Number(request.nextUrl.searchParams.get("limit") ?? 50);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(Math.floor(rawLimit), 100) : 50;
    const skip = (page - 1) * limit;

    const where = {
      OR: [
        { senderId: user.id, receiverId: targetUserId },
        { senderId: targetUserId, receiverId: user.id },
      ],
    };

    const [total, messages] = await Promise.all([
      prisma.message.count({ where }),
      prisma.message.findMany({
        where,
        select: {
          id: true,
          senderId: true,
          receiverId: true,
          text: true,
          fileUrl: true,
          fileType: true,
          isRead: true,
          seenAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
    ]);

    const ordered = messages.reverse().map((message: MessageRecord) => ({
      ...message,
      fileUrl: resolveMediaUrl(message.fileUrl, message.fileType),
      seenAt: message.seenAt?.toISOString() ?? null,
      createdAt: message.createdAt.toISOString(),
    }));

    return ok({
      success: true,
      messages: ordered,
      pagination: {
        page,
        limit,
        total,
        hasMore: skip + limit < total,
      },
    });
  },
);
