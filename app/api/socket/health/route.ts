import { NextResponse } from "next/server";
import { withAuth } from "@/lib/middleware";

export const runtime = "nodejs";

export const GET = withAuth(async () => {
  const socketUrl = (
    process.env.SOCKET_URL ||
    process.env.NEXT_PUBLIC_SOCKET_URL ||
    (process.env.NODE_ENV !== "production" ? "http://localhost:3001" : "")
  ).replace(/\/+$/, "");

  if (!socketUrl) {
    return NextResponse.json({
      available: false,
    });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2000);

  try {
    const response = await fetch(`${socketUrl}/health`, {
      cache: "no-store",
      signal: controller.signal,
    });

    return NextResponse.json({
      available: response.ok,
    });
  } catch {
    return NextResponse.json({
      available: false,
    });
  } finally {
    clearTimeout(timeout);
  }
});
