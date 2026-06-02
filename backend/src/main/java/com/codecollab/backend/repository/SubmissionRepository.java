package com.codecollab.backend.repository;


import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import com.codecollab.backend.model.Submission;
import com.codecollab.backend.model.SubmissionStatus;

public interface SubmissionRepository extends JpaRepository<Submission, UUID> {
    
    Optional<Submission> findByIdAndRoomId(UUID id, String roomId);
    
    List<Submission> findByRoomIdOrderByCreatedAtDesc(String roomId);
    
    @Query("SELECT s FROM Submission s WHERE s.status = 'QUEUED' AND s.nextRetryAt <= :now AND s.retryCount < s.maxRetries ORDER BY s.createdAt ASC")
    List<Submission> findPendingJobs(@Param("now") LocalDateTime now);
    
    List<Submission> findByStatus(SubmissionStatus status);
}
