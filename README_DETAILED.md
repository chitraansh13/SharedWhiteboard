# Consensus Canvas - Detailed Technical Documentation

## 1. Project Overview

Consensus Canvas is a distributed real-time collaborative whiteboard designed as a Cloud Computing mini project. The system demonstrates how modern distributed applications combine client interactivity, service decomposition, leader-based coordination, replication, failover handling, and containerized deployment.

This project is not a single monolithic drawing server. Instead, it is split into multiple cooperating services:

- a browser-based frontend for user interaction
- a gateway service that manages WebSocket clients and routes drawing events
- three backend replica nodes that maintain a shared stroke log using a simplified Mini-RAFT protocol
- a Docker Compose environment that runs the whole distributed system locally

The main goal of the project is to provide a polished collaborative drawing experience while also demonstrating distributed systems ideas such as:

- leader election
- heartbeats
- replicated append-only logs
- quorum-based commit
- failover handling
- node catch-up after drift or restart
- service isolation with Docker

## 2. High-Level Architecture

The system has four major runtime components.

### 2.1 Frontend

The frontend is a browser application built with plain HTML, CSS, and JavaScript. It provides:

- the drawing canvas
- brush and eraser tools
- preset color palette and custom color wheel
- user-presence UI
- cluster-status UI
- activity feed
- connected-users list

The frontend connects only to the gateway. It never talks directly to replica nodes.

### 2.2 Gateway

The gateway is the single public entrypoint for clients. It serves the frontend assets and also maintains WebSocket connections with browser clients.

Its responsibilities include:

- serving the frontend files
- assigning session IDs to clients
- receiving join, cursor, and drawing messages
- tracking which replica is currently leader
- forwarding drawing operations to the leader replica
- broadcasting committed events to all connected clients
- sending current board state to newly joined users
- managing presence information such as names and cursors

The gateway is intentionally separate from the replicas so that clients do not need to know anything about the internal cluster topology.

### 2.3 Replica Nodes

There are three replica containers in the system. Each one runs the same shared Mini-RAFT logic but has a different node ID and port.

Each replica can be in one of three states:

- follower
- candidate
- leader

The replicas maintain a shared append-only stroke log. Every drawing action that should become part of the canonical board state is written as a log entry and replicated across the cluster.

### 2.4 Docker Compose

Docker Compose orchestrates the entire distributed environment. It starts:

- 1 gateway container
- 3 replica containers

It also provides:

- service discovery by container name
- health checks
- mapped host ports
- bind-mounted source directories for development and hot reload

## 3. Folder and File Structure

### 3.1 Root Files

- `docker-compose.yml`: defines all services and networking
- `README.md`: concise project overview and setup guide
- `README_DETAILED.md`: this detailed documentation
- `2MiniRAFT.pdf`: original assignment brief

### 3.2 Frontend Folder

- `frontend/index.html`: UI structure
- `frontend/styles.css`: visual design, responsive layout, cursor overlays, user cards, controls
- `frontend/app.js`: frontend logic for drawing, presence, WebSocket handling, tools, and rendering

### 3.3 Gateway Folder

- `gateway/server.js`: Express server and WebSocket gateway logic
- `gateway/package.json`: gateway dependencies and scripts
- `gateway/Dockerfile`: gateway container build instructions
- `gateway/nodemon.json`: hot-reload configuration

### 3.4 Replica Folders

- `replica1/server.js`
- `replica2/server.js`
- `replica3/server.js`

Each replica folder only contains a lightweight bootstrap file and its own container metadata. All real replica behavior lives in the shared core.

### 3.5 Shared Folder

- `shared/http.js`: shared helpers for parsing requests, sending JSON, and making internal HTTP requests
- `shared/replica-core.js`: core Mini-RAFT logic used by all three replicas

## 4. End-to-End Request Flow

This section explains what happens when a user draws on the board.

### 4.1 User Draws on Canvas

The frontend captures pointer movement on the canvas. When the pointer moves while drawing:

- a stroke segment is created
- the segment is rendered immediately on the local client for responsiveness
- the segment is sent to the gateway through WebSocket

### 4.2 Gateway Receives the Stroke

The gateway receives the message and determines the active leader replica. If needed, it refreshes cluster state first.

The gateway then forwards the stroke to the leader using an HTTP request.

### 4.3 Leader Appends the Entry

The leader creates a new log entry with:

- a generated entry ID
- the current term
- the stroke payload
- sender metadata
- timestamp

The entry is appended to the leader log.

### 4.4 Leader Replicates to Followers

The leader sends `append-entries` requests to followers. If a follower is behind, the leader uses `sync-log` to send the missing log suffix and then retries the append.

### 4.5 Quorum Commit

An entry is committed only when the leader has acknowledgements from a majority of nodes.

