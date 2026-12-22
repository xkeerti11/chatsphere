export const PASSWORD_TOO_SHORT_MESSAGE = "ye password small hai";
export const LOGIN_PASSWORD_INCORRECT_MESSAGE = "ye sahi se daal";

export {
  stripControlChars,
  emailSchema,
  usernameSchema,
  passwordSchema,
  existingPasswordSchema,
  displayNameSchema,
  bioSchema,
  messageTextSchema,
  otpSchema,
  searchQuerySchema,
  idSchema,
  registerSchema,
  loginSchema,
  verifyOtpSchema,
  resendOtpSchema,
  resendVerificationSchema,
  forgotPasswordSchema,
  verifyResetOtpSchema,
  resetPasswordSchema,
  changePasswordSchema,
  profileUpdateSchema,
  friendSendSchema,
  friendRespondSchema,
  messageSendSchema,
  messageSeenParamsSchema,
  storyUploadSchema,
  uploadPurposeSchema,
  uploadRequestSchema,
  blockActionSchema,
  blockQuerySchema,
} from "@/lib/validators";

import { z } from "zod";

export const verifySchema = z.object({
  token: z.string().min(16),
});
