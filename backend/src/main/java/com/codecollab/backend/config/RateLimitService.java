package com.codecollab.backend.config;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.util.concurrent.TimeUnit;

/**
 * Sliding-window rate limiter using Redis sorted sets.
 * <p>
 * Each request adds a score (timestamp) to a sorted set keyed by
 * {@code ratelimit:{scope}:{key}}. Old entries outside the window
 * are removed before counting; if the count exceeds the limit the
 * request is rejected.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class RateLimitService {

    private final StringRedisTemplate redisTemplate;

    @Value("${ratelimit.submissions.per-room:10}")
    private int maxPerRoom;

    @Value("${ratelimit.submissions.window-seconds:60}")
    private int windowSeconds;

    private static final String KEY_PREFIX = "ratelimit:submit:";

    /**
     * Returns {@code true} if the given roomId has not exceeded its
     * submission rate limit.
     */
    public boolean allowSubmission(String roomId) {
        String key = KEY_PREFIX + roomId;
        long now = System.currentTimeMillis();
        long windowStart = now - TimeUnit.SECONDS.toMillis(windowSeconds);

        try {
            // Remove entries outside the window
            redisTemplate.opsForZSet().removeRangeByScore(key, 0, windowStart);

            // Count entries in the window
            Long count = redisTemplate.opsForZSet().size(key);
            boolean allowed = count == null || count < maxPerRoom;

            if (allowed) {
                redisTemplate.opsForZSet().add(key, String.valueOf(now), now);
                redisTemplate.expire(key, windowSeconds, TimeUnit.SECONDS);
            }

            if (!allowed) {
                log.warn("Rate limit hit for room: {}", roomId);
            }

            return allowed;
        } catch (Exception e) {
            // If Redis is down, allow the request — don't block users due to Redis failure
            log.warn("Rate limiter Redis error, allowing request: {}", e.getMessage());
            return true;
        }
    }

    /** Returns how many submissions this room can still make in the current window. */
    public long remainingTokens(String roomId) {
        try {
            Long count = redisTemplate.opsForZSet().size(KEY_PREFIX + roomId);
            return Math.max(0, maxPerRoom - (count == null ? 0 : count));
        } catch (Exception e) {
            return maxPerRoom;
        }
    }
}
