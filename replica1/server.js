const { createReplicaServer } = require("../shared/replica-core");

createReplicaServer({
  nodeId: process.env.NODE_ID || "replica1",
  port: Number(process.env.PORT || 5001),
  peerUrls: (process.env.PEER_URLS || "http://127.0.0.1:5002,http://127.0.0.1:5003")
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean),
});
