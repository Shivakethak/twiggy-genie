/**
 * Stateless Streamable HTTP: each POST is authenticated and gets its own server
 * bound to that user, so there is no shared session to leak between users.
 */
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CommerceError, type CommerceOperations } from "@twiggy/shared";
import { Router, type Request, type Response } from "express";
import { createCommerceMcpServer } from "../tools/register.ts";

export interface McpRouterOptions {
  commerce: CommerceOperations;
  /** Resolves the user from the Authorization header, or throws. */
  authenticate: (authorization: string | undefined) => Promise<{ userId: string }>;
  onError: (e: unknown, context: string) => void;
}
const rpcError = (res: Response, status: number, code: number, message: string) =>
  res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });

export function createMcpRouter({ commerce, authenticate, onError }: McpRouterOptions): Router {
  const router = Router();
  router.post("/", async (req: Request, res: Response) => {
    let userId: string;
    try { ({ userId } = await authenticate(req.headers.authorization)); }
    catch (e) {
      if (!(e instanceof CommerceError)) { onError(e, "mcp.auth"); return rpcError(res, 500, -32603, "Internal error"); }
      res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy-genie"');
      return rpcError(res, 401, -32001, "Unauthorized: send Authorization: Bearer <token>");
    }
    const server = createCommerceMcpServer(commerce, userId, (e, tool) => onError(e, `mcp.${tool}`));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { void transport.close(); void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      onError(e, "mcp.transport");
      if (!res.headersSent) rpcError(res, 500, -32603, "Internal error");
    }
  });
  // Stateless servers have no stream to resume and no session to end.
  router.all("/", (_req, res) => { res.setHeader("Allow", "POST"); rpcError(res, 405, -32000, "Method not allowed. Use POST."); });
  return router;
}
