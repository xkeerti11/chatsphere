const crypto = require("crypto");
const { createServer } = require("http");
const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");

function readRequiredSecret(name) {
  const value = process.env[name];
  if (!value || value.trim().length < 32) {
    throw new Error(`${name} environment variable must be set and at least 32 characters long`);
  }
  return value;
}

const isProduction = process.env.NODE_ENV === "production";
const JWT_SECRET = readRequiredSecret("JWT_SECRET");
const INTERNAL_SECRET = readRequiredSecret("INTERNAL_SECRET");
const CLIENT_URL = process.env.CLIENT_URL ? process.env.CLIENT_URL.trim() : "";

if (isProduction && !CLIENT_URL) {
  throw new Error("CLIENT_URL environment variable must be set in production");
}

const allowedOrigins = CLIENT_URL ? [CLIENT_URL] : [];

const MAX_HTTP_BODY_BYTES = 1e6; // 1MB
const MAX_SIGNAL_BYTES = 20 * 1024; // 20KB
const RATE_LIMIT_MAX_EVENTS = 30;
const RATE_LIMIT_WINDOW_MS = 10_000;

const connectedUsers = new Map();

function sha256(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

function hasValidInternalSecret(request) {
  const headerValue = request.headers["x-internal-secret"];
  if (typeof headerValue !== "string" || headerValue.length === 0) {
    return false;
  }

  return crypto.timingSafeEqual(sha256(headerValue), sha256(INTERNAL_SECRET));
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidSignalPayload(value) {
  if (!isPlainObject(value)) {
    return false;
  }

  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8") < MAX_SIGNAL_BYTES;
  } catch {
    return false;
  }
}

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(body));
}

function readJsonBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    request.on("data", (chunk) => {
      if (settled) return;

      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        settled = true;
        const err = new Error("Payload too large");
        err.statusCode = 413;
        request.destroy();
        reject(err);
        return;
      }

      chunks.push(chunk);
    });

    request.on("end", () => {
      if (settled) return;
      settled = true;

      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error("Invalid JSON");
        err.statusCode = 400;
        reject(err);
      }
    });

    request.on("error", () => {
      if (settled) return;
      settled = true;
      const err = new Error("Request error");
      err.statusCode = 400;
      reject(err);
    });
  });
}

