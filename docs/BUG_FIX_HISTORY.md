# Bug Fix History

## Purpose
Document every bug encountered during CodeCollab's development — the problem, symptoms, root cause, investigation process, fix, and interview talking points.

---

## Bug 1: Redis Queue Appearing Empty (Transaction Race Condition)

### Problem
Submissions were being saved to PostgreSQL but never processed by the worker. The Redis `queue:pending` was empty even though submissions existed in the DB.

### Symptoms
- Submissions in PostgreSQL with status `QUEUED`
- Redis `LLEN queue:pending` returned 0
- Worker logs showed no activity
- Frontend showed "Running..." indefinitely

### Root Cause
The `ExecutionService.submitCode()` method was saving the Submission to PostgreSQL and pushing to Redis in the same `@Transactional` method. But the Redis push was happening BEFORE the database transaction committed.

Timeline:
1. `submissionRepository.save(submission)` — Submission is saved but not yet committed
2. `queueService.pushToQueue(submissionId)` — submissionId is pushed to Redis
3. Worker polls Redis (500ms later), finds submissionId
4. Worker calls `submissionRepository.findById(id)` — **returns empty!** because the DB transaction hasn't committed
5. Worker logs "Submission not found in DB, cleaning up Redis" and moves on

At PostgreSQL's default READ COMMITTED isolation level, uncommitted changes are invisible to other transactions.

### Investigation Process
1. Added debug logging to queue push and worker fetch
2. Noticed submissions in DB that were never processed
3. Traced the timing: submission existed in DB but was invisible to concurrent transactions
4. Confirmed by adding `Thread.sleep(2000)` before queue push — all submissions were processed

### Fix
**File**: `backend/.../service/ExecutionService.java`

Use Spring's `TransactionSynchronizationManager` to defer the Redis push until AFTER the DB transaction commits:

```java
@Transactional
public Submission submitCode(...) {
    Submission submission = submissionRepository.save(...);
    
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

### Why This Works
`TransactionSynchronization.afterCommit()` is called by Spring AFTER the database transaction has successfully committed. At this point, the Submission is visible to all other transactions (READ COMMITTED isolation). The worker's `findById()` will always find the submission.

### Interview Talking Points
- **Transaction isolation levels**: Explains why READ COMMITTED causes this issue
- **Spring transaction synchronization**: An advanced Spring feature most developers don't know about
- **Distributed transaction patterns**: The classic "write to DB then publish to queue" problem
- **Alternatives**: Two-phase commit (overkill), queue-first-then-DB (different failure mode), outbox pattern (best for production)

### Follow-up Improvements
- Implement the Transactional Outbox pattern: save a queue event to the same DB transaction, then have a separate process read and publish events. This guarantees exactly-once delivery.
- Add a reconciliation job that periodically finds unprocessed submissions and re-queues them.

---

## Bug 2: Worker Race Condition / Duplicate Processing

### Problem
Under high load, the same submission could be processed multiple times.

### Symptoms
- Duplicate execution results for the same submission ID
- Worker logs showing same submission being processed twice

### Root Cause
The initial implementation used `RPOP` (simple pop) from the pending queue. If the worker popped a submission but crashed before setting its status to PROCESSING, the submission was permanently lost from the queue. When the worker restarted, the submission was gone.

Additionally, without atomic pop-and-move, multiple workers (if added later) could pop the same submission simultaneously.

### Investigation Process
1. Found duplicate results in DB
2. Checked Redis: no items in pending or processing
3. Realized `RPOP` permanently removed items with no recovery mechanism

### Fix
**File**: `backend/.../service/QueueService.java`

Switch from `RPOP` to `BRPOPLPUSH` (rightPopAndLeftPush):

```java
// Before (broken):
public String popFromQueue() {
    return redisTemplate.opsForList().rightPop(PENDING_QUEUE);
}

