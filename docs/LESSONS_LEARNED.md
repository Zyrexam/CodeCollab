# Lessons Learned

## Purpose
Document the engineering lessons, architectural decisions, and insights gained while building CodeCollab. This is organized by topic so you can reference specific lessons during interviews.

---

## 1. Distributed Systems & Coordination

### Lesson: Commit-then-Publish is Harder Than It Looks

**The Problem**: When a user submits code, we need to:
1. Save the submission to PostgreSQL
2. Push the submissionId to Redis queue

If we push to Redis before the DB commit, the worker might pick it up before the data is visible (READ COMMITTED isolation). If we push after, but the push fails, the submission is saved but never processed.

**Our Solution**: Use Spring's `TransactionSynchronizationManager.registerSynchronization()` with `afterCommit()` — the Redis push only happens after the DB transaction successfully commits. If the Redis push fails, the submission is saved but not queued (partial failure).

**Tradeoff**: We chose consistency over reliability. The submission is safely in the DB even if the queue push fails. A recovery process could later find un-queued submissions.

### Lesson: Atomic Queue Operations Prevent Data Loss

Using `BRPOPLPUSH` (rightPopAndLeftPush in Redis) atomically moves items from `pending` → `processing`. This prevents:
- **Duplicate processing**: If the worker crashes between pop and processing, the item stays in `processing` queue (not lost, not re-processed)
- **Lost messages**: Simple RPOP would lose the item if the worker crashed

**Alternative considered**: Using a database table as the queue with status columns. Rejected because Redis provides atomic list operations that are simpler and faster.

---

## 2. Docker & Containerization

### Lesson: Killing the CLI Doesn't Kill the Container

**The Problem**: When execution times out, we called `process.destroyForcibly()` on the Java Process. This kills the `docker` CLI process — but the **Docker container continues running** independently.

**Why**: The `docker run` command starts the container and then just attaches to its stdio. Killing the CLI doesn't signal the Docker daemon to stop the container.

**The Fix**: Use `--cidfile` to capture the container ID, then on timeout:
1. `docker stop --time 2 {containerId}` — graceful shutdown
2. `docker rm --force {containerId}` — ensure removal

**Bonus fix**: Add a JVM shutdown hook that queries `docker ps --filter ancestor=codecollab-*` and stops all matching containers.

### Lesson: Docker on Windows Has Path Quirks

**The Problem**: Git Bash converts Unix-style paths like `/sandbox` to Windows paths like `C:/Program Files/Git/sandbox`, breaking Docker volume mounts.

**The Fix**: Use `MSYS_NO_PATHCONV=1` environment variable before Docker commands to prevent path conversion. This is Docker-on-Windows 101 but easy to forget.

### Lesson: Dockerfile ENTRYPOINT vs CMD Matters

**The Bug**: The Python Dockerfile had no `ENTRYPOINT`. When we passed `main.py` as the command, Docker tried to execute `main.py` as a binary instead of running it with `python3`.

**Why**: With no `ENTRYPOINT`, Docker treats the command as CMD replacement — executing it directly. With `ENTRYPOINT ["python3"]`, the command becomes arguments to `python3`.

**Fix**: Added `ENTRYPOINT ["python3"]` to the Python Dockerfile.

---

## 3. Real-Time Systems

### Lesson: Two Protocols Are Better Than One

**The Problem**: We needed to stream execution output (text) AND sync collaborative edits (binary). One protocol couldn't do both well.

**The Decision**: Use two separate WebSocket connections:
1. **STOMP** (via SockJS) for output streaming — provides topic-based pub/sub
2. **Raw WebSocket** for Yjs collaboration — handles binary messages

**Why STOMP**: Spring Boot has first-class STOMP support with `SimpMessagingTemplate`. Topic routing (`/topic/room/{id}/output`) gives us per-room subscription isolation for free.

**Why raw WebSocket**: Yjs uses a custom binary protocol. STOMP doesn't handle binary well. Raw WebSocket gives us the flexibility needed.

### Lesson: In-Memory Brokers Lose Messages

**The Problem**: Spring's `SimpleBroker` stores everything in memory. If the WebSocket drops and reconnects during execution, output lines sent during the gap are permanently lost.

**The Fix**: Added a reconnect recovery mechanism:
1. Track active execution state with refs (`activeExecutionRef`)
2. On reconnect, if an execution was active during the disconnect, fetch the full result from `GET /api/submissions/{id}/result`
3. Replace terminal content with the full output (avoiding duplicates)

