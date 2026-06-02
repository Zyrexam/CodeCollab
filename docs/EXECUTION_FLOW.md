# Execution Flow

## Purpose
Trace the complete lifecycle of a code submission — from the user clicking "Run" to seeing output in the terminal. Every step references the actual implementation.

## Sequence Diagram

```
Browser                    Backend                    Redis          PostgreSQL      Docker
   │                         │                         │                │              │
   │  POST /api/submit       │                         │                │              │
   │────────────────────────>│                         │                │              │
   │                         │                         │                │              │
   │  Rate limit check       │                         │                │              │
   │  (RateLimitService)     │                         │                │              │
   │                         │                         │                │              │
   │  Save Submission        │                         │                │              │
   │  (QUEUED)               │────────────────────────>│              │              │
   │                         │                         │                │              │
   │  After TX commit:       │                         │                │              │
   │  RPUSH queue:pending    │                         │                │              │
   │                         │────────────────────────>│                │              │
   │                         │                         │                │              │
   │  { submissionId }       │                         │                │              │
   │<────────────────────────│                         │                │              │
   │                         │                         │                │              │
   │  [500ms later...]       │                         │                │              │
   │                         │  BRPOPLPUSH →           │                │              │
   │                         │  queue:processing       │                │              │
   │                         │<────────────────────────│               │              │
   │                         │                         │                │              │
   │                         │  findById(id)           │                │              │
   │                         │────────────────────────────────────────>│              │
   │                         │                         │                │              │
   │  Broadcast 'processing' │                         │                │              │
   │  STOMP /topic/room/X    │                         │                │              │
   │<════════════════════════│                         │                │              │
   │                         │                         │                │              │
   │                         │  Create temp dir        │                │              │
   │                         │  Write code file        │                │              │
   │                         │  docker run --rm ...    │                │              │
   │                         │───────────────────────────────────────────────────────>│
   │                         │                         │                │              │
   │                         │  Stream stdout line     │                │              │
   │  STOMP /topic/room/X    │  (xN lines)             │                │              │
   │<════════════════════════│                         │                │              │
   │                         │                         │                │              │
   │                         │  Process exits          │                │              │
   │                         │<───────────────────────────────────────────────────────│
   │                         │                         │                │              │
   │                         │  Save ExecutionResult   │                │              │
   │                         │────────────────────────────────────────>│              │
   │                         │                         │                │              │
   │                         │  Update status=SUCCESS  │                │              │
   │                         │────────────────────────────────────────>│              │
   │                         │                         │                │              │
   │                         │  LREM queue:processing  │                │              │
   │                         │────────────────────────>│                │              │
   │                         │                         │                │              │
   │  Broadcast 'completed'  │                         │                │              │
   │  STOMP /topic/room/X    │                         │                │              │
   │<════════════════════════│                         │                │              │
   │                         │                         │                │              │
   │  GET /room/X/submissions│                         │                │              │
   │────────────────────────>│                         │                │              │
   │                         │────────────────────────────────────────>│              │
   │  [submission history]   │                         │                │              │
   │<────────────────────────│                         │                │              │
```

## Step-by-Step Flow

### Step 1: User Clicks Run
**File**: `frontend/src/pages/RoomPage.jsx` → `handleRun()`
```javascript
function handleRun() {
  const code = editorRef.current?.getValue();
  if (code) {
    store.runCode(code, lang.toLowerCase());
  }
}
```
Also bound to Ctrl/Cmd+Enter via `useEffect` with a `keydown` listener.

### Step 2: Frontend Sends Submission
**File**: `frontend/src/store/useRoomStore.js` → `runCode()`
```javascript
const runCode = useCallback(async (code, language) => {
  // Check STOMP connection first
  if (connectionStatus !== 'connected') { /* show warning */ return; }
  
  cancelRun();          // Reset previous run state
  setTerminalLines([]); // Clear terminal
  
  const response = await fetch('http://localhost:8080/api/submit', {
    method: 'POST',
    body: JSON.stringify({ language, code, roomId, userId: 'user' })
  });
  const data = await response.json();
  setCurrentSubmissionId(data.submissionId);
}, [cancelRun, roomId, connectionStatus]);
```
**Key detail**: `connectionStatus` is in the dependency array so the callback is recreated when the STOMP connection state changes. However, this means `runCode` is a new function on every connection change.

### Step 3: Backend Validates and Persists
**File**: `backend/.../controller/ExecutionController.java`
```java
@PostMapping("/submit")
public ResponseEntity<?> submitCode(@Valid @RequestBody SubmitRequest request) {
    // 1. Rate limiting check
    if (!rateLimitService.allowSubmission(request.getRoomId())) {
        return 429 Too Many Requests;
    }
    // 2. Save to DB through service
    Submission submission = executionService.submitCode(...);
    // 3. Return submissionId (queue happens after TX commit)
    return 200 { submissionId, status: "queued", remainingTokens };
}
```