// After (fixed):
public String popFromQueue() {
    return redisTemplate.opsForList().rightPopAndLeftPush(PENDING_QUEUE, PROCESSING_QUEUE);
}
```

This atomically moves the item from `pending` → `processing`. If the worker crashes, the item stays in `processing` and can be recovered.

### Why This Works
`BRPOPLPUSH` is an atomic Redis operation. It:
1. Removes the last element from `pending`
2. Pushes it to the head of `processing`
3. Both steps happen atomically — no other client can see an inconsistent state

If the worker crashes mid-execution, the submission ID remains in the `processing` queue. A recovery process can check for items in `processing` with stale locks and re-queue them.

### Interview Talking Points
- **Atomic operations in distributed systems**: Why non-atomic pop-then-process is dangerous
- **Redis as a reliable queue**: BRPOPLPUSH is the standard pattern
- **Crash recovery**: How the processing queue acts as a "currently processing" manifest

### Follow-up Improvements
- Add a scheduled job that checks for items in `processing` that have been there longer than the timeout threshold and re-queues them
- Use Redis Streams instead of Lists for more advanced queue semantics

---

## Bug 3: Detached Entity Hibernate Error

### Problem
`QueueWorker.processJobs()` was crashing with: `"detached entity passed to persist: com.codecollab.backend.model.Submission"`

### Symptoms
- Worker crashes on every execution
- Submissions stuck in PROCESSING state
- No execution results saved

### Root Cause
The `ExecutionResult` entity has a `@OneToOne` relationship with `Submission`:
```java
@OneToOne
@MapsId
@JoinColumn(name = "submission_id")
private Submission submission;
```

When the worker fetched the Submission via `submissionRepository.findById(id)`, the entity was **managed** (attached to the Hibernate session). But when `executionResultRepository.save(result)` was called, Hibernate needed to persist the Submission reference — and if the persistence context was closed, the Submission was **detached**.

Without `@Transactional`, each repository call opens and closes its own persistence context. The Submission fetched in one context is detached when used in another.

### Investigation Process
1. Error log showed Hibernate's `detached entity` exception
2. Traced the entity lifecycle: fetched in `findById()`, referenced in `save(result)`
3. Realized the persistence context was closing between calls
4. Confirmed by adding `@Transactional` — error disappeared

### Fix
**File**: `backend/.../worker/QueueWorker.java`

Add `@Transactional` to `processJobs()`:

```java
@Scheduled(fixedDelay = 500)
@Transactional  // <-- This keeps the persistence context open
public void processJobs() {
    // All repository calls share the same transaction/persistence context
    Submission submission = submissionRepository.findById(id).get();
    var result = dockerService.execute(submission);
    executionResultRepository.save(result);  // Submission is still managed
}
```

### Why This Works
`@Transactional` keeps the Hibernate persistence context (first-level cache) open for the entire method. The Submission entity fetched by `findById()` stays **managed** throughout. When `executionResultRepository.save(result)` is called, Hibernate sees that the Submission reference is still managed and persists the relationship correctly.

### Interview Talking Points
- **Hibernate entity lifecycle**: Transient → Managed → Detached → Removed
- **`@OneToOne` with `@MapsId`**: Requires a managed entity to persist
- **Transaction boundaries**: Why `@Transactional` isn't just for database writes

---

## Bug 4: Docker ENTRYPOINT Not Set (Python)

### Problem
Python code execution failed immediately. The container exited with code 127 or "executable file not found".

### Symptoms
- Python submissions always failed
- Exit code 127
- Java and C++ worked fine

### Root Cause
The Python Dockerfile (`backend/docker/python/Dockerfile`) had no `ENTRYPOINT` or `CMD`. The DockerService passed `main.py` as the command to `docker run`:

```java
// DockerService.getRunCommand() for python:
cmd.add(codeFile);  // Adds "main.py" as the docker command
```

With no ENTRYPOINT, Docker treats `main.py` as the executable — it tries to run it directly (using the shebang line, which doesn't exist). With `ENTRYPOINT ["python3"]`, `main.py` is passed as an argument to `python3`.

The Java and C++ Dockerfiles had `ENTRYPOINT` set correctly because they use `ENTRYPOINT ["sh", "-c", "..."]` for compilation + execution.

### Investigation Process
1. Ran Docker command manually: `docker run ... codecollab-python main.py`
2. Got error: "exec ./main.py: no such file or directory" (but file exists)
3. Tested with `python3 main.py` — worked
4. Checked Dockerfile — no ENTRYPOINT defined
5. Checked Java/C++ Dockerfiles — both had ENTRYPOINT
6. Added `ENTRYPOINT ["python3"]` — fixed

### Fix
**File**: `backend/docker/python/Dockerfile`

Added `ENTRYPOINT ["python3"]` before `USER sandbox`:
```dockerfile
ENTRYPOINT ["python3"]
```

Also consider adding `CMD []` to prevent the base image's default CMD (`["python3"]`) from being used as default arguments.

### Why This Works
Docker's container execution model:
- If **ENTRYPOINT** is set: `ENTRYPOINT + CMD/args` → runs as a single command
- If only **CMD** is set: `CMD` is overridden by command-line args
- If **neither** is set: command-line args become the new CMD (executed directly)

With `ENTRYPOINT ["python3"]`, the command `main.py` becomes an argument: `python3 main.py`.

### Interview Talking Points
- **ENTRYPOINT vs CMD**: One of the most misunderstood Docker concepts
- **Container execution model**: How Docker decides what to run
- **Consistency across images**: Python was the outlier (Java and C++ both had ENTRYPOINT)

---

## Bug 5: Orphan Containers on Timeout

### Problem
When code execution timed out, Docker containers continued running even after the Java process killed the Docker CLI.

### Symptoms
- `docker ps` showed multiple running `codecollab-*` containers
- These containers were never cleaned up
- Resource exhaustion over time

### Root Cause
`process.destroyForcibly()` kills the **docker CLI process** (the Java subprocess running `docker run`), not the **Docker container**. The Docker CLI was just attached to the container's stdio — killing it doesn't signal the Docker daemon to stop the container.

### Investigation Process
1. Noticed containers accumulating in `docker ps`
2. Traced the timeout path: `process.waitFor(10, SECONDS)` → `process.destroyForcibly()`
3. Checked if containers stopped after destroy — they didn't
4. Manual test: killed docker CLI → container kept running
5. Researched Docker behavior: `docker run --rm` only auto-removes the container AFTER it exits — killing the CLI doesn't trigger exit

### Fix
**File**: `backend/.../service/DockerService.java`

Two-part fix:

1. **Per-execution cleanup**: Use `--cidfile` to capture container ID, then explicitly stop on timeout:
```java
// In buildDockerCommand():
cmd.add("--cidfile");
cmd.add(workDir + "/.cid");

