import { fail, ok, readJson } from "@/lib/api";
import { buildAppUrl } from "@/lib/app-url";
import { logAudit } from "@/lib/audit";
import { generateRandomToken } from "@/lib/auth";
import { VERIFY_TOKEN_EXPIRY_HOURS } from "@/lib/constants";
import { sendVerificationEmail } from "@/lib/email";
import { withAuth } from "@/lib/middleware";
import { prisma } from "@/lib/prisma";
import { resendVerificationSchema } from "@/lib/validators";

export const runtime = "nodejs";

export const POST = withAuth(async (request) => {
  let body: unknown;
  try {
    body = await readJson(request);
  } catch {
    return fail("Invalid input", 400);
  }

  const parsed = resendVerificationSchema.safeParse(body);

  if (!parsed.success) {
    return fail("Invalid input", 400);
  }

  const user = await prisma.user.findUnique({
    where: { email: parsed.data.email },
    select: {
      id: true,
      email: true,
      username: true,
      isVerified: true,
    },
  });

  if (!user) {
    return ok({
      success: true,
      message: "If the account exists, a verification email has been sent.",
    });
  }

  if (user.isVerified) {
    return fail("Account is already verified");
  }

  const verifyToken = generateRandomToken();
  await prisma.user.update({
    where: { id: user.id },
    data: {
      verifyToken,
      verifyTokenExpiry: new Date(Date.now() + VERIFY_TOKEN_EXPIRY_HOURS * 60 * 60 * 1000),
      verifyAttempts: 0,
      verifyPurpose: "email_verify_link",
    },
    select: { id: true },
  });

  await sendVerificationEmail({
    email: user.email,
    username: user.username,
    verificationUrl: buildAppUrl(`/verify-email?token=${verifyToken}`, request.headers),
  });

  logAudit({
    userId: user.id,
    action: "auth.verification_resend",
    request,
    metadata: { channel: "link" },
  });

  return ok({
    success: true,
    message: "Verification email sent.",
  });
});
