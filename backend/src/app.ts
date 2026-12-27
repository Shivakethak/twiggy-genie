import { createMcpRouter } from "@twiggy/mcp-server";
import cors from "cors";
import express, { type Express } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pinoHttp } from "pino-http";
import { apiRouter } from "./api/routes.ts";
import type { Services } from "./container.ts";
import { errorHandler } from "./middleware/http.ts";

export function createApp(s: Services, webDir = resolve("frontend/dist")): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(pinoHttp({ logger: s.log, autoLogging: { ignore: (req) => req.url === "/health" }, serializers: { req: (r: { id: unknown; method: string; url: string }) => ({ id: r.id, method: r.method, url: r.url }), res: (r: { statusCode: number }) => ({ status: r.statusCode }) } }));
  app.use(helmet({ contentSecurityPolicy: { directives: { "img-src": ["'self'", "data:"], "style-src": ["'self'", "'unsafe-inline'"], "upgrade-insecure-requests": s.cfg.env === "production" ? [] : null } } }));

  app.get("/health", async (_req, res) => {
    try { await s.db.$queryRaw`SELECT 1`; res.json({ status: "ok", database: "ok", genie: s.provider.name }); }
    catch { res.status(503).json({ status: "degraded", database: "unreachable" }); }
  });

  // MCP clients authenticate with a bearer token and send no cookies, so any origin may connect.
  const mcpLimit = rateLimit({ windowMs: 60_000, limit: s.cfg.env === "test" ? 100_000 : s.cfg.rateLimit, standardHeaders: "draft-7", legacyHeaders: false });
  app.use("/mcp", cors({ origin: "*", exposedHeaders: ["Mcp-Session-Id", "WWW-Authenticate"] }), mcpLimit, express.json({ limit: "256kb" }), createMcpRouter({
    commerce: s.commerce, authenticate: (h) => s.auth.verify(h), onError: (err, context) => s.log.error({ err, context }, "mcp error"),
  }));
  app.use("/api", cors({ origin: s.cfg.corsOrigins, allowedHeaders: ["Authorization", "Content-Type"], maxAge: 600 }), express.json({ limit: "64kb" }), apiRouter(s));

  // Optional single-service hosting: serve the built web app when it is present.
  if (existsSync(resolve(webDir, "index.html"))) {
    app.use(express.static(webDir, { index: false, maxAge: "1h" }));
    app.get(/.*/, (_req, res) => { res.sendFile(resolve(webDir, "index.html")); });
  }
  app.use((_req, res) => { res.status(404).json({ error: { code: "NOT_FOUND", message: "There is nothing at this address." } }); });
  app.use(errorHandler((err, req) => s.log.error({ err, path: req.path }, "request failed")));
  return app;
}
