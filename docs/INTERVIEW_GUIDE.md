# Interview Guide

## Purpose
Comprehensive interview preparation guide covering beginner to senior-level questions about CodeCollab. Every answer references actual implementation details from this codebase.

---

## Beginner Questions

### Q1: What does CodeCollab do?
CodeCollab is a real-time collaborative code execution platform. Users create or join rooms, write code together in a shared Monaco Editor (same editor VS Code uses), and execute it in a Docker sandbox. Output streams back to all room members in real-time via WebSockets.

**Key features**:
- Yjs-based collaborative editing (CRDT, not OT)
- Docker sandboxed execution (Python, Java, C++)
- STOMP WebSocket output streaming
- Redis-backed execution queue
- PostgreSQL persistence for submissions/results
- Room-based isolation

**Architecture**: React frontend → Spring Boot backend → Docker + Redis + PostgreSQL

### Q2: What languages are supported?
Python, Java, and C++. The frontend dropdown shows only these three, but the backend has mappings for JavaScript, TypeScript, Go, and Rust (commented out as "Phase 2").

**File**: `frontend/src/pages/RoomPage.jsx`
```javascript
const LANG_TO_MONACO = {
  Python: 'python', Java: 'java', 'C++': 'cpp',
  JavaScript: 'javascript', TypeScript: 'typescript', Go: 'go', Rust: 'rust',
};
```

### Q3: How does a user submit code?
1. User clicks "Run" (or Ctrl/Cmd+Enter)
2. Frontend POSTs to `/api/submit` with `{ language, code, roomId, userId }`
3. Backend validates (rate limit, code size), saves to PostgreSQL as QUEUED
4. After DB commit, pushes submissionId to Redis queue
5. Worker picks it up, runs Docker, streams output via STOMP
6. When done, saves result and broadcasts 'completed' event

**Complete flow**: `RoomPage.handleRun()` → `useRoomStore.runCode()` → `ExecutionController.submitCode()` → `ExecutionService.submitCode()` → `QueueWorker.processJobs()` → `DockerService.execute()`

### Q4: How are rooms created?
Room IDs are generated client-side with format `CC-XXXXXX` (6 alphanumeric characters from 36-char alphabet):
```javascript
function generateRoomId() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let id = 'CC-';
  for (let i = 0; i < 6; i++) {
    id += chars[Math.floor(Math.random() * chars.length)];
  }
  return id;
}
```
Room metadata is not stored on the server — it's implicit in the URL path (`/room?roomId=CC-XXXXXX`).

---

## Mid-Level Questions

### Q5: How does real-time collaboration work?
**Stack**: Yjs (CRDT engine) → y-websocket (transport) → y-monaco (editor binding) → CollaborationWebSocketHandler (server relay)

**Flow**:
1. Each client creates a `Y.Doc` with a shared text type
2. Each client connects to `/collab/{roomId}` via y-websocket's `WebsocketProvider`
3. When user types, Yjs generates binary updates and sends them via WebSocket
4. Server relays the binary message to all other clients in the same room
5. Yjs merges the update into each client's document using CRDT logic
6. MonacoBinding updates the editor display

**CRDT vs OT**: Yjs uses CRDT (Conflict-free Replicated Data Type). Unlike Operational Transformation (used by Google Docs), CRDT doesn't need a central transformation server — the server is just a simple relay. This means:
- No conflict resolution logic on the server
- Offline edits merge automatically
- Linear scalability

### Q6: How does the execution queue work?
**Three queues**: `queue:pending`, `queue:processing`, `queue:deadletter`

**Flow**:
1. Submission saved to DB → push submissionId to `pending`
2. Worker polls every 500ms: `BRPOPLPUSH pending processing` (atomic)
3. Worker executes → on success: `LREM processing id`
4. On failure (after 3 retries): `LREM processing id` + `LPUSH deadletter id`

**Why three queues?** Provides observability and recovery:
- **pending**: Normal waiting state
- **processing**: Active job (if worker crashes, job is visible here)
- **deadletter**: Failed after retries (needs manual inspection)

**File**: `backend/.../service/QueueService.java`

