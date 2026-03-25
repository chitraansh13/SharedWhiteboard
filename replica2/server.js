const { createReplicaServer } = require("../shared/replica-core");

createReplicaServer({
  nodeId: process.env.NODE_ID || "replica2",
  port: Number(process.env.PORT || 5002),
  peerUrls: (process.env.PEER_URLS || "http://127.0.0.1:5001,http://127.0.0.1:5003")
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean),
});
