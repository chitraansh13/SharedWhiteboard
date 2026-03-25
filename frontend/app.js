const palette = ["#102542", "#f25f5c", "#247ba0", "#70c1b3", "#ffbf69", "#7a5cff", "#1f7a8c", "#2d3142"];
const state = {
  ws: null,
  sessionId: null,
  name: null,
  users: [],
  cursors: new Map(),
  entries: [],
  color: palette[0],
  size: 6,
  tool: "brush",
  drawing: false,
  lastPoint: null,
  lastSentAt: 0,
  lastCursorSentAt: 0,
};

const canvas = document.getElementById("board");
const context = canvas.getContext("2d");
const leaderLabel = document.getElementById("leaderLabel");
const termLabel = document.getElementById("termLabel");
const sessionLabel = document.getElementById("sessionLabel");
const commitLabel = document.getElementById("commitLabel");
const sizeRange = document.getElementById("sizeRange");
const sizeLabel = document.getElementById("sizeLabel");
const connectionPill = document.getElementById("connectionPill");
const activityFeed = document.getElementById("activityFeed");
const replicaCards = document.getElementById("replicaCards");
const colorRow = document.getElementById("colorRow");
const customColor = document.getElementById("customColor");
const brushButton = document.getElementById("brushButton");
const eraserButton = document.getElementById("eraserButton");
const cursorLayer = document.getElementById("cursorLayer");
const userList = document.getElementById("userList");
const userCount = document.getElementById("userCount");

function addActivity(title, detail) {
  const item = document.createElement("div");
  item.className = "activity-item";
  item.innerHTML = `<strong>${title}</strong><span>${detail}</span>`;
  activityFeed.prepend(item);
  while (activityFeed.children.length > 14) {
    activityFeed.removeChild(activityFeed.lastChild);
  }
}

function setConnectionLabel(text, tone = "default") {
  connectionPill.textContent = text;
  connectionPill.style.color = tone === "ok" ? "#78f0a7" : tone === "warn" ? "#ffd166" : "#7bdff2";
}

function getRenderableEntries() {
  let lastClearIndex = -1;
  for (let index = state.entries.length - 1; index >= 0; index -= 1) {
    if (state.entries[index].payload.type === "clear") {
      lastClearIndex = index;
      break;
    }
  }

  return state.entries
    .slice(lastClearIndex + 1)
    .filter((entry) => entry.payload.type === "draw");
}

function resizeCanvas() {
  const ratio = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * ratio;
  canvas.height = rect.height * ratio;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  redraw();
  renderCursors();
}

function drawSegment(segment) {
  context.strokeStyle = segment.mode === "erase" ? "#f8f3e8" : segment.color;
  context.lineWidth = segment.size;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.beginPath();
  context.moveTo(segment.from.x, segment.from.y);
  context.lineTo(segment.to.x, segment.to.y);
  context.stroke();
}

function redraw() {
  context.clearRect(0, 0, canvas.width, canvas.height);
  getRenderableEntries().forEach((entry) => drawSegment(entry.payload));
}

function applyEntry(entry, skipLocalEcho = false) {
  state.entries.push(entry);

  if (entry.payload.type === "clear") {
    commitLabel.textContent = "0";
    redraw();
    addActivity("Board cleared", `${entry.payload.senderName || entry.payload.senderId || "A client"} reset the canvas`);
    return;
  }

  commitLabel.textContent = String(getRenderableEntries().length);
  if (!(skipLocalEcho && entry.payload.senderId === state.sessionId)) {
    drawSegment(entry.payload);
  }
}

function setCluster(nodes, leaderUrl) {
  const leader = nodes.find((node) => node.url === leaderUrl);
  leaderLabel.textContent = leader ? `${leader.state.nodeId} is active leader` : "Leader unavailable";
  termLabel.textContent = leader
    ? `Term ${leader.state.term} · Commit index ${leader.state.commitIndex}`
    : "Waiting for stable quorum";

  replicaCards.innerHTML = "";
  nodes.forEach((node) => {
    const card = document.createElement("div");
    card.className = "replica-card";
    card.innerHTML = `
      <strong>${node.state.nodeId}</strong>
      <span>${node.state.role.toUpperCase()} · term ${node.state.term}</span>
      <span>log ${node.state.logLength} · committed ${node.state.committedLength}</span>
    `;
    replicaCards.appendChild(card);
  });
}

