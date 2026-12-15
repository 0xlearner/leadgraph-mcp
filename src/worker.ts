/**
 * leadgraph-mcp on Cloudflare Workers: Streamable HTTP at /mcp, stateless.
 *
 * Each request builds a server for the caller's own Apify token, taken from
 * `Authorization: Bearer <token>`; the token is never stored or logged. Jobs
 * are stateless already (the job id carries the run ids), so any request can
 * land on any isolate.
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { AsyncLocalStorage } from "node:async_hooks";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { createServer, VERSION, type CallContext, type Limits, type ServerOptions } from "./server.js";

/**
 * Cloudflare's free plan: 10 ms CPU and 50 subrequests per request. A call
 * reads at most a few datasets (Maps, presence, LinkedIn) and run states;
 * over the request budget a tool says so instead of being cut off (error
 * 1102). Sheet rows per call are capped to keep the JSON (and CPU) small.
 */
export const HOSTED_LIMITS: Limits = { subrequests: 45, sheetRows: 100 };

export interface Env {
  /** Seconds a run-starting tool waits before returning a job id (default 45). */
  DEFAULT_WAIT_S?: string;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id",
  "access-control-expose-headers": "mcp-session-id",
  "access-control-max-age": "86400",
};

function withCors(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
  return out;
}

export function bearer(request: Request): string | undefined {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "");
  return m?.[1];
}

const INFO = `leadgraph-mcp ${VERSION}

MCP server (Streamable HTTP) at /mcp: local lead generation (Google Maps businesses, their websites and social presence, decision-makers on LinkedIn), CRM contact freshness, and account buying signals.
Send your Apify API token as "Authorization: Bearer <token>"; runs are billed to your Apify account.

Claude Code:
  claude mcp add --transport http leadgraph <this-origin>/mcp --header "Authorization: Bearer apify_api_..."

Source, docs and costs: https://github.com/0xlearner/leadgraph-mcp
`;

export async function handle(request: Request, env: Env = {}, fetchImpl?: ServerOptions["fetch"]): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (url.pathname === "/" && request.method === "GET") {
    return new Response(INFO.replaceAll("<this-origin>", url.origin), { headers: { "content-type": "text/plain; charset=utf-8", ...CORS } });
  }
  if (url.pathname === "/health") return new Response("ok", { headers: CORS });
  if (url.pathname !== "/mcp") return new Response("Not found: the MCP endpoint is /mcp", { status: 404, headers: CORS });

  // stateless: no server-initiated stream to keep open
  if (request.method === "GET" || request.method === "DELETE") {
    return withCors(Response.json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed (stateless server: POST only)" }, id: null }, { status: 405, headers: { allow: "POST" } }));
  }

  const context: CallContext = { token: bearer(request), fetch: fetchImpl, used: 0 };
  return calls.run(context, async () => {
    const server = idle.pop() ?? newServer(env);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    try {
      return withCors(await transport.handleRequest(request));
    } finally {
      // the JSON response is complete here (enableJsonResponse), so nothing is cut short
      await server.close();
      if (idle.length < POOL) idle.push(server);
    }
  });
}

/**
 * Servers are built once per isolate and reused: building one (nine tools and
 * their schemas) was most of a call's CPU (tools/list: 9 ms of the 10 ms free
 * budget). A call borrows an idle server, so concurrent calls never share one;
 * its token and request count live in the call's context, never in the server.
 */
const calls = new AsyncLocalStorage<CallContext>();
const idle: McpServer[] = [];
const POOL = 4;

function newServer(env: Env): McpServer {
  return createServer({
    token: () => calls.getStore()?.token,
    context: () => calls.getStore() ?? { used: 0 },
    defaultWaitSecs: Number(env.DEFAULT_WAIT_S ?? 45),
    limits: HOSTED_LIMITS,
  });
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env);
  },
};
