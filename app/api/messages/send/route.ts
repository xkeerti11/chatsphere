import { logAudit } from "@/lib/audit";
import { sanitizeText } from "@/lib/auth";
import { fail, ok, readJson } from "@/lib/api";
import { extractAuthorizedPublicId, resolveMediaUrl } from "@/lib/cloudinary";
import { withAuth } from "@/lib/middleware";
import { prisma } from "@/lib/prisma";
import { limit, rateLimitResponse } from "@/lib/rate-limit";
import { areFriends, isBlockedBetween } from "@/lib/relations";
import { buildUploadFolder } from "@/lib/utils";
import { messageSendSchema } from "@/lib/validators";

export const runtime = "nodejs";

const MESSAGE_FOLDER = buildUploadFolder("chat_attachment");

export const POST = withAuth(async (request, user) => {
  const rate = await limit("messages-send", user.id, 60, 60);
  if (!rate.ok) {
    logAudit({
      userId: user.id,
      action: "rate_limit.hit",
      request,
      metadata: { limiter: "messages-send" },
    });
    return rateLimitResponse(rate.retryAfter);
  }

  let body: unknown;
  try {
    body = await readJson(request);
  } catch {
    return fail("Invalid input", 400);
  }

  const parsed = messageSendSchema.safeParse(body);
  if (!parsed.success) return fail("Invalid input", 400);

  const receiverId = parsed.data.receiverId;
  if (receiverId === user.id) {
    return fail("You can only message your friends", 403);
  }

  const receiver = await prisma.user.findUnique({
    where: { id: receiverId },
    select: { id: true },
  });
  if (!receiver) {
    return fail("User not found", 404);
  }

  if (!(await areFriends(user.id, receiverId))) {
    return fail("You can only message your friends", 403);
  }

  if (await isBlockedBetween(user.id, receiverId)) {
    return fail("You cannot message this user", 403);
  }

  const rawFileUrl = parsed.data.fileUrl || null;
  let storedFileUrl: string | null = null;

  if (rawFileUrl) {
    storedFileUrl = extractAuthorizedPublicId(rawFileUrl, MESSAGE_FOLDER);
    if (!storedFileUrl) {
      return fail("Invalid file URL", 400);
    }
  }

  const text = parsed.data.text ? sanitizeText(parsed.data.text) : null;
  if (!text && !storedFileUrl) {
    return fail("Invalid input", 400);
  }

  const message = await prisma.message.create({
    data: {
      senderId: user.id,
      receiverId,
      text: text || null,
      fileUrl: storedFileUrl,
      fileType: parsed.data.fileType || null,
    },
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
  });

  const serializedMessage = {
    ...message,
    fileUrl: resolveMediaUrl(message.fileUrl, message.fileType),
    seenAt: message.seenAt?.toISOString() ?? null,
    createdAt: message.createdAt.toISOString(),
  };

  try {
    const rawSocketUrl =
      process.env.SOCKET_URL ||
      process.env.NEXT_PUBLIC_SOCKET_URL ||
      (process.env.NODE_ENV !== "production" ? "http://localhost:3001" : "");
    const socketServerUrl = rawSocketUrl.replace(/\/+$/, "");
    const internalSecret = process.env.INTERNAL_SECRET;

    if (socketServerUrl && internalSecret) {
      await fetch(`${socketServerUrl}/internal/emit-message`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-internal-secret": internalSecret,
        },
        body: JSON.stringify({
          to: receiverId,
          message: {
            ...serializedMessage,
            senderUsername: user.username,
            senderProfilePic: user.profilePic,
          },
        }),
        signal: AbortSignal.timeout(3000),
      });
    } else {
      console.error("Socket emit skipped: socket server URL or INTERNAL_SECRET is not configured");
    }
  } catch {
    console.error("Socket emit failed");
  }

  return ok(
    {
      success: true,
      message: serializedMessage,
    },
    201,
  );
});
