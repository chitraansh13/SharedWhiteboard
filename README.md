# Consensus Canvas

Consensus Canvas is a distributed real-time collaborative whiteboard built for a Cloud Computing mini project. It combines a polished browser-based drawing experience with a Mini-RAFT-style replicated backend, a WebSocket gateway, and Docker-based multi-service deployment.

## Features

- Real-time collaborative drawing across multiple devices
- Three replica nodes with Mini-RAFT leader election and log replication
- Gateway that keeps clients connected during leader changes
- Shared board history for newly joined users
- Presence features: user names, live cursors, initials, and connected user list
- Brush, eraser, custom color picker, and clear board support
- Docker-based setup for local distributed deployment

## Tech Stack

- Frontend: HTML, CSS, vanilla JavaScript, Canvas API, WebSocket
- Gateway: Node.js, Express, `ws`
- Replicas: Node.js HTTP services with shared Mini-RAFT logic
- Orchestration: Docker Compose

## Project Structure

```text
frontend/     Browser UI and realtime collaboration experience
gateway/      WebSocket gateway and presence management
replica1/     Replica container entrypoint
replica2/     Replica container entrypoint
replica3/     Replica container entrypoint
shared/       Shared HTTP helpers and Mini-RAFT replica core
docker-compose.yml
```

## Quick Start

### 1. Clone and open the project

```bash
cd CC_MiniProject
```

### 2. Start the distributed system

```bash
docker compose up --build
```

### 3. Open the app

Visit:

```text
http://localhost:8080
```

For testing on other devices on the same network, open:

```text
http://<your-local-ip>:8080
```

## How to Use

- Enter your name when prompted
- Choose a color or use the custom color picker
- Draw on the board with the brush
- Switch to eraser to remove parts of the drawing
- Watch connected users and live cursors on the interface
- Open multiple tabs or devices to test collaboration

## Useful Commands

```bash
docker compose up --build
docker compose down
docker compose ps
docker compose logs -f
```

## Demo Checklist

- Open the board on multiple tabs/devices
- Verify that all users see the same drawings
- Confirm new users see existing board history
- Test brush, eraser, clear board, and custom colors
- Stop the current leader and check that another replica takes over

## Notes

- The gateway is the public entrypoint for clients
- Replica nodes communicate internally for elections and replication
- Presence updates are handled through the gateway and are not stored in the replicated stroke log

## Detailed Documentation

For the full architecture and implementation explanation, see [README_DETAILED.md](./README_DETAILED.md).
