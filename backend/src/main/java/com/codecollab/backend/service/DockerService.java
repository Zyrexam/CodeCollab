package com.codecollab.backend.service;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import com.codecollab.backend.model.ExecutionResult;
import com.codecollab.backend.model.Submission;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileWriter;
import java.io.InputStreamReader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

@Service
@RequiredArgsConstructor
@Slf4j
public class DockerService {

    @Value("${docker.sandbox.timeout:10}")
    private int sandboxTimeout;

    @Value("${docker.sandbox.memory:128m}")
    private String sandboxMemory;

    @Value("${docker.sandbox.cpus:0.5}")
    private String sandboxCpus;

    private final OutputBroadcastService broadcastService;

    private static final String BASE_DIR = System.getProperty("java.io.tmpdir") + "/codecollab";
    private static final String DOCKER_IMAGE_PREFIX = "codecollab-";

    public ExecutionResult execute(Submission submission) throws Exception {
        log.info("Executing submission {} in language {}", submission.getId(), submission.getLanguage());

        String submissionId = submission.getId().toString();
        String roomId = submission.getRoomId();

        // Create temp directory for code
        String workDir = createWorkDirectory(submissionId);

        // Write code to file
        String codeFile = writeCodeFile(workDir, submission);

        // Broadcast system line: run command
        broadcastService.broadcastOutputLine(roomId, submissionId,
            "$ docker run codecollab-" + submission.getLanguage() + " " + codeFile, "stdout");

        // Build docker command
        List<String> dockerCommand = buildDockerCommand(submission, workDir, codeFile);

        log.debug("Running docker command: {}", String.join(" ", dockerCommand));

        // Execute
        ProcessBuilder processBuilder = new ProcessBuilder(dockerCommand);
        processBuilder.directory(new File(workDir));
        processBuilder.redirectErrorStream(false);

        Process process = processBuilder.start();

        // Stream stdout and stderr line-by-line in separate threads
        StringBuilder stdout = new StringBuilder();
        StringBuilder stderr = new StringBuilder();
        CountDownLatch streamLatch = new CountDownLatch(2);

        startStreamReader(process.getInputStream(), stdout, submissionId, roomId, "stdout", streamLatch);
        startStreamReader(process.getErrorStream(), stderr, submissionId, roomId, "stderr", streamLatch);

        // Wait for process to finish with timeout
        boolean finished = process.waitFor(sandboxTimeout, TimeUnit.SECONDS);

        if (!finished) {
            // Kill the docker CLI process
            process.destroyForcibly();
            streamLatch.countDown();
            streamLatch.countDown();

            // CRITICAL: Killing the docker CLI leaves the container running as an orphan.
            // Explicitly stop and remove it using the cidfile we wrote on startup.
            String cidFile = workDir + "/.cid";
            try {
                String containerId = new String(Files.readAllBytes(Paths.get(cidFile))).trim();
                if (!containerId.isEmpty()) {
                    // docker stop gives the process 2s to gracefully exit before SIGKILL
                    new ProcessBuilder("docker", "stop", "--time", "2", containerId)
                        .redirectErrorStream(true)
                        .start().waitFor(5, TimeUnit.SECONDS);
                    new ProcessBuilder("docker", "rm", "--force", containerId)
                        .redirectErrorStream(true)
                        .start().waitFor(5, TimeUnit.SECONDS);
                    log.info("Forcefully stopped and removed orphan container {}", containerId);
                }
            } catch (Exception e) {
                log.warn("Failed to clean up container for timed-out submission {}: {}",
                    submissionId, e.getMessage());
            }

            throw new RuntimeException("Execution timeout after " + sandboxTimeout + " seconds");
        }

        // Wait for stream readers to finish (they have a short timeout)
        streamLatch.await(2, TimeUnit.SECONDS);

        int exitCode = process.exitValue();

        // Broadcast exit code
        broadcastService.broadcastOutputLine(roomId, submissionId,
            "Process finished with exit code " + exitCode, "stdout");

        // Cleanup
        cleanupWorkDirectory(workDir);

        // Build result
        return ExecutionResult.builder()
                .submission(submission)
                .stdout(stdout.toString())
                .stderr(stderr.toString())
                .exitCode(exitCode)
                .build();
    }

