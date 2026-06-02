FROM gcc:12-bookworm

# Create non-root user
RUN useradd -m -u 1000 -s /bin/bash sandbox

# Remove dangerous binaries
RUN rm -f /bin/kill /bin/killall /usr/bin/nohup

# Set working directory
WORKDIR /sandbox

# Switch to non-root user
USER sandbox

# Compile all .cpp files with C++17 and -O2, then run the resulting binary
# The DockerService mounts the user's code into /sandbox before running
ENTRYPOINT ["sh", "-c", "g++ -O2 -std=c++17 *.cpp -o program && ./program"]

