package com.codecollab.backend.repository;

import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;

import com.codecollab.backend.model.ExecutionResult;

public interface ExecutionResultRepository extends JpaRepository<ExecutionResult, UUID> {
}