// On timeout in execute():
String containerId = Files.readAllBytes(Paths.get(cidFile)).trim();
new ProcessBuilder("docker", "stop", "--time", "2", containerId).start();
new ProcessBuilder("docker", "rm", "--force", containerId).start();
```

2. **JVM shutdown hook**: Clean up all `codecollab-*` containers on JVM shutdown:
```java
Runtime.getRuntime().addShutdownHook(new Thread(() -> {
    Process ps = new ProcessBuilder("docker", "ps", "-q", 
        "--filter", "ancestor=codecollab-python",
        "--filter", "ancestor=codecollab-java",
        "--filter", "ancestor=codecollab-cpp").start();
    // Read container IDs, then docker stop --time 2 {ids}
}));
```

### Why This Works
The `--cidfile` flag tells docker to write the full container ID to a file when the container starts. Even if the docker CLI is killed later, the file contains the ID we need to stop the container. The `docker stop` command communicates directly with the Docker daemon, bypassing the dead CLI process.

### Interview Talking Points
- **Docker architecture**: CLI is separate from daemon — killing one doesn't affect the other
- **Process management in Java**: `destroyForcibly()` only affects the child process, not its children (containers)
- **Defense in depth**: Two cleanup mechanisms (per-execution + JVM shutdown)
- **Security**: Orphan containers are both a resource leak and a security concern

---

## Bug 6: Disconnected User Cursor Lingers (Awareness Timeout)

### Problem
When a user closed their tab or navigated away, their cursor remained visible in other users' editors for ~30 seconds.

### Symptoms
- Ghost cursors from disconnected users
- Collaborator list included users who had left
- Took ~30 seconds for cleanup

### Root Cause
Yjs awareness protocol uses a timeout-based cleanup. By default, stale awareness states are removed after 30 seconds of no updates from that client. The server (our WebSocket relay) doesn't process awareness messages — it just forwards binary data. So there's no server-side cleanup when a client disconnects.

### Investigation Process
1. Noticed delayed cursor cleanup
2. Checked Yjs awareness documentation — found `_timeout` property defaulting to 30000ms
3. Researched y-websocket awareness protocol — cleanup is entirely client-side
4. Tested with lower timeout — cursors disappeared faster

### Fix
**File**: `frontend/src/pages/RoomPage.jsx`

```javascript
// Reduce stale awareness cleanup from 30s to 5s
provider.awareness._timeout = 5000;
```

### Why This Works
Yjs Awareness has an internal `_check()` method that runs every `_timeout / 10` milliseconds. It iterates through the `meta` map, checking `lastUpdated` timestamps. Any client whose last update was more than `_timeout` ms ago is removed.

Setting `_timeout = 5000` means checks run every 500ms, and stale states are cleaned up after ~5 seconds of no updates.

### Interview Talking Points
- **Awareness protocol**: Yjs' mechanism for sharing ephemeral state (cursor position, user info)
- **Client-side vs server-side cleanup**: Why timeout-based cleanup is a design choice
- **Tradeoff**: Lower timeout = faster cleanup but more bandwidth (more frequent heartbeat checks)

---

## Bug 7: Starter Code Race Condition

### Problem
Two users joining a room at nearly the same time could both insert starter code, resulting in duplicate content.

### Symptoms
- First user's starter code appeared doubled
- Both copies of the Fibonacci starter code were present

### Root Cause
The original code used a 1.5-second `setTimeout` to detect if the user was the first in the room:

```javascript
// Original (buggy):
const initTimer = setTimeout(() => {
    if (yText.toString() === '') {
        yText.insert(0, starterCode);  // Both users' timers might fire
    }
}, 1500);
```

If both users joined within 1.5 seconds, both timers fired, both saw an empty document (Yjs sync hadn't completed yet), and both inserted starter code.

### Investigation Process
1. Reproduced by opening two browser tabs to the same room simultaneously
2. Observed duplicate starter code
3. Traced the timing: both timers fired before Yjs sync completed
4. Researched Yjs sync events — found `sync` event fires when initial sync completes

### Fix
**File**: `frontend/src/pages/RoomPage.jsx`

Replace the timer with the `sync` event:

```javascript
const onSync = (isSynced) => {
    if (isSynced && yText.toString() === '') {
        const starterCode = STARTER_CODE[monacoLang];
        yText.insert(0, starterCode);  // Only first user's sync event fires empty
    }
};
provider.on('sync', onSync);

