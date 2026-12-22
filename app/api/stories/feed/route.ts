import { ok } from "@/lib/api";
import { resolveMediaUrl } from "@/lib/cloudinary";
import { withAuth } from "@/lib/middleware";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export const GET = withAuth(async (_request, user) => {
  const [friendRequests, blocks] = await Promise.all([
    prisma.friendRequest.findMany({
      where: {
        OR: [
          { senderId: user.id, status: "accepted" },
          { receiverId: user.id, status: "accepted" },
        ],
      },
      select: {
        senderId: true,
        receiverId: true,
      },
    }),
    prisma.block.findMany({
      where: {
        OR: [{ blockerId: user.id }, { blockedId: user.id }],
      },
      select: {
        blockerId: true,
        blockedId: true,
      },
    }),
  ]);

  const blockedIds = new Set(
    blocks.map((item) => (item.blockerId === user.id ? item.blockedId : item.blockerId)),
  );
  const friendIds = friendRequests
    .map((item) => (item.senderId === user.id ? item.receiverId : item.senderId))
    .filter((friendId) => !blockedIds.has(friendId));
  const relevantIds = [user.id, ...friendIds];

  const stories = await prisma.story.findMany({
    where: {
      userId: { in: relevantIds },
      expiresAt: { gt: new Date() },
    },
    select: {
      id: true,
      userId: true,
      mediaUrl: true,
      mediaType: true,
      caption: true,
      expiresAt: true,
      createdAt: true,
      user: {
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

  const grouped = stories.reduce<
    Record<
      string,
      {
        user: {
          id: string;
          username: string;
          displayName: string | null;
          profilePic: string | null;
        };
        stories: Array<{
          id: string;
          mediaUrl: string;
          mediaType: string;
          caption: string | null;
          expiresAt: string;
          createdAt: string;
        }>;
      }
    >
  >((accumulator, story) => {
    if (!accumulator[story.userId]) {
      accumulator[story.userId] = {
        user: story.user,
        stories: [],
      };
    }

    accumulator[story.userId].stories.push({
      id: story.id,
      mediaUrl: resolveMediaUrl(story.mediaUrl, story.mediaType) ?? story.mediaUrl,
      mediaType: story.mediaType,
      caption: story.caption,
      expiresAt: story.expiresAt.toISOString(),
      createdAt: story.createdAt.toISOString(),
    });

    return accumulator;
  }, {});

  return ok({
    success: true,
    stories: Object.values(grouped),
  });
});
