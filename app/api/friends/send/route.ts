import { fail, ok, readJson } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { FriendStatus } from "@/lib/friend-status";
import { withAuth } from "@/lib/middleware";
import { prisma } from "@/lib/prisma";
import { limit, rateLimitResponse } from "@/lib/rate-limit";
import { friendSendSchema } from "@/lib/validators";

export const runtime = "nodejs";

async function notifyFriendRequest(args: {
  to: string;
  from: {
    id: string;
    username: string;
    displayName: string | null;
    profilePic: string | null;
  };
}) {
  try {
    const rawSocketUrl =
      process.env.SOCKET_URL ||
      process.env.NEXT_PUBLIC_SOCKET_URL ||
      (process.env.NODE_ENV !== "production" ? "http://localhost:3001" : "");
    const socketServerUrl = rawSocketUrl.replace(/\/+$/, "");
    const internalSecret = process.env.INTERNAL_SECRET;

    if (!socketServerUrl) {
      console.error("Socket notify skipped: SOCKET_URL is not configured");
      return;
    }

    if (!internalSecret) {
      console.error("Socket notify skipped: INTERNAL_SECRET is not configured");
      return;
    }

    await fetch(`${socketServerUrl}/notify-friend-request`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-internal-secret": internalSecret,
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    console.error("Socket notify failed");
  }
}

export const POST = withAuth(async (request, user) => {
  const rate = await limit("friends-send", user.id, 20, 3600);
  if (!rate.ok) {
    logAudit({
      userId: user.id,
      action: "rate_limit.hit",
      request,
      metadata: { limiter: "friends-send" },
    });
    return rateLimitResponse(rate.retryAfter);
  }

  let body: unknown;
  try {
    body = await readJson(request);
  } catch {
    return fail("Invalid input", 400);
  }

  const parsed = friendSendSchema.safeParse(body);
  if (!parsed.success) return fail("Invalid input", 400);

  const receiverId = parsed.data.receiverId;
  if (receiverId === user.id) return fail("You cannot add yourself");

  const receiver = await prisma.user.findUnique({
    where: { id: receiverId },
    select: { id: true },
  });
  if (!receiver) return fail("User not found", 404);

  const existing = await prisma.friendRequest.findFirst({
    where: {
      OR: [
        { senderId: user.id, receiverId },
        { senderId: receiverId, receiverId: user.id },
      ],
    },
    select: {
      id: true,
      senderId: true,
      receiverId: true,
      status: true,
    },
  });

  if (existing?.status === FriendStatus.accepted) {
    return fail("You are already friends");
  }

  if (existing?.status === FriendStatus.pending) {
    return fail("Friend request already sent", 409);
  }

  if (
    existing?.status === FriendStatus.rejected &&
    existing.senderId === user.id &&
    existing.receiverId === receiverId
  ) {
    const requestRecord = await prisma.friendRequest.update({
      where: { id: existing.id },
      data: { status: FriendStatus.pending },
    });

    await notifyFriendRequest({
      to: receiverId,
      from: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        profilePic: user.profilePic,
      },
    });

    return ok(
      {
        success: true,
        message: "Friend request sent",
        request: requestRecord,
      },
      201,
    );
  }

  const requestRecord = await prisma.friendRequest.create({
    data: {
      senderId: user.id,
      receiverId,
      status: FriendStatus.pending,
    },
  });

  await notifyFriendRequest({
    to: receiverId,
    from: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      profilePic: user.profilePic,
    },
  });

  return ok(
    {
      success: true,
      message: "Friend request sent",
      request: requestRecord,
    },
    201,
  );
});
