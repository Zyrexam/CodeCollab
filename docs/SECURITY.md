# Security

## Purpose
Document all security measures implemented across the codebase — input validation, sandboxing, rate limiting, CORS, and defense-in-depth layers.

## Security Layers

```
┌─────────────────────────────────────────────────────────────────┐
│                      Layer 1: Browser                            │
│  - Monaco Editor (no eval of untrusted code)                    │
│  - User types code, but it's sent to server for execution       │
└─────────────────────────────────────────────────────────────────┘
                              │
┌─────────────────────────────▼───────────────────────────────────┐
│                  Layer 2: REST API                               │
│  - @Valid + @NotBlank + @Size on all inputs                     │
│  - MAX_CODE_SIZE = 100,000 characters                           │
│  - Rate limiting: 10 submissions/room/60s                       │
│  - @CrossOrigin(origins = "*") (dev-only, restrict in prod)     │
│  - X-Correlation-Id for request tracing                         │
└─────────────────────────────────────────────────────────────────┘
                              │
┌─────────────────────────────▼───────────────────────────────────┐
│                  Layer 3: Application Logic                      │
│  - Transaction-coordinated queue push (avoids race conditions)   │
│  - Retry with exponential backoff (3 attempts)                  │
│  - Dead letter isolation for failed jobs                        │
│  - UUID parsing with try/catch (poison message handling)        │
└─────────────────────────────────────────────────────────────────┘
                              │
┌─────────────────────────────▼───────────────────────────────────┐
│                  Layer 4: Docker Sandbox                         │
│  - --network none: no internet access                           │
│  - --read-only: filesystem is read-only                         │
│  - --cap-drop ALL: no Linux capabilities                        │
│  - --security-opt no-new-privileges: no privilege escalation    │
│  - --user 1000:1000: non-root execution                         │
│  - --memory 128m: memory limit                                  │
│  - --cpus 0.5: CPU limit                                        │
│  - --ulimit nproc=100: process limit (prevents fork bombs)      │
│  - --ulimit nofile=128: file descriptor limit                   │
│  - --ulimit core=0: no core dumps                               │
│  - --tmpfs: isolated temp space with noexec                     │
│  - 10s timeout enforced by JVM                                  │
└─────────────────────────────────────────────────────────────────┘
                              │
┌─────────────────────────────▼───────────────────────────────────┐
│                  Layer 5: Orchestration                          │
│  - Orphan container cleanup via --cidfile + docker stop         │
│  - JVM shutdown hook cleans up all codecollab containers        │
│  - Container auto-removed after exit (--rm)                     │
│  - Temp directory cleaned up after execution                    │
└─────────────────────────────────────────────────────────────────┘
```

## Input Validation

### SubmitRequest Validation

**File**: `backend/.../controller/ExecutionController.java` (inner class)

```java
@Data
public static class SubmitRequest {
    @NotBlank(message = "Language is required")
    @Size(max = 20, message = "Language must be ≤ 20 characters")
    private String language;
    
    @NotBlank(message = "Code is required")
    @Size(max = 100_000, message = "Code exceeds maximum size")
    private String code;
    
    @NotBlank(message = "Room ID is required")
    @Size(max = 50, message = "Room ID must be ≤ 50 characters")
    private String roomId;
    
    @Size(max = 50, message = "User ID must be ≤ 50 characters")
    private String userId;
}
```

**Note**: The `language` field accepts any string up to 20 characters but should ideally validate against allowed values (`python`, `java`, `c++`, `cpp`). Currently, an unsupported language falls through to the `default` case in DockerService which runs `cat` on the code file.

### Global Exception Handler

**File**: `backend/.../config/GlobalExceptionHandler.java`

```java
@ControllerAdvice
public class GlobalExceptionHandler {
    
    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<?> handleValidationErrors(MethodArgumentNotValidException ex) {
        // Returns structured error with field-level details
        return ResponseEntity.badRequest().body(Map.of(
            "error", "Validation failed",
            "details", "field: error message; ..."
        ));
    }
    
    @ExceptionHandler(Exception.class)
    public ResponseEntity<?> handleGeneric(Exception ex) {
        // Never returns stack traces to the client
        return ResponseEntity.status(500).body(Map.of(
            "error", "An internal error occurred. Please try again."
        ));
    }
}
```

