# Database

## Purpose
Document the PostgreSQL schema, JPA entity relationships, query patterns, and performance considerations for CodeCollab.

## Configuration

**File**: `backend/src/main/resources/application.properties`
```properties
spring.datasource.url=${SPRING_DATASOURCE_URL:jdbc:postgresql://localhost:5432/codecollab}
spring.datasource.username=${SPRING_DATASOURCE_USERNAME:codecollab}
spring.datasource.password=${SPRING_DATASOURCE_PASSWORD:codecollab}
spring.datasource.driver-class-name=org.postgresql.Driver

spring.jpa.hibernate.ddl-auto=update
spring.jpa.show-sql=false
spring.jpa.open-in-view=false
```

**Key settings**:
- `ddl-auto=update` — Hibernate auto-creates/alters tables on startup. Safe for development, but should use Flyway/Liquibase for production migrations.
- `show-sql=false` — Disabled in production to avoid leaking bind parameters to logs.
- `open-in-view=false` — Prevents lazy loading in the presentation layer (OSIV anti-pattern). Forces developers to fetch all needed data within the transactional service layer.

## Schema

### `submissions` table

**Entity**: `backend/.../model/Submission.java`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | UUID | PK, auto-generated | `GenerationType.UUID` |
| `language` | VARCHAR(255) | NOT NULL | `python`, `java`, `c++`, `cpp` |
| `code` | TEXT | NOT NULL | Raw user code |
| `room_id` | VARCHAR(255) | NOT NULL | Room scoping |
| `user_id` | VARCHAR(255) | nullable | User identifier |
| `status` | VARCHAR(255) | ENUM string | QUEUED, PROCESSING, SUCCESS, FAILED, DEAD_LETTER |
| `retry_count` | INTEGER | default 0 | Current retry attempt |
| `max_retries` | INTEGER | default 3 | Maximum retries before dead letter |
| `next_retry_at` | TIMESTAMP | nullable | When to retry (for exponential backoff) |
| `locked_by` | VARCHAR(255) | nullable | Worker ID that's processing this |
| `locked_at` | TIMESTAMP | nullable | When the worker locked it |
| `error_type` | VARCHAR(255) | nullable | Error classification |
| `error_message` | TEXT | nullable | Error details |
| `processing_time_ms` | INTEGER | nullable | Execution duration |
| `created_at` | TIMESTAMP | NOT NULL | Auto-set via `@PrePersist` |
| `updated_at` | TIMESTAMP | nullable | Auto-set via `@PreUpdate` |

```sql
CREATE TABLE submissions (
    id UUID PRIMARY KEY,
    language VARCHAR(255) NOT NULL,
    code TEXT NOT NULL,
    room_id VARCHAR(255) NOT NULL,
    user_id VARCHAR(255),
    status VARCHAR(255),
    retry_count INTEGER DEFAULT 0,
    max_retries INTEGER DEFAULT 3,
    next_retry_at TIMESTAMP,
    locked_by VARCHAR(255),
    locked_at TIMESTAMP,
    error_type VARCHAR(255),
    error_message TEXT,
    processing_time_ms INTEGER,
    created_at TIMESTAMP NOT NULL,
    updated_at TIMESTAMP
);
```

### `execution_results` table

**Entity**: `backend/.../model/ExecutionResult.java`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `submission_id` | UUID | PK, FK → submissions.id | Shared primary key (`@MapsId`) |
| `stdout` | TEXT | | Captured stdout |
| `stderr` | TEXT | | Captured stderr |
| `exit_code` | INTEGER | | Process exit code |
| `memory_used_bytes` | BIGINT | nullable | Memory measurement |
| `cpu_time_ms` | INTEGER | nullable | CPU time measurement |
| `executed_at` | TIMESTAMP | | Auto-set via `@PrePersist` |

```sql
CREATE TABLE execution_results (
    submission_id UUID PRIMARY KEY REFERENCES submissions(id),
    stdout TEXT,
    stderr TEXT,
    exit_code INTEGER,
    memory_used_bytes BIGINT,
    cpu_time_ms INTEGER,
    executed_at TIMESTAMP
);
```

