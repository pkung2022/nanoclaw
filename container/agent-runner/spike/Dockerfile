# OpenCode SDK Spike Dockerfile
# Tests OpenCode SDK in node:22-slim container

FROM node:22-slim

# Install dependencies for opencode binary and general utilities
RUN apt-get update && apt-get install -y \
    curl \
    ca-certificates \
    git \
    tar \
    gzip \
    && rm -rf /var/lib/apt/lists/*

# Install opencode Go binary
# Using the install script from opencode.ai
RUN curl -fsSL https://opencode.ai/install | bash

# Add opencode to PATH
ENV PATH="/root/.opencode/bin:${PATH}"

# Set working directory
WORKDIR /app

# Copy package files
COPY package.json ./

# Install Node dependencies
RUN npm install

# Copy spike script
COPY spike.js ./

# Default command runs the spike
CMD ["node", "spike.js"]
