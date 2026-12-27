import type { AddressInfo } from "node:net";
import { pino } from "pino";
import request from "supertest";
import type { AgentEvent } from "@twiggy/shared";
import type { AgentProvider, TurnReport } from "@twiggy/agent";
import { createApp } from "../../backend/src/app.ts";
import { loadConfig } from "../../backend/src/config.ts";
import { createServices } from "../../backend/src/container.ts";
import { cloneDatabase } from "./postgres.ts";

/** Monday 13:00 IST: every open restaurant with 10:00-23:00 hours is serving. */
export const LUNCH = "2026-12-21T07:30:00.000Z";
let counter = 0;

export async function testApp(pgBase: string, opts: { env?: Record<string, string>; provider?: AgentProvider } = {}) {
  const url = await cloneDatabase(pgBase, `t_${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}_${counter++}`);
  const cfg = loadConfig({
    NODE_ENV: "test", DATABASE_URL: url, JWT_SECRET: "test-jwt-secret-test-jwt-secret-0001", STATE_ENCRYPTION_KEY: "test-state-key-test-state-key-000001",
    GENIE_PROVIDER: "rules", LOG_LEVEL: "silent", ...opts.env,
  });
  const clock = { now: new Date(LUNCH) };
  const turns: TurnReport[] = [];
  const services = createServices(cfg, { now: () => new Date(clock.now), provider: opts.provider, onTurn: (r) => turns.push(r), log: pino({ level: process.env.TEST_LOG ?? "silent" }) });
  const app = createApp(services, "/nonexistent");
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const user = async (profile: { diet?: string; allergens?: string[]; city?: string; budget?: number } = {}) => {
    const res = await request(server).post("/api/eval/token").send({ diet: "nonveg", allergens: [], city: "Bengaluru", ...profile });
    if (res.status !== 200) throw new Error(`eval token failed: ${res.text}`);
    return client(res.body.token as string);
  };
  const client = (token: string) => {
    const call = (method: "get" | "post" | "patch" | "delete") => (path: string, body?: object) => {
      const r = request(server)[method](`/api${path}`).set("Authorization", `Bearer ${token}`);
      return body ? r.send(body) : r;
    };
    const post = call("post");
    return {
      token, get: call("get"), post, patch: call("patch"), del: call("delete"),
      async chat(text: string, conversationId?: string) {
        const id = conversationId ?? ((await post("/conversations")).body.data.id as string);
        const res = await post(`/conversations/${id}/messages`, { text }).buffer(true).parse((r, cb) => { let s = ""; r.setEncoding("utf8"); r.on("data", (d: string) => (s += d)); r.on("end", () => cb(null, s)); });
        const events = String(res.body).split("\n\n").flatMap((f) => { const d = /^data: (.*)$/m.exec(f)?.[1]; return d ? [JSON.parse(d) as AgentEvent] : []; });
        const done = events.find((e) => e.type === "message_complete");
        return { id, events, done, text: done?.message.content ?? "", state: done?.state, preview: done?.pending_preview ?? null, cards: done?.message.cards ?? {}, tools: turns.at(-1)?.tools ?? [], report: turns.at(-1)! };
      },
    };
  };
  return {
    services, server, origin, clock, turns, user, client,
    async close() { server.closeAllConnections(); await new Promise((r) => server.close(r)); await services.db.$disconnect(); },
  };
}
export type TestApp = Awaited<ReturnType<typeof testApp>>;
export type TestUser = Awaited<ReturnType<TestApp["user"]>>;
