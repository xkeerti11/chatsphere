"use client";

import { create } from "zustand";
import { io, type Socket } from "socket.io-client";
import type { ClientToServerEvents, ServerToClientEvents } from "@/lib/socket-events";
import { STORAGE_KEY, useAuthStore } from "@/stores/useAuthStore";

type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

type SocketState = {
  socket: AppSocket | null;
  isConnected: boolean;
  isConnecting: boolean;
  onlineUserIds: string[];
  initSocket: (userId: string) => void;
  disconnectSocket: () => void;
  connect: (userId: string) => void;
  disconnect: () => void;
};

function getStoredToken(): string | null {
  if (typeof window === "undefined") return null;

  try {
    const directToken = window.localStorage.getItem("token");
    if (directToken && directToken.trim().length > 0) {
      return directToken.trim();
    }

    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as { token?: unknown };
    return typeof parsed?.token === "string" && parsed.token.trim().length > 0
      ? parsed.token.trim()
      : null;
  } catch {
    return null;
  }
}

export const useSocketStore = create<SocketState>((set, get) => {
  const disconnectSocket = () => {
    const socket = get().socket;

    socket?.removeAllListeners();
    socket?.disconnect();

    set({
      socket: null,
      isConnected: false,
      isConnecting: false,
      onlineUserIds: [],
    });
  };

  const initSocket = (userId: string) => {
    const token = getStoredToken();

    if (!token) {
      disconnectSocket();
      return;
    }

    const existingSocket = get().socket;

    if (existingSocket) {
      if (existingSocket.connected) {
        existingSocket.emit("join", { userId });
        return;
      }

      existingSocket.removeAllListeners();
      existingSocket.disconnect();
    }

    const socketUrl =
      process.env.NEXT_PUBLIC_SOCKET_URL?.trim() ||
      (process.env.NODE_ENV !== "production" ? "http://localhost:3001" : "");

    if (!socketUrl) {
      disconnectSocket();
      return;
    }

    const socket = io(socketUrl, {
      auth: { token },
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 1000,
    });

    set({
      socket,
      isConnected: false,
      isConnecting: true,
    });

    socket.on("connect", () => {
      set({ isConnected: true, isConnecting: false });
      socket.emit("join", { userId });
    });

    socket.on("disconnect", () => {
      set({ isConnected: false, isConnecting: false });
    });

    socket.on("connect_error", (error) => {
      set({ isConnected: false, isConnecting: false });

      if (error?.message?.toLowerCase().includes("unauthorized")) {
        disconnectSocket();
        useAuthStore.getState().logout();

        if (typeof window !== "undefined") {
          window.location.assign("/login?expired=true");
        }
      }
    });

    socket.on("presence_snapshot", ({ userIds }: { userIds: string[] }) => {
      set({ onlineUserIds: [...new Set(userIds)] });
    });

    socket.on("user_online", ({ userId: onlineUserId }) => {
      set((state) => ({
        onlineUserIds: state.onlineUserIds.includes(onlineUserId)
          ? state.onlineUserIds
          : [...state.onlineUserIds, onlineUserId],
      }));
    });

    socket.on("user_offline", ({ userId: offlineUserId }) => {
      set((state) => ({
        onlineUserIds: state.onlineUserIds.filter((id) => id !== offlineUserId),
      }));
    });
  };

  return {
    socket: null,
    isConnected: false,
    isConnecting: false,
    onlineUserIds: [],
    initSocket,
    disconnectSocket,
    connect: initSocket,
    disconnect: disconnectSocket,
  };
});
