#!/usr/bin/env node
/** stdio entry: `npx leadgraph-mcp` with APIFY_TOKEN in the environment. */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createServer } from "./server.js";

const server = createServer({ token: () => process.env.APIFY_TOKEN });
await server.connect(new StdioServerTransport());
