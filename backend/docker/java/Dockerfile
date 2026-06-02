FROM eclipse-temurin:17-jdk-alpine

# Create non-root user
RUN adduser -D -u 1000 sandbox

# Remove dangerous binaries
RUN rm -f /usr/bin/gcc /usr/bin/g++ /bin/kill

# Set working directory
WORKDIR /sandbox

# Switch to non-root user
USER sandbox

# Compile all .java files in /sandbox and run Main
# The DockerService mounts the user's code into /sandbox before running
ENTRYPOINT ["sh", "-c", "javac *.java && java Main"]

