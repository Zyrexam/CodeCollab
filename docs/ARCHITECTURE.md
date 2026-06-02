# Architecture

## Purpose
Document the high-level system architecture, component relationships, data flow, and key design decisions for CodeCollab — a real-time collaborative code execution platform.

## System Diagram

```
┌─────────────────────────────────────────────────────────────────┐
│                        Browser (React SPA)                       │
│                                                                   │
│  ┌──────────────┐  ┌──────────────┐  ┌───────────────────────┐   │
│  │  EntryPage    │  │   RoomPage   │  │    Components          │   │
│  │  (create/join)│  │              │  │  ┌──────┐┌────────┐   │   │
│  └──────┬───────┘  │  ┌─────────┐ │  │  │Term.││Sidebar │   │   │
│         │          │  │Monaco   │ │  │  └──────┘└────────┘   │   │
│         │          │  │Editor   │ │  └───────────────────────┘   │
│         │          │  └────┬────┘ │                               │
│         ▼          │       │      │                               │
│  ┌────────────┐    │  ┌────┴────┐ │                               │
│  │ useRoomStore│    │  │ Yjs    │ │                               │
│  │ (STOMP)    │◄───┤  │ CRDT   │ │                               │
│  └──────┬─────┘    │  └────┬───┘ │                               │
│         │          └───────┼──────┘                               │
│         ▼                  ▼                                       │
│  ┌──────────────┐  ┌──────────────┐                               │
│  │ STOMP/WS     │  │ Raw WS       │                               │
│  │ (output)     │  │ (collab)     │                               │
│  └──────┬───────┘  └──────┬───────┘                               │
└─────────┼──────────────────┼─────────────────────────────────────┘
          │                  │
          ▼                  ▼
┌──────────────────────────────────────────────────────────────────┐
│                     Spring Boot Backend (port 8080)              │
│                                                                   │
│  ┌──────────────────┐    ┌───────────────────────────────┐       │
│  │ ExecutionController│   │ CollaborationWebSocketHandler │       │
│  │ /api/submit       │    │ /collab/{roomId}             │       │
│  │ /api/submissions  │    │ (raw binary relay)           │       │
│  └────────┬─────────┘    └──────────────┬────────────────┘       │
│           │                             │                         │
│           ▼                             │                         │
│  ┌──────────────────┐                   │                         │
│  │ ExecutionService  │                  │                         │
│  │ (DB + Queue)      │                  │                         │
│  └────────┬─────────┘                   │                         │
│           │                             │                         │
│           ▼                             │                         │
│  ┌──────────────────┐  ┌──────────────┐ │                         │
│  │ QueueWorker       │  │ OutputBroadcast│                        │
│  │ (@Scheduled)      │  │ Service      │ │                         │
│  └────────┬─────────┘  │ (STOMP)      │ │                         │
│           │             └──────┬───────┘ │                         │
│           ▼                    │          │                         │
│  ┌──────────────────┐          │          │                         │
│  │ DockerService     │         │          │                         │
│  │ (ProcessBuilder)  │         │          │                         │
│  └────────┬─────────┘         │          │                         │
└───────────┼───────────────────┼──────────┼────────────────────────┘
            │                   │          │
            ▼                   ▼          ▼
┌──────────────────┐  ┌────────────────────┐  ┌──────────────────┐
│   Docker Engine   │  │   Redis (Queue)    │  │  PostgreSQL (DB) │
│                   │  │                    │  │                  │
│ ┌───────────────┐│  │ queue:pending      │  │ submissions      │
│ │codecollab-    ││  │ queue:processing   │  │ execution_results│
│ │python         ││  │ queue:deadletter   │  │                  │
│ ├───────────────┤│  │ ratelimit:submit:* │  │                  │
│ │codecollab-java││  └────────────────────┘  └──────────────────┘
│ ├───────────────┤│
│ │codecollab-cpp ││
│ └───────────────┘│
└──────────────────┘
```

