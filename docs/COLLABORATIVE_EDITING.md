# Collaborative Editing

## Purpose
Document the real-time collaborative editing system built on Yjs CRDT — including architecture, awareness, room isolation, and all bugs fixed during development.

## Technology Stack

| Component | Library | Version | Purpose |
|---|---|---|---|
| CRDT Engine | yjs | ^13.6.31 | Conflict-free data types |
| WebSocket Transport | y-websocket | ^3.0.0 | Binary sync protocol |
| Editor Binding | y-monaco | ^0.1.6 | Yjs ↔ Monaco Editor bridge |
| Backend Relay | Spring Boot | 3.2 | Raw WebSocket message relay |

## Architecture

```
┌──────────────┐         ┌──────────────┐
│   User A     │         │   User B     │
│  (Browser)   │         │  (Browser)   │
│              │         │              │
│  Y.Doc       │         │  Y.Doc       │
│  ┌────────┐  │         │  ┌────────┐  │
│  │ yText  │  │         │  │ yText  │  │
│  └────┬───┘  │         │  └────┬───┘  │
│       │      │         │       │      │
│  ┌────┴───┐  │         │  ┌────┴───┐  │
│  │WS Prov.│  │         │  │WS Prov.│  │
│  └────┬───┘  │         │  └────┬───┘  │
└───────┼──────┘         └───────┼──────┘
        │                        │
        │  ws://host/collab/A    │  ws://host/collab/A
        │                        │
        └──────────┬────────────┘
                   │
        ┌──────────▼────────────┐
        │  Spring Boot Relay     │
        │  CollaborationWSHandler│
        │                        │
        │  Map<roomId, sessions> │
        │                        │
        │  For each msg:         │
        │  relay to all other    │
        │  sessions in same room │
        └───────────────────────┘
```

## How Yjs CRDT Works

### Conflict Resolution
Yjs uses a **Conflict-free Replicated Data Type** (CRDT). Unlike Operational Transformation (OT) which requires a central server to transform operations, CRDTs are designed for peer-to-peer collaboration:

1. **Each character has a unique ID** — `(clientID, clock)` — assigned when inserted
2. **Concurrent inserts at the same position** — both are preserved and ordered by their IDs
3. **Deletions are tombstoned** — marked as deleted, not physically removed (until garbage collection)
4. **Merging is commutative** — applying changes in any order produces the same result

### Why CRDT over OT?
| Aspect | CRDT (Yjs) | OT (ShareJS, Google Docs) |
|---|---|---|
| Server complexity | Simple relay | Requires transformation logic |
| Offline support | Native (merge on reconnect) | Requires central coordination |
| Scalability | Linear (server is a bus) | Server becomes bottleneck |
| Conflict handling | Automatic | Requires transformation functions |

## Implementation Details

### Frontend Setup

**File**: `frontend/src/pages/RoomPage.jsx`

```javascript
// 1. Create Yjs document
const ydoc = new Y.Doc();
const yText = ydoc.getText('monaco');  // Shared text type

// 2. Connect to collaboration server
const provider = new WebsocketProvider(
    'ws://localhost:8080/collab',  // Server URL
    roomId,                          // Room name → /collab/{roomId}
    ydoc,
    { connect: true, maxBackoffTime: 2500 }
);

// 3. Set user awareness (for cursor presence)
provider.awareness.setLocalStateField('user', {
    name: name,
    color: userColor.color,
    colorLight: userColor.light,
});

// 4. Bind Monaco Editor to Yjs document
const binding = new MonacoBinding(
    yText,
    editor.getModel(),
    new Set([editor]),
    provider.awareness,
);
```

### Backend Relay

**File**: `backend/.../config/CollaborationWebSocketHandler.java`

The backend is intentionally stateless: it doesn't parse Yjs messages, doesn't track document state, and doesn't persist anything. It's just a room-scoped message relay:

```java
@Override
protected void handleBinaryMessage(WebSocketSession session, BinaryMessage message) {
    String roomId = extractRoomId(session);
    Set<WebSocketSession> roomSessions = rooms.get(roomId);
    
    ByteBuffer payload = message.getPayload();
    for (WebSocketSession s : roomSessions) {
        if (s.isOpen() && !s.getId().equals(session.getId())) {
            // Copy buffer for each recipient (buffer position is stateful)
            ByteBuffer copy = ByteBuffer.allocate(payload.remaining());
            copy.put(payload.duplicate());
            copy.flip();
            s.sendMessage(new BinaryMessage(copy));
        }
    }
}
```

### Room Isolation
Sessions are grouped by roomId extracted from the WebSocket path:
```
ws://host:port/collab/{roomId}
```

The `Map<String, Set<WebSocketSession>>` in `CollaborationWebSocketHandler` ensures messages only flow within the same room.

### Connection Status
Tracked independently from STOMP:
```javascript
provider.on('status', (event) => {
    setCollabStatus(event.status);  // 'connected' | 'connecting' | 'disconnected'
});
```