## Docker Sandbox Security

### All 13 Docker Flags

| Flag | Value | What It Prevents |
|---|---|---|
| `--rm` | | Container accumulation |
| `--memory` | 128m | Memory exhaustion attacks |
| `--memory-swap` | 128m | Swap usage (can't exceed 128MB) |
| `--cpus` | 0.5 | CPU exhaustion on host |
| `--read-only` | | Modifying system files |
| `--tmpfs` | /tmp:rw,noexec,nosuid,size=64m | Writing executables to /tmp |
| `--network` | none | Network calls, data exfiltration |
| `--security-opt` | no-new-privileges | Privilege escalation |
| `--cap-drop` | ALL | All Linux capabilities |
| `--ulimit nproc` | 100:100 | Fork bombs |
| `--ulimit nofile` | 128:128 | File descriptor exhaustion |
| `--ulimit core` | 0 | Core dumps (memory leaks) |
| `--user` | 1000:1000 | Root access |

### Dockerfile Security

Each Dockerfile:
1. Creates a non-root user (`sandbox` with uid 1000)
2. Removes dangerous binaries (`gcc`, `g++`, `kill`, `killall`, `nohup`)
3. Sets working directory to `/sandbox`
4. Switches to non-root user before execution

## Rate Limiting

### Redis Sliding Window

**File**: `backend/.../config/RateLimitService.java`

- **Window**: 60 seconds
- **Limit**: 10 submissions per room per window
- **Storage**: Redis sorted set with timestamps as scores
- **Cleanup**: Old entries removed on each request
- **Fail-open**: If Redis is down, requests are allowed (returns `true`)

## CORS

Current configuration:
```java
@CrossOrigin(origins = "*")           // ExecutionController
.setAllowedOriginPatterns("*")         // WebSocketConfig (STOMP)
.setAllowedOriginPatterns("*")         // WebSocketRawConfig (Yjs)
```

**Dev only**: Wildcard origins are fine for local development. For production, restrict to the frontend's actual domain.

## Logging Security

- `spring.jpa.show-sql=false` — SQL bind parameters not logged
- `GlobalExceptionHandler` — stack traces logged at `ERROR` level but never returned to client
- `RequestLoggingFilter` — logs method, path, status, duration (not request body)
- Correlation IDs (`X-Correlation-Id`) — enables tracing requests through logs without exposing internals

## Orphan Container Prevention

### Per-execution (DockerService)
```
1. docker run --cidfile /path/.cid ...   # Save container ID on creation
2. On timeout: docker stop --time 2 {id}  # Stop gracefully
3.              docker rm --force {id}     # Remove container
```

### JVM Shutdown (BackendApplication)
```
1. Shutdown hook registered via Runtime.addShutdownHook()
2. On SIGTERM/SIGINT: docker ps -q --filter ancestor=codecollab-*
3.                     docker stop --time 2 {ids...}
```

## Interview Questions

### Q: What happens if user code tries to write to the filesystem?
The container has `--read-only` filesystem. Any write to non-volume paths fails with `OSError: [Errno 30] Read-only file system`. The /tmp directory is a tmpfs mount with 64MB limit and noexec flag, so users can write temp files but can't execute them.

### Q: Can user code access the host network?
No. `--network none` completely disables networking. The container has no network interfaces, no route table, and no way to communicate with anything outside itself.

### Q: What prevents a fork bomb?
Two layers:
1. `--ulimit nproc=100:100` limits the container to 100 processes max
2. `--memory 128m` ensures even if 100 processes are spawned, total memory can't exceed 128MB

### Q: What happens if Redis is down during rate limiting?
The rate limiter catches the `Exception` (connection refused, timeout, etc.) and logs a warning. It returns `true` (allow the request) because blocking all users during a Redis outage is worse than temporarily disabling rate limiting.

### Q: Is it safe to have `ddl-auto=update` in production?
No. Hibernate's `update` can drop columns or make incorrect assumptions about the existing schema. For production, use versioned migrations (Flyway/Liquibase). The current setting is appropriate for development only.
