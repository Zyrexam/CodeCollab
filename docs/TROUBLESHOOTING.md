# Troubleshooting

## Purpose
Common failure scenarios, their symptoms, root causes, and debugging steps for the CodeCollab platform.

## Execution Failures

### 1. Docker Image Not Found

**Symptom**: Submission stays in QUEUED state, eventually moves to DEAD_LETTER. Log shows "Failed to process submission".

**Root cause**: Docker images (`codecollab-python`, `codecollab-java`, `codecollab-cpp`) haven't been built.

**Fix**:
```bash
docker build -t codecollab-python backend/docker/python/
docker build -t codecollab-java backend/docker/java/
docker build -t codecollab-cpp backend/docker/cpp/
```

**Verify**:
```bash
docker images | grep codecollab
```

### 2. Submission Stays QUEUED Forever

**Symptom**: After clicking "Run", the status shows "Running..." indefinitely. No output appears.

**Root cause**: Redis or PostgreSQL not running. The worker can't fetch or process the submission.

**Fix**: 
```bash
# Start infrastructure services
docker-compose -f backend/docker-compose.yml up -d

# Check Redis
docker exec -it codecollab-redis-1 redis-cli ping  # Should return PONG

# Check PostgreSQL
docker exec -it codecollab-postgres-1 pg_isready -U codecollab
```

### 3. "detached entity passed to persist" Error

**Symptom**: Worker crashes with Hibernate error about detached entity.

**Root cause**: `@Transactional` missing on `QueueWorker.processJobs()`. The `ExecutionResult` references `Submission` via `@OneToOne`, but without an active transaction, the Submission is detached when `executionResultRepository.save()` is called.

**Fix**: Ensure `@Transactional` is on the `processJobs()` method (it should be there — if someone removes it, add it back).

### 4. Empty Queue / Submission Never Processed

**Symptom**: Submission saved to DB but never processed by the worker.

**Root cause A**: Transaction commit timing — worker polls before DB transaction commits.

**Fix**: `ExecutionService` uses `TransactionSynchronizationManager.registerSynchronization()` with `afterCommit()` to push to Redis only after the DB transaction commits. Without this, the worker finds the submissionId in Redis but `findById()` returns empty.

**Root cause B**: `worker.queue.enabled=false` in properties.

**Fix**: Set `worker.queue.enabled=true` or remove the property (defaults to true).

### 5. Output Appears Incomplete After Reconnect

**Symptom**: After a WebSocket disconnection, the terminal shows partial output. The execution completed but some lines are missing.

**Root cause**: STOMP in-memory broker doesn't persist messages. Lines broadcast during the disconnect are lost.

**Fix**: The reconnect recovery feature fetches the full output from `GET /api/submissions/{id}/result?roomId={roomId}` when reconnection is detected during an active execution.

## Docker Issues

### 1. "docker: command not found"

**Symptom**: Backend logs show "Cannot run program \"docker\": CreateProcess error=2".

**Fix**: Install Docker Desktop and ensure the Docker CLI is in PATH.

### 2. Backend Can't Connect to Docker

**Symptom**: "docker: Error response from daemon: ..."

**Fix**: Ensure Docker Desktop is running. On Windows, Docker Desktop must be started manually.

### 3. Port Already in Use

**Symptom**: Backend fails to start with "Web server failed to start. Port 8080 was already in use."

**Fix**:
```bash
# Find the process using the port
netstat -ano | findstr :8080
# Kill the process
taskkill /PID <pid> /F
```

### 4. Volume Mount Path Issues on Windows

**Symptom**: Docker run fails with "the working directory 'C:/Program Files/Git/sandbox' is invalid".

**Root cause**: Git Bash converts Unix-style paths (`/sandbox`) to Windows paths (`C:/Program Files/Git/sandbox`).

**Fix**: Set `MSYS_NO_PATHCONV=1` before Docker commands, or use double slashes:
```bash
MSYS_NO_PATHCONV=1 docker run -v "/c/Users/...":/sandbox -w /sandbox ...
```

## Database Issues

### 1. "relation \"submissions\" does not exist"

**Symptom**: Backend fails to start with SQL error.

**Fix**: Ensure PostgreSQL is running. With `ddl-auto=update`, Hibernate creates tables automatically.

### 2. "Connection refused" to PostgreSQL

