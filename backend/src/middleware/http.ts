import { CommerceError } from "@twiggy/shared";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import type { Auth, Identity } from "../services/auth.ts";

declare module "express-serve-static-core" { interface Request { identity?: Identity } }

export const requireAuth = (auth: Auth) => async (req: Request, _res: Response, next: NextFunction) => {
  req.identity = await auth.verify(req.headers.authorization);
  next();
};
export const uid = (req: Request): string => {
  if (!req.identity) throw new CommerceError("UNAUTHENTICATED", "Please sign in.", 401);
  return req.identity.userId;
};
export function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value ?? {});
  if (r.success) return r.data;
  const first = r.error.issues[0]!;
  throw new CommerceError("VALIDATION_ERROR", `${first.path.length ? `${first.path.join(".")}: ` : ""}${first.message}`, 422, r.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })));
}
export const ok = (res: Response, data: unknown, status = 200) => { res.status(status).json({ data }); };

export function errorHandler(log: (e: unknown, req: Request) => void) {
  return (e: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(e);
    if (e instanceof CommerceError) return void res.status(e.status).json({ error: { code: e.code, message: e.message, details: e.details } });
    const { status, type } = (e ?? {}) as { status?: number; type?: string };
    if (type === "entity.parse.failed") return void res.status(400).json({ error: { code: "INVALID_JSON", message: "The request body isn't valid JSON." } });
    if (type === "entity.too.large") return void res.status(413).json({ error: { code: "TOO_LARGE", message: "The request is too large." } });
    if (status && status < 500) return void res.status(status).json({ error: { code: "BAD_REQUEST", message: "Bad request." } });
    log(e, req);
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Something went wrong. Try again." } });
  };
}

/** Server-sent events with heartbeats, so proxies don't close quiet streams. */
export function openSse(res: Response) {
  res.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  const beat = setInterval(() => { if (!res.writableEnded) res.write(": ping\n\n"); }, 20_000);
  res.on("close", () => clearInterval(beat));
  return {
    send(event: { type: string }) { if (!res.writableEnded && !res.destroyed) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`); },
    end() { clearInterval(beat); res.end(); },
  };
}