// Fallback: 8s timeout if server unreachable
const initTimer = setTimeout(() => {
    if (yText.toString() === '') {
        yText.insert(0, starterCode);
        provider.off('sync', onSync);  // Prevent double insert
    }
}, 8000);
```

### Why This Works
The `sync` event fires when the Yjs provider completes its initial sync (receives sync step 2). If another user is already in the room, their document state is synced before the event fires. By the time `onSync` runs, `yText.toString()` will be non-empty if the other user already inserted starter code.

**Edge case**: Two users joining at EXACTLY the same time (both sync events fire before either receives content) could still both insert starter code. In practice, the sync is bidirectional — one user's sync step 2 will arrive before both timers fire. The 8s fallback handles the case where the server is unreachable.

### Interview Talking Points
- **Event-driven vs timer-driven**: Why waiting for an event is better than guessing with a timer
- **CRDT sync protocol**: How Yjs handles initial sync between peers
- **Edge cases in distributed systems**: "Two clients join simultaneously" is a classic problem

---

## Bug 8: STOMP Lifecycle Events Lost on Reconnect

### Problem
If the STOMP WebSocket disconnected during code execution and the execution completed during the gap, the frontend remained stuck in "Running..." state forever.

### Symptoms
- User clicks Run
- Output appears briefly
- WebSocket disconnects
- Execution completes (but event is lost)
- WebSocket reconnects
- Frontend still shows "Running..." — never transitions to completed

### Root Cause
The STOMP in-memory broker (`SimpleBroker`) doesn't persist messages. When the WebSocket reconnects, the client re-subscribes to topics, but any messages sent during the gap (including the 'completed' lifecycle event) are permanently lost.

### Investigation Process
1. Reproduced by briefly stopping the backend during execution
2. Observed frontend stuck in "Running..." state
3. Checked that the 'completed' event was sent by the worker (confirmed in logs)
4. Realized the event was sent while the client was disconnected

### Fix
**File**: `frontend/src/store/useRoomStore.js`

Three-part fix:

1. Track active execution state across reconnects with refs:
```javascript
const activeExecutionRef = useRef(null);  // Set when 'processing' event received
const wasDisconnectedRef = useRef(false); // Set when WebSocket disconnects
```

2. On reconnect, check if recovery is needed:
```javascript
onConnect: () => {
    if (activeExecutionRef.current !== null && wasDisconnectedRef.current) {
        // Fetch the full result from REST API
        fetch(`/api/submissions/${submissionId}/result?roomId=${roomId}`)
            .then(r => r.json())
            .then(data => {
                if (data.status === 'success' || data.status === 'failed') {
                    setTerminalLines([...replayStdout, ...replayStderr]);
                    setIsRunning(false);  // Clear running state
                }
            });
    }
}
```

3. Add backend endpoint to fetch execution result:
```java
@GetMapping("/submissions/{submissionId}/result")
public ResponseEntity<?> getSubmissionResult(@PathVariable UUID submissionId, 
                                              @RequestParam String roomId) {
    // Verify room ownership, return stdout/stderr/status
}
```

### Why This Works
The recovery mechanism detects the scenario (execution was active + we were disconnected) and uses a separate channel (REST API) to fetch the final result. The REST API is stateless and always returns the current state, regardless of WebSocket connection status.

### Interview Talking Points
- **Resilience patterns**: "Check your state on reconnect" — a common pattern in event-driven systems
- **Separate recovery channel**: Using REST API to supplement WebSocket event stream
- **State tracking with refs**: Why refs (not state) are used for cross-callback state
- **In-memory broker limitations**: A production system would use a persistent message broker

---

## Bug 9: Unnecessary `--cap-add NET_RAW`

### Problem
The Docker command included `--cap-add NET_RAW` which adds the ability to create raw and packet sockets.

### Symptoms
- No visible symptoms — this was a latent security issue
- The flag was unnecessary since `--network none` already prevents all network access

### Root Cause
The `--cap-add NET_RAW` was likely added during development for debugging and never removed. It was unnecessary because `--network none` prevents network access regardless of capabilities.

### Fix
**File**: `backend/.../service/DockerService.java`

```java
// Before:
cmd.add("--cap-drop");
cmd.add("ALL");
cmd.add("--cap-add");   // ← Unnecessary
cmd.add("NET_RAW");     // ← Unnecessary

