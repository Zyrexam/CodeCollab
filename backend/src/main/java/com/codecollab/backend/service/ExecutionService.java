package com.codecollab.backend.service;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import com.codecollab.backend.model.Submission;
import com.codecollab.backend.model.SubmissionStatus;
import com.codecollab.backend.repository.SubmissionRepository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Service
@RequiredArgsConstructor
@Slf4j
public class ExecutionService {

    private final SubmissionRepository submissionRepository;
    private final QueueService queueService;

    @Transactional
    public Submission submitCode(String language, String code, String roomId, String userId) {
        log.info("Submitting code for room: {}, language: {}", roomId, language);

        Submission submission = Submission.builder()
            .language(language.toLowerCase())
            .code(code)
            .roomId(roomId)
            .userId(userId != null ? userId : "anonymous")
            .status(SubmissionStatus.QUEUED)
            .retryCount(0)
            .maxRetries(3)
            .nextRetryAt(LocalDateTime.now())
            .build();

        submission = submissionRepository.save(submission);
        String submissionId = submission.getId().toString();

        // Defer Redis push to AFTER the DB transaction commits.
        // This prevents a race where the worker polls Redis, finds the submission,
        // but the DB transaction hasn't committed yet — so findById() returns empty
        // at PostgreSQL READ COMMITTED isolation.
        TransactionSynchronizationManager.registerSynchronization(
            new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    queueService.pushToQueue(submissionId);
                }
            }
        );

        return submission;
    }
    
    public Optional<Submission> getSubmission(UUID id, String roomId) {
        return submissionRepository.findByIdAndRoomId(id, roomId);
    }
    
    public List<Submission> getRoomSubmissions(String roomId) {
        return submissionRepository.findByRoomIdOrderByCreatedAtDesc(roomId);
    }
}
