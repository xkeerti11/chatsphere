"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Bell, Home, LogOut, MessageCircle, Settings, Sparkles } from "lucide-react";
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { ActiveCallScreen } from "@/components/call/ActiveCallScreen";
import { IncomingCallPopup } from "@/components/call/IncomingCallPopup";
import { useWebRTC, type CallState } from "@/hooks/useWebRTC";
import type { AppNotification, MessageDto } from "@/lib/types";
import { useAuthStore } from "@/stores/useAuthStore";
import { useSocketStore } from "@/stores/useSocketStore";

// ─── Call Context ────────────────────────────────────────────────────────────

export interface CallProps {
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
  startCall: (targetUserId: string, targetName: string, targetPic?: string) => void;
  acceptCall: () => void;
  rejectCall: () => void;
  endCall: () => void;
  toggleMute: () => void;
  unlockAudio: () => void;
}

const CallContext = createContext<CallProps | null>(null);

export function useCallContext(): CallProps {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error("useCallContext must be used inside ProtectedShell");
  return ctx;
}

// ─── Unread helpers (unchanged) ───────────────────────────────────────────────

type UnreadMessageMap = Record<string, number>;

const CHAT_UNREAD_KEY = "chatsphere:unreadMessagesByFriend";
const ACTIVE_CHAT_FRIEND_KEY = "chatsphere:activeChatFriendId";
const CHAT_UNREAD_EVENT = "chatsphere:unreadMessagesChanged";

const navItems = [
  { href: "/", label: "Home", icon: Home },
  { href: "/chat", label: "Chat", icon: MessageCircle },
  { href: "/stories", label: "Stories", icon: Sparkles },
  { href: "/settings", label: "Settings", icon: Settings },
];

function readUnreadMessageMap(): UnreadMessageMap {
  if (typeof window === "undefined") return {};

  try {
    const value = window.localStorage.getItem(CHAT_UNREAD_KEY);
    if (!value) return {};

    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object") return {};

    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        ([, count]) => typeof count === "number" && count > 0,
      ),
    ) as UnreadMessageMap;
  } catch {
    return {};
  }
}

function getUnreadMessageTotal(unreadMap: UnreadMessageMap) {
  return Object.values(unreadMap).reduce((total, count) => total + count, 0);
}

function writeUnreadMessageMap(unreadMap: UnreadMessageMap) {
  if (typeof window === "undefined") return;

  window.localStorage.setItem(CHAT_UNREAD_KEY, JSON.stringify(unreadMap));
  window.dispatchEvent(new CustomEvent(CHAT_UNREAD_EVENT, { detail: unreadMap }));
}

function getActiveChatFriendId() {
  if (typeof window === "undefined") return null;

  const urlFriendId = new URLSearchParams(window.location.search).get("friend");
  return urlFriendId ?? window.localStorage.getItem(ACTIVE_CHAT_FRIEND_KEY);
}

function checkTokenExpiry() {
  if (typeof window === "undefined") return false;

  const token = window.localStorage.getItem("token");
  if (!token) return false;

  try {
    const base64Url = token.split(".")[1];
    const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(window.atob(base64)) as { exp?: number };

    if (!payload.exp) {
      window.localStorage.removeItem("token");
      window.localStorage.removeItem("user");
      return false;
    }

    const expiryTime = payload.exp * 1000;
    const now = Date.now();

    if (now > expiryTime) {
      window.localStorage.removeItem("token");
      window.localStorage.removeItem("user");
      return false;
    }

    return true;
  } catch {
    window.localStorage.removeItem("token");
    window.localStorage.removeItem("user");
    return false;
  }
}

// ─── ProtectedShell ───────────────────────────────────────────────────────────

