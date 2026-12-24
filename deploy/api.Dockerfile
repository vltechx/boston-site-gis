# The API and the MCP server (POST /mcp) as one AWS Lambda container image.
#
# The AWS Lambda Web Adapter turns each Lambda invocation into a plain HTTP request to the Bun
# server on port 8080, so the app runs unchanged: Bun.serve, its routes and Bun.SQL included.
# Build context: the repository root (the server loads mcp/src for the MCP route).
#   docker build -f deploy/api.Dockerfile -t boston-site-gis-api .
FROM oven/bun:1.4-slim

# The adapter runs as a Lambda extension: Lambda starts everything in /opt/extensions.
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 /lambda-adapter /opt/extensions/lambda-adapter

WORKDIR /app
COPY server/package.json server/bun.lock server/
COPY mcp/package.json mcp/bun.lock mcp/
RUN cd server && bun install --production --frozen-lockfile \
 && cd ../mcp && bun install --production --frozen-lockfile

COPY server/src server/src
COPY mcp/src mcp/src

# PORT: where the adapter forwards requests. MCP_HTTP=1 mounts the MCP server at /mcp.
# Lambda's file system is read-only outside /tmp, so Bun's transpiler cache is turned off.
ENV PORT=8080 \
    HOST=127.0.0.1 \
    MCP_HTTP=1 \
    NODE_ENV=production \
    BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 \
    HOME=/tmp

WORKDIR /app/server
CMD ["bun", "src/server.ts"]
