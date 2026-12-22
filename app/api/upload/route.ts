import { fail, ok } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { uploadFile, validateUploadFile } from "@/lib/cloudinary";
import { withAuth } from "@/lib/middleware";
import { limit, rateLimitResponse } from "@/lib/rate-limit";
import { uploadRequestSchema } from "@/lib/validators";

export const runtime = "nodejs";

export const POST = withAuth(async (request, user) => {
  const rate = await limit("upload", user.id, 10, 60);
  if (!rate.ok) {
    logAudit({
      userId: user.id,
      action: "rate_limit.hit",
      request,
      metadata: { limiter: "upload" },
    });
    return rateLimitResponse(rate.retryAfter);
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return fail("Invalid input", 400);
  }

  const file = formData.get("file");
  const purposeParsed = uploadRequestSchema.safeParse({
    purpose: formData.get("purpose"),
  });

  if (!(file instanceof File)) {
    logAudit({
      userId: user.id,
      action: "upload.rejected",
      request,
      metadata: { reason: "missing_file" },
    });
    return fail("File is required", 400);
  }
  if (!purposeParsed.success) {
    logAudit({
      userId: user.id,
      action: "upload.rejected",
      request,
      metadata: { reason: "invalid_purpose" },
    });
    return fail("Invalid input", 400);
  }

  const validated = await validateUploadFile(file, purposeParsed.data.purpose);
  if (!validated.ok) {
    logAudit({
      userId: user.id,
      action: "upload.rejected",
      request,
      metadata: {
        purpose: purposeParsed.data.purpose,
        reason: validated.error,
      },
    });
    return fail(validated.error, 400);
  }

  const uploaded = await uploadFile({
    buffer: validated.buffer,
    purpose: purposeParsed.data.purpose,
    mimeType: validated.mimeType,
  });

  return ok({
    success: true,
    url: uploaded.url,
    fileType: validated.fileType,
    size: validated.size,
  });
});