// After:
cmd.add("--cap-drop");
cmd.add("ALL");
```

### Why This Works
`--cap-drop ALL` drops all capabilities. `--cap-add NET_RAW` would add back the NET_RAW capability — but since `--network none` is also set, no network operations are possible regardless of capabilities. Removing it is pure security hygiene.

---

## Bug 10: Output Duplication on Reconnect Recovery

### Problem
When the reconnect recovery mechanism fetched and replayed the full execution result, it appended to existing terminal lines, causing duplicates.

### Symptoms
- After a WebSocket reconnect during execution, terminal showed:
  ```
  Line A (from before disconnect)
  Line B (from before disconnect)
  Line A (from reconnect recovery — DUPLICATE)
  Line B (from reconnect recovery — DUPLICATE)
  Line C (from reconnect recovery — new, missed during gap)
  ```

### Root Cause
The original recovery code used `setTerminalLines((prev) => [...prev, ...replayLines])` which appended to existing lines instead of replacing them.

### Fix
**File**: `frontend/src/store/useRoomStore.js`

Clear terminal before replaying:
```javascript
const replayStdout = data.stdout.split('\n').map(text => ({ text, stream: 'stdout' }));
const replayStderr = data.stderr.split('\n').map(text => ({ text, stream: 'stderr', color: 'var(--red)' }));
setTerminalLines([...replayStdout, ...replayStderr]);  // Replace, don't append
```

### Why This Works
By setting the terminal lines directly (spreading into a new array) instead of appending to the previous state, we replace any partial output that was received before the disconnect with the complete output from the result endpoint. The user sees the complete, correct output without duplicates.

---

## Bug 11: RateLimitService `= null` Initializer

### Problem
The RateLimitService had `private final StringRedisTemplate redisTemplate = null;` — a final field explicitly initialized to null.

### Symptoms
- No runtime issues (Lombok constructor injection overrides the null)
- Confusing code — the `= null` suggests the field should be null, but it isn't

### Root Cause
Probably a copy-paste error or misunderstanding of Lombok's `@RequiredArgsConstructor`. The `= null` initializer is overridden by the generated constructor.

### Fix
```java
// Before:
private final StringRedisTemplate redisTemplate = null;

// After:
private final StringRedisTemplate redisTemplate;
```

### Why This Fixes It
A `final` field must be initialized exactly once. With `= null`, it's initialized before the constructor body runs. Then the Lombok-generated constructor assigns the injected value, overwriting null. This works correctly but is confusing and could hide injection issues.

---

## Bug 12: Duplicate MAX_CODE_SIZE Validation

### Problem
The maximum code size was validated twice — once by the `@Size` annotation on the `code` field and once by a manual check in the controller.

### Symptoms
- No functional issues (both checks enforced the same limit)
- Unnecessary code duplication
- If limits were changed, both places needed updating

### Fix
**File**: `backend/.../controller/ExecutionController.java`

Removed the manual check:
```java
// Before:
@PostMapping("/submit")
public ResponseEntity<?> submitCode(@Valid @RequestBody SubmitRequest request) {
    // ... rate limit check ...
    
    if (request.getCode().length() > MAX_CODE_SIZE) {  // ← Redundant!
        return ResponseEntity.badRequest()
            .body(Map.of("error", "Code exceeds maximum size..."));
    }
    
    Submission submission = executionService.submitCode(...);
}

// After:
@PostMapping("/submit")
public ResponseEntity<?> submitCode(@Valid @RequestBody SubmitRequest request) {
    // ... rate limit check ...  (manual size check removed)
    Submission submission = executionService.submitCode(...);
}
```

The `@Size(max = MAX_CODE_SIZE)` annotation on the `code` field handles this automatically via `@Valid`.
