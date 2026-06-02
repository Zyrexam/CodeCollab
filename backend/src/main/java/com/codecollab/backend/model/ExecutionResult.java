package com.codecollab.backend.model;

import java.time.LocalDateTime;
import java.util.UUID;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.MapsId;
import jakarta.persistence.OneToOne;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Entity
@Table(name = "execution_results")
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class ExecutionResult {
    
    @Id
    private UUID submissionId;
    
    @OneToOne
    @MapsId
    @JoinColumn(name = "submission_id")
    private Submission submission;
    
    @Column(columnDefinition = "TEXT")
    private String stdout;
    
    @Column(columnDefinition = "TEXT")
    private String stderr;
    
    private Integer exitCode;
    private Long memoryUsedBytes;
    private Integer cpuTimeMs;
    private LocalDateTime executedAt;
    
    @PrePersist
    protected void onCreate() {
        executedAt = LocalDateTime.now();
    }
}