In a 3-node cluster, majority means:

- leader itself
- plus at least one follower

So the quorum is 2 out of 3.

If quorum is achieved:

- the leader marks the entry committed
- the gateway is informed of success
- the gateway broadcasts the committed event to all clients

If quorum is not achieved:

- the entry is not considered committed
- the gateway reports an error back to the initiating client

## 5. Mini-RAFT Design in This Project

This project uses a simplified RAFT-inspired protocol rather than a full production-grade RAFT implementation.

### 5.1 Node States

#### Follower

A follower waits for heartbeats from a leader. If it receives heartbeats normally, it stays passive.

#### Candidate

If a follower misses heartbeats long enough, it becomes a candidate and starts an election.

#### Leader

A leader handles client writes, replicates log entries, and sends heartbeats to followers.

### 5.2 Election Logic

Each follower uses a randomized election timeout between approximately 500 and 800 ms.

If the timeout expires without a leader heartbeat:

- the node becomes a candidate
- increments its term
- votes for itself
- sends `request-vote` RPCs to peers

If it gets a majority of votes, it becomes leader.

### 5.3 Heartbeats

The leader sends heartbeats roughly every 150 ms.

These heartbeats serve two purposes:

- tell followers that the leader is alive
- advertise the latest commit index

### 5.4 Log Replication

The stroke log is append-only from the perspective of committed history. A leader appends a new entry locally and replicates it to followers.

Followers accept entries if:

- the leader term is valid
- the append index matches or can be reconciled

If the follower is missing earlier entries, it reports its current log length and the leader synchronizes the missing suffix.

### 5.5 Commit Index

Each node stores a `commitIndex` that indicates the highest committed log entry.

Only committed entries are used to rebuild the visible board state sent to clients joining later.

### 5.6 Catch-Up and Recovery

When a follower is behind, the leader sends the missing log suffix via `/sync-log`.

This allows:

- restarted nodes to catch up
- lagging nodes to rejoin normal replication
- the cluster to recover after temporary divergence

## 6. Why the Gateway Exists

The gateway is important for both architecture and usability.

Without it, each client would need to:

- know all replica addresses
- detect the current leader
- handle leader changes itself
- merge presence logic with replication logic

With the gateway:

- clients connect to one stable endpoint
- leader discovery is centralized
- failover handling is simpler
- presence and UI updates stay separate from replicated state

This mirrors real-world patterns where a gateway, load balancer, or coordination layer sits between users and internal service clusters.

## 7. Frontend Architecture

The frontend is intentionally kept framework-free to stay lightweight and easy to inspect.

### 7.1 Main Responsibilities

The frontend handles:

- WebSocket connection to the gateway
- drawing interaction on the canvas
- immediate local rendering for responsiveness
- rendering synced board history
- user tool changes
- custom color selection
- user-presence rendering
- connected-user list
- live cursor overlay rendering

### 7.2 Drawing Model

Every movement while drawing becomes a small line segment described by:

- `from`
- `to`
- `color`
- `size`
- `mode` (`brush` or `erase`)

The frontend renders these segments on the canvas.

### 7.3 Eraser Model

The eraser is implemented as a replicated draw mode rather than a local-only canvas clear operation.

That means erase actions are shared across all clients and remain part of the board history, making them consistent for everyone.

### 7.4 Presence Model

When a user connects:

- they are prompted for a display name
- the gateway stores their ephemeral presence data
- their cursor position and active color are broadcast in real time

Presence is not stored in the RAFT log because it is transient UI state rather than canonical board state.

## 8. Presence Features

The presence layer adds collaboration features similar to modern online editors and whiteboards.

### 8.1 User Names

On connection, the frontend prompts the user for a name and sends it to the gateway.

### 8.2 Connected User List

The gateway maintains a list of connected clients and broadcasts it to everyone.

The frontend renders this list in the sidebar with:

- user name
- first-letter avatar
- color badge
- simple role label such as "You" or "Collaborator"

### 8.3 Live Cursors

The frontend sends normalized pointer positions to the gateway. The gateway broadcasts them to all other clients.

Each remote cursor shows:

- the user’s first initial in a colored bubble
- the user’s display name next to it

This makes collaboration more natural because users can see who is moving and where they are working.

## 9. Board State Reconstruction

A new client joining late should still see the current board. This is handled through the board-sync path.

### 9.1 How Join Sync Works

When a new client connects:

- the gateway discovers the current leader
- the gateway requests `/board-state` from the leader
- the leader returns committed entries only
- the gateway sends a `board-sync` message to the new client
- the frontend redraws the board from those committed entries

### 9.2 Clear Board Behavior

A clear-board action is logged as a special committed entry.

When rebuilding the board, the frontend:

- finds the last `clear` entry
- ignores earlier draw entries
- renders only subsequent draw entries

