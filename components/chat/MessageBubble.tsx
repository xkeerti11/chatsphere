"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { cn, formatRelativeTime } from "@/lib/utils";
import type { MessageDto } from "@/lib/types";

export function MessageBubble({
  message,
  currentUserId,
}: {
  message: MessageDto;
  currentUserId: string;
  key?: React.Key;
}) {
  const own = message.senderId === currentUserId;
  const imageUrl = message.fileType === "image" ? (message.fileUrl ?? undefined) : undefined;
  const documentUrl =
    message.fileType === "pdf" || message.fileType === "document"
      ? (message.fileUrl ?? undefined)
      : undefined;
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLightboxImage(null);
      }
    };

    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  useEffect(() => {
    document.body.style.overflow = lightboxImage ? "hidden" : "";

    return () => {
      document.body.style.overflow = "";
    };
  }, [lightboxImage]);

  return (
    <>
      <div className={cn("flex w-full min-w-0 px-3 py-1 sm:px-4", own ? "justify-end" : "justify-start")}>
        <div
          className={cn(
            "min-w-0 max-w-[86%] rounded-2xl px-3 py-2 shadow-sm sm:max-w-[70%] sm:px-4 sm:py-2.5 md:max-w-[58%]",
            own ? "bg-[var(--brand)] text-white" : "bg-white text-[var(--foreground)]",
          )}
        >
          {message.text ? <p className="whitespace-pre-wrap break-words text-sm sm:text-base">{message.text}</p> : null}
          {imageUrl ? (
            <div
              className={cn(message.text ? "mt-3" : "")}
              onClick={() => setLightboxImage(imageUrl)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setLightboxImage(imageUrl);
                }
              }}
              role="button"
              tabIndex={0}
            >
              <Image
                src={imageUrl}
                alt="Chat attachment"
                width={192}
                height={192}
                sizes="(max-width: 640px) 160px, 192px"
                className="h-36 w-36 cursor-pointer rounded-xl object-cover transition-opacity hover:opacity-90 min-[380px]:h-40 min-[380px]:w-40 sm:h-48 sm:w-48"
              />
            </div>
          ) : null}
          {documentUrl ? (
            <a
              href={documentUrl}
              target="_blank"
              download
              rel="noreferrer"
              className={cn(
                "inline-flex min-h-[44px] max-w-full items-center rounded-xl border px-3 py-2 text-sm font-medium underline-offset-2 hover:underline sm:text-base",
                own
                  ? "border-white/20 bg-white/10 text-white"
                  : "border-black/10 bg-black/5 text-[var(--foreground)]",
                message.text ? "mt-3" : "",
              )}
            >
              <span className="truncate">{message.fileType === "pdf" ? "Download PDF" : "Download Document"}</span>
            </a>
          ) : null}
          <div
            className={cn(
              "mt-1 flex items-center gap-1 text-[10px] sm:text-xs",
              own ? "text-white" : "text-[var(--muted)]",
            )}
          >
            <span className="opacity-60">{formatRelativeTime(message.createdAt)}</span>
            {own ? (
              <span
                className="ml-1 flex-shrink-0 text-xs"
                style={{ color: message.isRead ? "#6C63FF" : "#9CA3AF" }}
              >
                {"\u2713\u2713"}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {lightboxImage ? (
        <div
          className="fixed inset-0 z-50 flex h-dvh items-center justify-center bg-black/80 p-3 sm:p-4"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="relative max-h-[92dvh] max-w-[94vw]"
            onClick={(event) => event.stopPropagation()}
          >
            <Image
              src={lightboxImage}
              alt="Full size"
              width={1600}
              height={1600}
              sizes="90vw"
              className="max-h-[92dvh] max-w-full rounded-xl object-contain"
            />
            <button
              type="button"
              onClick={() => setLightboxImage(null)}
              className="absolute right-2 top-2 flex h-11 w-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-white/20 text-lg font-bold text-white transition-colors hover:bg-white/40"
            >
              X
            </button>
            <a
              href={lightboxImage}
              download
              target="_blank"
              rel="noreferrer"
              onClick={(event) => event.stopPropagation()}
              className="absolute bottom-2 right-2 inline-flex min-h-[44px] items-center rounded-full bg-white/20 px-4 py-2 text-sm text-white transition-colors hover:bg-white/40"
            >
              Download
            </a>
          </div>
        </div>
      ) : null}
    </>
  );
}
