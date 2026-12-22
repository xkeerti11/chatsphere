import { fail, ok, readJson } from "@/lib/api";
import { FriendStatus } from "@/lib/friend-status";
import { withAuth } from "@/lib/middleware";
import { prisma } from "@/lib/prisma";
import { friendRespondSchema } from "@/lib/validators";

export const runtime = "nodejs";

export const POST = withAuth(async (request, user) => {
  let body: unknown;
  try {
    body = await readJson(request);
  } catch {
    return fail("Invalid input", 400);
  }

  const parsed = friendRespondSchema.safeParse(body);
  if (!parsed.success) return fail("Invalid input", 400);

  const friendRequest = await prisma.friendRequest.findUnique({
    where: { id: parsed.data.requestId },
    select: {
      id: true,
      receiverId: true,
      status: true,
    },
  });

  if (!friendRequest) return fail("Friend request not found", 404);
  if (friendRequest.receiverId !== user.id) return fail("Only receiver can respond", 403);
  if (friendRequest.status !== FriendStatus.pending) {
    return fail("Friend request has already been handled", 409);
  }

  const status = parsed.data.action === "accept" ? FriendStatus.accepted : FriendStatus.rejected;

  const updated = await prisma.friendRequest.updateMany({
    where: {
      id: friendRequest.id,
      receiverId: user.id,
      status: FriendStatus.pending,
    },
    data: { status },
  });

  if (updated.count === 0) {
    return fail("Friend request has already been handled", 409);
  }

  return ok({
    success: true,
    message: `Friend request ${parsed.data.action}ed`,
  });
});
