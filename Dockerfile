# leadgraph-mcp over stdio (MCP directories that build servers from the repo, e.g. Glama).
# The server starts without credentials; tools that start runs need APIFY_TOKEN.
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY src ./src
RUN npm ci --no-audit --no-fund && npm prune --omit=dev
ENTRYPOINT ["node", "dist/stdio.js"]