function syncBoard(entries) {
  state.entries = entries;
  commitLabel.textContent = String(getRenderableEntries().length);
  redraw();
}

function renderUsers() {
  userCount.textContent = `${state.users.length} online`;
  userList.innerHTML = "";

  if (!state.users.length) {
    userList.innerHTML = '<div class="empty-state">Waiting for collaborators to join.</div>';
    return;
  }

  state.users.forEach((user) => {
    const card = document.createElement("div");
    card.className = "user-card";
    const initial = user.name.charAt(0).toUpperCase();
    const youLabel = user.sessionId === state.sessionId ? "You" : "Collaborator";
    card.innerHTML = `
      <div class="user-avatar" style="background:${user.color}">${initial}</div>
      <div class="user-meta">
        <strong>${user.name}</strong>
        <small>${youLabel}</small>
      </div>
    `;
    userList.appendChild(card);
  });
}

function renderCursors() {
  const rect = canvas.getBoundingClientRect();
  cursorLayer.innerHTML = "";

  state.cursors.forEach((cursor, sessionId) => {
    if (sessionId === state.sessionId || !cursor.pointer) {
      return;
    }

    const node = document.createElement("div");
    node.className = `live-cursor${cursor.pointer.drawing ? " drawing" : ""}`;
    node.style.left = `${cursor.pointer.xRatio * rect.width}px`;
    node.style.top = `${cursor.pointer.yRatio * rect.height}px`;
    const initial = cursor.name.charAt(0).toUpperCase();
    node.innerHTML = `
      <div class="cursor-bubble" style="box-shadow: 0 0 0 3px ${cursor.color}">${initial}</div>
      <div class="cursor-tag" style="border: 1px solid ${cursor.color}">${cursor.name}</div>
    `;
    cursorLayer.appendChild(node);
  });
}

function askForName() {
  const stored = localStorage.getItem("consensus-canvas-name");
  const candidate = window.prompt("Enter your display name", stored || "");
  const cleanName = (candidate || stored || `Guest-${Math.random().toString(16).slice(2, 5)}`).trim().slice(0, 24);
  const finalName = cleanName || `Guest-${Math.random().toString(16).slice(2, 5)}`;
  localStorage.setItem("consensus-canvas-name", finalName);
  return finalName;
}

function connect() {
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${protocol}://${window.location.host}`);
  state.ws = ws;
  setConnectionLabel("Connecting");

  ws.addEventListener("open", () => {
    setConnectionLabel("Realtime link active", "ok");
    state.name = askForName();
    send("join", { name: state.name, color: state.color });
    addActivity("Gateway connected", "WebSocket channel is live");
  });

  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);

    if (message.type === "welcome") {
      state.sessionId = message.sessionId;
      sessionLabel.textContent = message.sessionId;
      return;
    }

    if (message.type === "presence") {
      state.users = message.users || [];
      renderUsers();
      return;
    }

    if (message.type === "cursor-update") {
      state.cursors.set(message.sessionId, {
        name: message.name,
        color: message.color,
        pointer: message.pointer,
      });
      renderCursors();
      return;
    }

    if (message.type === "cursor-remove") {
      state.cursors.delete(message.sessionId);
      renderCursors();
      return;
    }

    if (message.type === "cluster") {
      setCluster(message.nodes || [], message.leaderUrl);
      addActivity("Cluster update", message.leaderUrl ? "Leadership information refreshed" : "No leader available");
      return;
    }

    if (message.type === "board-sync") {
      syncBoard(message.entries || []);
      addActivity("Board synchronized", `Commit index ${message.commitIndex}`);
      return;
    }

    if (message.type === "stroke-committed") {
      applyEntry(message.entry, true);
      return;
    }

    if (message.type === "error") {
      addActivity("Gateway error", message.message);
    }
  });

  ws.addEventListener("close", () => {
    setConnectionLabel("Reconnecting", "warn");
    addActivity("Connection lost", "Retrying gateway connection");
    setTimeout(connect, 1200);
  });
}