This ensures new users see the correct board after clears.

## 10. Replica Internals

The shared replica core is the most important backend file in the project.

### 10.1 Internal State Stored by a Replica

Each replica tracks:

- `role`
- `currentTerm`
- `votedFor`
- `leaderId`
- `log`
- `commitIndex`
- election timer
- heartbeat timer
- replication queue

### 10.2 Why a Replication Queue Was Added

During heavy drawing, many stroke segments can arrive quickly. If the leader replicates them concurrently, followers can temporarily miss intermediate entries and produce inconsistent append behavior.

To solve this, replication is serialized using a queue. This ensures the leader processes write replication in order.

### 10.3 Why Full Suffix Sync Was Needed

Earlier, only committed entries were used for catch-up. That caused problems when a follower was behind by several in-flight entries.

Now the leader can send the missing suffix from any follower-reported index onward, allowing the follower to align before retrying append.

## 11. Gateway Internals

The gateway combines two roles:

- HTTP server for frontend assets and health endpoints
- WebSocket coordination server for clients

### 11.1 Cluster Tracking

The gateway periodically queries each replica’s `/state` endpoint and determines which node is the current leader.

### 11.2 Client Message Types

The gateway handles messages such as:

- `join`
- `cursor`
- `stroke`
- `clear-board`

### 11.3 Gateway-Originated Messages

The gateway sends messages such as:

- `welcome`
- `presence`
- `cursor-update`
- `cursor-remove`
- `cluster`
- `board-sync`
- `stroke-committed`
- `error`

## 12. Docker Deployment Model

The Docker Compose file defines the distributed environment.

### 12.1 Services

- `gateway`
- `replica1`
- `replica2`
- `replica3`

### 12.2 Why Docker Is Useful Here

Docker helps demonstrate cloud computing ideas clearly:

- service isolation
- multiple cooperating containers
- reproducible environment
- internal service networking
- health checks and startup ordering
- hot-reload style development with bind mounts

## 13. Running the Project

### 13.1 Docker Run

From the root folder:

```bash
docker compose up --build
```

Then open:

```text
http://localhost:8080
```

### 13.2 Multi-Device Testing

Find your machine’s local IP address and open:

```text
http://<local-ip>:8080
```

from another device on the same network.

### 13.3 Helpful Commands

```bash
docker compose ps
docker compose logs -f
docker compose down
```

## 14. Testing Strategy

This project can be tested at multiple levels.

### 14.1 Functional Testing

- draw on one client and verify all others update
- join late and verify board history loads
- test eraser and clear board
- verify connected users list updates live
- verify cursor indicators appear correctly

### 14.2 Distributed Behavior Testing

- identify the leader in the UI
- stop the leader container
- verify another leader gets elected
- continue drawing and check if service remains available

### 14.3 Stress Testing

- draw continuously for an extended period
- test from multiple devices
- monitor whether committed entries continue successfully
- inspect logs for quorum and synchronization behavior

## 15. What Is Replicated vs What Is Not

A very important design choice in this project is separation of persistent collaborative state from ephemeral UI state.

### 15.1 Replicated State

Replicated through Mini-RAFT:

- draw strokes
- erase strokes
- clear-board operations
- commit index and log history

### 15.2 Non-Replicated State

Handled only by the gateway and frontend:

- user names
- live cursors
- online user list
- session metadata

This is the correct tradeoff because presence changes frequently and should not burden the consensus log.

## 16. Limitations

This is a simplified academic distributed system, not a production-ready RAFT implementation.

Known limitations include:

- simplified append protocol compared to full RAFT
- no persistent disk-backed storage across full container teardown
- no cryptographic auth or user accounts
- no batching or compression of long stroke streams yet
- no formal test suite at the moment

Even so, it still demonstrates the core distributed systems ideas required for the assignment very effectively.

## 17. Real-World Relevance

This project maps closely to real cloud and distributed system concepts:

- leader election resembles coordination services such as etcd-backed control planes
- replicated logs resemble event sourcing and consensus-driven metadata storage
- the gateway resembles API gateways and realtime collaboration brokers
- presence handling resembles collaborative systems like Figma, Miro, and Google Docs
- Docker orchestration reflects service decomposition in cloud-native deployments

## 18. Summary

Consensus Canvas is both a collaborative application and a distributed systems demonstration. It shows how a user-facing realtime product can be built on top of a replicated backend with leader coordination, failover behavior, and multiple cooperating services.

At a high level:

- the frontend handles user interaction and rendering
- the gateway handles clients, presence, and leader routing
- the replicas maintain the authoritative board history
- Docker runs everything as a distributed local deployment

This structure makes the project suitable not only for submission and demonstration, but also for explaining core cloud computing concepts during viva or presentation.
