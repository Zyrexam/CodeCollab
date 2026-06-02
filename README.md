# CodeCollab — Real-Time Collaborative Code Execution Platform
## Project Blueprint & IDE Setup Guide

---

## 🎯 Project Goal
Build a mini LeetCode-style platform where users can write, execute, and collaborate on code in real-time. Focus on backend engineering depth — Docker sandboxing, WebSockets, Redis queuing.

---

## 🏗️ System Architecture

```
User Browser
     │
     ▼
React Frontend (Monaco Editor)
     │
     ├── HTTP REST ──────────► Spring Boot API
     │                               │
     └── WebSocket ◄─────────────────┤
                                     │
                              Redis Queue
                              (execution jobs)
                                     │
                              Docker Executor
                              (sandboxed container
                               per submission)
                                     │
                              PostgreSQL
                              (submissions, results,
                               user sessions)
```

---

## 🛠️ Tech Stack

| Layer | Technology | Why |
|-------|-----------|-----|
| Frontend | React + Monaco Editor | VS Code editor in browser |
| Backend | Spring Boot | REST API + WebSocket server |
| Queue | Redis | Fast job queue for executions |
| Execution | Docker | Sandboxed, isolated code runs |
| Database | PostgreSQL | Store submissions and results |
| Real-time | WebSockets (STOMP) | Stream output back to user |
| Container | Docker Compose | Run everything locally |

---

## 📁 Folder Structure

```
codecollab/
├── backend/
│   ├── src/main/java/com/codecollab/
│   │   ├── controller/
│   │   │   ├── ExecutionController.java      # REST endpoints
│   │   │   └── CollabController.java         # WebSocket endpoints
│   │   ├── service/
│   │   │   ├── ExecutionService.java         # Core execution logic
│   │   │   ├── DockerService.java            # Docker container mgmt
│   │   │   └── QueueService.java             # Redis queue logic
│   │   ├── model/
│   │   │   ├── Submission.java               # Code submission entity
│   │   │   └── ExecutionResult.java          # Result entity
│   │   ├── repository/
│   │   │   └── SubmissionRepository.java
│   │   └── config/
│   │       ├── WebSocketConfig.java
│   │       └── RedisConfig.java
│   ├── pom.xml
│   └── Dockerfile
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   │   ├── Editor.jsx                    # Monaco editor wrapper
│   │   │   ├── Output.jsx                    # Execution output panel
│   │   │   └── Toolbar.jsx                   # Language selector, run btn
│   │   ├── hooks/
│   │   │   └── useWebSocket.js               # WebSocket hook
│   │   └── App.jsx
│   └── package.json
├── docker/
│   ├── python/Dockerfile                     # Python sandbox image
│   ├── java/Dockerfile                       # Java sandbox image
│   └── cpp/Dockerfile                        # C++ sandbox image
└── docker-compose.yml                        # Orchestrate everything
```

---

## 🔧 Prerequisites & IDE Setup

### Required Installations
```bash
# 1. Java 17+
java -version

# 2. Maven
mvn -version

# 3. Node.js 18+
node -version

# 4. Docker Desktop
docker -version
docker-compose -version

# 5. Redis (via Docker, no install needed)
# 6. PostgreSQL (via Docker, no install needed)
```

### Recommended IDE Setup (IntelliJ)
- Install **Spring Boot plugin**
- Install **Docker plugin**
- Enable annotation processing (for Lombok)
- Set JDK to Java 17

### Recommended IDE Setup (VS Code)
- Install **Extension Pack for Java**
- Install **Spring Boot Extension Pack**
- Install **Docker extension**
- Install **ES7+ React snippets**

---

## 🚀 Phase-wise Build Plan

### Phase 1 — Backend Foundation (Week 1)
**Goal:** Spring Boot running, PostgreSQL connected, basic REST API working

Tasks:
- [ ] Init Spring Boot project (Spring Web, JPA, WebSocket, Redis, Docker)
- [ ] Set up `docker-compose.yml` with PostgreSQL + Redis
- [ ] Create `Submission` entity and repository
- [ ] Build `/api/submit` POST endpoint (accepts code + language)
- [ ] Return submission ID immediately (async execution)

```java
// POST /api/submit
{
  "language": "python",
  "code": "print('hello world')",
  "sessionId": "abc123"
}

// Response
{
  "submissionId": "uuid",
  "status": "QUEUED"
}
```

---

### Phase 2 — Docker Execution Engine (Week 1-2)
**Goal:** Actually run code in isolated containers