**Production improvement**: Use Redis pub/sub or RabbitMQ as the STOMP broker for message persistence.

---

## 4. Backend Engineering

### Lesson: Hibernate Detached Entities Are Tricky

**The Bug**: `QueueWorker.processJobs()` saves `ExecutionResult` which has `@OneToOne` referencing `Submission`. Without `@Transactional`, the Submission is detached when `executionResultRepository.save()` is called, causing "detached entity passed to persist" error.

**Why**: Hibernate requires a managed (attached) entity to persist a `@OneToOne` relationship. The Submission was loaded in the worker method but without a transaction, it's detached by the time we save the ExecutionResult.

**Fix**: Add `@Transactional` to the method.

### Lesson: `ddl-auto=update` is Dangerous

**The Problem**: Hibernate's `ddl-auto=update` auto-creates and alters tables. While convenient for development:
- It can drop columns it thinks are unused
- It makes assumptions about existing data
- It provides no audit trail of schema changes
- Different Hibernate versions may generate different schemas

**Recommendation**: Use Flyway or Liquibase for production schema management.

---

## 5. Frontend Engineering

### Lesson: React Refs for Cross-Render State

**The Problem**: When STOMP reconnects, the `onConnect` callback fires. We needed to know if an execution was active during the disconnect. Using `useState` wouldn't work because the closure captures stale values.

**The Fix**: Use `useRef` for mutable state that needs to persist across renders and be readable in callbacks:
```javascript
const activeExecutionRef = useRef(null);
const wasDisconnectedRef = useRef(false);
```

Refs are mutable containers that don't trigger re-renders and always hold the latest value.

### Lesson: Yjs Awareness Timeout

**The Bug**: When a user closes their tab, their cursor stayed visible for 30 seconds (y-websocket's default awareness timeout).

**Why**: Yjs awareness uses a timeout-based cleanup. By default, stale awareness states are only removed after 30 seconds of no updates.

**Fix**: `provider.awareness._timeout = 5000` — reduces cleanup to 5 seconds.

---

## 6. Architecture & Design

### Lesson: Simple Relay > Smart Server

**The Yjs WebSocket handler** is ~90 lines of code. It doesn't:
- Parse Yjs messages
- Track document state
- Handle conflict resolution
- Persist anything

All the complexity lives on the client side (Yjs library). The server is just a room-scoped message bus. This is the right tradeoff — Yjs handles the hard CRDT logic, and the server stays simple and stateless.

### Lesson: Rate Limiting Should Fail Open

Rate limiting depends on Redis. If Redis is down, the rate limiter catches the exception and returns `true` (allow the request). This is intentional:
- A Redis outage shouldn't block all code execution
- Rate limiting is a protection, not a security boundary
- Logging the failure allows operators to investigate

### Lesson: CORS `*` is Fine for Dev, Not for Prod

The backend uses `@CrossOrigin(origins = "*")` which allows any origin. This is acceptable for local development but should be restricted to the frontend's domain in production. Same for WebSocket `setAllowedOriginPatterns("*")`.

---

## 7. Interview Insights

### What Interviewers Will Ask About

1. **The transaction-coordinated queue push** — This is a subtle distributed systems problem. Explaining the race condition and the `afterCommit()` solution demonstrates understanding of transaction isolation levels and async coordination.

2. **The three-queue architecture** — Pending → Processing → Dead Letter. This shows understanding of reliable message processing patterns and failure handling.

3. **CRDT vs OT** — Why Yjs instead of Operational Transformation. Shows understanding of distributed consensus and conflict resolution.

4. **The Docker ENTRYPOINT bug** — A simple but impactful bug that shows attention to detail in container configuration and understanding of Docker fundamentals.

5. **The dual WebSocket architecture** — Two separate connections for different purposes. Shows understanding of protocol selection and separation of concerns.

6. **The orphan container fix** — A subtle but critical security issue that most developers wouldn't think about. Shows thoroughness in security analysis.

### What We'd Do Differently

1. **Use a real message broker** (RabbitMQ/NATS) instead of Redis lists for the queue. Redis lists work but lack advanced features like delayed retries, dead letter TTL, and monitoring.

2. **Add proper schema migrations** (Flyway) instead of `ddl-auto=update`.

3. **Containerize the backend** with Docker for easier deployment.

4. **Add end-to-end tests** that verify the full pipeline: submit → queue → execute → output → history.

5. **Restrict CORS origins** from the start — it's easy to open up, harder to lock down.

6. **Add language validation** — the `language` field should accept only known values.