## Tech Stack

| Layer | Technology | Purpose |
|---|---|---|
| Frontend | React 19 + Vite | SPA with Monaco Editor |
| Editor | Monaco Editor (`@monaco-editor/react`) | VS Code-quality code editor |
| Collaboration | Yjs + y-websocket + y-monaco | CRDT-based real-time editing |
| Streaming | STOMP via `@stomp/stompjs` + SockJS | Execution output streaming |
| Backend | Spring Boot 3.2 (Java 17) | REST API + WebSocket |
| Database | PostgreSQL 16 | Submissions + results |
| Queue | Redis 7 | Execution job queue + rate limiting |
| Sandbox | Docker | Isolated code execution |
| Build | Maven (backend), Vite (frontend) | |

## Key Design Decisions

### 1. Why Yjs for collaboration instead of OT (Operational Transformation)?
Yjs uses CRDT (Conflict-free Replicated Data Type), which eliminates the need for a central transformation server. Each client maintains a local copy of the document, and the server is a simple relay. This means:
- No conflict resolution logic on the server
- Offline edits merge automatically
- Linear scalability (server is just a message bus)

**Actual implementation**: `CollaborationWebSocketHandler.java` is ~90 lines — it just groups sessions by room and forwards binary messages. All merge logic is in the Yjs library on the client side.

### 2. Why Redis queue instead of executing directly?
If 50 users submit code simultaneously, Docker would spin up 50 containers at once, exhausting CPU and memory. The Redis queue serializes execution:
- Single worker polls every 500ms
- One submission at a time
- Backpressure via rate limiting (10/room/60s)
- Dead letter queue for failed submissions after 3 retries

**Actual implementation**: `QueueWorker.java` uses `@Scheduled(fixedDelay = 500)` with `BRPOPLPUSH` atomic pop.

### 3. Why STOMP for output streaming instead of raw WebSockets?
STOMP provides topic-based pub/sub routing out of the box:
- `/topic/room/{roomId}/output` — line-by-line stdout/stderr
- `/topic/room/{roomId}/events` — lifecycle events (processing/completed/failed)

This separates concerns cleanly and allows the frontend to subscribe to exactly what it needs.

### 4. Why Docker for sandboxing?
Each submission runs in a fresh, isolated container with:
- No network access (`--network none`)
- Read-only filesystem (`--read-only`)
- CPU/memory limits (0.5 core, 128MB)
- 10-second timeout enforced by the JVM
- All capabilities dropped (`--cap-drop ALL`)
- Auto-removed after exit (`--rm`)

### 5. Why PostgreSQL over MongoDB?
Submissions have structured relationships (one submission → one execution result). JPA with PostgreSQL handles this naturally with `@OneToOne`, foreign keys, and transactional integrity.

## Service Layer Breakdown

### Backend Services (in order of request flow)

1. **ExecutionController** — REST endpoints (`/api/submit`, `/api/submissions/{id}`, `/api/submissions/{id}/result`, `/api/room/{roomId}/submissions`)
2. **RateLimitService** — Redis sliding-window rate limiter (10 req/room/60s)
3. **ExecutionService** — DB persistence + transaction-coordinated queue push
4. **QueueService** — Redis list operations (push/pop for pending, processing, dead letter)
5. **QueueWorker** — Scheduled task (every 500ms) that picks jobs, runs Docker, saves results
6. **DockerService** — Spawns `docker run` via `ProcessBuilder`, streams stdout/stderr line-by-line
7. **OutputBroadcastService** — STOMP topic publisher for output lines and lifecycle events

### Frontend Components

1. **EntryPage** — Create/join room form, generates room IDs (`CC-XXXXXX`)
2. **RoomPage** — Main collaboration view: editor + terminal + sidebar
3. **useRoomStore** — React hook managing STOMP connection, output state, submission history
4. **Terminal** — Output display with tabs (Terminal/Problems/Activity)
5. **Sidebar** — User activity feed
6. **SettingsModal** — Editor theme/font/tab configuration
7. **Toast** — Lightweight notification component