### Cursor Presence (Awareness)

Awareness is a Yjs protocol that shares user state (cursor position, name, color) between clients:

```javascript
// Each user broadcasts their state
provider.awareness.setLocalStateField('user', { name, color, colorLight });

// Listen for changes from other users
provider.awareness.on('change', () => {
    const states = Array.from(provider.awareness.getStates().values())
        .filter(s => s.user && s.user.name)
        .map(s => ({ name: s.user.name, color: s.user.color }));
    setCollaborators(states);  // Update avatar list
});
```

Remote cursors are rendered by `y-monaco`'s `MonacoBinding`:

```css
.yRemoteSelectionHead {
    position: absolute;
    border-left: 2px solid;
    border-left-color: inherit;
}

.yRemoteSelectionHead::after {
    content: attr(data-user);  /* Shows user name above cursor */
    position: absolute;
    top: -18px;
    padding: 2px 6px;
    border-radius: 4px;
    font-size: 11px;
    font-weight: 600;
    color: #fff;
}
```

## User Colors

8 colors assigned deterministically by user name hash:

```javascript
const USER_COLORS = [
    { color: '#dc2626', light: '#fecaca' },   // Red
    { color: '#ea580c', light: '#fed7aa' },   // Orange
    { color: '#ca8a04', light: '#fef08a' },   // Yellow
    { color: '#16a34a', light: '#bbf7d0' },   // Green
    { color: '#2563eb', light: '#bfdbfe' },   // Blue
    { color: '#7c3aed', light: '#ddd6fe' },   // Purple
    { color: '#db2777', light: '#fbcfe8' },   // Pink
    { color: '#0891b2', light: '#a5f3fc' },   // Cyan
];
```

## Starter Code Logic

When the first user joins an empty room, starter code is inserted:

```javascript
let initTimer;
const onSync = (isSynced) => {
    if (isSynced && yText.toString() === '') {
        const starterCode = STARTER_CODE[monacoLang];
        yText.insert(0, starterCode);  // Insert at position 0
    }
};
provider.on('sync', onSync);

// Fallback: if sync never fires (server unreachable), insert after 8s
initTimer = setTimeout(() => {
    if (yText.toString() === '') {
        yText.insert(0, starterCode);
        provider.off('sync', onSync);  // Prevent double insert if sync fires late
    }
}, 8000);
```

**Why this approach** (not a simple timer):
- Original code used `setTimeout(1500)` which had a race condition: two users joining simultaneously could both insert starter code
- Changed to use Yjs `sync` event which fires AFTER the initial sync completes
- If the server is unreachable, the 8s fallback ensures the editor isn't blank

## Bugs Fixed

### 1. Awareness Cleanup on Disconnect

**Problem**: When a user closes their tab, their cursor stayed visible for ~30 seconds (y-websocket's default awareness timeout).

**Fix**: Reduced `provider.awareness._timeout` from 30000 to 5000 milliseconds.

**Why this works**: Yjs awareness checks every `_timeout / 10` ms for stale states. With `_timeout = 5000`, stale states are cleaned up after ~5 seconds.

### 2. Starter Code Race Condition

**Problem**: Two users joining at the same time could both insert starter code.

**Root cause**: The 1.5s timer didn't wait for Yjs sync. If both users' timers fired before the initial sync completed, both saw an empty document and both inserted code.

**Fix**: Use the `sync` event which fires after the initial sync completes. Only insert starter code if the document is still empty after sync.

## Cleanup on Unmount

```javascript
useEffect(() => {
    return () => {
        if (collabRef.current) {
            clearTimeout(collabRef.current.initTimer);
            collabRef.current.binding.destroy();
            collabRef.current.provider.destroy();  // More thorough than .disconnect()
            collabRef.current.ydoc.destroy();
            collabRef.current = null;
        }
    };
}, []);
```

**Order matters**: Destroy binding first (detaches from editor), then provider (closes WebSocket + cleans awareness), then ydoc (frees memory). Using `.destroy()` instead of `.disconnect()` ensures all timers and listeners are cleaned up.

## Interview Questions

### Q: How does Yjs handle concurrent edits?
Yjs assigns each inserted character a unique ID = `(clientID, clock)`. When two users insert at the same position, both inserts are preserved and ordered by their IDs. The result is deterministic regardless of the order operations are received.

### Q: Does the server need to understand the Yjs protocol?
No. The server is a simple relay — it receives binary messages and forwards them to other clients in the same room. All conflict resolution happens on the client side. This is a key advantage of CRDTs over OT.

### Q: What happens if a user goes offline and comes back?
When the WebSocket reconnects, Yjs performs a state vector exchange:
1. The reconnecting client sends its state vector (summary of what it has)
2. The other clients send the missing updates
3. Both sides merge — results are identical due to CRDT commutativity

### Q: How do you prevent document size from growing unbounded?
Yjs uses tombstones for deleted content. The Yjs team is working on a garbage collection mechanism. For a code editor, this is less of a concern since documents are typically small.
