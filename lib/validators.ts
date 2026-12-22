import { z } from "zod";
import { UPLOAD_PURPOSES } from "@/lib/constants";

/**
 * Removes ASCII control characters in the range \u0000-\u001F.
 */
export function stripControlChars(value: string): string {
  let result = "";
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x1f) {
      result += value[i];
    }
  }
  return result;
}

const cleanString = z.string().transform((value) => stripControlChars(value).trim());

export const emailSchema = z
  .string()
  .transform((value) => stripControlChars(value).trim().toLowerCase())
  .pipe(z.email().max(254));

export const usernameSchema = z
  .string()
  .transform((value) => stripControlChars(value).trim().toLowerCase())
  .pipe(z.string().regex(/^[a-z0-9_]{3,20}$/));

export const passwordSchema = z
  .string()
  .min(8)
  .max(72)
  .regex(/[A-Za-z]/)
  .regex(/[0-9]/);

// Used for login and current-password verification so existing accounts without
// a letter+number combination are not locked out while still enforcing bcrypt's 72-char cap.
export const existingPasswordSchema = z.string().min(8).max(72);

export const displayNameSchema = cleanString.pipe(z.string().min(1).max(40));

export const bioSchema = cleanString.pipe(z.string().max(150));

export const messageTextSchema = cleanString.pipe(z.string().max(2000));

export const otpSchema = cleanString.pipe(z.string().regex(/^\d{6}$/));

export const searchQuerySchema = cleanString.pipe(z.string().min(1).max(30));

export const idSchema = cleanString.pipe(z.string().min(1).max(128));

export const optionalUrlSchema = cleanString.pipe(z.union([z.url().max(2048), z.literal("")]));

export const urlSchema = cleanString.pipe(z.url().max(2048));

export const registerSchema = z.object({
  email: emailSchema,
  username: usernameSchema,
  password: passwordSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: existingPasswordSchema,
});

export const verifyOtpSchema = z.object({
  email: emailSchema,
  otp: otpSchema,
});

export const resendOtpSchema = z.object({
  email: emailSchema,
});

export const resendVerificationSchema = z.object({
  email: emailSchema,
});

export const forgotPasswordSchema = z.object({
  email: emailSchema,
});

export const verifyResetOtpSchema = z.object({
  email: emailSchema,
  otp: otpSchema,
});

export const resetPasswordSchema = z.object({
  email: emailSchema,
  otp: otpSchema,
  newPassword: passwordSchema,
});

export const changePasswordSchema = z.object({
  currentPassword: existingPasswordSchema,
  newPassword: passwordSchema,
});

export const profileUpdateSchema = z.object({
  displayName: cleanString.pipe(z.union([z.string().min(1).max(40), z.literal("")])).optional(),
  bio: bioSchema.optional(),
  profilePic: optionalUrlSchema.optional(),
});

export const friendSendSchema = z.object({
  receiverId: idSchema,
});

export const friendRespondSchema = z.object({
  requestId: idSchema,
  action: z.enum(["accept", "reject"]),
});

export const mediaRefSchema = cleanString.pipe(z.string().min(1).max(2048));

export const messageSendSchema = z
  .object({
    receiverId: idSchema,
    text: messageTextSchema.optional().nullable(),
    fileUrl: cleanString.pipe(z.string().max(2048)).optional().nullable(),
    fileType: cleanString.pipe(z.string().max(64)).optional().nullable(),
  })
  .refine((value) => Boolean(value.text || value.fileUrl), {
    message: "Invalid input",
  });

export const messageSeenParamsSchema = z.object({
  senderId: idSchema,
});

export const storyUploadSchema = z.object({
  mediaUrl: mediaRefSchema,
  mediaType: cleanString.pipe(z.string().min(3).max(64)),
  caption: cleanString.pipe(z.string().max(160)).optional().nullable(),
});

export const uploadPurposeSchema = z.enum(UPLOAD_PURPOSES);

export const uploadRequestSchema = z.object({
  purpose: uploadPurposeSchema,
});

export const blockActionSchema = z.object({
  userId: idSchema,
  action: z.enum(["block", "unblock"]),
});

export const blockQuerySchema = z.object({
  userId: idSchema,
});
