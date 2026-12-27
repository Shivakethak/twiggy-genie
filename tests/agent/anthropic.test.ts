/** Exercises the real Claude provider and SDK against a local stand-in for the Messages API. */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { AnthropicProvider } from "@twiggy/agent";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { testApp, type TestApp } from "../support/app.ts";

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: object } | { type: "thinking"; thinking: string; signature: string };
type Reply = { status?: number; stop?: string; content?: Block[] };
let api: Server, t: TestApp;
let requests: { url: string; headers: IncomingMessage["headers"]; body: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
let replies: Reply[] = [];
let intent: object | null = null;

beforeAll(async () => {
  api = createServer((req, res) => {
    let raw = ""; req.on("data", (d) => (raw += d)); req.on("end", () => {
      const body = JSON.parse(raw);
      requests.push({ url: req.url!, headers: req.headers, body });
      const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 };
      const message = { id: "msg_1", type: "message", role: "assistant", model: body.model, content: [] as Block[], stop_reason: null as string | null, stop_sequence: null, usage };
      const json = (status: number, x: object) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(x)); };
      if (!body.stream) return intent ? json(200, { ...message, content: [{ type: "text", text: JSON.stringify(intent) }], stop_reason: "end_turn" }) : json(400, { type: "error", error: { type: "invalid_request_error", message: "no" } });
      const r = replies.shift() ?? { content: [{ type: "text", text: "Done." }] };
      if (r.status) return json(r.status, { type: "error", error: { type: "error", message: "secret upstream detail" } });
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (type: string, d: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
      send("message_start", { message });
      (r.content ?? []).forEach((b, index) => {
        if (b.type === "text") { send("content_block_start", { index, content_block: { type: "text", text: "" } }); for (const w of b.text.match(/\S+\s*/g) ?? []) send("content_block_delta", { index, delta: { type: "text_delta", text: w } }); }
        if (b.type === "tool_use") { send("content_block_start", { index, content_block: { ...b, input: {} } }); send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } }); }
        if (b.type === "thinking") { send("content_block_start", { index, content_block: { type: "thinking", thinking: "", signature: "" } }); send("content_block_delta", { index, delta: { type: "signature_delta", signature: b.signature } }); }
        send("content_block_stop", { index });
      });
      send("message_delta", { delta: { stop_reason: r.stop ?? (r.content?.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"), stop_sequence: null }, usage: { output_tokens: 20 } });
      send("message_stop", {}); res.end();
    });
  }).listen(0);
  await new Promise((r) => api.once("listening", r));
  const provider = new AnthropicProvider({ apiKey: "sk-test", model: "claude-opus-5-6", effort: "low", baseURL: `http://127.0.0.1:${(api.address() as AddressInfo).port}` });
  t = await testApp(inject("pgBase"), { provider });
});
afterAll(async () => { await t.close(); api.closeAllConnections(); api.close(); });
beforeEach(() => { requests = []; replies = []; intent = null; });
const turns = () => requests.filter((r) => r.body.stream).map((r) => r.body);

describe("Claude provider", () => {
  it("runs the tool loop, replays thinking unchanged, and streams text", async () => {
    const u = await t.user({ diet: "veg" });
    replies = [
      { content: [{ type: "thinking", thinking: "", signature: "sig-abc" }, { type: "tool_use", id: "tu_1", name: "get_menu", input: { restaurant_id: "R001" } }] },
      { content: [{ type: "tool_use", id: "tu_2", name: "add_to_cart", input: { dish_id: "D0001", quantity: 1 } }, { type: "tool_use", id: "tu_3", name: "preview_order", input: {} }] },
      { content: [{ type: "text", text: "Your total is **₹343**. Shall I place it?" }] },
    ];
    const a = await u.chat("order a masala dosa");
    expect(a.text).toBe("Your total is **₹343**. Shall I place it?");
    expect(a.state).toBe("AWAITING_CONFIRMATION");
    const sent = turns();
    expect(sent).toHaveLength(3);
    expect(sent[2].messages.slice(0, sent[1].messages.length)).toEqual(sent[1].messages); // append-only
    expect(sent[1].messages.at(-2).content[0]).toEqual({ type: "thinking", thinking: "", signature: "sig-abc" });
    const results = sent[2].messages.at(-1).content;
    expect(results.map((r: { tool_use_id: string }) => r.tool_use_id)).toEqual(["tu_2", "tu_3"]); // both results in one message
    expect(JSON.stringify(sent)).not.toContain(a.preview!.confirmation_id);
    // Placement on the next turn, and only then.
    replies = [{ content: [{ type: "tool_use", id: "tu_4", name: "place_order", input: {} }] }, { content: [{ type: "text", text: "Placed." }] }];
    expect((await u.chat("yes", a.id)).state).toBe("ORDER_PLACED");
  });
  it("sends a request the current API accepts", async () => {
    await (await t.user()).chat("hello");
    const { body, headers } = requests.find((r) => r.body.stream)!;
    expect(body).toMatchObject({ model: "claude-opus-5-6", output_config: { effort: "low" }, fallbacks: "default" });
    for (const k of ["temperature", "top_p", "top_k", "tool_choice", "thinking"]) expect(body).not.toHaveProperty(k);
    expect(headers["anthropic-beta"]).toContain("server-side-fallback-2026-07-01");
    expect(body.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(body.messages.at(-1).role).toBe("user");
    expect(body.tools).toHaveLength(13);
    for (const tool of body.tools) { expect(tool.input_schema.type).toBe("object"); expect(tool.input_schema).not.toHaveProperty("$schema"); }
    expect(body.tools.find((x: { name: string }) => x.name === "place_order").input_schema.properties).toEqual({});
  });
  it("uses structured extraction but keeps the user's own words in charge", async () => {
    intent = { intent: "order_food", dish_query: null, restaurant_query: null, cuisine: "Biryani", diet: null, allergens: [], max_budget: 9999, max_eta_minutes: null, spice_level: null, min_rating: null, quantity: null };
    const r = await (await t.user()).chat("something from the biryani belt without peanuts");
    expect(r.report.intent).toMatchObject({ intent: "order_food", cuisine: "Biryani", max_budget: null, allergens: ["peanut"] });
    expect(r.report.usage.llm_calls).toBe(2);
  });
  it("never runs tools from a truncated or refused response", async () => {
    const u = await t.user();
    const call: Block = { type: "tool_use", id: "x", name: "clear_cart", input: {} };
    replies = [{ stop: "max_tokens", content: [call] }];
    expect((await u.chat("empty my cart")).report.tools).toEqual([]);
    replies = [{ stop: "refusal", content: [call] }];
    const r = await u.chat("empty my cart");
    expect(r.events.some((e) => e.type === "error" && e.code === "REFUSED")).toBe(true);
    expect(r.report.tools).toEqual([]);
  });
  it("turns API failures into a readable reply and keeps working", async () => {
    const u = await t.user();
    replies = [{ status: 401 }];
    const r = await u.chat("hello");
    expect(r.events.find((e) => e.type === "error")).toMatchObject({ code: "AUTH" });
    expect(JSON.stringify(r.events)).not.toMatch(/secret upstream|sk-test/);
    expect((await u.chat("hello again", r.id)).text).toBe("Done.");
  });
});
