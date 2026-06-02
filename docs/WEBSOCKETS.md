# WebSockets

## Purpose
Document the dual-WebSocket architecture — STOMP for output streaming and raw WebSocket for collaborative editing — including implementation details, reconnection logic, and failure recovery.

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         Browser                                  │
│                                                                  │
│  ┌─────────────────────────┐  ┌──────────────────────────────┐  │
│  │  STOMP Client           │  │  Yjs WebsocketProvider       │  │
│  │  (@stomp/stompjs)       │  │  (y-websocket v3)            │  │
│  │                         │  │                              │  │
│  │  Subscribe:             │  │  Connect:                    │  │
│  │  /topic/room/{id}/output│  │  ws://host:8080/collab/{id}  │  │
│  │  /topic/room/{id}/events│  │                              │  │
│  └───────────┬─────────────┘  └──────────────┬───────────────┘  │
└──────────────┼────────────────────────────────┼──────────────────┘
               │                                │
               │                                │
┌──────────────▼────────────────────────────────▼──────────────────┐
│                    Spring Boot (port 8080)                        │
│                                                                   │
│  ┌─────────────────────────┐  ┌──────────────────────────────┐   │
│  │  STOMP (SockJS)         │  │  Raw WebSocket               │   │
│  │                         │  │                              │   │
│  │  Endpoint: /ws          │  │  Endpoint: /collab/{roomId}  │   │
│  │  Broker: /topic/*       │  │  Handler: BinaryWebSocket    │   │
│  │                         │  │                              │   │
│  │  OutputBroadcastService │  │  CollaborationWebSocket      │   │
│  │  → convertAndSend()     │  │  → simple relay (no parsing) │   │
│  └─────────────────────────┘  └──────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────┘
```

## Why Two WebSocket Connections?

1. **STOMP** provides topic-based pub/sub routing. Output lines and lifecycle events need to reach all room members. STOMP's `/topic/{roomId}/output` and `/topic/{roomId}/events` handle this cleanly with server-side routing.

2. **Raw WebSocket** is needed for Yjs binary protocol. Yjs encodes document changes as binary messages (using Yjs' internal encoding). STOMP doesn't support binary messages well, so a raw WebSocket handler is required.

## STOMP Implementation

### Backend Configuration

**File**: `backend/.../config/WebSocketConfig.java`
```java
@Configuration
@EnableWebSocketMessageBroker
public class WebSocketConfig implements WebSocketMessageBrokerConfigurer {
    
    @Override
    public void configureMessageBroker(MessageBrokerRegistry config) {
        // In-memory broker for /topic/* destinations
        config.enableSimpleBroker("/topic");
        // Client can send to /app/* (required by STOMP, not used currently)
        config.setApplicationDestinationPrefixes("/app");
    }
    
    @Override
    public void registerStompEndpoints(StompEndpointRegistry registry) {
        registry.addEndpoint("/ws")
                .setAllowedOriginPatterns("*")
                .withSockJS();  // SockJS fallback for browsers without WS
    }
}
```

### Frontend Connection

**File**: `frontend/src/store/useRoomStore.js`
```javascript
const client = new Client({
    brokerURL: 'ws://localhost:8080/ws',
    reconnectDelay: 2000,          // 2s before reconnect attempt
    heartbeatIncoming: 10000,      // Expect server heartbeat every 10s
    heartbeatOutgoing: 10000,      // Send client heartbeat every 10s
    onConnect: () => {
        // Re-subscribe on every connect (covers initial + reconnects)
        const outputSub = client.subscribe(
            '/topic/room/' + roomId + '/output', onOutputLine);
        const eventsSub = client.subscribe(
            '/topic/room/' + roomId + '/events', onLifecycleEvent);
        subscriptionsRef.current = [outputSub, eventsSub];
    },
    onDisconnect: () => {
        wasDisconnectedRef.current = true;  // Track for reconnect recovery
    },
    onStompError: (error) => {
        wasDisconnectedRef.current = true;
    },
});
```

### Output Broadcasting

**File**: `backend/.../service/OutputBroadcastService.java`
```java
public void broadcastOutputLine(String roomId, String submissionId, String line, String stream) {
    messagingTemplate.convertAndSend(
        "/topic/room/" + roomId + "/output",
        Map.of("submissionId", submissionId, "stream", stream, 
               "type", "line", "text", line, "timestamp", System.currentTimeMillis())
    );
}

public void broadcastEvent(String roomId, String submissionId, String event, Map<String, Object> details) {
    messagingTemplate.convertAndSend(
        "/topic/room/" + roomId + "/events",
        Map.of("submissionId", submissionId, "type", "event", "event", event, 
               "timestamp", System.currentTimeMillis(), "details", details)
    );
}
```

## Reconnect Recovery

### The Problem
If the STOMP connection drops during code execution:
1. Output lines sent during the gap are **lost** (in-memory broker doesn't persist)
2. The `completed`/`failed` lifecycle event is **lost** if sent during the gap
3. The frontend remains stuck in "Running..." state forever

### The Fix

**Detection**: Track active execution state across reconnects using refs:
```javascript
const activeExecutionRef = useRef(null);    // Set when 'processing' event received
const wasDisconnectedRef = useRef(false);   // Set when disconnect detected
```

**Recovery**: On `onConnect`, check if we missed a completion:
```javascript
if (hadActiveExecution && wasDisconnected) {
    // Fetch final result from REST API
    fetch(`/api/submissions/${id}/result?roomId=${roomId}`)
        .then(r => r.json())
        .then(data => {
            if (data.status === 'success' || data.status === 'failed') {
                setTerminalLines(data.stdout.split('\n').map(...));  // Replay output
                setIsRunning(false);   // Clear running state
            }
        });
}
```

**New endpoint** (`backend/.../controller/ExecutionController.java`):
```
GET /api/submissions/{submissionId}/result?roomId={roomId}
→ { submissionId, status, stdout, stderr }
```

## Yjs Raw WebSocket

### Backend Handler

**File**: `backend/.../config/CollaborationWebSocketHandler.java`
```java
@Component
public class CollaborationWebSocketHandler extends BinaryWebSocketHandler {
    
    // Group sessions by roomId
    private final Map<String, Set<WebSocketSession>> rooms = new ConcurrentHashMap<>();
    
    @Override
    public void afterConnectionEstablished(WebSocketSession session) {
        String roomId = extractRoomId(session);  // From path: /collab/{roomId}
        rooms.computeIfAbsent(roomId, k -> new CopyOnWriteArraySet<>()).add(session);
    }
    
    @Override
    protected void handleBinaryMessage(WebSocketSession session, BinaryMessage message) {
        String roomId = extractRoomId(session);
        Set<WebSocketSession> roomSessions = rooms.get(roomId);
        
        // Relay to all OTHER sessions in the same room
        ByteBuffer payload = message.getPayload();
        for (WebSocketSession s : roomSessions) {
            if (s.isOpen() && !s.getId().equals(session.getId())) {
                ByteBuffer copy = ByteBuffer.allocate(payload.remaining());
                copy.put(payload.duplicate());  // Each send needs its own buffer position
                copy.flip();
                s.sendMessage(new BinaryMessage(copy));
            }
        }
    }
    
    private String extractRoomId(WebSocketSession session) {
        return session.getUri().getPath()
            .substring(session.getUri().getPath().lastIndexOf('/') + 1);
    }
}
```

### Frontend Connection

**File**: `frontend/src/pages/RoomPage.jsx`
```javascript
const provider = new WebsocketProvider(
    'ws://localhost:8080/collab',  // Server URL
    roomId,                         // Room name (becomes /collab/{roomId})
    ydoc,                           // Yjs document
    { connect: true, maxBackoffTime: 2500 }
);

// Set user awareness for cursor presence
provider.awareness.setLocalStateField('user', { name, color, colorLight });

// Reduce stale awareness timeout from 30s → 5s
provider.awareness._timeout = 5000;

// Track connection status
provider.on('status', (event) => setCollabStatus(event.status));
```

## Connection Status UI

Both connections are shown in the topbar:
- **Edit** (Yjs) — collaboration WebSocket status
- **Out** (STOMP) — output streaming status

```jsx
<div className={`room__conn-status room__conn-status--${collabStatus}`} title={`Editing (Yjs): ${collabStatus}`}>
    <div className="room__conn-dot" />
    <span className="room__conn-label">Edit</span>
</div>
<div className={`room__conn-status room__conn-status--${store.connectionStatus}`} title={`Output (STOMP): ${store.connectionStatus}`}>
    <div className="room__conn-dot" />
    <span className="room__conn-label">Out</span>
</div>
```

## Failure Scenarios

| Scenario | Impact | Recovery |
|---|---|---|
| STOMP disconnect mid-execution | Lost output lines + lifecycle event | REST API fetch on reconnect |
| STOMP disconnect between runs | No impact | Normal reconnect |
| Yjs disconnect mid-edit | Changes not synced | Auto-reconnect with exponential backoff |
| Yjs awareness gap | Other users' cursors visible for 5s | `awareness._timeout = 5000` |
| Server restart | All connections lost | Client auto-reconnect, re-subscribe |

## Interview Questions

### Q: Why not use a single WebSocket for everything?
Different protocols for different needs:
- Yjs uses a custom binary protocol for efficient CRDT sync — raw WebSocket is the best fit
- Output streaming benefits from STOMP's topic routing — multiple channels per room

A single multiplexed connection would require implementing custom message routing on top of Yjs protocol, adding complexity for no benefit.

### Q: Is the in-memory STOMP broker a problem for production?
Yes. Spring's `SimpleBroker` stores subscriptions in memory and doesn't persist messages. If the server restarts during execution, all subscribers must reconnect and the partially streamed output is lost. A production deployment would use a full message broker like RabbitMQ or Redis pub/sub with message persistence.

### Q: How does SockJS help?
SockJS provides fallback transports for environments where WebSocket connections are blocked (corporate proxies, restrictive firewalls). It tries WebSocket first, then falls back to XHR streaming, XHR polling, JSONP polling, etc. This ensures connectivity in more environments.

### Q: Why is the Yjs handler so simple (~90 lines)?
Yjs handles all the complexity on the client side. The server is intentionally a dumb relay because:
- Yjs' CRDT protocol handles conflict resolution
- Awareness (cursor presence) is managed by y-websocket's protocol
- The server only needs to: group sessions by room → forward binary messages → cleanup on disconnect
