import jwt, { type SignOptions } from "jsonwebtoken";
import { getEnv } from "@/lib/env";

function readJwtSecret(): string {
  const secret = process.env.JWT_SECRET;

  if (!secret || secret.trim().length < 32) {
    throw new Error("JWT_SECRET environment variable must be set and at least 32 characters long");
  }

  return secret;
}

const JWT_SECRET = readJwtSecret();
const JWT_EXPIRES_IN = () => getEnv("JWT_EXPIRES_IN", "7d");

export type JwtPayload = {
  userId: string;
  createdAt: number;
  exp?: number;
  iat?: number;
};

export function generateToken(userId: string) {
  return jwt.sign({ userId, createdAt: Date.now() }, JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: JWT_EXPIRES_IN() as SignOptions["expiresIn"],
  });
}

export function verifyToken(token: string): JwtPayload | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: ["HS256"],
    });

    if (
      typeof decoded !== "object" ||
      decoded === null ||
      typeof decoded.userId !== "string" ||
      decoded.userId.trim().length === 0
    ) {
      return null;
    }

    return decoded as JwtPayload;
  } catch {
    return null;
  }
}