## Data Flow: Code Submission

```
1. User clicks "Run"
2. RoomPage calls store.runCode(code, language)
3. useRoomStore POSTs to /api/submit
4. ExecutionController validates (rate limit, code size)
5. ExecutionService saves Submission (status=QUEUED) to PostgreSQL
6. ExecutionService pushes submissionId to Redis queue:pending
   (after DB transaction commits, via TransactionSynchronization)
7. QueueWorker polls Redis → pops submissionId
8. QueueWorker fetches Submission from DB
9. QueueWorker sets status=PROCESSING, broadcasts 'processing' event
10. DockerService creates temp dir, writes code file, runs docker container
11. DockerService streams stdout/stderr line-by-line via STOMP
12. DockerService detects process exit, saves ExecutionResult to DB
13. QueueWorker sets status=SUCCESS, broadcasts 'completed' event
14. Frontend receives 'completed', updates UI
15. Frontend fetches submission history
```

## File Paths Reference

| Component | Path |
|---|---|
| Entry page | `frontend/src/pages/EntryPage.jsx` |
| Room page | `frontend/src/pages/RoomPage.jsx` |
| Room store | `frontend/src/store/useRoomStore.js` |
| Terminal | `frontend/src/components/Terminal.jsx` |
| Backend app | `backend/src/main/java/com/codecollab/backend/BackendApplication.java` |
| Execution controller | `backend/src/main/java/com/codecollab/backend/controller/ExecutionController.java` |
| Docker service | `backend/src/main/java/com/codecollab/backend/service/DockerService.java` |
| Queue worker | `backend/src/main/java/com/codecollab/backend/worker/QueueWorker.java` |
| Output broadcast | `backend/src/main/java/com/codecollab/backend/service/OutputBroadcastService.java` |
| WebSocket handler | `backend/src/main/java/com/codecollab/backend/config/CollaborationWebSocketHandler.java` |
| Rate limiter | `backend/src/main/java/com/codecollab/backend/config/RateLimitService.java` |
| Request logging | `backend/src/main/java/com/codecollab/backend/config/RequestLoggingFilter.java` |
| Global exception handler | `backend/src/main/java/com/codecollab/backend/config/GlobalExceptionHandler.java` |
| Python Dockerfile | `backend/docker/python/Dockerfile` |
| Java Dockerfile | `backend/docker/java/Dockerfile` |
| C++ Dockerfile | `backend/docker/cpp/Dockerfile` |
| Docker Compose | `backend/docker-compose.yml` |
| Application config | `backend/src/main/resources/application.properties` |
| Logging config | `backend/src/main/resources/logback-spring.xml` |

## Logging Configuration

**File**: `backend/src/main/resources/logback-spring.xml`

The logging config uses Spring Profiles:
- **Default/Dev** (`!prod`): Console output, `com.codecollab` at `DEBUG` level
- **Production** (`prod`): Console + rolling file (100MB, 30 days, 3GB cap), `com.codecollab` at `INFO` level

Note: `application.properties` still has `logging.level.com.codecollab=DEBUG` as a fallback, but the logback config overrides this per-profile. The effective behavior is determined by the logback XML, not the properties file.

## Graceful Shutdown

**File**: `backend/src/main/resources/application.properties`
```properties
server.shutdown=graceful
spring.lifecycle.timeout-per-shutdown-phase=30s
```

When the JVM receives SIGTERM (e.g., from `kill` or a container orchestration system):
1. Spring Boot stops accepting new requests
2. Active WebSocket connections get a 30s grace period to finish
3. The JVM shutdown hook runs `docker ps --filter ancestor=codecollab-*` and stops all running containers
4. After 30s (or when all active requests complete), the JVM exits

Without graceful shutdown, active Docker containers running user code would be orphaned when the backend restarts.