function send(type, payload) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    return;
  }

  state.ws.send(JSON.stringify({ type, payload }));
}

function setTool(nextTool) {
  state.tool = nextTool;
  brushButton.classList.toggle("active", nextTool === "brush");
  eraserButton.classList.toggle("active", nextTool === "erase");
  canvas.style.cursor = nextTool === "erase" ? "cell" : "crosshair";
}

function activateColor(color) {
  state.color = color;
  customColor.value = color;
  document.querySelectorAll(".swatch").forEach((swatch) => {
    swatch.classList.toggle("active", swatch.dataset.color === color);
  });
  if (state.tool !== "brush") {
    setTool("brush");
  }
  sendCursorUpdate(false);
}

function pointFromEvent(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
    xRatio: rect.width ? (event.clientX - rect.left) / rect.width : 0,
    yRatio: rect.height ? (event.clientY - rect.top) / rect.height : 0,
  };
}

function sendCursorUpdate(drawing, point = null) {
  const now = performance.now();
  if (point && now - state.lastCursorSentAt < 24) {
    return;
  }

  send("cursor", {
    color: state.tool === "erase" ? "#f8f3e8" : state.color,
    pointer: point
      ? {
          xRatio: Math.max(0, Math.min(1, point.xRatio)),
          yRatio: Math.max(0, Math.min(1, point.yRatio)),
          drawing,
        }
      : null,
  });
  state.lastCursorSentAt = now;
}

canvas.addEventListener("pointerdown", (event) => {
  state.drawing = true;
  state.lastPoint = pointFromEvent(event);
  canvas.setPointerCapture(event.pointerId);
  sendCursorUpdate(true, state.lastPoint);
});

canvas.addEventListener("pointermove", (event) => {
  const nextPoint = pointFromEvent(event);
  sendCursorUpdate(state.drawing, nextPoint);

  if (!state.drawing || !state.lastPoint) {
    return;
  }

  const distance = Math.hypot(nextPoint.x - state.lastPoint.x, nextPoint.y - state.lastPoint.y);
  const now = performance.now();
  if (distance < 1.5 || now - state.lastSentAt < 12) {
    return;
  }

  const stroke = {
    color: state.color,
    size: state.tool === "erase" ? state.size * 1.8 : state.size,
    mode: state.tool,
    from: { x: state.lastPoint.x, y: state.lastPoint.y },
    to: { x: nextPoint.x, y: nextPoint.y },
  };

  drawSegment(stroke);
  send("stroke", stroke);
  state.lastPoint = nextPoint;
  state.lastSentAt = now;
});

function endStroke(event) {
  if (!state.drawing) {
    sendCursorUpdate(false, null);
    return;
  }

  state.drawing = false;
  state.lastPoint = null;
  state.lastSentAt = 0;
  sendCursorUpdate(false, null);
  if (event.pointerId !== undefined) {
    canvas.releasePointerCapture(event.pointerId);
  }
}

canvas.addEventListener("pointerup", endStroke);
canvas.addEventListener("pointerleave", endStroke);
canvas.addEventListener("pointercancel", endStroke);

sizeRange.addEventListener("input", (event) => {
  state.size = Number(event.target.value);
  sizeLabel.textContent = `${state.size} px`;
});

document.getElementById("clearButton").addEventListener("click", () => {
  send("clear-board", {});
});

palette.forEach((color, index) => {
  const button = document.createElement("button");
  button.className = "swatch";
  button.dataset.color = color;
  if (index === 0) {
    button.classList.add("active");
  }
  button.style.background = color;
  button.addEventListener("click", () => {
    activateColor(color);
  });
  colorRow.appendChild(button);
});

customColor.addEventListener("input", (event) => {
  activateColor(event.target.value);
});

brushButton.addEventListener("click", () => {
  setTool("brush");
  sendCursorUpdate(false);
});

eraserButton.addEventListener("click", () => {
  setTool("erase");
  sendCursorUpdate(false);
});

window.addEventListener("resize", resizeCanvas);
resizeCanvas();
activateColor(state.color);
setTool("brush");
renderUsers();
connect();