Tasks:
- [ ] Create sandbox Docker images for Python, Java, C++
- [ ] Build `DockerService` — spin up container, run code, capture output
- [ ] Set resource limits: CPU 0.5, Memory 128MB, Timeout 10s
- [ ] Kill container after execution (no lingering processes)
- [ ] Handle compilation errors vs runtime errors separately

```java
// DockerService.java core logic
String[] cmd = {
    "docker", "run", "--rm",
    "--memory=128m", "--cpus=0.5",
    "--network=none",              // no internet access
    "--timeout=10",
    "codecollab-python",           // sandbox image
    "python3", "-c", userCode
};
```

---

### Phase 3 — Redis Queue (Week 2)
**Goal:** Handle concurrent submissions without overwhelming Docker

Tasks:
- [ ] Push submission to Redis queue on `/api/submit`
- [ ] Build worker that polls queue and executes one at a time
- [ ] Store result back in PostgreSQL with status (QUEUED → RUNNING → DONE)
- [ ] Handle queue overflow (max 50 pending jobs)

```java
// QueueService.java
redisTemplate.opsForList().leftPush("execution-queue", submissionId);

// Worker polls every 500ms
String submissionId = redisTemplate.opsForList().rightPop("execution-queue");
```

---

### Phase 4 — WebSocket Streaming (Week 2-3)
**Goal:** Stream output back to user in real-time

Tasks:
- [ ] Configure STOMP WebSocket in Spring Boot
- [ ] User subscribes to `/topic/result/{submissionId}`
- [ ] Stream stdout line by line as Docker executes
- [ ] Send final status (SUCCESS/ERROR/TIMEOUT) at end

```javascript
// Frontend WebSocket hook
const client = new Client({
  brokerURL: 'ws://localhost:8080/ws',
  onConnect: () => {
    client.subscribe(`/topic/result/${submissionId}`, (msg) => {
      setOutput(prev => prev + msg.body);
    });
  }
});
```

---

### Phase 5 — React Frontend (Week 3)
**Goal:** Clean editor UI with real-time output

Tasks:
- [ ] Integrate Monaco Editor (`@monaco-editor/react`)
- [ ] Language selector dropdown (Python, Java, C++)
- [ ] Run button → POST to `/api/submit` → subscribe to WebSocket
- [ ] Output panel with live streaming
- [ ] Basic syntax highlighting

---

### Phase 6 — Collaborative Editing (Week 4) *(Bonus)*
**Goal:** Multiple users editing same file

Tasks:
- [ ] Session-based rooms (generate room ID)
- [ ] Broadcast editor changes via WebSocket to all room members
- [ ] Show cursor positions of other users (basic)

---

## 📊 Key Engineering Decisions to Document

These are what interviewers will ask — have answers ready:

**1. Why Docker for sandboxing?**
Each submission runs in a fresh, isolated container with no network access, limited CPU/memory, and auto-cleanup. Prevents malicious code from affecting the host system.

**2. Why Redis queue instead of direct execution?**
If 50 users submit simultaneously, direct execution would spin up 50 Docker containers. Redis queue serializes execution, prevents resource exhaustion, and gives us backpressure control.

**3. How do you prevent infinite loops?**
`--timeout=10` flag on Docker run. Container is killed after 10 seconds regardless of state.

**4. Why WebSockets over polling?**
Polling every 500ms for output is wasteful. WebSockets give us push-based, low-latency streaming of stdout as it's produced.

**5. How do you handle compilation errors?**
Separate exit codes — compiler errors (exit 1 before runtime) are caught and returned as `COMPILATION_ERROR` status, distinct from `RUNTIME_ERROR`.

---

## 🎯 Resume Bullets (After Building)

```
• Built a real-time collaborative code execution platform supporting Python,
  Java, and C++ using Docker sandboxing with CPU (0.5 core) and memory
  (128MB) resource limits per submission.

• Implemented a Redis-backed execution queue handling 50+ concurrent
  submissions with backpressure control, reducing container spawn conflicts
  by serializing job processing.

• Engineered WebSocket-based (STOMP) real-time output streaming, delivering
  live stdout to users with under 200ms latency from execution to display.
```

---

## 🔑 Keywords Added to Resume
`Docker`, `Redis`, `WebSockets`, `Sandboxing`, `Real-time systems`, `Concurrent execution`, `STOMP`, `Monaco Editor`

---

## ⚠️ Scope Boundaries (Don't over-engineer)
- ❌ No user authentication (keep it simple)
- ❌ No test case judge (not building LeetCode)
- ❌ No persistent code storage per user
- ✅ Focus on execution engine + real-time streaming
- ✅ At least 3 languages supported
- ✅ Docker resource limits working correctly