const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export async function verifyCaptcha(token: unknown, ip?: string): Promise<boolean> {
  const secretKey = process.env.TURNSTILE_SECRET_KEY?.trim();

  if (!secretKey) {
    console.error("Captcha verification failed: TURNSTILE_SECRET_KEY is not configured");
    return false;
  }

  if (typeof token !== "string" || token.trim().length === 0) {
    return false;
  }

  try {
    const formData = new URLSearchParams();
    formData.set("secret", secretKey);
    formData.set("response", token.trim());

    if (ip && ip !== "unknown") {
      formData.set("remoteip", ip);
    }

    const response = await fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: formData.toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      return false;
    }

    const data = (await response.json()) as { success?: unknown };
    return data?.success === true;
  } catch {
    console.error("Captcha verification request failed");
    return false;
  }
}
