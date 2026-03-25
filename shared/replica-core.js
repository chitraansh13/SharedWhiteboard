const http = require("http");
const { parseJson, sendJson, requestJson } = require("./http");

function createReplicaServer({ nodeId, port, peerUrls }) {
  let role = "follower";
  let currentTerm = 0;
  let votedFor = null;
  let leaderId = null;
  let log = [];
  let commitIndex = -1;
  let electionTimer = null;
  let heartbeatTimer = null;
  let electionNonce = 0;
  let lastHeartbeatAt = Date.now();
  let replicationQueue = Promise.resolve();

  const peers = peerUrls.map((url) => ({
    id: url.split("//")[1]?.split(":")[0] || url,
    url,
  }));
  const majority = Math.floor((peers.length + 1) / 2) + 1;

  function stamp() {
    return new Date().toISOString();
  }

  function logger(message, extra = {}) {
    const details = Object.keys(extra).length ? ` ${JSON.stringify(extra)}` : "";
    console.log(`[${stamp()}] [${nodeId}] [term ${currentTerm}] [${role}] ${message}${details}`);
  }

  function randomElectionTimeout() {
    return 500 + Math.floor(Math.random() * 300);
  }

  function committedEntries() {
    return log.slice(0, commitIndex + 1);
  }

  function markCommitted(upToIndex) {
    commitIndex = Math.min(upToIndex, log.length - 1);
    for (let index = 0; index <= commitIndex; index += 1) {
      if (log[index]) {
        log[index].committed = true;
      }
    }
  }

  function snapshotState() {
    return {
      nodeId,
      role,
      term: currentTerm,
      leaderId,
      votedFor,
      commitIndex,
      logLength: log.length,
      committedLength: commitIndex + 1,
      uptime: process.uptime(),
      peers: peers.map((peer) => peer.id),
      timestamp: stamp(),
    };
  }

  function stopHeartbeatLoop() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function scheduleElection() {
    if (electionTimer) {
      clearTimeout(electionTimer);
    }

    const timeout = randomElectionTimeout();
    electionTimer = setTimeout(() => {
      if (role === "leader") {
        scheduleElection();
        return;
      }

      if (Date.now() - lastHeartbeatAt < timeout - 20) {
        scheduleElection();
        return;
      }

      startElection();
    }, timeout);
  }

  function becomeFollower(term, nextLeader = null) {
    const previousRole = role;
    const previousLeaderId = leaderId;
    role = "follower";
    leaderId = nextLeader;
    if (term > currentTerm) {
      currentTerm = term;
      votedFor = null;
    }
    lastHeartbeatAt = Date.now();
    stopHeartbeatLoop();
    scheduleElection();
    if (previousRole !== "follower" || previousLeaderId !== nextLeader) {
      logger("Transitioned to follower", { leaderId: nextLeader });
    }
  }

  async function sendHeartbeat() {
    const body = { term: currentTerm, leaderId: nodeId, commitIndex };
    const responses = await Promise.allSettled(
      peers.map(async (peer) => {
        const response = await requestJson(`${peer.url}/heartbeat`, {
          method: "POST",
          body: JSON.stringify(body),
        });
        if (response.ok && response.data.term > currentTerm) {
          becomeFollower(response.data.term, response.data.leaderId || null);
        }
        return response;
      })
    );
    return responses;
  }

  function becomeLeader() {
    role = "leader";
    leaderId = nodeId;
    votedFor = nodeId;
    lastHeartbeatAt = Date.now();
    logger("Won election and became leader", { peers: peers.map((peer) => peer.id) });
    stopHeartbeatLoop();
    sendHeartbeat().catch(() => {});
    heartbeatTimer = setInterval(() => {
      sendHeartbeat().catch(() => {});
    }, 150);
  }

  async function startElection() {
    electionNonce += 1;
    const nonce = electionNonce;
    role = "candidate";
    currentTerm += 1;
    votedFor = nodeId;
    leaderId = null;
    lastHeartbeatAt = 0;
    scheduleElection();
    logger("Starting election", { nonce });

    let votes = 1;
    const responses = await Promise.allSettled(
      peers.map((peer) =>
        requestJson(`${peer.url}/request-vote`, {
          method: "POST",
          body: JSON.stringify({
            term: currentTerm,
            candidateId: nodeId,
            lastLogIndex: log.length - 1,
            lastLogTerm: log.length ? log[log.length - 1].term : 0,
          }),
        })
      )
    );

    for (const response of responses) {
      if (response.status !== "fulfilled") {
        continue;
      }

      const payload = response.value.data;
      if (payload.term > currentTerm) {
        becomeFollower(payload.term, payload.leaderId || null);
        return;
      }
      if (payload.voteGranted) {
        votes += 1;
      }
    }

    if (role === "candidate" && nonce === electionNonce && votes >= majority) {
      becomeLeader();
      return;
    }

    if (role === "candidate") {
      logger("Election ended without majority", { votes, majority });
    }
  }

  async function syncFollower(peer, fromIndex) {
    const entries = log.slice(fromIndex);
    await requestJson(`${peer.url}/sync-log`, {
      method: "POST",
      body: JSON.stringify({
        term: currentTerm,
        leaderId: nodeId,
        fromIndex,
        commitIndex,
        entries,
      }),
    });
  }

  async function replicateEntry(entry, entryIndex) {
    const responses = await Promise.allSettled(
      peers.map(async (peer) => {
        const response = await requestJson(`${peer.url}/append-entries`, {
          method: "POST",
          body: JSON.stringify({ term: currentTerm, leaderId: nodeId, entry, entryIndex, commitIndex }),
        });

        if (response.data?.term > currentTerm) {
          becomeFollower(response.data.term, response.data.leaderId || null);
          return response;
        }

        if (!response.ok || !response.data.success) {
          if (typeof response.data.currentLogLength === "number") {
            await syncFollower(peer, response.data.currentLogLength);
            return requestJson(`${peer.url}/append-entries`, {
              method: "POST",
              body: JSON.stringify({ term: currentTerm, leaderId: nodeId, entry, entryIndex, commitIndex }),
            });
          }
        }

        return response;
      })
    );

    const acknowledgements =
      1 +
      responses.filter(
        (response) => response.status === "fulfilled" && response.value.ok && response.value.data.success
      ).length;

    if (role === "leader" && acknowledgements >= majority) {
      markCommitted(entryIndex);
      logger("Committed log entry", { entryId: entry.id, commitIndex });
      return { committed: true, entry: log[entryIndex] };
    }

    logger("Failed to commit entry by quorum", { acknowledgements, majority, entryId: entry.id });
    return { committed: false, entry: log[entryIndex] };
  }

  function enqueueReplication(entry, entryIndex) {
    const task = async () => replicateEntry(entry, entryIndex);
    const queued = replicationQueue.then(task, task);
    replicationQueue = queued.catch(() => {});
    return queued;
  }

  async function handleClientStroke(payload) {
    if (role !== "leader") {
      return { statusCode: 409, payload: { ok: false, error: "NOT_LEADER", leaderId, term: currentTerm } };
    }

    const entry = {
      id: `${nodeId}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      term: currentTerm,
      committed: false,
      payload,
      timestamp: stamp(),
    };

    log.push(entry);
    const entryIndex = log.length - 1;
    logger("Accepted client event", { entryId: entry.id, entryIndex, type: payload.type });

    const result = await enqueueReplication(entry, entryIndex);
    if (!result.committed) {
      if (log[entryIndex] && !log[entryIndex].committed && entryIndex > commitIndex) {
        log = log.slice(0, entryIndex);
      }
      return { statusCode: 503, payload: { ok: false, error: "QUORUM_NOT_REACHED", leaderId: nodeId, term: currentTerm } };
    }

    return {
      statusCode: 200,
      payload: {
        ok: true,
        leaderId: nodeId,
        term: currentTerm,
        commitIndex,
        entry: result.entry,
      },
    };
  }

  async function route(req, res) {
    const url = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${port}`}`);

    if (req.method === "OPTIONS") {
      sendJson(res, 204, {});
      return;
    }

    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, { ok: true, ...snapshotState() });
      return;
    }

    if (req.method === "GET" && url.pathname === "/state") {
      sendJson(res, 200, snapshotState());
      return;
    }

    if (req.method === "GET" && url.pathname === "/board-state") {
      sendJson(res, 200, { leaderId, term: currentTerm, commitIndex, entries: committedEntries() });
      return;
    }

    if (req.method !== "POST") {
      sendJson(res, 404, { error: "NOT_FOUND" });
      return;
    }

    let body = {};
    try {
      body = await parseJson(req);
    } catch (error) {
      sendJson(res, 400, { error: "INVALID_JSON" });
      return;
    }

    if (url.pathname === "/request-vote") {
      if (body.term < currentTerm) {
        sendJson(res, 200, { voteGranted: false, term: currentTerm, leaderId });
        return;
      }

      if (body.term > currentTerm) {
        becomeFollower(body.term, null);
      }

      const lastLogTerm = log.length ? log[log.length - 1].term : 0;
      const lastLogIndex = log.length - 1;
      const candidateUpToDate =
        (body.lastLogTerm || 0) > lastLogTerm ||
        ((body.lastLogTerm || 0) === lastLogTerm && (body.lastLogIndex || -1) >= lastLogIndex);
      const canVote = (votedFor === null || votedFor === body.candidateId) && candidateUpToDate;

      if (canVote) {
        votedFor = body.candidateId;
        lastHeartbeatAt = Date.now();
        scheduleElection();
        logger("Granted vote", { candidateId: body.candidateId, candidateTerm: body.term });
      }

      sendJson(res, 200, { voteGranted: canVote, term: currentTerm, leaderId });
      return;
    }

    if (url.pathname === "/heartbeat") {
      if (body.term < currentTerm) {
        sendJson(res, 200, { success: false, term: currentTerm, leaderId });
        return;
      }

      if (body.term > currentTerm || role !== "follower" || leaderId !== body.leaderId) {
        becomeFollower(body.term, body.leaderId || null);
      }

      leaderId = body.leaderId || leaderId;
      lastHeartbeatAt = Date.now();
      scheduleElection();
      if (typeof body.commitIndex === "number" && body.commitIndex > commitIndex) {
        markCommitted(body.commitIndex);
      }

      sendJson(res, 200, { success: true, term: currentTerm, leaderId });
      return;
    }

    if (url.pathname === "/append-entries") {
      if (body.term < currentTerm) {
        sendJson(res, 200, { success: false, term: currentTerm, leaderId });
        return;
      }

      if (body.term >= currentTerm) {
        becomeFollower(body.term, body.leaderId || null);
      }

      leaderId = body.leaderId || leaderId;
      lastHeartbeatAt = Date.now();
      scheduleElection();

      if (body.entryIndex > log.length) {
        sendJson(res, 200, { success: false, term: currentTerm, leaderId, currentLogLength: log.length });
        return;
      }

      const existingEntry = log[body.entryIndex];
      if (existingEntry) {
        const sameEntry = existingEntry.id === body.entry.id;
        if (!sameEntry && body.entryIndex <= commitIndex) {
          sendJson(res, 409, { success: false, error: "COMMITTED_CONFLICT", term: currentTerm, leaderId });
          return;
        }
        if (!sameEntry) {
          log = log.slice(0, body.entryIndex);
        }
      }

      if (body.entryIndex === log.length) {
        log.push(body.entry);
      }

      if (typeof body.commitIndex === "number" && body.commitIndex > commitIndex) {
        markCommitted(body.commitIndex);
      }

      sendJson(res, 200, { success: true, term: currentTerm, leaderId, currentLogLength: log.length });
      return;
    }

    if (url.pathname === "/sync-log") {
      if (body.term < currentTerm) {
        sendJson(res, 200, { success: false, term: currentTerm, leaderId });
        return;
      }

      becomeFollower(body.term, body.leaderId || null);
      leaderId = body.leaderId || leaderId;

      const fromIndex = Math.max(0, body.fromIndex || 0);
      log = log.slice(0, fromIndex);

      body.entries.forEach((entry, offset) => {
        log[fromIndex + offset] = entry;
      });

      if (typeof body.commitIndex === "number") {
        markCommitted(body.commitIndex);
      }

      logger("Synchronized log from leader", {
        fromIndex,
        received: body.entries.length,
        commitIndex,
        logLength: log.length,
      });
      sendJson(res, 200, { success: true, term: currentTerm, leaderId, currentLogLength: log.length });
      return;
    }

    if (url.pathname === "/client/stroke") {
      const response = await handleClientStroke(body.stroke);
      sendJson(res, response.statusCode, response.payload);
      return;
    }

    sendJson(res, 404, { error: "NOT_FOUND" });
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((error) => {
      logger("Unhandled request error", { error: error.message });
      sendJson(res, 500, { error: "INTERNAL_ERROR" });
    });
  });

  server.listen(port, () => {
    logger("Replica server listening", { port, peers: peers.map((peer) => peer.id) });
    scheduleElection();
  });

  function shutdown() {
    logger("Shutting down replica");
    stopHeartbeatLoop();
    if (electionTimer) {
      clearTimeout(electionTimer);
    }
    server.close(() => process.exit(0));
  }

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

module.exports = {
  createReplicaServer,
};
