package com.codecollab.backend.service;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

import java.util.List;
import java.util.Map;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

@Service
@RequiredArgsConstructor
@Slf4j
public class QueueService {
    
    private static final String PENDING_QUEUE = "queue:pending";
    private static final String PROCESSING_QUEUE = "queue:processing";
    private static final String DEAD_LETTER_QUEUE = "queue:deadletter";
    
    private final StringRedisTemplate redisTemplate;
    
    public void pushToQueue(String submissionId) {
        redisTemplate.opsForList().rightPush(PENDING_QUEUE, submissionId);
        log.debug("Pushed submission {} to queue", submissionId);
    }
    
    public String popFromQueue() {
        return redisTemplate.opsForList().rightPopAndLeftPush(PENDING_QUEUE, PROCESSING_QUEUE);
    }
    
    public void removeFromProcessing(String submissionId) {
        redisTemplate.opsForList().remove(PROCESSING_QUEUE, 1, submissionId);
    }
    
    public void pushToDeadLetter(String submissionId) {
        redisTemplate.opsForList().leftPush(DEAD_LETTER_QUEUE, submissionId);
        log.warn("Submission {} moved to dead letter queue", submissionId);
    }
    
    public List<String> getDeadLetterQueue() {
        return redisTemplate.opsForList().range(DEAD_LETTER_QUEUE, 0, -1);
    }
    
    public void replayDeadLetter(String submissionId) {
        redisTemplate.opsForList().remove(DEAD_LETTER_QUEUE, 1, submissionId);
        pushToQueue(submissionId);
        log.info("Replayed submission {} from dead letter", submissionId);
    }
    
    /**
     * Returns the current state of all queues for monitoring.
     * Shows queue depths and the items currently in each queue.
     * Note: this is an approximate snapshot — queue state may change between reads.
     */
    public Map<String, Object> getQueueStatus() {
        try {
            Long pendingCount = redisTemplate.opsForList().size(PENDING_QUEUE);
            Long processingCount = redisTemplate.opsForList().size(PROCESSING_QUEUE);
            Long deadLetterCount = redisTemplate.opsForList().size(DEAD_LETTER_QUEUE);
            
            List<String> pendingItems = redisTemplate.opsForList().range(PENDING_QUEUE, 0, -1);
            List<String> processingItems = redisTemplate.opsForList().range(PROCESSING_QUEUE, 0, -1);
            List<String> deadLetterItems = redisTemplate.opsForList().range(DEAD_LETTER_QUEUE, 0, -1);
            
            return Map.of(
                "pending", Map.of("count", pendingCount, "items", pendingItems),
                "processing", Map.of("count", processingCount, "items", processingItems),
                "deadLetter", Map.of("count", deadLetterCount, "items", deadLetterItems)
            );
        } catch (Exception e) {
            log.error("Failed to query Redis queue status: {}", e.getMessage());
            return Map.of(
                "error", "Redis unavailable: " + String.valueOf(e),
                "pending", Map.of("count", 0L, "items", List.of()),
                "processing", Map.of("count", 0L, "items", List.of()),
                "deadLetter", Map.of("count", 0L, "items", List.of())
            );
        }
    }
}
