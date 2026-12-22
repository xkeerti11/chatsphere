import crypto from "node:crypto";
import { v2 as cloudinary, type UploadApiOptions } from "cloudinary";
import { fileTypeFromBuffer } from "file-type";
import {
  CHAT_FILE_TYPES,
  MAX_FILE_SIZE_BYTES,
  MAX_STORY_VIDEO_SIZE_BYTES,
  PROFILE_FILE_TYPES,
  type UploadPurpose,
  STORY_FILE_TYPES,
} from "@/lib/constants";
import { getEnv } from "@/lib/env";
import { buildUploadFolder } from "@/lib/utils";

cloudinary.config({
  cloud_name: getEnv("CLOUDINARY_CLOUD_NAME", "demo"),
  api_key: getEnv("CLOUDINARY_API_KEY", "demo"),
  api_secret: getEnv("CLOUDINARY_API_SECRET", "demo"),
});

export type CloudinaryResourceType = "image" | "video" | "raw";

const IMAGE_ALLOWED_FORMATS = ["jpg", "jpeg", "png", "webp", "gif"];
const VIDEO_ALLOWED_FORMATS = ["mp4"];
const PDF_ALLOWED_FORMATS = ["pdf"];

const DANGEROUS_EXTENSIONS = new Set([
  "svg",
  "svgz",
  "html",
  "htm",
  "xhtml",
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "tsx",
  "php",
  "phtml",
  "asp",
  "aspx",
  "jsp",
  "sh",
  "bash",
  "bat",
  "cmd",
  "ps1",
  "exe",
  "dll",
  "msi",
  "scr",
  "com",
  "vbs",
  "jar",
  "py",
  "rb",
  "pl",
  "xml",
]);

const ALLOWED_EXTENSIONS_BY_MIME: Record<string, string[]> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/webp": ["webp"],
  "image/gif": ["gif"],
  "application/pdf": ["pdf"],
  "video/mp4": ["mp4"],
};

function allowedMimeTypesForPurpose(purpose: UploadPurpose): readonly string[] {
  if (purpose === "chat_attachment") return CHAT_FILE_TYPES;
  if (purpose === "story_media") return STORY_FILE_TYPES;
  return PROFILE_FILE_TYPES;
}

function getResourceTypeForMime(mimeType: string): CloudinaryResourceType {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  return "raw";
}

function getAllowedFormatsForResourceType(resourceType: CloudinaryResourceType): string[] {
  if (resourceType === "image") return IMAGE_ALLOWED_FORMATS;
  if (resourceType === "video") return VIDEO_ALLOWED_FORMATS;
  return PDF_ALLOWED_FORMATS;
}

function detectFileCategory(mimeType: string): "image" | "video" | "pdf" {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  return "pdf";
}

function resourceTypeFromCategoryOrId(
  mediaType: string | null | undefined,
  publicId: string,
): CloudinaryResourceType {
  if (mediaType === "video") return "video";
  if (
    mediaType === "pdf" ||
    mediaType === "document" ||
    publicId.toLowerCase().endsWith(".pdf")
  ) {
    return "raw";
  }
  return "image";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) <= 0x1f) {
      return true;
    }
  }
  return false;
}

export function isFilenameSafe(filename: string): boolean {
  if (!filename || filename.length > 255 || hasControlChars(filename)) {
    return false;
  }

  if (filename.includes("/") || filename.includes("\\") || filename.includes("..")) {
    return false;
  }

  const trimmed = filename.trim();
  if (!trimmed || trimmed.startsWith(".") || trimmed.endsWith(".")) {
    return false;
  }

  const parts = trimmed.split(".");
  // Reject double extensions (e.g. "shell.php.jpg", "doc.html.pdf")
  if (parts.length !== 2) {
    return false;
  }

  const extension = parts[1].toLowerCase();
  if (!extension || DANGEROUS_EXTENSIONS.has(extension)) {
    return false;
  }

  return true;
}

export type ValidatedUpload =
  | {
      ok: true;
      buffer: Buffer;
      mimeType: string;
      fileType: "image" | "video" | "pdf";
      resourceType: CloudinaryResourceType;
      size: number;
    }
  | { ok: false; error: string };

