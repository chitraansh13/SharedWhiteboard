const path = require("path");
const http = require("http");
const express = require("express");
const { WebSocketServer } = require("ws");

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const PORT = Number(process.env.PORT || 8080);
const replicaUrls = (process.env.REPLICA_URLS || "http://127.0.0.1:5001,http://127.0.0.1:5002,http://127.0.0.1:5003")
  .split(",")
  .map((url) => url.trim())
  .filter(Boolean);

const clients = new Set();
let activeLeaderUrl = null;
let clusterState = [];
let latestCommitIndex = -1;

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.resolve(__dirname, "../frontend")));

function log(message, extra = {}) {
  const details = Object.keys(extra).length ? ` ${JSON.stringify(extra)}` : "";
  console.log(`[gateway] ${message}${details}`);
}

function sendTo(socket, message) {
  if (socket.readyState === 1) {
    socket.send(JSON.stringify(message));
  }
}

function broadcast(message) {
  for (const client of clients) {
    sendTo(client, message);
  }
}

function getUsers() {
  return [...clients]
    .filter((client) => client.userName)
    .map((client) => ({
      sessionId: client.sessionId,
      name: client.userName,
      color: client.userColor || "#7bdff2",
      joinedAt: client.joinedAt,
    }));
}

function broadcastUsers() {
  broadcast({
    type: "presence",
    users: getUsers(),
  });
}

async function safeJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  return {
    ok: response.ok,
    status: response.status,
    data: text ? JSON.parse(text) : {},
  };
}

async function discoverLeader() {
  const states = await Promise.allSettled(
    replicaUrls.map(async (url) => {
      const result = await safeJson(`${url}/state`);
      return { url, state: result.data };
    })
  );

  clusterState = states
    .filter((result) => result.status === "fulfilled")
    .map((result) => result.value);

  const leaders = clusterState
    .filter((node) => node.state.role === "leader")
    .sort((left, right) => right.state.term - left.state.term);

  const nextLeader = leaders[0]?.url || null;
  if (nextLeader !== activeLeaderUrl) {
    activeLeaderUrl = nextLeader;
    latestCommitIndex = -1;
    log("Leader updated", { leaderUrl: activeLeaderUrl, leaderId: leaders[0]?.state.nodeId || null });
    broadcast({
      type: "cluster",
      nodes: clusterState,
      leaderUrl: activeLeaderUrl,
      changedAt: new Date().toISOString(),
    });
  }

  return activeLeaderUrl;
}

async function fetchBoardState() {
  const leaderUrl = activeLeaderUrl || (await discoverLeader());
  if (!leaderUrl) {
    return { ok: false, status: 503, data: {} };
  }

  return safeJson(`${leaderUrl}/board-state`);
}

async function syncBoardState() {
  try {
    const response = await fetchBoardState();
    if (!response.ok) {
      return;
    }

    if (response.data.commitIndex !== latestCommitIndex) {
      latestCommitIndex = response.data.commitIndex;
      broadcast({
        type: "board-sync",
        entries: response.data.entries,
        commitIndex: response.data.commitIndex,
        leaderId: response.data.leaderId,
        term: response.data.term,
      });
    }
  } catch (error) {
    log("Board sync failed", { error: error.message });
  }
}

async function forwardStroke(stroke) {
  let leaderUrl = activeLeaderUrl || (await discoverLeader());
  if (!leaderUrl) {
    throw new Error("No leader available");
  }

  let response = await safeJson(`${leaderUrl}/client/stroke`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ stroke }),
  });

  if (response.status === 409) {
    await discoverLeader();
    leaderUrl = activeLeaderUrl;
    if (!leaderUrl) {
      throw new Error("Leader changed and no replacement was found");
    }

    response = await safeJson(`${leaderUrl}/client/stroke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stroke }),
    });
  }

  if (!response.ok || !response.data.ok) {
    throw new Error(response.data.error || "Replication failed");
  }

  latestCommitIndex = response.data.commitIndex;
  return response.data;
}

app.get("/api/health", async (_req, res) => {
  await discoverLeader().catch(() => {});
  res.json({ ok: true, leaderUrl: activeLeaderUrl, nodes: clusterState });
});

app.get("/api/cluster", async (_req, res) => {
  await discoverLeader().catch(() => {});
  res.json({ leaderUrl: activeLeaderUrl, nodes: clusterState });
});

app.get("*", (_req, res) => {
  res.sendFile(path.resolve(__dirname, "../frontend/index.html"));
});

wss.on("connection", async (socket) => {
  socket.sessionId = `client-${Math.random().toString(16).slice(2, 8)}`;
  socket.joinedAt = new Date().toISOString();
  socket.userName = null;
  socket.userColor = "#7bdff2";
  clients.add(socket);

  sendTo(socket, {
    type: "welcome",
    sessionId: socket.sessionId,
    connectedAt: socket.joinedAt,
  });

  await discoverLeader().catch(() => {});
  const boardState = await fetchBoardState().catch(() => ({ ok: false, data: {} }));

  sendTo(socket, {
    type: "cluster",
    nodes: clusterState,
    leaderUrl: activeLeaderUrl,
    changedAt: new Date().toISOString(),
  });

  sendTo(socket, {
    type: "presence",
    users: getUsers(),
  });

  if (boardState.ok) {
    sendTo(socket, {
      type: "board-sync",
      entries: boardState.data.entries,
      commitIndex: boardState.data.commitIndex,
      leaderId: boardState.data.leaderId,
      term: boardState.data.term,
    });
  }

  socket.on("message", async (raw) => {
    try {
      const message = JSON.parse(raw.toString());

      if (message.type === "join") {
        socket.userName = String(message.payload?.name || "Guest").slice(0, 24).trim() || "Guest";
        socket.userColor = message.payload?.color || socket.userColor;
        broadcastUsers();
        broadcast({
          type: "cursor-update",
          sessionId: socket.sessionId,
          name: socket.userName,
          color: socket.userColor,
          pointer: null,
        });
        return;
      }

      if (message.type === "cursor") {
        if (!socket.userName) {
          return;
        }
        if (message.payload?.color) {
          socket.userColor = message.payload.color;
        }
        broadcast({
          type: "cursor-update",
          sessionId: socket.sessionId,
          name: socket.userName,
          color: socket.userColor,
          pointer: message.payload?.pointer || null,
        });
        broadcastUsers();
        return;
      }

      if (message.type !== "stroke" && message.type !== "clear-board") {
        return;
      }

      const result = await forwardStroke({
        ...message.payload,
        type: message.type === "clear-board" ? "clear" : "draw",
        senderId: socket.sessionId,
        senderName: socket.userName || "Guest",
        senderColor: socket.userColor,
      });

      broadcast({
        type: "stroke-committed",
        entry: result.entry,
        commitIndex: result.commitIndex,
      });
    } catch (error) {
      sendTo(socket, { type: "error", message: error.message });
    }
  });

  socket.on("close", () => {
    clients.delete(socket);
    broadcast({
      type: "cursor-remove",
      sessionId: socket.sessionId,
    });
    broadcastUsers();
  });
});

setInterval(() => {
  discoverLeader()
    .then(syncBoardState)
    .catch((error) => log("Leader refresh failed", { error: error.message }));
}, 500);

server.listen(PORT, () => {
  log("Gateway listening", { port: PORT, replicas: replicaUrls });
});
