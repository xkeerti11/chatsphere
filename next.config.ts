import type { NextConfig } from "next";

function buildSocketConnectSources(): string[] {
  const rawSocketUrl = process.env.NEXT_PUBLIC_SOCKET_URL?.trim();

  if (!rawSocketUrl) {
    return process.env.NODE_ENV !== "production"
      ? ["http://localhost:3001", "ws://localhost:3001"]
      : [];
  }

  try {
    const parsed = new URL(rawSocketUrl);

    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
      return [parsed.origin, `${wsProtocol}//${parsed.host}`];
    }

    if (parsed.protocol === "wss:" || parsed.protocol === "ws:") {
      const httpProtocol = parsed.protocol === "wss:" ? "https:" : "http:";
      return [`${httpProtocol}//${parsed.host}`, `${parsed.protocol}//${parsed.host}`];
    }

    return [];
  } catch {
    return [];
  }
}

const connectSources = ["'self'", ...buildSocketConnectSources()].join(" ");

const contentSecurityPolicyReportOnly = [
  "default-src 'self'",
  "img-src 'self' data: blob: https://res.cloudinary.com",
  "media-src 'self' blob: https://res.cloudinary.com",
  `connect-src ${connectSources}`,
  "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com",
  "frame-src https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  reactCompiler: true,
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
      },
    ],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "microphone=(self), camera=(), geolocation=()",
          },
          {
            key: "Content-Security-Policy-Report-Only",
            value: contentSecurityPolicyReportOnly,
          },
        ],
      },
    ];
  },
};

export default nextConfig;
