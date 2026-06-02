# Redis Queue

## Purpose
Document the Redis-backed execution job queue — the core of the async processing pipeline that prevents Docker resource exhaustion.

## Architecture

```
┌─────────────┐     BRPOPLPUSH     ┌──────────────┐     LREM     ┌──────────────┐
│  Pending    │ ──────────────────>│  Processing  │ ────────────>│  Dead Letter │
│  (queue:    │                    │  (queue:     │              │  (queue:     │
│   pending)  │                    │   processing)│              │   deadletter)│
└─────────────┘                    └──────────────┘              └──────────────┘
       │                                  │                              │
       │ RPUSH (after TX commit)          │ Worker pops                   │
       │ from ExecutionService            │ @Scheduled 500ms              │
       │                                  │                              │
       ▼                                  ▼                              ▼
   Submission queued              Submission processing            Failed after 3 retries
```

## Why a Queue?

**Problem**: If 50 users submit code simultaneously, Docker would spin up 50 containers at once. Each container needs CPU (0.5 core), memory (128MB), and disk I/O. This would:
- Exhaust the host's CPU/memory
- Cause Docker daemon instability
- Make all executions slow due to resource contention

**Solution**: A single-writer queue processes one submission at a time:
- Single worker polls every 500ms
- Natural backpressure
- Dead letter isolation for failed jobs
- Retry with exponential backoff

## Implementation

### Queue Operations

**File**: `backend/.../service/QueueService.java`

```java
@Service
public class QueueService {
    
    private static final String PENDING_QUEUE = "queue:pending";
    private static final String PROCESSING_QUEUE = "queue:processing";
    private static final String DEAD_LETTER_QUEUE = "queue:deadletter";
    
    private final StringRedisTemplate redisTemplate;
    
    // Push to end of pending queue
    public void pushToQueue(String submissionId) {
        redisTemplate.opsForList().rightPush(PENDING_QUEUE, submissionId);
    }
    
    // Atomic pop from pending + push to processing
    // This prevents duplicate processing if the worker crashes
    public String popFromQueue() {
        return redisTemplate.opsForList()
            .rightPopAndLeftPush(PENDING_QUEUE, PROCESSING_QUEUE);
    }
    
    // Remove from processing queue when done
    public void removeFromProcessing(String submissionId) {
        redisTemplate.opsForList().remove(PROCESSING_QUEUE, 1, submissionId);
    }
    
    // Move to dead letter after exhausting retries
    public void pushToDeadLetter(String submissionId) {
        redisTemplate.opsForList().leftPush(DEAD_LETTER_QUEUE, submissionId);
    }
}
```

**Why `BRPOPLPUSH` (rightPopAndLeftPush)?** — This atomic operation:
1. Removes the item from pending queue
2. Pushes it to processing queue
3. If the worker crashes while processing, the item stays in processing (not lost)
4. A recovery process can check processing queue for stale items

This is the standard "reliable queue" pattern. Without it, if the worker crashed between `RPOP` and processing, the submission would be permanently lost.

### Worker

**File**: `backend/.../worker/QueueWorker.java`

```java
@Component
@ConditionalOnProperty(name = "worker.queue.enabled", havingValue = "true", matchIfMissing = true)
public class QueueWorker {

    @Scheduled(fixedDelay = 500)
    @Transactional
    public void processJobs() {
        String submissionId = queueService.popFromQueue();
        if (submissionId == null) return;
        
        // 1. Parse UUID (with error handling)
        UUID id = UUID.fromString(submissionId);
        
        // 2. Fetch submission from DB
        Submission submission = submissionRepository.findById(id)
            .orElseThrow();
        
        // 3. Mark as PROCESSING + broadcast event
        submission.setStatus(PROCESSING);
        submissionRepository.save(submission);
        broadcastService.broadcastEvent(roomId, submissionId, "processing", ...);
        
        try {
            // 4. Execute via Docker
            var result = dockerService.execute(submission);
            executionResultRepository.save(result);
            
            // 5. Mark as SUCCESS + broadcast
            submission.setStatus(SUCCESS);
            submissionRepository.save(submission);
            queueService.removeFromProcessing(submissionId);
            broadcastService.broadcastEvent(roomId, submissionId, "completed", ...);
            
        } catch (Exception e) {
            handleFailure(submission, e);
        }
    }
}
```

### Retry Logic