export function ProtectedShell({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const hydrated = useAuthStore((state: ReturnType<typeof useAuthStore.getState>) => state.hydrated);
  const user = useAuthStore((state: ReturnType<typeof useAuthStore.getState>) => state.user);
  const logout = useAuthStore((state: ReturnType<typeof useAuthStore.getState>) => state.logout);
  const socket = useSocketStore((state: ReturnType<typeof useSocketStore.getState>) => state.socket);
  const initSocket = useSocketStore((state: ReturnType<typeof useSocketStore.getState>) => state.initSocket);

  // ── Single WebRTC instance ──────────────────────────────────────────────────
  const {
    callState: globalCallState,
    remoteName: globalRemoteName,
    remotePic: globalRemotePic,
    incomingCall: globalIncomingCall,
    isMuted: globalIsMuted,
    callDuration: globalCallDuration,
    remoteAudioRef: globalRemoteAudioRef,
    startCall: startGlobalCall,
    acceptCall: acceptGlobalCall,
    rejectCall: rejectGlobalCall,
    endCall: endGlobalCall,
    toggleMute: toggleGlobalMute,
    unlockAudio: unlockGlobalAudio,
    handleIncomingCall: handleGlobalIncomingCall,
    handleCallAccepted,
    handleCallRejected,
    handleCallEnded: handleGlobalCallEnded,
    handleIceCandidate: handleGlobalIceCandidate,
    handleUnavailable,
  } = useWebRTC({
    socket,
    currentUserId: user?.id ?? "",
    currentUserName: user?.displayName ?? user?.username ?? "",
    currentUserPic: user?.profilePic ?? undefined,
  });

  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [showNotifications, setShowNotifications] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [, setUnreadMap] = useState<UnreadMessageMap>(() => readUnreadMessageMap());
  const [totalUnreadMessages, setTotalUnreadMessages] = useState(() =>
    getUnreadMessageTotal(readUnreadMessageMap()),
  );
  const notifRef = useRef<HTMLDivElement>(null);

  // ── Auth / redirect ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!hydrated) {
      return;
    }

    const hasToken = typeof window !== "undefined" && Boolean(window.localStorage.getItem("token"));
    const isValid = checkTokenExpiry();

    if (hasToken && !isValid) {
      logout();
      router.push("/login?expired=true");
      return;
    }

    if (hydrated && !user) {
      router.replace("/login");
    }
  }, [hydrated, logout, router, user]);

  // ── Socket init ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (hydrated && user?.id) {
      initSocket(user.id);
    }
  }, [hydrated, user?.id, initSocket]);

  // ── Socket event listeners (ALL call events live here now) ─────────────────
  useEffect(() => {
    if (!socket) {
      return;
    }

    const handleNotification = (notification: AppNotification) => {
      setNotifications((prev: AppNotification[]) => [notification, ...prev].slice(0, 20));
      setUnreadCount((prev: number) => prev + 1);

      if ((notification.type as string) === "friend_request") {
        toast(`${notification.fromUsername} sent you a friend request`, {
          icon: "\u{1F465}",
          duration: 4000,
        });
      }
    };

    const handleReceiveMessage = (message: MessageDto) => {
      const isOnChatPage = window.location.pathname === "/chat";
      const activeFriendId = getActiveChatFriendId();

      if (!isOnChatPage || activeFriendId !== message.senderId) {
        setUnreadMap((prev: UnreadMessageMap) => {
          const next = {
            ...prev,
            [message.senderId]: (prev[message.senderId] ?? 0) + 1,
          };

          writeUnreadMessageMap(next);
          return next;
        });
        setTotalUnreadMessages((prev: number) => prev + 1);
      }
    };

    // All call events handled by the single useWebRTC instance
    const handleIncomingCallGlobal = (data: {
      from: string;
      callerName: string;
      callerPic?: string;
      offer: RTCSessionDescriptionInit;
    }) => {
      console.log("Global incoming call:", data);
      handleGlobalIncomingCall(data);
    };

    socket.on("new_notification", handleNotification);
    socket.on("receive_message", handleReceiveMessage);
    socket.on("call:incoming", handleIncomingCallGlobal);
    socket.on("call:accepted", handleCallAccepted);
    socket.on("call:rejected", handleCallRejected);
    socket.on("call:ended", handleGlobalCallEnded);
    socket.on("call:ice-candidate", handleGlobalIceCandidate);
    socket.on("call:unavailable", handleUnavailable);

    return () => {
      socket.off("new_notification", handleNotification);
      socket.off("receive_message", handleReceiveMessage);
      socket.off("call:incoming", handleIncomingCallGlobal);
      socket.off("call:accepted", handleCallAccepted);
      socket.off("call:rejected", handleCallRejected);
      socket.off("call:ended", handleGlobalCallEnded);
      socket.off("call:ice-candidate", handleGlobalIceCandidate);
      socket.off("call:unavailable", handleUnavailable);
    };
  }, [
    socket,
    handleGlobalIncomingCall,
    handleCallAccepted,
    handleCallRejected,
    handleGlobalCallEnded,
    handleGlobalIceCandidate,
    handleUnavailable,
  ]);

  // ── Unread sync ────────────────────────────────────────────────────────────
  useEffect(() => {
    const handleUnreadChanged = (event: Event) => {
      const nextUnreadMap = (event as CustomEvent<UnreadMessageMap>).detail;
      setUnreadMap(nextUnreadMap ?? readUnreadMessageMap());
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === CHAT_UNREAD_KEY) {
        setUnreadMap(readUnreadMessageMap());
      }
    };

    window.addEventListener(CHAT_UNREAD_EVENT, handleUnreadChanged);
    window.addEventListener("storage", handleStorage);

    return () => {
      window.removeEventListener(CHAT_UNREAD_EVENT, handleUnreadChanged);
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  // ── Notification popover outside-click ────────────────────────────────────
  useEffect(() => {
    const handleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement;

      if (
        notifRef.current &&
        !notifRef.current.contains(target) &&
        !target.closest("[data-notification-toggle='true']")
      ) {
        setShowNotifications(false);
      }
    };

    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  // ── Loading state ──────────────────────────────────────────────────────────
  if (!hydrated || !user) {
    return (
      <div className="flex min-h-dvh items-center justify-center overflow-hidden bg-gray-50 p-4 sm:p-6">
        <div className="app-card w-full max-w-md rounded-3xl p-5 text-center sm:p-8">
          <p className="font-display text-lg font-semibold sm:text-xl">Loading ChatSphere</p>
          <p className="mt-2 text-sm text-[var(--muted)] sm:text-base">
            Preparing your conversations and stories.
          </p>
        </div>
      </div>
    );
  }

  // ── Call context value (single source of truth) ────────────────────────────
  const callContextValue: CallProps = {
    callState: globalCallState,
    remoteName: globalRemoteName,
    remotePic: globalRemotePic,
    incomingCall: globalIncomingCall,
    isMuted: globalIsMuted,
    callDuration: globalCallDuration,
    remoteAudioRef: globalRemoteAudioRef,
    startCall: startGlobalCall,
    acceptCall: acceptGlobalCall,
    rejectCall: rejectGlobalCall,
    endCall: endGlobalCall,
    toggleMute: toggleGlobalMute,
    unlockAudio: unlockGlobalAudio,
  };

  return (
    <CallContext.Provider value={callContextValue}>
      <audio ref={globalRemoteAudioRef} autoPlay playsInline className="hidden" />
      <div className="flex h-dvh min-w-0 overflow-hidden bg-gray-50">
        <aside className="hidden h-full w-64 flex-shrink-0 flex-col overflow-y-auto border-r bg-white p-3 md:flex lg:w-72 lg:p-4">
          <div className="gradient-brand rounded-3xl p-4 text-white lg:p-5">
            <p className="font-display text-xl font-bold lg:text-2xl">ChatSphere</p>
            <p className="mt-1 text-xs text-white/80 sm:text-sm">Connect. Chat. Share.</p>
            <div className="mt-5 flex items-center gap-3 rounded-2xl bg-white/12 p-3">
              <Avatar
                name={user.displayName ?? user.username}
                size="lg"
                src={user.profilePic}
                className="h-12 w-12 shrink-0 lg:h-14 lg:w-14"
              />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold sm:text-base">
                  {user.displayName ?? user.username}
                </p>
                <p className="truncate text-xs text-white/80 sm:text-sm">@{user.username}</p>
              </div>
            </div>
          </div>

          <nav className="mt-4 flex flex-1 flex-col gap-2 overflow-y-auto">
            {navItems.map(({ href, label, icon: Icon }) => {
              const active = pathname === href;
              return (
                <Link
                  key={href}
                  href={href}
                  onClick={href === "/chat" ? () => setTotalUnreadMessages(0) : undefined}
                  className={`flex min-h-[44px] items-center gap-3 rounded-2xl px-4 py-3 text-sm font-medium transition sm:text-base ${
                    active
                      ? "bg-[var(--brand-soft)] text-[var(--brand)]"
                      : "text-[var(--muted)] hover:bg-white hover:text-[var(--foreground)]"
                  }`}
                >
                  <div className="relative">
                    <Icon size={20} className="shrink-0" />
                    {href === "/chat" && totalUnreadMessages > 0 && (
                      <span className="absolute -right-2 -top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-blue-500 px-1 text-[10px] font-medium text-white">
                        {totalUnreadMessages > 99 ? "99+" : totalUnreadMessages}
                      </span>
                    )}
                  </div>
                  <span className="truncate">{label}</span>
                </Link>
              );
            })}
          </nav>

          <div className="mt-4">
            <Button
              variant="danger"
              className="min-h-[44px] w-full justify-center"
              onClick={() => {
                logout();
                router.replace("/login");
              }}
            >
              <LogOut size={18} className="shrink-0" />
              Logout
            </Button>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-hidden">
            <main className="flex h-full min-h-0 flex-col overflow-hidden bg-white md:m-4 md:rounded-3xl md:border md:border-[var(--border)] md:bg-[var(--surface)] md:shadow-[var(--shadow)] lg:m-6">
              <header className="shrink-0 border-b border-[var(--border)] bg-white/90 px-3 py-3 backdrop-blur sm:px-4 sm:py-4 lg:px-6">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-display text-lg font-bold sm:text-xl lg:text-2xl">{title}</p>
                    <p className="hidden text-xs text-[var(--muted)] min-[380px]:block sm:text-sm">
                      Real-time conversations with your circle.
                    </p>
                  </div>
                  <div className="hidden items-center md:flex">
                    <button
                      data-notification-toggle="true"
                      onClick={() => {
                        setShowNotifications(!showNotifications);
                        setUnreadCount(0);
                      }}
                      className="relative rounded-full p-2 transition-colors hover:bg-gray-100"
                    >
                      <Bell className="h-5 w-5 text-gray-600" />
                      {unreadCount > 0 && (
                        <span className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-red-500 text-xs font-medium text-white">
                          {unreadCount > 9 ? "9+" : unreadCount}
                        </span>
                      )}
                    </button>
                  </div>
                  <div className="flex items-center md:hidden">
                    <Avatar
                      name={user.displayName ?? user.username}
                      size="sm"
                      src={user.profilePic}
                      className="h-10 w-10 shrink-0"
                    />
                  </div>
                </div>
              </header>
              <div className="min-h-0 flex-1 overflow-y-auto app-bottom-nav-offset">{children}</div>
            </main>
          </div>
        </div>

        {/* Incoming call popup — shown on ANY page when not already in a call */}
        {globalCallState === "incoming" && (
          <IncomingCallPopup
            callerName={globalRemoteName}
            callerPic={globalRemotePic}
            onAccept={() => {
              unlockGlobalAudio();
              void acceptGlobalCall();
              if (pathname !== "/chat") {
                router.push("/chat");
              }
            }}
            onReject={rejectGlobalCall}
          />
        )}

        {/* Active call screen — shown globally */}
        {(globalCallState === "calling" ||
          globalCallState === "connected" ||
          globalCallState === "ended") && (
          <ActiveCallScreen
            callState={globalCallState}
            remoteName={globalRemoteName}
            remotePic={globalRemotePic}
            isMuted={globalIsMuted}
            callDuration={globalCallDuration}
            onMute={toggleGlobalMute}
            onEnd={endGlobalCall}
            remoteAudioRef={globalRemoteAudioRef}
          />
        )}

        {showNotifications && (
          <div
            ref={notifRef}
            className="fixed inset-x-3 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-50 max-h-[min(24rem,calc(100dvh-7rem))] overflow-y-auto rounded-2xl border bg-white shadow-xl sm:inset-x-6 md:inset-x-auto md:bottom-auto md:right-10 md:top-24 md:w-80"
          >
            <div className="flex items-center justify-between border-b px-4 py-3">
              <h3 className="text-sm font-semibold">Notifications</h3>
              {notifications.length > 0 && (
                <button
                  onClick={() => setNotifications([])}
                  className="text-xs text-gray-400 hover:text-gray-600"
                >
                  Clear all
                </button>
              )}
            </div>

            {notifications.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-gray-400">No notifications yet</div>
            ) : (
              notifications.map((notif: AppNotification, index: number) => (
                <div
                  key={`${notif.timestamp}-${notif.fromUserId}-${index}`}
                  onClick={() => {
                    setShowNotifications(false);
                    setTotalUnreadMessages(0);
                    router.push("/chat");
                  }}
                  className="flex min-w-0 cursor-pointer items-start gap-3 border-b px-4 py-3 transition-colors hover:bg-gray-50 last:border-b-0"
                >
                  <Avatar
                    name={notif.fromUsername || "Someone"}
                    src={notif.fromProfilePic}
                    size="sm"
                    className="h-9 w-9 shrink-0"
                  />

                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-gray-900">{notif.fromUsername}</p>
                    <p className="mt-0.5 truncate text-xs text-gray-500">{notif.text}</p>
                    <p className="mt-1 text-xs text-gray-400">
                      {new Date(notif.timestamp).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </p>
                  </div>

                  <span className="mt-1 flex-shrink-0 text-sm">
                    {(notif.type as string) === "friend_request" ? "\u{1F465}" : "\u{1F4AC}"}
                  </span>
                </div>
              ))
            )}
          </div>
        )}

        <nav className="pb-safe fixed bottom-0 left-0 right-0 z-50 flex border-t bg-white/95 shadow-[0_-12px_30px_rgba(15,23,42,0.08)] backdrop-blur md:hidden">
          <Link
            href="/"
            aria-label="Home"
            className={`flex min-h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-1 py-2 transition ${
              pathname === "/" ? "bg-[var(--brand-soft)] text-[var(--brand)]" : "text-[var(--muted)]"
            }`}
          >
            <Home size={24} className="h-6 w-6 shrink-0" />
            <span className="text-[10px] sm:text-xs">Home</span>
          </Link>
          <button
            type="button"
            aria-label="Chat"
            onClick={() => {
              setTotalUnreadMessages(0);
              router.push("/chat");
            }}
            className={`relative flex min-h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-1 py-2 transition ${
              pathname === "/chat" ? "bg-[var(--brand-soft)] text-[var(--brand)]" : "text-[var(--muted)]"
            }`}
          >
            <div className="relative">
              <MessageCircle size={24} className="h-6 w-6 shrink-0" />
              {totalUnreadMessages > 0 && (
                <span className="absolute -right-2 -top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-blue-500 px-1 text-[10px] font-medium text-white">
                  {totalUnreadMessages > 99 ? "99+" : totalUnreadMessages}
                </span>
              )}
            </div>
            <span className="text-[10px] sm:text-xs">Chat</span>
          </button>
          <button
            data-notification-toggle="true"
            type="button"
            onClick={() => {
              setShowNotifications(!showNotifications);
              setUnreadCount(0);
            }}
            className="relative flex min-h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-1 py-2 text-[var(--muted)] transition"
          >
            <Bell size={24} className="h-6 w-6 shrink-0" />
            {unreadCount > 0 && (
              <span className="absolute right-[calc(50%-22px)] top-1 flex h-5 w-5 items-center justify-center rounded-full bg-red-500 text-xs font-medium text-white">
                {unreadCount > 9 ? "9+" : unreadCount}
              </span>
            )}
            <span className="text-[10px] sm:text-xs">Alerts</span>
          </button>
          <Link
            href="/stories"
            aria-label="Stories"
            className={`flex min-h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-1 py-2 transition ${
              pathname === "/stories"
                ? "bg-[var(--brand-soft)] text-[var(--brand)]"
                : "text-[var(--muted)]"
            }`}
          >
            <Sparkles size={24} className="h-6 w-6 shrink-0" />
            <span className="text-[10px] sm:text-xs">Stories</span>
          </Link>
          <Link
            href="/settings"
            aria-label="Settings"
            className={`flex min-h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-1 py-2 transition ${
              pathname === "/settings"
                ? "bg-[var(--brand-soft)] text-[var(--brand)]"
                : "text-[var(--muted)]"
            }`}
          >
            <Settings size={24} className="h-6 w-6 shrink-0" />
            <span className="text-[10px] sm:text-xs">Settings</span>
          </Link>
        </nav>
      </div>
    </CallContext.Provider>
  );
}