### Q7: How does the Docker sandbox prevent malicious code?
**13 security flags** on every `docker run`:
- `--network none` — no internet access
- `--read-only` — can't modify system files
- `--cap-drop ALL` — no Linux capabilities
- `--security-opt no-new-privileges` — no privilege escalation
- `--user 1000:1000` — non-root user
- `--memory 128m --cpus 0.5` — resource limits
- `--ulimit nproc=100` — prevents fork bombs
- `--ulimit nofile=128` — prevents FD exhaustion
- `--ulimit core=0` — no core dumps
- `--tmpfs /tmp:rw,noexec,nosuid,size=64m` — safe temp space

**Plus**: Each Dockerfile removes dangerous binaries (`gcc`, `g++`, `kill`, `killall`, `nohup`) and runs as non-root.

**Double-plus**: JVM-level timeout (10s default) kills runaway containers. Orphan cleanup via `--cidfile` + `docker stop`.

### Q8: How is room isolation enforced?
**Three layers**:
1. **STOMP topics**: Each room subscribes to `/topic/room/{roomId}/output` and `/topic/room/{roomId}/events`. The SimpleBroker only delivers to matching subscriptions.
2. **Yjs WebSocket**: `CollaborationWebSocketHandler` groups sessions by `roomId` in `Map<String, Set<WebSocketSession>>`. Messages only relay within the same room.
3. **Database queries**: All user-facing queries filter by `roomId`. The `getSubmissionResult` endpoint verifies room ownership before returning data.

### Q9: What happens when a WebSocket disconnects mid-execution?
**For STOMP (output streaming)**:
- Output lines sent during the gap are lost (in-memory broker limitation)
- The 'completed'/'failed' lifecycle event may be lost
- On reconnect, the recovery mechanism checks if an execution was active and fetches the full result from `GET /api/submissions/{id}/result`
- Terminal is replaced with the complete output (no duplicates)

**For Yjs (collaboration)**:
- `y-websocket` auto-reconnects with exponential backoff
- On reconnect, Yjs performs state vector exchange to sync missed changes
- Awareness states are cleaned up after 5 seconds (`_timeout = 5000`)

---

## Senior Engineer Questions

### Q10: How did you prevent the worker from processing a submission before the DB transaction commits?

**The Race Condition**:
1. User submits code → `ExecutionService.submitCode()` saves Submission to DB
2. Within the same method: push submissionId to Redis queue
3. Worker polls Redis, finds submissionId, calls `findById()` in PostgreSQL
4. But the DB transaction hasn't committed yet — `findById()` returns empty at READ COMMITTED isolation
5. Worker treats this as missing submission, moves to dead letter

**The Fix**: Use Spring's `TransactionSynchronizationManager`:
```java
@Transactional
public Submission submitCode(...) {
    Submission submission = submissionRepository.save(new Submission(QUEUED));
    
    TransactionSynchronizationManager.registerSynchronization(
        new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                queueService.pushToQueue(submission.getId().toString());
            }
        }
    );
    return submission;
}
```

The Redis push only happens after the DB transaction successfully commits. The worker always finds the submission because the data is visible.

**Alternative considered**: Save to Redis first, then DB. Rejected because if the DB save fails, we have a phantom queue entry.

**Tradeoff**: If the Redis push fails after a successful DB commit, the submission is orphaned in the DB. A reconciliation job would be needed for production.

### Q11: Why did you choose a three-queue architecture over a single queue with status updates?

**Three queues**: `pending` → `processing` → `deadletter`
**Alternative**: Single queue + DB status column

**Why three queues**:
1. **Atomic visibility**: `BRPOPLPUSH` atomically moves between queues. No race conditions
2. **Crash recovery**: If the worker crashes, the job is visibly stuck in `processing`. With single queue + DB status, the job would be invisible (already popped) but not processed
3. **Monitoring**: Queue depth is immediately visible via `LLEN`. No DB query needed
4. **Dead letter isolation**: Failed jobs don't block new jobs

**Tradeoffs**:
- More Redis keys to manage
- Manual cleanup needed for stale `processing` entries
- No guaranteed processing order (Redis lists are FIFO but no exactly-once semantics)

### Q12: How did you handle the C++ runtime error resulting in exit code 132 (SIGILL)?