### Step 4: Transaction-Coordinated Queue Push
**File**: `backend/.../service/ExecutionService.java`
```java
@Transactional
public Submission submitCode(...) {
    Submission submission = submissionRepository.save(new Submission(QUEUED));
    String submissionId = submission.getId().toString();
    
    // CRITICAL: Don't push to Redis until DB transaction commits
    TransactionSynchronizationManager.registerSynchronization(
        new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                queueService.pushToQueue(submissionId);
            }
        }
    );
    return submission;
}
```
**Why this matters**: Without `afterCommit()`, the worker polls Redis immediately, finds the submissionId, but the DB transaction hasn't committed yet — `findById()` returns empty at PostgreSQL READ COMMITTED isolation level. This was a real bug (see BUG_FIX_HISTORY.md).

### Step 5: Worker Picks Up the Job
**File**: `backend/.../worker/QueueWorker.java`
```java
@Scheduled(fixedDelay = 500)
@Transactional
public void processJobs() {
    String submissionId = queueService.popFromQueue(); // BRPOPLPUSH
    if (submissionId == null) return;
    
    UUID id = UUID.fromString(submissionId); // Parse (with error handling)
    Submission submission = submissionRepository.findById(id).orElse(null);
    
    submission.setStatus(PROCESSING);
    submissionRepository.save(submission);
    
    broadcastService.broadcastEvent(roomId, submissionId, "processing", ...);
    
    try {
        var result = dockerService.execute(submission);
        executionResultRepository.save(result);
        submission.setStatus(SUCCESS);
        submissionRepository.save(submission);
        queueService.removeFromProcessing(submissionId);
        broadcastService.broadcastEvent(roomId, submissionId, "completed", ...);
    } catch (Exception e) {
        // Retry with exponential backoff or move to dead letter
        handleFailure(submission, e);
    }
}
```
**Key details**:
- `@Transactional` keeps the Hibernate persistence context open — critical because `ExecutionResult` has a `@OneToOne` reference to `Submission`
- `BRPOPLPUSH` atomically moves from `pending` → `processing` (prevents duplicate processing)
- 3 retries with exponential backoff (2s, 4s, 8s) before dead letter

### Step 6: Docker Execution
**File**: `backend/.../service/DockerService.java`
```java
public ExecutionResult execute(Submission submission) throws Exception {
    // 1. Create temp directory
    String workDir = createWorkDirectory(submissionId);
    
    // 2. Write code to file (main.py, Main.java, or main.cpp)
    String codeFile = writeCodeFile(workDir, submission);
    
    // 3. Build docker run command with all security flags
    List<String> dockerCommand = buildDockerCommand(submission, workDir, codeFile);
    
    // 4. Start process
    Process process = new ProcessBuilder(dockerCommand).start();
    
    // 5. Stream stdout/stderr in separate daemon threads
    startStreamReader(process.getInputStream(), ...);   // stdout
    startStreamReader(process.getErrorStream(), ...);   // stderr
    
    // 6. Wait with timeout
    boolean finished = process.waitFor(sandboxTimeout, SECONDS);
    if (!finished) {
        process.destroyForcibly();
        stopOrphanContainer(cidFile);  // Critical cleanup!
        throw new RuntimeException("Execution timeout");
    }
    
    // 7. Collect output, cleanup temp dir, return result
    cleanupWorkDirectory(workDir);
    return ExecutionResult.builder().stdout(stdout).stderr(stderr).exitCode(exitCode).build();
}
```

### Step 7: Output Streaming
**File**: `backend/.../service/OutputBroadcastService.java`
```java
public void broadcastOutputLine(String roomId, String submissionId, String line, String stream) {
    messagingTemplate.convertAndSend(
        "/topic/room/" + roomId + "/output",
        Map.of("submissionId", submissionId, "stream", stream, "type", "line", "text", line)
    );
}
```
The frontend receives each line and appends it to `terminalLines` state:
```javascript
const outputSub = client.subscribe('/topic/room/' + roomId + '/output', (message) => {
  const data = JSON.parse(message.body);
  if (data.type === 'line') {
    setTerminalLines((prev) => [...prev, { text: data.text, stream: data.stream }]);
  }
});
```

### Step 8: History Refresh
After the 'completed' event is received, the frontend automatically fetches updated submission history:
```javascript
useEffect(() => {
  if (!isRunning && currentSubmissionId === null && activityItems.length > 0) {
    const lastActivity = activityItems[activityItems.length - 1];
    if (lastActivity.text.includes('successfully') || lastActivity.text.includes('failed')) {
      setTimeout(fetchHistory, 500); // Small delay to let DB persist
    }
  }
}, [isRunning, currentSubmissionId, activityItems]);
```

## Failure Scenarios

| Scenario | Where Handled | Behavior |
|---|---|---|
| Rate limit exceeded | ExecutionController → 429 | Returns error message, frontend shows nothing (gap) |
| Redis unavailable | RateLimitService → try/catch | Fails open (allows request), logs warning |
| DB transaction fails | ExecutionService → @Transactional | Rolls back, no queue push |
| Worker finds invalid UUID | QueueWorker → try/catch | Moves to dead letter queue |
| DB unavailable at worker time | QueueWorker → try/catch | Moves to dead letter queue |
| Docker container hangs | DockerService → waitFor(timeout) | Kills process, stops container via cidfile |
| Docker image not found | DockerService → exception | Worker retries 3×, then dead letter |
| STOMP disconnect mid-execution | useRoomStore → reconnect recovery | Fetches final result from REST API |
| JVM killed with running containers | BackendApplication → shutdown hook | `docker ps -q --filter ancestor=codecollab-*` → `docker stop` |
