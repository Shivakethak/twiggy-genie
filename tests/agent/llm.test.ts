/** Exercises the OpenAI-compatible provider (Gemini, Groq, OpenRouter) against a local stand-in for the API. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { testApp, type TestApp } from "../support/app.ts";

type Reply = { status?: number; text?: string; call?: { name: string; args: string }; finish?: string };
let api: Server, t: TestApp, strict: TestApp;
let bodies: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
let replies: Reply[] = [];

beforeAll(async () => {
  api = createServer((req, res) => {
    let raw = ""; req.on("data", (d) => (raw += d)); req.on("end", () => {
      bodies.push(JSON.parse(raw));
      const r = replies.shift() ?? { text: "Done." };
      if (r.status) { res.writeHead(r.status); return res.end("upstream detail sk-secret"); }
      const send = (x: object) => res.write(`data: ${JSON.stringify(x)}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (r.text) send({ choices: [{ delta: { content: r.text } }] });
      if (r.call) {
        const half = Math.ceil(r.call.args.length / 2);
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", extra_content: { google: { thought_signature: "SIG" } }, function: { name: r.call.name, arguments: r.call.args.slice(0, half) } }] } }] });
        send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: r.call.args.slice(half) } }] } }] });
      }
      send({ choices: [{ delta: {}, finish_reason: r.finish ?? "stop" }], usage: { prompt_tokens: 100, total_tokens: 130 } });
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => api.listen(0, r));
  const env = { GENIE_PROVIDER: "llm", LLM_API_KEY: "sk-secret", LLM_BASE_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}/v1`, LLM_RETRY_WAITS_MS: "1" };
  [t, strict] = [await testApp(inject("pgBase"), { env }), await testApp(inject("pgBase"), { env: { ...env, LLM_RULES_FALLBACK: "false" } })];
});
afterAll(async () => { await t.close(); await strict.close(); api.close(); });
beforeEach(() => { bodies = []; replies = []; });

describe("OpenAI-compatible provider", () => {
  it("joins streamed tool arguments, runs the tool and returns the signature unchanged", async () => {
    const u = await t.user();
    replies = [{ call: { name: "search_restaurants", args: '{"query":"dosa","max_price":300}' } }, { text: "Here you go." }];
    const r = await u.chat("find dosa under 300");
    expect(r.report.tools).toMatchObject([{ name: "search_restaurants", ok: true }]);
    expect(r.text).toBe("Here you go.");
    expect(r.report.usage).toMatchObject({ input_tokens: 200, output_tokens: 60, llm_calls: 2, fallbacks: 0 });
    const [assistant, tool] = bodies[1].messages.slice(-2);
    expect(assistant.tool_calls[0].extra_content.google.thought_signature).toBe("SIG");
    expect(tool).toMatchObject({ role: "tool", tool_call_id: "c1" });
  });
  it("can't place an order the user hasn't approved", async () => {
    const u = await t.user();
    await u.post("/cart/items", { dish_id: "D0001" });
    replies = [{ call: { name: "place_order", args: "{}" } }, { text: "ok" }];
    expect((await u.chat("find me a dosa")).report.tools[0]).toMatchObject({ name: "place_order", ok: false });
    expect((await u.get("/orders")).body.data).toHaveLength(0);
  });
  it("rejects broken tool arguments and ignores a call cut off by the length limit", async () => {
    const u = await t.user();
    replies = [{ call: { name: "add_to_cart", args: '{"dish_id":' } }, { text: "Sorry." }];
    expect((await u.chat("add a dosa")).report.tools[0]).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    replies = [{ call: { name: "clear_cart", args: "{}" }, finish: "length" }];
    expect((await u.chat("empty my cart")).report.tools).toEqual([]);
  });
  it("keeps the requested quantity and shows dishes the model only named", async () => {
    const u = await t.user();
    replies = [{ call: { name: "search_restaurants", args: '{"query":"masala dosa"}' } }, { text: "Try the Mysore Masala Dosa." }];
    const first = await u.chat("order 3 masala dosas");
    const dish = first.cards.recommendations?.[0]?.dish;
    expect(dish?.name).toBe("Mysore Masala Dosa");
    replies = [{ call: { name: "add_to_cart", args: JSON.stringify({ dish_id: dish!.id, quantity: 1 }) } }, { text: "Added." }];
    await u.chat("add the first one", first.id);
    expect((await u.get("/cart")).body.data.items[0]).toMatchObject({ dish_id: dish!.id, quantity: 3 });
  });
  it("answers with the rules engine when the model is out of quota", async () => {
    const u = await t.user();
    replies = [{ status: 429 }, { status: 429 }];
    const r = await u.chat("find masala dosa");
    expect(r.cards.recommendations?.length).toBeGreaterThan(0);
    expect(r.report.usage.fallbacks).toBe(1);
  });
  it("reports the failure when the fallback is off, without leaking upstream details", async () => {
    const u = await strict.user();
    replies = [{ status: 429 }, { status: 429 }];
    const r = await u.chat("find masala dosa");
    expect(r.events.find((e) => e.type === "error")).toMatchObject({ code: "RATE_LIMITED" });
    expect(JSON.stringify(r.events)).not.toContain("sk-secret");
  });
});
