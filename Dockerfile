# Multi-stage build for Doks Collaborative Workspace
FROM node:22-alpine AS builder

WORKDIR /app

# Copy dependency manifests
COPY package.json package-lock.json* ./
COPY shared/package.json ./shared/
COPY agent/package.json ./agent/
COPY web/package.json ./web/
COPY tests/package.json ./tests/

# Install dependencies for build
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund || npm install --no-audit --no-fund; else npm install --no-audit --no-fund; fi

# Copy source tree
COPY . .

# Build standalone protected server and web distribution
RUN npm run pack:release

# Minimal production runtime (< 120MB)
FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production \
    DOKS_HOST=0.0.0.0 \
    PORT=4780 \
    DOKS_DATA_DIR=/app/data \
    NODE_OPTIONS="--max-old-space-size=384 --expose-gc"

# Create directory for persistent vault and board data
RUN mkdir -p /app/data

# Copy built artifacts from builder stage
COPY --from=builder /app/release ./release

EXPOSE 4780

VOLUME ["/app/data"]

CMD ["node", "release/doks-server.cjs"]
