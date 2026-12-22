import { NextResponse } from "next/server";
import { fail, readJson } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { isAllowedCloudinaryUrl } from "@/lib/cloudinary";
import { withAuth } from "@/lib/middleware";
import { prisma } from "@/lib/prisma";
import { profileUpdateSchema } from "@/lib/validators";

export const runtime = "nodejs";

export const PUT = withAuth(async (request, user) => {
  let body: unknown;
  try {
    body = await readJson(request);
  } catch {
    return fail("Invalid input", 400);
  }

  const parsed = profileUpdateSchema.safeParse(body);

  if (!parsed.success) {
    return fail("Invalid input", 400);
  }

  const updateData: {
    displayName?: string;
    bio?: string;
    profilePic?: string;
  } = {};

  if (parsed.data.displayName !== undefined) {
    updateData.displayName = parsed.data.displayName;
  }

  if (parsed.data.bio !== undefined) {
    updateData.bio = parsed.data.bio;
  }

  if (parsed.data.profilePic !== undefined) {
    if (parsed.data.profilePic !== "" && !isAllowedCloudinaryUrl(parsed.data.profilePic)) {
      return fail("Invalid profile picture URL", 400);
    }
    updateData.profilePic = parsed.data.profilePic;
  }

  const updatedUser = await prisma.user.update({
    where: { id: user.id },
    data: updateData,
    select: {
      id: true,
      email: true,
      username: true,
      displayName: true,
      profilePic: true,
      bio: true,
    },
  });

  logAudit({
    userId: user.id,
    action: "profile.update",
    request,
    metadata: { fields: Object.keys(updateData) },
  });

  return NextResponse.json({ success: true, user: updatedUser });
});
