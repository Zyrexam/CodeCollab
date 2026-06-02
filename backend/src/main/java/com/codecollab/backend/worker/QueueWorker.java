package com.codecollab.backend.worker;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import com.codecollab.backend.model.Submission;
import com.codecollab.backend.model.SubmissionStatus;
import com.codecollab.backend.repository.ExecutionResultRepository;
import com.codecollab.backend.repository.SubmissionRepository;
import com.codecollab.backend.service.DockerService;
import com.codecollab.backend.service.OutputBroadcastService;
import com.codecollab.backend.service.QueueService;

import java.time.LocalDateTime;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

@Component
@ConditionalOnProperty(name = "worker.queue.enabled", havingValue = "true", matchIfMissing = true)
@RequiredArgsConstructor
@Slf4j
public class QueueWorker {

    private final QueueService queueService;
    private final SubmissionRepository submissionRepository;
    private final ExecutionResultRepository executionResultRepository;
    private final DockerService dockerService;
    private final OutputBroadcastService broadcastService;

    private final String workerId = UUID.randomUUID().toString();

    /**
     * Polls Redis every 500ms for queued submissions.
     *
     * @Transactional keeps the Hibernate persistence context open so the
     * Submission entity stays MANAGED across findById(), save(), and
     * the ExecutionResult save (which references the Submission via @OneToOne).
     * Without it, the Submission becomes DETACHED and triggers:
     * "detached entity passed to persist: com.codecollab.backend.model.Submission"
     *
     * All error paths (UUID parse failure, DB fetch failure, Docker execution
     * failure) properly clean up Redis queue entries before returning.
     */
    @Scheduled(fixedDelay = 500)
    @Transactional
    public void processJobs() {
        String submissionId = queueService.popFromQueue();
        if (submissionId == null) return;

        log.info("Worker {} processing submission {}", workerId, submissionId);

        // Parse UUID safely — if corrupted, move to dead letter instead of crashing
        UUID id;
        try {
            id = UUID.fromString(submissionId);
        } catch (IllegalArgumentException e) {
            log.error("Invalid submission ID in queue: {}", submissionId);
            queueService.pushToDeadLetter(submissionId);
            queueService.removeFromProcessing(submissionId);
            return;
        }

        // Fetch submission — if DB unavailable, move to dead letter to avoid leaking
        Optional<Submission> optSubmission;
        try {
            optSubmission = submissionRepository.findById(id);
        } catch (Exception e) {
            log.error("DB error fetching submission {}: {}", submissionId, e.getMessage());
            queueService.pushToDeadLetter(submissionId);
            queueService.removeFromProcessing(submissionId);
            return;
        }

        if (optSubmission.isEmpty()) {
            log.warn("Submission {} not found in DB, cleaning up Redis", submissionId);
            queueService.removeFromProcessing(submissionId);
            return;
        }

        Submission submission = optSubmission.get();
        submission.setStatus(SubmissionStatus.PROCESSING);
        submission.setLockedBy(workerId);
        submission.setLockedAt(LocalDateTime.now());
        submissionRepository.save(submission);

        // Broadcast PROCESSING event
        broadcastService.broadcastEvent(submission.getRoomId(), submissionId, "processing",
            Map.of("language", submission.getLanguage()));

        long startTime = System.currentTimeMillis();

        try {
            var result = dockerService.execute(submission);
            executionResultRepository.save(result);
            submission.setStatus(SubmissionStatus.SUCCESS);
            submission.setProcessingTimeMs((int) (System.currentTimeMillis() - startTime));
            submissionRepository.save(submission);
            queueService.removeFromProcessing(submissionId);
            log.info("Submission {} completed successfully", submissionId);

            // Broadcast COMPLETED event
            broadcastService.broadcastEvent(submission.getRoomId(), submissionId, "completed",
                Map.of(
                    "status", "success",
                    "processingTimeMs", submission.getProcessingTimeMs(),
                    "exitCode", result.getExitCode()
                ));

        } catch (Exception e) {
            log.error("Failed to process submission {}: {}", submissionId, e.getMessage());

            submission.setRetryCount(submission.getRetryCount() + 1);

            if (submission.getRetryCount() >= submission.getMaxRetries()) {
                submission.setStatus(SubmissionStatus.DEAD_LETTER);
                submission.setErrorMessage(e.getMessage());
                submissionRepository.save(submission);
                queueService.removeFromProcessing(submissionId);
                queueService.pushToDeadLetter(submissionId);
                log.warn("Submission {} moved to dead letter after {} retries",
                    submissionId, submission.getRetryCount());

                // Broadcast FAILED event
                broadcastService.broadcastEvent(submission.getRoomId(), submissionId, "failed",
                    Map.of(
                        "status", "dead_letter",
                        "error", e.getMessage(),
                        "retryCount", submission.getRetryCount()
                    ));
            } else {
                long delay = (long) Math.pow(2, submission.getRetryCount()) * 1000;
                submission.setStatus(SubmissionStatus.QUEUED);
                submission.setNextRetryAt(LocalDateTime.now().plusNanos(delay * 1_000_000));
                submissionRepository.save(submission);
                queueService.removeFromProcessing(submissionId);
                queueService.pushToQueue(submissionId);
                log.info("Submission {} requeued, retry {} in {}ms",
                    submissionId, submission.getRetryCount(), delay);
            }
        }
    }
}
