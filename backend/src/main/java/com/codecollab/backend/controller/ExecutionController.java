package com.codecollab.backend.controller;

import java.util.Map;
import java.util.UUID;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.CrossOrigin;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.codecollab.backend.config.RateLimitService;
import com.codecollab.backend.model.ExecutionResult;
import com.codecollab.backend.model.Submission;
import com.codecollab.backend.service.ExecutionService;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import lombok.Data;
import lombok.RequiredArgsConstructor;

@RestController
@RequestMapping("/api")
@RequiredArgsConstructor
@CrossOrigin(origins = "*")
public class ExecutionController {

    private final ExecutionService executionService = null;
    private final com.codecollab.backend.repository.ExecutionResultRepository executionResultRepository = null;
    private final RateLimitService rateLimitService = null;

    /** Maximum allowed code size in characters (~100 KB). */
    private static final int MAX_CODE_SIZE = 100_000;

    @PostMapping("/submit")
    public ResponseEntity<?> submitCode(@Valid @RequestBody SubmitRequest request) {
        // Rate limiting: per-room sliding window
        if (!rateLimitService.allowSubmission(request.getRoomId())) {
            return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
                .body(Map.of(
                    "error", "Rate limit exceeded. Please wait before submitting again.",
                    "retryAfterSeconds", 60
                ));
        }

        Submission submission = executionService.submitCode(
            request.getLanguage(),
            request.getCode(),
            request.getRoomId(),
            request.getUserId()
        );

        return ResponseEntity.ok(Map.of(
            "submissionId", submission.getId().toString(),
            "status", submission.getStatus().toString().toLowerCase(),
            "remainingTokens", rateLimitService.remainingTokens(request.getRoomId())
        ));
    }

    @GetMapping("/submissions/{submissionId}")
    public ResponseEntity<?> getSubmission(@PathVariable UUID submissionId, @RequestParam String roomId) {
        return executionService.getSubmission(submissionId, roomId)
            .map(ResponseEntity::ok)
            .orElse(ResponseEntity.notFound().build());
    }

    /**
     * Returns the full execution result (stdout + stderr) for a completed submission.
     * Used by the frontend to recover missed output after a WebSocket reconnect.
     */
    @GetMapping("/submissions/{submissionId}/result")
    public ResponseEntity<?> getSubmissionResult(@PathVariable UUID submissionId, @RequestParam String roomId) {
        // Verify the submission belongs to this room before returning result
        var optSubmission = executionService.getSubmission(submissionId, roomId);
        if (optSubmission.isEmpty()) {
            return ResponseEntity.notFound().build();
        }

        var optResult = executionResultRepository.findById(submissionId);
        if (optResult.isEmpty()) {
            return ResponseEntity.ok(Map.of(
                "submissionId", submissionId.toString(),
                "status", optSubmission.get().getStatus().toString().toLowerCase(),
                "stdout", "",
                "stderr", ""
            ));
        }

        ExecutionResult result = optResult.get();
        return ResponseEntity.ok(Map.of(
            "submissionId", submissionId.toString(),
            "status", result.getSubmission().getStatus().toString().toLowerCase(),
            "stdout", result.getStdout(),
            "stderr", result.getStderr()
        ));
    }

    @GetMapping("/room/{roomId}/submissions")
    public ResponseEntity<?> getRoomSubmissions(@PathVariable String roomId) {
        return ResponseEntity.ok(executionService.getRoomSubmissions(roomId));
    }

    @Data
    public static class SubmitRequest {
        @NotBlank(message = "Language is required")
        @Size(max = 20, message = "Language must be ≤ 20 characters")
        private String language;

        @NotBlank(message = "Code is required")
        @Size(max = MAX_CODE_SIZE, message = "Code exceeds maximum size")
        private String code;

        @NotBlank(message = "Room ID is required")
        @Size(max = 50, message = "Room ID must be ≤ 50 characters")
        private String roomId;

        @Size(max = 50, message = "User ID must be ≤ 50 characters")
        private String userId;

        private String getRoomId() {
            throw new UnsupportedOperationException("Not supported yet.");
        }
    }
}