const httpServer = createServer(async (request, response) => {
  let pathname = "/";
  try {
    pathname = new URL(request.url || "/", "http://localhost").pathname;
  } catch {
    sendJson(response, 400, { ok: false, error: "Invalid request" });
    return;
  }

  // Trust-proxy-safe health endpoint: does not trust or expose forwarded IP/host headers.
  if (pathname === "/health") {
    if (request.method === "HEAD") {
      response.writeHead(200, {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end();
      return;
    }

    if (request.method !== "GET") {
      sendJson(response, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    sendJson(response, 200, { ok: true });
    return;
  }

  if (pathname === "/internal/emit-message" && request.method === "POST") {
    if (!hasValidInternalSecret(request)) {
      sendJson(response, 401, { ok: false, error: "Unauthorized" });
      return;
    }

    try {
      const payload = await readJsonBody(request, MAX_HTTP_BODY_BYTES);
      if (!isPlainObject(payload) || !isNonEmptyString(payload.to) || !isPlainObject(payload.message)) {
        sendJson(response, 400, { ok: false, error: "Invalid payload" });
        return;
      }

      const { to, message } = payload;
      const receiverSocketIds = connectedUsers.get(to);

      if (receiverSocketIds && receiverSocketIds.size > 0) {
        const { senderUsername, senderProfilePic, ...messageDto } = message;

        io.to([...receiverSocketIds]).emit("receive_message", messageDto);
        io.to([...receiverSocketIds]).emit("new_notification", {
          type: "message",
          fromUserId: typeof messageDto.senderId === "string" ? messageDto.senderId : "",
          fromUsername: typeof senderUsername === "string" && senderUsername.trim().length > 0
            ? senderUsername
            : "Someone",
          fromProfilePic: typeof senderProfilePic === "string" ? senderProfilePic : null,
          text: typeof messageDto.text === "string" && messageDto.text.length > 0
            ? messageDto.text.substring(0, 50)
            : "Sent you a file",
          timestamp: new Date().toISOString(),
        });
      }

      sendJson(response, 200, { ok: true });
    } catch (error) {
      const statusCode = error && typeof error.statusCode === "number" ? error.statusCode : 500;
      sendJson(response, statusCode, {
        ok: false,
        error: statusCode === 413 ? "Payload too large" : statusCode === 400 ? "Invalid payload" : "Internal server error",
      });
    }
    return;
  }

  if (pathname === "/notify-friend-request" && request.method === "POST") {
    if (!hasValidInternalSecret(request)) {
      sendJson(response, 401, { ok: false, error: "Unauthorized" });
      return;
    }

    try {
      const payload = await readJsonBody(request, MAX_HTTP_BODY_BYTES);
      if (
        !isPlainObject(payload) ||
        !isNonEmptyString(payload.to) ||
        !isPlainObject(payload.from) ||
        !isNonEmptyString(payload.from.id) ||
        !isNonEmptyString(payload.from.username)
      ) {
        sendJson(response, 400, { ok: false, error: "Invalid payload" });
        return;
      }

      const { to, from } = payload;
      const receiverSocketIds = connectedUsers.get(to);

      if (receiverSocketIds && receiverSocketIds.size > 0) {
        io.to([...receiverSocketIds]).emit("new_notification", {
          type: "friend_request",
          fromUserId: from.id,
          fromUsername: from.username,
          fromProfilePic: typeof from.profilePic === "string" ? from.profilePic : null,
          text: `${from.username} sent you a friend request`,
          timestamp: new Date().toISOString(),
        });
      }

      sendJson(response, 200, { ok: true });
    } catch (error) {
      const statusCode = error && typeof error.statusCode === "number" ? error.statusCode : 500;
      sendJson(response, statusCode, {
        ok: false,
        error: statusCode === 413 ? "Payload too large" : statusCode === 400 ? "Invalid payload" : "Internal server error",
      });
    }
    return;
  }

  sendJson(response, 404, { ok: false, error: "Not found" });
});

const io = new Server(httpServer, {
  maxHttpBufferSize: 1e6,
  cors: {
    origin: allowedOrigins,
    methods: ["GET", "POST"],
    credentials: true,
  },
});

io.use((socket, next) => {
  try {
    const auth = socket.handshake.auth;
    const token = auth && typeof auth.token === "string" ? auth.token.trim() : "";

    if (!token) {
      return next(new Error("unauthorized"));
    }

    const decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: ["HS256"],
    });

    if (
      typeof decoded !== "object" ||
      decoded === null ||
      !isNonEmptyString(decoded.userId)
    ) {
      return next(new Error("unauthorized"));
    }

    socket.data.userId = decoded.userId;
    return next();
  } catch {
    return next(new Error("unauthorized"));
  }
});

io.on("connection", (socket) => {
  const authenticatedUserId = socket.data.userId;

  let windowStart = Date.now();
  let eventCount = 0;

  socket.use((_packet, next) => {
    const now = Date.now();
    if (now - windowStart >= RATE_LIMIT_WINDOW_MS) {
      windowStart = now;
      eventCount = 0;
    }

    eventCount += 1;
    if (eventCount > RATE_LIMIT_MAX_EVENTS) {
      socket.disconnect(true);
      return;
    }

    next();
  });

  // Ignore client-supplied userId and always register socket.data.userId.
  socket.on("join", () => {
    if (!isNonEmptyString(authenticatedUserId)) return;

    const userSockets = connectedUsers.get(authenticatedUserId) ?? new Set();
    userSockets.add(socket.id);
    connectedUsers.set(authenticatedUserId, userSockets);

    socket.emit("presence_snapshot", {
      userIds: Array.from(connectedUsers.keys()),
    });

    socket.broadcast.emit("user_online", { userId: authenticatedUserId });
  });

  socket.on("typing", (payload) => {
    if (!isPlainObject(payload) || !isNonEmptyString(payload.to)) return;

    const to = payload.to;
    const from = authenticatedUserId;
    const receiverSocketIds = connectedUsers.get(to);

    if (receiverSocketIds && receiverSocketIds.size > 0) {
      io.to([...receiverSocketIds]).emit("user_typing", {
        from,
        to,
        isTyping: Boolean(payload.isTyping),
      });
    }
  });

  socket.on("seen", (payload) => {
    if (!isPlainObject(payload) || !isNonEmptyString(payload.to)) return;

    const to = payload.to;
    const from = authenticatedUserId;
    const messageId = typeof payload.messageId === "string" ? payload.messageId : undefined;
    const receiverSocketIds = connectedUsers.get(to);

    if (receiverSocketIds && receiverSocketIds.size > 0) {
      io.to([...receiverSocketIds]).emit("message_seen", { to, from, messageId });
    }
  });

  // ─── CALL SIGNALING EVENTS ───────────────────────

  socket.on("call:initiate", (payload) => {
    if (!isPlainObject(payload) || !isNonEmptyString(payload.to)) return;
    if (!isValidSignalPayload(payload.offer)) return;

    const to = payload.to;
    const from = authenticatedUserId;
    const callerName =
      typeof payload.callerName === "string" ? payload.callerName.slice(0, 100) : "Someone";
    const callerPic =
      typeof payload.callerPic === "string" ? payload.callerPic.slice(0, 2048) : undefined;

    const receiverSockets = connectedUsers.get(to);

    if (!receiverSockets || receiverSockets.size === 0) {
      socket.emit("call:unavailable", { userId: to });
      return;
    }

    io.to([...receiverSockets]).emit("call:incoming", {
      from,
      callerName,
      callerPic,
      offer: payload.offer,
    });
  });

  socket.on("call:accept", (payload) => {
    if (!isPlainObject(payload) || !isNonEmptyString(payload.to)) return;
    if (!isValidSignalPayload(payload.answer)) return;

    const sockets = connectedUsers.get(payload.to);
    if (sockets && sockets.size > 0) {
      io.to([...sockets]).emit("call:accepted", { answer: payload.answer });
    }
  });

  socket.on("call:reject", (payload) => {
    if (!isPlainObject(payload) || !isNonEmptyString(payload.to)) return;

    const sockets = connectedUsers.get(payload.to);
    if (sockets && sockets.size > 0) {
      io.to([...sockets]).emit("call:rejected");
    }
  });

  socket.on("call:ice-candidate", (payload) => {
    if (!isPlainObject(payload) || !isNonEmptyString(payload.to)) return;
    if (!isValidSignalPayload(payload.candidate)) return;

    const sockets = connectedUsers.get(payload.to);
    if (sockets && sockets.size > 0) {
      io.to([...sockets]).emit("call:ice-candidate", { candidate: payload.candidate });
    }
  });

  socket.on("call:end", (payload) => {
    if (!isPlainObject(payload) || !isNonEmptyString(payload.to)) return;

    const sockets = connectedUsers.get(payload.to);
    if (sockets && sockets.size > 0) {
      io.to([...sockets]).emit("call:ended");
    }
  });

  // ─────────────────────────────────────────────────

  socket.on("disconnect", () => {
    if (!isNonEmptyString(authenticatedUserId)) return;

    const userSockets = connectedUsers.get(authenticatedUserId);
    if (userSockets) {
      userSockets.delete(socket.id);
      if (userSockets.size === 0) {
        connectedUsers.delete(authenticatedUserId);
        io.emit("user_offline", { userId: authenticatedUserId });
      }
    }
  });
});

const PORT = Number(process.env.SOCKET_PORT || process.env.PORT || 3001);

httpServer.on("error", (error) => {
  if (error && error.code === "EADDRINUSE") {
    console.error(`Socket server could not start because port ${PORT} is already in use.`);
    console.info("If `npm run dev` or `npm run dev:socket` is already running, the socket server is already up.");
    console.info(
      "Otherwise free that port or start this server with `SOCKET_PORT=3002` and update `NEXT_PUBLIC_SOCKET_URL`."
    );
    process.exit(1);
  }

  console.error("Socket server failed to start.");
  process.exit(1);
});

httpServer.listen(PORT, () => {
  console.log(`Socket server running on port ${PORT}`);
});
