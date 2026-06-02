package com.codecollab.backend.config;

import lombok.RequiredArgsConstructor;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;

/**
 * Registers the raw WebSocket handler for Yjs real-time collaboration
 * alongside the existing STOMP message broker configuration.
 * <p>
 * Endpoint: {@code ws://host:port/collab/{roomId}}
 */
@Configuration
@EnableWebSocket
@RequiredArgsConstructor
public class WebSocketRawConfig implements WebSocketConfigurer {

    private final CollaborationWebSocketHandler collaborationHandler;

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(collaborationHandler, "/collab/*")
                .setAllowedOriginPatterns("*");
    }
}
