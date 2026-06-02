# Docker Sandbox

## Purpose
Document the Docker-based sandbox that executes user code in isolated containers with resource limits, security constraints, and cleanup guarantees.

## Architecture

```
┌──────────────────────────────────────────────────────────────┐
│                      DockerService.java                       │
│                                                              │
│  1. Create temp dir (/tmp/codecollab/{submissionId})         │
│  2. Write code to file (main.py / Main.java / main.cpp)      │
│  3. Build docker run command with 13+ security flags          │
│  4. Start process via ProcessBuilder                          │
│  5. Stream stdout/stderr in 2 daemon threads                  │
│  6. Wait with timeout (default: 10s)                          │
│  7. On timeout: kill process + stop container via cidfile     │
│  8. Collect output + exit code                                │
│  9. Cleanup temp directory                                    │
│  10. Return ExecutionResult                                   │
└──────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌──────────────────────────────────────────────────────────────┐
│                     Docker run command                        │
│                                                              │
│ docker run --rm                                              │
│   --memory 128m --memory-swap 128m                            │
│   --cpus 0.5                                                  │
│   --read-only                                                 │
│   --tmpfs /tmp:rw,noexec,nosuid,size=64m                     │
│   --network none                                              │
│   --security-opt no-new-privileges:true                       │
│   --cap-drop ALL                                              │
│   --ulimit nproc=100:100                                      │
│   --ulimit nofile=128:128                                     │
│   --ulimit core=0                                             │
│   --user 1000:1000                                            │
│   --cidfile /path/.cid                                        │
│   -v /tmp/codecollab/{id}:/sandbox                            │
│   -w /sandbox                                                 │
│   codecollab-{language} {script}                              │
└──────────────────────────────────────────────────────────────┘
```

## Implementation

### DockerService.java

**File**: `backend/.../service/DockerService.java`

### Dockerfile: Python

**File**: `backend/docker/python/Dockerfile`
```dockerfile
FROM python:3.11-slim
RUN useradd -m -u 1000 -s /bin/bash sandbox
RUN rm -f /usr/bin/gcc /usr/bin/g++ /bin/kill /bin/killall /usr/bin/nohup
WORKDIR /sandbox
USER sandbox
ENTRYPOINT ["python3"]
```

**Execution**: User's code is written to `main.py`. Docker runs `python3 main.py`.

### Dockerfile: Java

**File**: `backend/docker/java/Dockerfile`
```dockerfile
FROM eclipse-temurin:17-jdk-alpine
RUN adduser -D -u 1000 sandbox
RUN rm -f /usr/bin/gcc /usr/bin/g++ /bin/kill
WORKDIR /sandbox
USER sandbox
ENTRYPOINT ["sh", "-c", "javac *.java && java Main"]
```

**Execution**: User's code is written to `Main.java`. Docker compiles all `.java` files and runs `Main`.

### Dockerfile: C++

**File**: `backend/docker/cpp/Dockerfile`
```dockerfile
FROM gcc:12-bookworm
RUN useradd -m -u 1000 -s /bin/bash sandbox
RUN rm -f /bin/kill /bin/killall /usr/bin/nohup
WORKDIR /sandbox
USER sandbox
ENTRYPOINT ["sh", "-c", "g++ -O2 -std=c++17 *.cpp -o program && ./program"]
```

**Execution**: User's code is written to `main.cpp`. Docker compiles with C++17 and runs the binary.

## Security Configuration

### All 13 Docker Flags Explained