**Symptom**: Backend logs show "Connection to localhost:5432 refused".

**Fix**: Ensure the PostgreSQL container is running:
```bash
docker-compose -f backend/docker-compose.yml up -d postgres
```

## Frontend Issues

### 1. Monaco Editor Not Loading

**Symptom**: Blank editor area with loading skeleton.

**Root cause**: Monaco Editor loads from CDN (`@monaco-editor/react` downloads Monaco from jsDelivr). Network issues can prevent this.

**Fix**: Ensure internet access, or configure a local Monaco bundle.

### 2. WebSocket Connection Failed

**Symptom**: "Edit" and "Out" status indicators show "Disconnected" in red.

**Root cause A**: Backend not running on port 8080.

**Fix**: Start the backend:
```bash
cd backend && mvn spring-boot:run
```

**Root cause B**: Wrong port. The frontend hardcodes `localhost:8080` in multiple places.

**Fix**: Update the WS_URL in `useRoomStore.js` and COLLAB_WS in `RoomPage.jsx`.

### 3. STOMP Connection Shows "Connected" but No Output

**Symptom**: WebSocket status is green but terminal stays empty after clicking Run.

**Root cause**: The STOMP connection might be connected but subscriptions failed. Check browser console for subscription errors.

**Fix**: The `onConnect` callback re-subscribes on every connect. Check that the topic path matches (`/topic/room/{roomId}/output` vs `/topic/room/{roomId/output}` — missing closing brace is a common typo).

## Performance Issues

### 1. Slow Execution

**Symptom**: Code takes longer than expected to execute.

**Possible causes**:
- Docker image pull on first run (slow internet)
- Resource limits (128MB memory, 0.5 CPU)
- Queue backlog (multiple submissions ahead in line)

**Diagnostic**: Check logs for "processing time" metric in the completed event.

### 2. High Memory Usage

**Symptom**: Backend process uses excessive memory.

**Possible causes**:
- Terminal lines accumulate unbounded (frontend)
- Thread-per-request execution model (backend)
- Docker containers not cleaned up

## Debugging Commands

```bash
# Check Docker images
docker images | grep codecollab

# Check running containers  
docker ps | grep codecollab

# Check all containers (including stopped)
docker ps -a | grep codecollab

# Check Redis queues (container name depends on project dir name)
# If project is at ~/CodeCollab, containers are codecollab-redis-1 / codecollab-postgres-1
# If cloned elsewhere, replace 'codecollab' prefix accordingly
# Or use docker-compose service names: docker compose exec redis redis-cli ...
docker exec codecollab-redis-1 redis-cli LLEN queue:pending
docker exec codecollab-redis-1 redis-cli LLEN queue:processing
docker exec codecollab-redis-1 redis-cli LLEN queue:deadletter

# Check Redis rate limit keys
docker exec codecollab-redis-1 redis-cli KEYS "ratelimit:*"

# Check PostgreSQL submissions (also: docker compose exec postgres psql ...)
docker exec codecollab-postgres-1 psql -U codecollab -c "SELECT COUNT(*) FROM submissions;"
docker exec codecollab-postgres-1 psql -U codecollab -c "SELECT id, status, language, room_id FROM submissions ORDER BY created_at DESC LIMIT 5;"

# Check backend logs (tail mode)
cd backend && mvn spring-boot:run 2>&1 | grep -E "(ERROR|WARN|TIMEOUT|Failed)"

# Test frontend build
cd frontend && npm run build 2>&1
```

## Quick Diagnostic Flow

```
User clicks "Run", nothing happens:
  1. Check frontend console (F12 → Console)
     - Any JS errors? → Fix frontend code
     - STOMP connected? → Check "Out" indicator
  
  2. Check backend is running
     - Visit http://localhost:8080/actuator/health
     - Should return {"status":"UP"}
  
  3. Check infrastructure
     - Redis running? → docker exec codecollab-redis-1 redis-cli ping
     - PostgreSQL running? → docker exec... pg_isready
  
  4. Check Redis queue
     - LLEN queue:pending > 0? → Worker might be stuck
     - LLEN queue:deadletter > 0? → Submissions failing
  
  5. Check backend logs
     - ERROR level logs? → Investigate
     - QueueWorker processing? → Look for "Processing submission" log