export async function validateUploadFile(
  file: File,
  purpose: UploadPurpose,
): Promise<ValidatedUpload> {
  if (!isFilenameSafe(file.name)) {
    return { ok: false, error: "Invalid file name or extension" };
  }

  const preReadLimit =
    purpose === "story_media" ? MAX_STORY_VIDEO_SIZE_BYTES : MAX_FILE_SIZE_BYTES;

  if (file.size <= 0) {
    return { ok: false, error: "File is empty" };
  }

  if (file.size > preReadLimit) {
    return {
      ok: false,
      error:
        purpose === "story_media"
          ? "File size exceeds 20MB limit"
          : "File size exceeds 5MB limit",
    };
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.byteLength <= 0 || buffer.byteLength > preReadLimit) {
    return { ok: false, error: "File size exceeds allowed limit" };
  }

  // Detect real type strictly from magic bytes; never trust file.type or extension.
  const detected = await fileTypeFromBuffer(buffer);
  if (!detected) {
    return { ok: false, error: "File type not supported" };
  }

  const allowedMimes = allowedMimeTypesForPurpose(purpose);
  if (!allowedMimes.includes(detected.mime)) {
    return { ok: false, error: "File type not supported" };
  }

  const maxSizeForRealType =
    purpose === "story_media" && detected.mime === "video/mp4"
      ? MAX_STORY_VIDEO_SIZE_BYTES
      : MAX_FILE_SIZE_BYTES;

  if (buffer.byteLength > maxSizeForRealType) {
    return {
      ok: false,
      error:
        maxSizeForRealType === MAX_STORY_VIDEO_SIZE_BYTES
          ? "File size exceeds 20MB limit"
          : "File size exceeds 5MB limit",
    };
  }

  const fileExtension = file.name.trim().split(".").pop()?.toLowerCase() ?? "";
  const allowedExtensions = ALLOWED_EXTENSIONS_BY_MIME[detected.mime] ?? [];
  if (!allowedExtensions.includes(fileExtension)) {
    return { ok: false, error: "File extension does not match file content" };
  }

  return {
    ok: true,
    buffer,
    mimeType: detected.mime,
    fileType: detectFileCategory(detected.mime),
    resourceType: getResourceTypeForMime(detected.mime),
    size: buffer.byteLength,
  };
}

export function isAllowedCloudinaryUrl(rawUrl: string): boolean {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();

  if (!cloudName) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") return false;
  if (parsed.hostname !== "res.cloudinary.com") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (parsed.port !== "" && parsed.port !== "443") return false;

  const expectedPrefix = `/${cloudName}/`;
  if (!parsed.pathname.startsWith(expectedPrefix)) return false;

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(parsed.pathname);
  } catch {
    return false;
  }

  if (decodedPathname.includes("..") || decodedPathname.includes("\\")) {
    return false;
  }

  return true;
}

export function extractAuthorizedPublicId(
  value: string,
  expectedFolder: string,
): string | null {
  const trimmed = value.trim();
  if (!trimmed || hasControlChars(trimmed) || trimmed.includes("..") || trimmed.includes("\\")) {
    return null;
  }

  const escapedFolder = escapeRegExp(expectedFolder);
  const publicIdPattern = new RegExp(
    `^${escapedFolder}/[A-Za-z0-9_-]+(?:\\.(?:jpg|jpeg|png|webp|gif|mp4|pdf))?$`,
  );

  if (publicIdPattern.test(trimmed)) {
    return trimmed;
  }

  if (!isAllowedCloudinaryUrl(trimmed)) {
    return null;
  }

  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  if (!cloudName) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    const relativePath = parsed.pathname.slice(`/${cloudName}/`.length);
    const match = relativePath.match(
      new RegExp(
        `^(?:image|video|raw)/authenticated/s--[A-Za-z0-9_-]+--/(?:v\\d+/)?(${escapedFolder}/[A-Za-z0-9_-]+(?:\\.(?:jpg|jpeg|png|webp|gif|mp4|pdf))?)$`,
      ),
    );
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

export function generateSignedDeliveryUrl(
  publicId: string,
  resourceType: CloudinaryResourceType,
): string {
  return cloudinary.url(publicId, {
    type: "authenticated",
    sign_url: true,
    secure: true,
    resource_type: resourceType,
  });
}

export function resolveMediaUrl(
  storedValue: string | null | undefined,
  mediaType?: string | null,
): string | null {
  if (!storedValue) {
    return null;
  }

  // Legacy rows already storing a full public HTTPS/HTTP URL keep working unchanged.
  if (storedValue.startsWith("https://") || storedValue.startsWith("http://")) {
    return storedValue;
  }

  const resourceType = resourceTypeFromCategoryOrId(mediaType, storedValue);
  return generateSignedDeliveryUrl(storedValue, resourceType);
}

export async function uploadFile(args: {
  buffer: Buffer;
  purpose: UploadPurpose;
  mimeType: string;
}) {
  const folder = buildUploadFolder(args.purpose);
  const resourceType = getResourceTypeForMime(args.mimeType);
  const isPrivate = args.purpose === "chat_attachment" || args.purpose === "story_media";
  const randomId = crypto.randomUUID();
  const publicId = resourceType === "raw" ? `${randomId}.pdf` : randomId;

  const uploadOptions: UploadApiOptions = {
    folder,
    public_id: publicId,
    use_filename: false,
    unique_filename: false,
    overwrite: false,
    resource_type: resourceType,
    type: isPrivate ? "authenticated" : "upload",
    allowed_formats: getAllowedFormatsForResourceType(
      resourceType,
    ) as UploadApiOptions["allowed_formats"],
  };

  return new Promise<{
    url: string;
    publicId: string;
    resourceType: CloudinaryResourceType;
    isPrivate: boolean;
  }>((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(uploadOptions, (error, result) => {
      if (error || !result) {
        reject(error ?? new Error("Upload failed"));
        return;
      }

      const deliveredUrl = isPrivate
        ? generateSignedDeliveryUrl(result.public_id, resourceType)
        : result.secure_url;

      resolve({
        url: deliveredUrl,
        publicId: result.public_id,
        resourceType,
        isPrivate,
      });
    });

    stream.end(args.buffer);
  });
}