    private void startStreamReader(
            java.io.InputStream inputStream,
            StringBuilder collector,
            String submissionId,
            String roomId,
            String streamName,
            CountDownLatch latch) {
        Thread thread = new Thread(() -> {
            try (BufferedReader bufferedReader = new BufferedReader(new InputStreamReader(inputStream))) {
                String line;
                while ((line = bufferedReader.readLine()) != null) {
                    synchronized (collector) {
                        collector.append(line).append("\n");
                    }
                    broadcastService.broadcastOutputLine(roomId, submissionId, line, streamName);
                }
            } catch (Exception e) {
                log.warn("Error reading {} stream for submission {}: {}",
                    streamName, submissionId, e.getMessage());
            } finally {
                latch.countDown();
            }
        }, "stream-reader-" + streamName + "-" + submissionId.substring(0, 8));
        thread.setDaemon(true);
        thread.start();
    }
    
    private String createWorkDirectory(String submissionId) throws Exception {
        Path workDir = Paths.get(BASE_DIR, submissionId);
        if (Files.exists(workDir)) {
            deleteDirectory(workDir.toFile());
        }
        Files.createDirectories(workDir);
        return workDir.toString();
    }
    
    private String writeCodeFile(String workDir, Submission submission) throws Exception {
        String filename = getFilenameForLanguage(submission.getLanguage());
        Path codePath = Paths.get(workDir, filename);
        
        try (FileWriter writer = new FileWriter(codePath.toFile())) {
            writer.write(submission.getCode());
        }
        
        return filename;
    }
    
    private String getFilenameForLanguage(String language) {
        return switch (language.toLowerCase()) {
            case "python" -> "main.py";
            case "java" -> "Main.java";
            case "c++", "cpp" -> "main.cpp";
            default -> "code.txt";
        };
    }
    
    private List<String> buildDockerCommand(Submission submission, String workDir, String codeFile) {
        List<String> cmd = new ArrayList<>();
        
        // Base docker run command
        cmd.add("docker");
        cmd.add("run");
        cmd.add("--rm");
        
        // Resource limits
        cmd.add("--memory");
        cmd.add(sandboxMemory);
        cmd.add("--memory-swap");
        cmd.add(sandboxMemory);  // No swap
        cmd.add("--cpus");
        cmd.add(sandboxCpus);
        
        // Security options
        cmd.add("--read-only");
        cmd.add("--tmpfs");
        cmd.add("/tmp:rw,noexec,nosuid,size=64m");
        cmd.add("--network");
        cmd.add("none");
        cmd.add("--security-opt");
        cmd.add("no-new-privileges:true");
        
        // Drop all capabilities
        cmd.add("--cap-drop");
        cmd.add("ALL");

        // User limits
        cmd.add("--ulimit");
        cmd.add("nproc=100:100");
        cmd.add("--ulimit");
        cmd.add("nofile=128:128");
        cmd.add("--ulimit");
        cmd.add("core=0");
        
        // Run as non-root user (1000:1000)
        cmd.add("--user");
        cmd.add("1000:1000");
        
        // Write container ID to a file so we can stop the container on timeout
        cmd.add("--cidfile");
        cmd.add(workDir + "/.cid");

        // Mount code directory
        cmd.add("-v");
        cmd.add(workDir + ":/sandbox");
        
        // Working directory
        cmd.add("-w");
        cmd.add("/sandbox");
        
        // Image name
        cmd.add(DOCKER_IMAGE_PREFIX + submission.getLanguage().toLowerCase());
        
        // Command to run
        cmd.addAll(getRunCommand(submission.getLanguage(), codeFile));
        
        return cmd;
    }
    
    private List<String> getRunCommand(String language, String codeFile) {
        List<String> cmd = new ArrayList<>();
        
        switch (language.toLowerCase()) {
            case "python":
                // The codecollab-python image has ENTRYPOINT ["python3"],
                // so we only pass the script filename — not the interpreter.
                cmd.add(codeFile);
                break;
                
            case "java":
                // The codecollab-java image has ENTRYPOINT that handles
                // compilation (javac *.java) and execution (java Main).
                // No additional command needed — the entrypoint runs on its own.
                break;
                
            case "c++":
            case "cpp":
                // The codecollab-cpp image has ENTRYPOINT that handles
                // compilation (g++ -O2 -std=c++17 *.cpp -o program)
                // and execution (./program). No additional command needed.
                break;
                
            default:
                cmd.add("cat");
                cmd.add(codeFile);
        }
        
        return cmd;
    }
    
    private void cleanupWorkDirectory(String workDir) {
        try {
            deleteDirectory(new File(workDir));
        } catch (Exception e) {
            log.warn("Failed to cleanup work directory: {}", workDir, e);
        }
    }
    
    private void deleteDirectory(File directory) {
        if (directory.exists()) {
            File[] files = directory.listFiles();
            if (files != null) {
                for (File file : files) {
                    if (file.isDirectory()) {
                        deleteDirectory(file);
                    } else {
                        file.delete();
                    }
                }
            }
            directory.delete();
        }
    }
}
