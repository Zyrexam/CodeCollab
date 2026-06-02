package com.codecollab.backend.config;

import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.BinaryMessage;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.BinaryWebSocketHandler;

import java.nio.ByteBuffer;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArraySet;

/**
 * Raw WebSocket handler for Yjs real-time collaboration.
 * <p>
 * Acts as a simple message relay: connections are grouped by roomId,
 * and every binary message received from one client is forwarded to
 * all other clients in the same room. Yjs handles the CRDT merge
 * logic entirely on the client side.
 * <p>
 * Clients connect via {@code ws://host:port/collab/{roomId}}.
 */
@Component
@Slf4j
public class CollaborationWebSocketHandler extends BinaryWebSocketHandler {

    private final Map<String, Set<WebSocketSession>> rooms = new ConcurrentHashMap<>();

    @Override
    public void afterConnectionEstablished(WebSocketSession session) {
        String roomId = extractRoomId(session);
        rooms.computeIfAbsent(roomId, k -> new CopyOnWriteArraySet<>()).add(session);
        log.debug("Yjs client connected to room {} (sessions: {})", roomId, rooms.get(roomId).size());
    }

    @Override
    protected void handleBinaryMessage(WebSocketSession session, BinaryMessage message) {
        String roomId = extractRoomId(session);
        Set<WebSocketSession> roomSessions = rooms.get(roomId);
        if (roomSessions == null || roomSessions.isEmpty()) return;

        ByteBuffer payload = message.getPayload();
        for (WebSocketSession s : roomSessions) {
            if (s.isOpen() && !s.getId().equals(session.getId())) {
                try {
                    // Copy the buffer so each send has its own position
                    ByteBuffer copy = ByteBuffer.allocate(payload.remaining());
                    copy.put(payload.duplicate());
                    copy.flip();
                    s.sendMessage(new BinaryMessage(copy));
                } catch (Exception e) {
                    log.warn("Failed to relay message to session {} in room {}: {}",
                        s.getId(), roomId, e.getMessage());
                }
            }
        }
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        String roomId = extractRoomId(session);
        Set<WebSocketSession> roomSessions = rooms.get(roomId);
        if (roomSessions != null) {
            roomSessions.remove(session);
            if (roomSessions.isEmpty()) {
                rooms.remove(roomId);
            }
            log.debug("Yjs client disconnected from room {} (sessions: {})",
                roomId, roomSessions.size());
        }
    }

    @Override
    public void handleTransportError(WebSocketSession session, Throwable exception) {
        log.warn("Yjs transport error for session {}: {}", session.getId(), exception.getMessage());
    }

    private String extractRoomId(WebSocketSession session) {
        String path = session.getUri().getPath();
        // Path format: /collab/{roomId}
        return path.substring(path.lastIndexOf('/') + 1);
    }
}
