FROM python:3.11-slim

# Create non-root user
RUN useradd -m -u 1000 -s /bin/bash sandbox

# Remove dangerous binaries
RUN rm -f /usr/bin/gcc /usr/bin/g++ /bin/kill /bin/killall /usr/bin/nohup

# Set working directory
WORKDIR /sandbox

# Switch to non-root user
USER sandbox

# Run the script passed as CMD (e.g. "main.py")
# The DockerService mounts the user's code into /sandbox and passes the filename
ENTRYPOINT ["python3"]

