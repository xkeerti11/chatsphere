import { fail, ok, readJson } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import {
  extractAuthorizedPublicId,
  resolveMediaUrl,
  uploadFile,
  validateUploadFile,
} from "@/lib/cloudinary";
import { withAuth } from "@/lib/middleware";
import { prisma } from "@/lib/prisma";
import { limit, rateLimitResponse } from "@/lib/rate-limit";
import { buildUploadFolder } from "@/lib/utils";
import { storyUploadSchema } from "@/lib/validators";

export const runtime = "nodejs";

const STORY_FOLDER = buildUploadFolder("story_media");

export const POST = withAuth(async (request, user) => {
  const rate = await limit("stories-upload", user.id, 10, 60);
  if (!rate.ok) {
    logAudit({
      userId: user.id,
      action: "rate_limit.hit",
      request,
      metadata: { limiter: "stories-upload" },
    });
    return rateLimitResponse(rate.retryAfter);
  }

  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";

  let storedMediaId: string;
  let mediaType: string;
  let caption: string | null = null;

  if (contentType.includes("multipart/form-data")) {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return fail("Invalid input", 400);
    }

    const file = formData.get("file");
    if (!(file instanceof File)) {
      logAudit({
        userId: user.id,
        action: "upload.rejected",
        request,
        metadata: { purpose: "story_media", reason: "missing_file" },
      });
      return fail("File is required", 400);
    }

    const validated = await validateUploadFile(file, "story_media");
    if (!validated.ok) {
      logAudit({
        userId: user.id,
        action: "upload.rejected",
        request,
        metadata: { purpose: "story_media", reason: validated.error },
      });
      return fail(validated.error, 400);
    }

    const rawCaption = formData.get("caption");
    if (typeof rawCaption === "string") {
      const captionCheck = storyUploadSchema.shape.caption.safeParse(rawCaption);
      if (!captionCheck.success) {
        return fail("Invalid input", 400);
      }
      caption = captionCheck.data ?? null;
    }

    const uploaded = await uploadFile({
      buffer: validated.buffer,
      purpose: "story_media",
      mimeType: validated.mimeType,
    });

    storedMediaId = uploaded.publicId;
    mediaType = validated.fileType;
  } else {
    let body: unknown;
    try {
      body = await readJson(request);
    } catch {
      return fail("Invalid input", 400);
    }

    const parsed = storyUploadSchema.safeParse(body);
    if (!parsed.success) return fail("Invalid input", 400);

    const publicId = extractAuthorizedPublicId(parsed.data.mediaUrl, STORY_FOLDER);
    if (!publicId) {
      logAudit({
        userId: user.id,
        action: "upload.rejected",
        request,
        metadata: { purpose: "story_media", reason: "invalid_media_url" },
      });
      return fail("Invalid media URL", 400);
    }

    if (parsed.data.mediaType !== "image" && parsed.data.mediaType !== "video") {
      logAudit({
        userId: user.id,
        action: "upload.rejected",
        request,
        metadata: { purpose: "story_media", reason: "invalid_media_type" },
      });
      return fail("Invalid media type", 400);
    }

    storedMediaId = publicId;
    mediaType = parsed.data.mediaType;
    caption = parsed.data.caption ?? null;
  }

  const story = await prisma.story.create({
    data: {
      userId: user.id,
      mediaUrl: storedMediaId,
      mediaType,
      caption,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
    select: {
      id: true,
      userId: true,
      mediaUrl: true,
      mediaType: true,
      caption: true,
      expiresAt: true,
      createdAt: true,
    },
  });

  return ok(
    {
      success: true,
      story: {
        ...story,
        mediaUrl: resolveMediaUrl(story.mediaUrl, story.mediaType) ?? story.mediaUrl,
        createdAt: story.createdAt.toISOString(),
        expiresAt: story.expiresAt.toISOString(),
      },
    },
    201,
  );
});