```java
private void handleFailure(Submission submission, Exception e) {
    submission.setRetryCount(submission.getRetryCount() + 1);
    
    if (submission.getRetryCount() >= submission.getMaxRetries()) {
        // Exhausted retries → dead letter
        submission.setStatus(DEAD_LETTER);
        submission.setErrorMessage(e.getMessage());
        submissionRepository.save(submission);
        queueService.removeFromProcessing(submissionId);
        queueService.pushToDeadLetter(submissionId);
        broadcastService.broadcastEvent(roomId, submissionId, "failed", ...);
    } else {
        // Exponential backoff: 2s, 4s, 8s
        long delay = (long) Math.pow(2, submission.getRetryCount()) * 1000;
        submission.setStatus(QUEUED);
        submission.setNextRetryAt(LocalDateTime.now().plusNanos(delay * 1_000_000));
        submissionRepository.save(submission);
        queueService.removeFromProcessing(submissionId);
        queueService.pushToQueue(submissionId);
    }
}
```

## Rate Limiting

**File**: `backend/.../config/RateLimitService.java`

The rate limiter uses Redis sorted sets for sliding-window counting:

```java
public boolean allowSubmission(String roomId) {
    String key = "ratelimit:submit:" + roomId;
    long now = System.currentTimeMillis();
    long windowStart = now - 60_000; // 60-second window
    
    // Remove old entries
    redisTemplate.opsForZSet().removeRangeByScore(key, 0, windowStart);
    
    // Count entries in current window
    Long count = redisTemplate.opsForZSet().size(key);
    
    if (count < 10) {  // max 10 per window
        redisTemplate.opsForZSet().add(key, String.valueOf(now), now);
        redisTemplate.expire(key, 60, TimeUnit.SECONDS);
        return true;
    }
    return false;  // Rate limited
}
```

**Fail-open behavior**: If Redis is down, rate limiting falls through to `return true` (allow the request). This is intentional — a Redis outage shouldn't block all code submissions. The tradeoff is that during a Redis outage, the rate limit is not enforced.

## Queue Monitoring

**Endpoint**: `GET /api/queue/status`
**Controller**: `backend/.../controller/QueueController.java`

Returns the current state of all three queues:
```json
{
  "pending": { "count": 3, "items": ["uuid1", "uuid2", "uuid3"] },
  "processing": { "count": 1, "items": ["uuid4"] },
  "deadLetter": { "count": 0, "items": [] }
}
```

Also supports replaying dead letter items:
```java
public void replayDeadLetter(String submissionId) {
    redisTemplate.opsForList().remove(DEAD_LETTER_QUEUE, 1, submissionId);
    pushToQueue(submissionId);
}
```

## Performance Considerations

### Queue Depth
At 500ms polling, the queue processes ~2 submissions/second. If submissions arrive faster:
- They accumulate in `queue:pending`
- No limit on pending queue size (could grow unbounded)
- Consider adding a maximum queue depth (e.g., 100) with rejection beyond that

### Redis Memory
Each submission ID is ~36 bytes (UUID string). At 1000 pending submissions, that's only ~36KB. Memory is not a concern.

### Blocking vs Polling
Current: `rightPopAndLeftPush` (non-blocking) — polls every 500ms.
Alternative: `BRPOPLPUSH` (blocking) — blocks until an item is available.
**Tradeoff**: Blocking is more efficient (no empty polls) but requires a separate thread per consumer. Single-worker polling at 500ms is simple and sufficient.

## Interview Questions

### Q: Why three queues instead of one?
The three-queue design provides observability and resiliency:
- **Pending**: Jobs waiting to be processed (normal state)
- **Processing**: Jobs currently being processed (if worker crashes, these need attention)
- **Dead Letter**: Jobs that failed after exhausting retries (need manual intervention)

### Q: What happens if the worker crashes mid-execution?
The submission stays in the `processing` queue. A recovery process (not yet implemented) could check for items in `processing` with a stale timestamp and re-queue them. Currently, a restart clears this state since the queues are in Redis (ephemeral if no persistence).

### Q: Why not use a message broker like RabbitMQ?
Redis was chosen because it's already in the stack (for rate limiting). Adding RabbitMQ would increase operational complexity for no additional benefit — a simple FIFO queue with basic retry semantics is all that's needed.

### Q: How do you handle poison messages?
Invalid UUID strings are caught and moved directly to dead letter without retry. Other exceptions (Docker failures, DB errors) follow the 3-retry → dead letter path.
