package com.codecollab.backend;

import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.List;

@SpringBootApplication
@EnableScheduling
@Slf4j
public class BackendApplication {

	public static void main(String[] args) {
		SpringApplication.run(BackendApplication.class, args);

		// Register a shutdown hook to clean up any running codecollab containers
		// when the JVM is stopped (SIGTERM, SIGINT, etc.).
		Runtime.getRuntime().addShutdownHook(new Thread(() -> {
			log.info("Shutting down — cleaning up codecollab Docker containers...");
			try {
				// Find all running containers with codecollab-* images
				Process ps = new ProcessBuilder(
					"docker", "ps", "-q", "--filter", "ancestor=codecollab-python",
					"--filter", "ancestor=codecollab-java",
					"--filter", "ancestor=codecollab-cpp"
				).redirectErrorStream(true).start();

				List<String> containerIds = new ArrayList<>();
				try (BufferedReader reader = new BufferedReader(new InputStreamReader(ps.getInputStream()))) {
					String line;
					while ((line = reader.readLine()) != null) {
						if (!line.isBlank()) {
							containerIds.add(line.trim());
						}
					}
				}
				ps.waitFor(5, java.util.concurrent.TimeUnit.SECONDS);

				if (!containerIds.isEmpty()) {
					log.info("Stopping {} codecollab container(s): {}", containerIds.size(), containerIds);
					// Build command: docker stop --time 2 <id1> <id2> ...
					List<String> stopCmd = new ArrayList<>();
					stopCmd.add("docker");
					stopCmd.add("stop");
					stopCmd.add("--time");
					stopCmd.add("2");
					stopCmd.addAll(containerIds);
					Process kill = new ProcessBuilder(stopCmd)
						.redirectErrorStream(true).start();
					kill.waitFor(10, java.util.concurrent.TimeUnit.SECONDS);
					log.info("Container cleanup complete");
				}
			} catch (Exception e) {
				log.warn("Failed to clean up Docker containers on shutdown: {}", e.getMessage());
			}
		}, "docker-cleanup-shutdown-hook"));
	}

}

