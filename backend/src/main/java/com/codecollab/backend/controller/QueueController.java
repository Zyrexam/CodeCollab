package com.codecollab.backend.controller;

import java.util.Map;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.CrossOrigin;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.codecollab.backend.service.QueueService;

import lombok.RequiredArgsConstructor;

@RestController
@RequestMapping("/api/queue")
@RequiredArgsConstructor
@CrossOrigin(origins = "*")
public class QueueController {

    private final QueueService queueService;

    /**
     * Returns the current state of all Redis queues: pending, processing, and dead letter.
     * Shows queue depth and the actual submission IDs in each queue.
     * Use this to verify that submissions are arriving in Redis.
     */
    @GetMapping("/status")
    public ResponseEntity<Map<String, Object>> getQueueStatus() {
        Map<String, Object> status = queueService.getQueueStatus();
        return ResponseEntity.ok(status);
    }
}
