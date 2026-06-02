package com.codecollab.backend.config;

import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.util.UUID;

/**
 * Simple request logging filter that assigns a correlation ID to every
 * request and logs method + path + status + duration.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
@Slf4j
public class RequestLoggingFilter implements Filter {

    private static final String CORRELATION_HEADER = "X-Correlation-Id";

    @Override
    public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
            throws IOException, ServletException {

        HttpServletRequest httpRequest = (HttpServletRequest) request;
        HttpServletResponse httpResponse = (HttpServletResponse) response;

        String correlationId = httpRequest.getHeader(CORRELATION_HEADER);
        if (correlationId == null || correlationId.isBlank()) {
            correlationId = UUID.randomUUID().toString().substring(0, 8);
        }

        httpResponse.setHeader(CORRELATION_HEADER, correlationId);

        long start = System.currentTimeMillis();
        try {
            chain.doFilter(request, response);
        } finally {
            long elapsed = System.currentTimeMillis() - start;
            int status = httpResponse.getStatus();
            String method = httpRequest.getMethod();
            String path = getPath(httpRequest);

            if (status >= 500) {
                log.error("[{}] {} {} -> {} ({}ms)", correlationId, method, path, status, elapsed);
            } else if (status >= 400) {
                log.warn("[{}] {} {} -> {} ({}ms)", correlationId, method, path, status, elapsed);
            } else {
                log.info("[{}] {} {} -> {} ({}ms)", correlationId, method, path, status, elapsed);
            }
        }
    }

    private static String getPath(HttpServletRequest request) {
        String uri = request.getRequestURI();
        String qs = request.getQueryString();
        return qs != null ? uri + "?" + qs : uri;
    }
}