Division by zero in C++ is compile-time undefined behavior. The compiler (g++) issues a warning but generates code that crashes at runtime with SIGILL (illegal instruction) rather than SIGFPE (floating point exception) on some architectures. This is architecture-dependent behavior.

In DockerService, we capture `process.exitValue()` which returns 132 (128 + 4 for SIGILL). This is correctly saved to the ExecutionResult and returned to the user. The key learning is that runtime errors manifest differently across languages:
- **Python**: `ZeroDivisionError` → exit code 1
- **Java**: `ArithmeticException` → exit code 1
- **C++**: SIGILL/SIGFPE → exit code 132/136

The system handles all these correctly because it captures exit codes exactly as the OS reports them.

### Q13: How would you scale this system?

**Current limitations**:
- Single worker processes one job at a time (~2 jobs/sec)
- In-memory STOMP broker
- Single JVM process

**Scaling strategies**:

1. **Multiple workers**: Add more `QueueWorker` instances. Use `BRPOPLPUSH` which supports multiple consumers. Each worker gets a unique `workerId`. Need to handle concurrent container execution (Docker resource limits).

2. **Distributed STOMP broker**: Replace `SimpleBroker` with RabbitMQ or Redis pub/sub. This allows multiple backend instances and message persistence.

3. **Horizontal scaling**: Run multiple backend instances behind a load balancer. The Yjs WebSocket handler is stateless (sessions stored in-memory map) — needs Redis pub/sub or sticky sessions.

4. **Database sharding**: If submission volume grows, shard by `roomId`.

5. **Container pooling**: Pre-warm Docker containers instead of creating one per submission.

---

## System Design Questions

### Q14: Design a real-time collaborative code execution platform

**This is CodeCollab itself!** Here's how to structure the answer:

**Requirements**:
- Multiple users edit the same file simultaneously
- Code executes in isolated sandboxes
- Output streams to all room members
- History of submissions
- Room isolation

**High-level design**:
```
Browser (Monaco Editor + Yjs CRDT) 
  → WebSocket (Yjs binary protocol / STOMP text)
  → Spring Boot (REST API + WS relay)
  → Redis (execution queue + rate limiting)
  → Docker (sandboxed execution)
  → PostgreSQL (persistence)
```

**Deep dives**:
- CRDT over OT for collaborative editing (explain why)
- Three-queue architecture for reliable processing
- Transaction-coordinated queue push (afterCommit)
- Defense-in-depth Docker security (list all 13 flags)
- Dual WebSocket architecture (STOMP + raw)
- Reconnect recovery for missed lifecycle events

**Tradeoffs discussed**:
- In-memory vs distributed STOMP broker
- Redis queue vs message broker (RabbitMQ)
- `ddl-auto=update` vs Flyway migrations
- Single worker vs multiple workers
- Docker vs gVisor for sandboxing

---

## Follow-up Questions

### Q15: What's the most impactful bug you fixed?
**The orphan container bug**. When execution timed out, killing the Java Process (docker CLI) didn't stop the Docker container. The container continued running indefinitely, consuming resources. Fixed by using `--cidfile` to track container IDs and explicitly calling `docker stop` + `docker rm --force` on timeout, plus a JVM shutdown hook for cleanup.

### Q16: What's the weakest part of the system?
The in-memory STOMP broker. Spring's `SimpleBroker` doesn't persist messages. If the WebSocket drops during execution, output lines are permanently lost. The reconnect recovery mechanism mitigates this by fetching the final result from the REST API, but intermediate streaming output during the gap is lost.

### Q17: How would you add user authentication?
Currently there's no auth — users just enter a name. To add auth:
1. Add Spring Security with JWT tokens
2. Users authenticate → receive JWT
3. Each API request includes JWT in Authorization header
4. WebSocket connections authenticate via JWT in the connection headers
5. Store userId in Submission for accountability
6. Optionally, limit rooms to authenticated users

### Q18: What monitoring would you add?
- Queue depth alerts (pending > 50)
- Dead letter alerts (dead letter > 0)
- Execution latency (p95 > 10s)
- Error rate (out of total submissions)
- Docker container cleanup rate (orphans found)
- WebSocket disconnect/reconnect rate