**Design decision — Shared primary key**: `ExecutionResult` uses `@MapsId` which means `submission_id` is both the PK and the FK. This enforces a 1:1 relationship — each submission has exactly one execution result. The alternative (separate ID + unique FK constraint) would be equivalent but this is more explicit.

## Repository Queries

**File**: `backend/.../repository/SubmissionRepository.java`

```java
public interface SubmissionRepository extends JpaRepository<Submission, UUID> {
    
    // Room-scoped: returns submission only if it belongs to the given room
    Optional<Submission> findByIdAndRoomId(UUID id, String roomId);
    
    // Room-scoped: returns all submissions for a room, newest first
    List<Submission> findByRoomIdOrderByCreatedAtDesc(String roomId);
    
    // Used by QueueWorker for retry logic
    @Query("SELECT s FROM Submission s WHERE s.status = 'QUEUED' AND ...")
    List<Submission> findPendingJobs(@Param("now") LocalDateTime now);
    
    // Used for admin/debug endpoints
    List<Submission> findByStatus(SubmissionStatus status);
}
```

**Key pattern**: All user-facing queries filter by `roomId` to enforce room isolation. The only query that doesn't is `findById(id)` in QueueWorker — but that's processing a specific submission by its globally-unique UUID, not exposing data to a user.

## Service Layer

### ExecutionService

**File**: `backend/.../service/ExecutionService.java`

```java
@Transactional
public Submission submitCode(String language, String code, String roomId, String userId) {
    Submission submission = Submission.builder()
        .language(language.toLowerCase())
        .code(code)
        .roomId(roomId)
        .userId(userId != null ? userId : "anonymous")
        .status(SubmissionStatus.QUEUED)
        .retryCount(0)
        .maxRetries(3)
        .nextRetryAt(LocalDateTime.now())
        .build();
    
    submission = submissionRepository.save(submission);
    
    // CRITICAL: Push to Redis AFTER the DB transaction commits.
    // See BUG_FIX_HISTORY.md for the race condition this prevents.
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

## Performance Considerations

### Indexes
- `room_id` should be indexed for the `findByRoomIdOrderByCreatedAtDesc` query (common query)
- `status + next_retry_at` composite index would help `findPendingJobs`
- Currently no explicit indexes beyond the PK — Hibernate with `ddl-auto=update` doesn't create them automatically

### N+1 Query Risk
`ExecutionResult` has `@OneToOne` with `Submission`. When fetching submissions for room history:
```java
List<Submission> findByRoomIdOrderByCreatedAtDesc(String roomId);
```
This returns submissions without their execution results (lazy loading). If the frontend later needs results, each access triggers an additional query. Currently the frontend only displays submission metadata, not results, so this isn't triggered.

### Transaction Boundaries
- `ExecutionService.submitCode()` — one TX: save submission → afterCommit → push to Redis
- `QueueWorker.processJobs()` — one TX: fetch submission → execute → save result → cleanup
- The `@Transactional` on QueueWorker is critical because:
  1. The Submission entity must remain MANAGED for `@OneToOne` with ExecutionResult
  2. Without it, saving ExecutionResult would throw "detached entity passed to persist"

## Interview Questions

### Q: Why use `afterCommit` instead of pushing to Redis immediately?
The worker polls Redis every 500ms. If we push to Redis before the DB transaction commits, the worker finds the submissionId, tries `findById()`, and gets empty because PostgreSQL's READ COMMITTED isolation means the transaction isn't visible yet. The submission moves to dead letter as a false positive.

### Q: Why `ddl-auto=update` instead of Flyway?
For development speed. Hibernate's `update` is convenient but dangerous in production — it can drop columns or make assumptions about existing data. A production deployment should use Flyway/Liquibase for versioned, auditable migrations.

### Q: Why `open-in-view=false`?
The Open Session In View (OSIV) pattern keeps the Hibernate session open during view rendering, allowing lazy loading. This is an anti-pattern because it:
- Holds database connections longer than necessary
- Masks N+1 query problems
- Can cause lazy loading exceptions in unexpected places
- Prevents connection pooling from working efficiently
