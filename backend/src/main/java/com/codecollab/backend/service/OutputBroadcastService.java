package com.codecollab.backend.service;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Service;

import java.util.Map;

/**
 * Broadcasts real-time execution output and lifecycle events to WebSocket subscribers.
 * Clients subscribe to /topic/room/{roomId}/output for line-by-line streaming
 * and /topic/room/{roomId}/events for status changes (processing/complete/error).
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class OutputBroadcastService {

    private final SimpMessagingTemplate messagingTemplate;

    /**
     * Broadcast a single line of stdout to all subscribers of this room.
     */
    public void broadcastOutputLine(String roomId, String submissionId, String line, String stream) {
        messagingTemplate.convertAndSend(
            "/topic/room/" + roomId + "/output",
            Map.of(
                "submissionId", submissionId,
                "stream", stream,       // "stdout" or "stderr"
                "type", "line",
                "text", line,
                "timestamp", System.currentTimeMillis()
            )
        );
    }

    /**
     * Broadcast a lifecycle event (processing, completed, failed) for this room.
     */
    public void broadcastEvent(String roomId, String submissionId, String event, Map<String, Object> details) {
        messagingTemplate.convertAndSend(
            "/topic/room/" + roomId + "/events",
            Map.of(
                "submissionId", submissionId,
                "type", "event",
                "event", event,
                "timestamp", System.currentTimeMillis(),
                "details", details
            )
        );
    }
}
