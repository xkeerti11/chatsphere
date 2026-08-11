"use client";

import React, { useEffect, useRef } from "react";
import { ArrowLeft, Phone } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { EmptyState } from "@/components/ui/EmptyState";
import { MessageBubble } from "@/components/chat/MessageBubble";
import { MessageInput } from "@/components/chat/MessageInput";
import { IncomingCallPopup } from "@/components/call/IncomingCallPopup";
import { ActiveCallScreen } from "@/components/call/ActiveCallScreen";
import type { CallState } from "@/hooks/useWebRTC";
import type { FriendListItem, MessageDto } from "@/lib/types";

interface ChatWindowProps {
  currentUserId: string;
  selectedFriend: FriendListItem | null;
  onlineUserIds: string[];
  messages: MessageDto[];
  typing: boolean;
  onBack: () => void;
  onSend: (payload: { text?: string; fileUrl?: string; fileType?: string }) => Promise<void>;
  onTypingChange: (isTyping: boolean) => void;
  // Call props from ProtectedShell (single WebRTC instance)
  callState: CallState;
  remoteName: string;
  remotePic?: string;
  incomingCall: {
    from: string;
    callerName: string;
    callerPic?: string;
    offer: RTCSessionDescriptionInit;
  } | null;
  isMuted: boolean;
  callDuration: number;
  remoteAudioRef: React.RefObject<HTMLAudioElement | null>;
  onStartCall: (targetUserId: string, targetName: string, targetPic?: string) => void;
  onAcceptCall: () => void;
  onRejectCall: () => void;
  onEndCall: () => void;
  onToggleMute: () => void;
}

export function ChatWindow({
  currentUserId,
  selectedFriend,
  onlineUserIds,
  messages,
  typing,
  onBack,
  onSend,
  onTypingChange,
  callState,
  remoteName,
  remotePic,
  incomingCall,
  isMuted,
  callDuration,
  remoteAudioRef,
  onStartCall,
  onAcceptCall,
  onRejectCall,
  onEndCall,
  onToggleMute,
}: ChatWindowProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, typing]);

  if (!selectedFriend) {
    return (
      <div className="flex h-full min-h-[18rem] w-full items-center justify-center rounded-2xl border border-[var(--border)] bg-white p-4 sm:rounded-3xl">
        <EmptyState
          title="Pick a conversation"
          description="Select a friend from the list to start chatting."
        />
      </div>
    );
  }

  const isOnline = selectedFriend.isOnline || onlineUserIds.includes(selectedFriend.id);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-white sm:rounded-3xl">
      <div className="sticky top-0 z-10 flex min-w-0 shrink-0 items-center gap-2 border-b border-[var(--border)] bg-white p-2.5 sm:gap-3 sm:p-4">
        <button
          onClick={onBack}
          className="touch-target mr-1 flex shrink-0 items-center justify-center rounded-full bg-[var(--background-soft)] text-[var(--foreground)] md:hidden"
          type="button"
          aria-label="Back to chats"
        >
          <ArrowLeft size={19} />
        </button>
        <Avatar
          name={selectedFriend.displayName ?? selectedFriend.username}
          src={selectedFriend.profilePic}
          size="sm"
          className="h-8 w-8 flex-shrink-0 sm:h-10 sm:w-10"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold sm:text-base">
            {selectedFriend.displayName ?? selectedFriend.username}
          </p>
          <p className="truncate text-xs text-[var(--muted)] sm:text-sm">
            {isOnline ? "Online" : "Last seen recently"}
          </p>
        </div>
        <button
          onClick={() =>
            selectedFriend &&
            onStartCall(
              selectedFriend.id,
              selectedFriend.displayName ?? selectedFriend.username,
              selectedFriend.profilePic ?? undefined,
            )
          }
          disabled={callState !== "idle" || !selectedFriend}
          className="touch-target ml-auto flex shrink-0 items-center justify-center rounded-full p-2 hover:bg-gray-100 
          transition-colors disabled:opacity-40
          text-gray-600 hover:text-green-600
          active:scale-95"
          title="Audio call"
        >
          <Phone size={20} />
        </button>
      </div>

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-3 sm:py-4">
        {messages.map((message) => (
          <MessageBubble key={message.id} currentUserId={currentUserId} message={message} />
        ))}
        {typing ? (
          <div className="flex items-center gap-2 px-4 py-2">
            <div className="flex gap-1">
              <span
                className="h-2 w-2 animate-bounce rounded-full bg-gray-400"
                style={{ animationDelay: "0ms" }}
              />
              <span
                className="h-2 w-2 animate-bounce rounded-full bg-gray-400"
                style={{ animationDelay: "150ms" }}
              />
              <span
                className="h-2 w-2 animate-bounce rounded-full bg-gray-400"
                style={{ animationDelay: "300ms" }}
              />
            </div>
            <span className="text-xs text-gray-400">typing...</span>
          </div>
        ) : null}
      </div>

      <div className="shrink-0 border-t border-[var(--border)] bg-white p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:p-3">
        <MessageInput onSend={onSend} onTypingChange={onTypingChange} />
      </div>

      {/* Incoming call popup — driven by the single ProtectedShell WebRTC instance */}
      {callState === "incoming" && incomingCall && (
        <IncomingCallPopup
          callerName={remoteName}
          callerPic={remotePic}
          onAccept={onAcceptCall}
          onReject={onRejectCall}
        />
      )}

      {/* Active call screen — driven by the single ProtectedShell WebRTC instance */}
      {(callState === "calling" || callState === "connected" || callState === "ended") && (
        <ActiveCallScreen
          callState={callState}
          remoteName={remoteName}
          remotePic={remotePic}
          isMuted={isMuted}
          callDuration={callDuration}
          onMute={onToggleMute}
          onEnd={onEndCall}
          remoteAudioRef={remoteAudioRef}
        />
      )}
    </div>
  );
}
