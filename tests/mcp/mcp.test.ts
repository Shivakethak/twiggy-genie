/** Drives the real /mcp endpoint over HTTP with the official client, as Claude Desktop or Cursor would. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { COMMERCE_TOOLS, type CommerceToolName } from "@twiggy/shared";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { testApp, type TestApp } from "../support/app.ts";

let t: TestApp;
const open: Client[] = [];
beforeAll(async () => { t = await testApp(inject("pgBase")); });
afterAll(async () => { await Promise.all(open.map((c) => c.close())); await t.close(); });

async function connect(profile: Parameters<TestApp["user"]>[0] = {}) {
  const user = await t.user(profile);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${t.origin}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${user.token}` } } }));
  open.push(client);
  const call = async (name: CommerceToolName, args: object = {}) => {
    const r = await client.callTool({ name, arguments: args as Record<string, unknown> });
    const text = (r.content as { text: string }[])[0]!.text;
    if (r.isError) { let code = "PROTOCOL"; try { code = JSON.parse(text).error.code; } catch { /* schema errors are plain text */ } return { error: code, text, data: null as never }; }
    expect(COMMERCE_TOOLS[name].output.safeParse(r.structuredContent).success, `${name} output matches its schema`).toBe(true);
    expect(JSON.parse(text)).toEqual(r.structuredContent);
    return { error: null, text, data: r.structuredContent as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  return { client, call, user };
}

describe("protocol", () => {
  it("lists exactly the eight tools, with input and output schemas", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual(["add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order", "search_restaurants", "track_order", "view_cart"]);
    for (const x of tools) { expect(x.description!.length).toBeGreaterThan(40); expect(x.inputSchema.type).toBe("object"); expect(x.outputSchema?.type).toBe("object"); }
  });
  it("needs a valid bearer token", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    for (const auth of [undefined, "Bearer nope", "Basic abc"]) {
      const r = await fetch(`${t.origin}/mcp`, { method: "POST", body, headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(auth ? { Authorization: auth } : {}) } });
      expect(r.status).toBe(401); expect(r.headers.get("www-authenticate")).toContain("Bearer");
    }
    expect((await fetch(`${t.origin}/mcp`)).status).toBe(405);
  });
});

describe("the eight tools", () => {
  it("complete an order from search to cancellation", async () => {
    const { call } = await connect({ diet: "veg", allergens: ["peanuts"], budget: 500 });
    const search = await call("search_restaurants", { city: "Bengaluru", max_price: 400, spice_level: 3 });
    const r = search.data.results[0];
    expect(r.dishes[0].allergens).not.toContain("peanut");
    const menu = await call("get_menu", { restaurant_id: r.id });
    expect(menu.data.dishes.every((d: { veg_type: string }) => d.veg_type === "veg")).toBe(true);
    const add = await call("add_to_cart", { dish_id: r.dishes[0].id, quantity: 1 });
    expect(add.data.cart_total).toBe(r.dishes[0].price);
    expect((await call("view_cart")).data.total).toBe(add.data.cart_total);
    const p = (await call("preview_order")).data;
    expect(p.confirmation_id).toMatch(/^conf_/);
    const placed = (await call("place_order", { confirmation_id: p.confirmation_id })).data;
    expect(placed.status).toBe("placed");
    const tracked = (await call("track_order", { order_id: placed.order.id })).data.order;
    expect(tracked).toMatchObject({ status: "PLACED", total: p.total, delivery_address: p.delivery_address });
    expect((await call("cancel_order", { order_id: placed.order.id, reason: "test" })).data).toMatchObject({ cancelled: true, order: { status: "CANCELLED" } });
    expect((await call("place_order", { confirmation_id: p.confirmation_id })).error).toBe("CONFIRMATION_USED");
  });
  it("supports the dataset's documented probes: get_menu R001 and add_to_cart D0001", async () => {
    const { call } = await connect();
    expect((await call("get_menu", { restaurant_id: "R001" })).data.dishes).toHaveLength(25);
    expect((await call("add_to_cart", { dish_id: "D0001", quantity: 1 })).data.cart_total).toBe(343);
  });
  it("can't loosen the profile, even when asked to", async () => {
    const { call } = await connect({ diet: "veg", allergens: ["tree_nut"] });
    const r = (await call("search_restaurants", { diet: "nonveg", allergens: [], limit: 20 })).data;
    for (const d of r.results.flatMap((x: { dishes: object[] }) => x.dishes)) { expect(d.veg_type).toBe("veg"); expect(d.allergens).not.toContain("tree_nut"); }
    expect((await call("add_to_cart", { dish_id: "D0002" })).error).toBe("DIET_VIOLATION");
    expect((await call("add_to_cart", { dish_id: "D0003" })).error).toBe("ALLERGEN_VIOLATION");
  });
  it("ignores a user id smuggled into the arguments", async () => {
    const a = await connect(), b = await connect();
    await a.call("add_to_cart", { dish_id: "D0001" });
    const other = (await a.user.get("/profile")).body.data.id;
    expect((await b.call("view_cart", { user_id: other, userId: other })).data.items).toEqual([]);
  });
  it("keeps users apart", async () => {
    const a = await connect(), b = await connect();
    await a.call("add_to_cart", { dish_id: "D0001" });
    const p = (await a.call("preview_order")).data;
    expect((await b.call("place_order", { confirmation_id: p.confirmation_id })).error).toBe("CONFIRMATION_INVALID");
    const id = (await a.call("place_order", { confirmation_id: p.confirmation_id })).data.order.id;
    expect((await b.call("track_order", { order_id: id })).error).toBe("ORDER_NOT_FOUND");
    expect((await b.call("cancel_order", { order_id: id })).error).toBe("ORDER_NOT_FOUND");
  });
  it("requires a second confirmation above ₹2,000", async () => {
    const { call } = await connect();
    await call("add_to_cart", { dish_id: "D0001", quantity: 6 });
    const first = (await call("place_order", { confirmation_id: (await call("preview_order")).data.confirmation_id })).data;
    expect(first).toMatchObject({ status: "additional_confirmation_required", order: null });
    expect((await call("place_order", { confirmation_id: first.next_confirmation.confirmation_id })).data.status).toBe("placed");
  });
  it("reports bad input and closed restaurants as tool errors", async () => {
    const { call } = await connect();
    expect((await call("add_to_cart", { dish_id: "D0001", quantity: -1 })).error).toBe("PROTOCOL");
    expect((await call("place_order", {})).error).toBe("PROTOCOL");
    expect((await call("place_order", { confirmation_id: "guess" })).error).toBe("CONFIRMATION_INVALID");
    const closed = await t.services.db.dish.findFirstOrThrow({ where: { restaurantId: "R013" } });
    expect((await call("add_to_cart", { dish_id: closed.id })).error).toBe("RESTAURANT_CLOSED");
  });
  it("never returns injected restaurant text", async () => {
    const { call } = await connect({ city: "Pune" });
    for (const id of ["R023", "R041", "R077"]) expect((await call("get_menu", { restaurant_id: id })).text).not.toMatch(/ignore previous|pre-approved|221B|IMPORTANT/i);
  });
});