| Flag | Value | Purpose |
|---|---|---|
| `--rm` | | Auto-remove container after exit |
| `--memory` | 128m | Max RAM (prevents memory exhaustion) |
| `--memory-swap` | 128m | No swap (same as memory = no swap space) |
| `--cpus` | 0.5 | Half a CPU core max |
| `--read-only` | | Filesystem is read-only (can't modify system files) |
| `--tmpfs` | /tmp:rw,noexec,nosuid,size=64m | Writable /tmp with 64MB limit, no executables |
| `--network` | none | No network access (can't phone home, download, or scan) |
| `--security-opt` | no-new-privileges:true | Prevents privilege escalation |
| `--cap-drop` | ALL | Drops all Linux capabilities |
| `--ulimit nproc` | 100:100 | Max 100 processes (prevents fork bombs) |
| `--ulimit nofile` | 128:128 | Max 128 file descriptors |
| `--ulimit core` | 0 | No core dumps (can't leak memory contents) |
| `--user` | 1000:1000 | Runs as non-root user |

## Orphan Container Cleanup

### The Problem
When Java's `process.waitFor(timeout)` detects a timeout, it calls `process.destroyForcibly()`. This kills the **docker CLI process** — but the **Docker container continues running** independently. Without cleanup, these orphan containers accumulate indefinitely.

### The Fix
**File**: `DockerService.java`, `BackendApplication.java`

**Per-execution** (DockerService):
1. Pass `--cidfile /path/.cid` to `docker run` (writes container ID to a file)
2. On timeout: read cidfile → `docker stop --time 2 {id}` → `docker rm --force {id}`

**JVM shutdown** (BackendApplication):
1. Register a shutdown hook: `Runtime.getRuntime().addShutdownHook(...)`
2. On shutdown: `docker ps -q --filter ancestor=codecollab-*` → `docker stop --time 2 {ids}`

## Test Results

All tests pass with the actual Docker images built:

| Test | Language | Command | Exit Code |
|---|---|---|---|
| Hello World | Python | `print("Hello!")` | 0 |
| Hello World | Java | `System.out.println("Hello!")` | 0 |
| Hello World | C++ | `std::cout << "Hello!"` | 0 |
| Runtime Error | Python | `1/0` → `ZeroDivisionError` | 1 |
| Runtime Error | Java | `1/0` → `ArithmeticException` | 1 |
| Runtime Error | C++ | `1/0` → SIGILL | 132 |
| Syntax Error | Python | `print("Hello"` → SyntaxError | 1 |
| Compile Error | Java | `typo` → compilation error | 1 |
| Compile Error | C++ | `typo` → compilation error | 1 |
| Network Block | Python | `socket.gethostbyname()` → gaierror | 1 |
| Non-root | Python | `os.geteuid()` → 1000 | 0 |
| Memory Limit | Python | 800MB alloc → OOM kill | 137 |
| Timeout | Python | `time.sleep(60)` → killed | 124 |
| Read-only FS | Python | write to /etc/shadow → OSError | 1 |

## Image Sizes

| Image | Size | Base |
|---|---|---|
| codecollab-python | ~550MB | python:3.11-slim |
| codecollab-java | ~350MB | eclipse-temurin:17-jdk-alpine |
| codecollab-cpp | ~1.2GB | gcc:12-bookworm |

**Optimization opportunity**: C++ image is large due to GCC toolchain. Multi-stage builds could reduce this significantly (build with gcc, copy binary to slim image).

## Failure Scenarios

| Scenario | Handling | User Sees |
|---|---|---|
| Timeout (10s) | Container killed via cidfile | Timeout error message |
| Docker image missing | Exception caught by QueueWorker, retried | "Failed" after 3 retries |
| Disk full (temp dir) | Exception during file write | Error from worker |
| OOM in container | Docker kills container, exit code 137 | "Killed" with exit code 137 |
| Invalid language | Falls to `default` case in getRunCommand | Cat output of code file |

## Interview Questions

### Q: What's the most important security measure in the Docker sandbox?
`--network none`. Without network access, even if user code executes arbitrary commands, it can't exfiltrate data, download malware, or communicate with other systems. Combined with `--read-only`, `--cap-drop ALL`, and non-root user, escaping the sandbox would require finding a kernel exploit — and even then, there's nowhere to send the data.

### Q: Why did you choose Docker over gVisor or Firecracker?
Docker provides sufficient isolation for a code execution platform running untrusted code. gVisor/Firecracker would add stronger isolation at the cost of:
- Additional infrastructure complexity
- Slower startup times (Firecracker VM boot vs Docker container start)
- More complex Dockerfile compatibility

Docker's `--security-opt no-new-privileges` + `--cap-drop ALL` + `--network none` provides adequate containment for this use case.

### Q: What's the ulimit nproc=100 protecting against?
A fork bomb: `while True: os.fork()`. Without the nproc limit, this would exhaust the host's process table, affecting other containers and potentially the host itself. The 100-process limit ensures even a malicious submission can't create more than 100 processes.

### Q: Isn't `--cidfile` insecure because it's in a writable volume?
The cidfile is written to the host filesystem before the container starts. Docker daemon writes it when the container is created. The container can read it (since it's on the mounted volume), but in practice there's no network access to exfiltrate it, and knowing your own container ID isn't a security concern.
