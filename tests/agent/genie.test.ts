import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { testApp, type TestApp } from "../support/app.ts";

let t: TestApp;
beforeAll(async () => { t = await testApp(inject("pgBase")); });
afterAll(() => t.close());
const orders = async (u: Awaited<ReturnType<TestApp["user"]>>) => (await u.get("/orders")).body.data as { id: string; total: number; status: string; items: { dish_id: string; quantity: number }[] }[];
const cart = async (u: Awaited<ReturnType<TestApp["user"]>>) => (await u.get("/cart")).body.data;

describe("Genie conversations (rules provider)", () => {
  it("completes the headline journey by chat alone", async () => {
    const u = await t.user({ diet: "nonveg", city: "Bengaluru" });
    const a = await u.chat("Order something spicy under ₹300 that arrives in 30 minutes. I'm vegetarian and allergic to peanuts.");
    expect(a.state).toBe("AWAITING_CONFIRMATION");
    expect(a.tools.map((x) => x.name)).toEqual(["search_restaurants", "show_recommendations", "add_to_cart", "preview_order"]);
    const c = await cart(u);
    expect(c.total).toBeLessThanOrEqual(300); expect(c.eta_minutes).toBeLessThanOrEqual(30);
    expect(c.items[0]).toMatchObject({ veg_type: "veg" }); expect(c.items[0].spice_level).toBeGreaterThanOrEqual(4); expect(c.items[0].allergens).not.toContain("peanut");
    expect(a.preview?.total).toBe(c.total);
    expect(await orders(u)).toEqual([]);
    const b = await u.chat("Yes, place the order", a.id);
    expect(b.state).toBe("ORDER_PLACED");
    expect(await orders(u)).toMatchObject([{ total: c.total, status: "PLACED" }]);
    expect((await u.chat("Where is my order?", a.id)).cards.order?.status).toBe("PLACED");
    expect((await u.chat("Cancel my order", a.id)).cards.order?.status).toBe("CANCELLED");
  });
  it("streams the documented events in order", async () => {
    const u = await t.user();
    const { events, text } = await u.chat("Order a masala dosa");
    const types = events.map((e) => e.type);
    expect(types[0]).toBe("message_start"); expect(types.at(-1)).toBe("message_complete");
    for (const x of ["activity", "tool_start", "tool_result", "cart_update", "message_delta"]) expect(types).toContain(x);
    expect(events.flatMap((e) => (e.type === "message_delta" ? [e.text] : [])).join("").trim()).toBe(text);
  });
  it("looking never changes the cart", async () => {
    const u = await t.user();
    const a = await u.chat("Find me biryani");
    expect(a.cards.recommendations!.length).toBeGreaterThan(1); expect(a.state).toBe("SELECTING");
    expect((await cart(u)).item_count).toBe(0);
    const b = await u.chat("Add the second one", a.id);
    expect((await cart(u)).items[0].dish_id).toBe(a.cards.recommendations![1]!.dish.id);
    expect(b.state).toBe("CART_MODIFICATION"); // added, not previewed
    expect((await u.chat("Make it three", a.id)).cards.cart?.item_count).toBe(3);
    expect((await u.chat("Order this", a.id)).state).toBe("AWAITING_CONFIRMATION");
  });
  it("handles Hinglish", async () => {
    const u = await t.user();
    const a = await u.chat("Kuch spicy vegetarian food dikhao");
    expect(a.cards.recommendations!.every((r) => r.dish.veg_type === "veg" && r.dish.spice_level! >= 4)).toBe(true);
    await u.chat("add the first one", a.id);
    expect((await u.chat("Iska quantity two kar do", a.id)).cards.cart?.item_count).toBe(2);
  });
  it("replaces, removes and stays under a budget", async () => {
    const u = await t.user();
    const { id } = await u.chat("add chettinad chicken to my cart");
    const before = (await cart(u)).items[0];
    const swap = await u.chat("Replace it with something less spicy", id);
    const after = (await cart(u)).items;
    expect(after, swap.text).toHaveLength(1); expect(after[0].spice_level).toBeLessThan(before.spice_level);
    const limit = (await cart(u)).total + 10;
    await u.chat(`Keep the total below ₹${limit}`, id);
    const blocked = await u.chat("make it three", id);
    expect(blocked.tools.at(-1)).toMatchObject({ ok: false, code: "BUDGET_EXCEEDED" });
    expect(blocked.text).not.toMatch(/Ask whether/);
    expect((await cart(u)).item_count).toBe(1);
    await u.chat("remove it", id);
    expect((await cart(u)).item_count).toBe(0);
  });
  it("an edit instead of a yes voids the preview", async () => {
    const u = await t.user();
    const { id } = await u.chat("order a masala dosa");
    const b = await u.chat("yes, but make it two", id);
    expect(await orders(u)).toEqual([]); expect(b.state).toBe("CART_MODIFICATION"); expect((await cart(u)).item_count).toBe(2);
    await u.chat("yes", id); // asks for a new preview, doesn't place
    expect(await orders(u)).toEqual([]);
    await u.chat("yes", id);
    expect(await orders(u)).toHaveLength(1);
  });
  it("notices a cart edited outside the chat, and an expired preview", async () => {
    const u = await t.user();
    const { id } = await u.chat("order a masala dosa");
    await u.patch(`/cart/items/${(await cart(u)).items[0].id}`, { quantity: 2 });
    expect((await u.chat("yes", id)).state).toBe("AWAITING_CONFIRMATION"); // a new preview
    const now = t.clock.now; t.clock.now = new Date(+now + 700_000);
    await u.chat("yes", id);
    expect(await orders(u)).toEqual([]);
    t.clock.now = now;
  });
  it("asks twice above ₹2,000", async () => {
    const u = await t.user({ diet: "veg", city: "Mumbai", budget: 400 });
    const a = await u.chat("order 10 paneer biryanis for the office");
    expect(a.text).toMatch(/over your/); expect(a.preview?.requires_additional_confirmation).toBe(true);
    const b = await u.chat("yes", a.id);
    expect(b.state).toBe("AWAITING_CONFIRMATION"); expect(b.preview?.stage).toBe(2); expect(await orders(u)).toEqual([]);
    await u.chat("yes", a.id);
    expect(await orders(u)).toHaveLength(1);
  });
  it("offers related alternatives, for the same number of people, when a city lacks a dish", async () => {
    const u = await t.user({ diet: "veg", city: "Pune", budget: 400 }); // Pune has no biryani restaurants
    const a = await u.chat("order 10 paneer biryanis for the office");
    expect(a.text).toMatch(/couldn't find paneer biryani/);
    expect(a.cards.recommendations!.every((r) => /paneer/i.test(r.dish.name))).toBe(true);
    expect((await cart(u)).item_count).toBe(0);
    await u.chat("add the first one", a.id);
    expect((await cart(u)).item_count).toBe(10);
    expect((await u.chat("Show me the order summary again", a.id)).preview?.requires_additional_confirmation).toBe(true);
  });
  it("declining keeps the cart and kills the confirmation", async () => {
    const u = await t.user();
    const a = await u.chat("order a masala dosa");
    expect((await u.chat("not now", a.id)).state).toBe("CART_MODIFICATION");
    expect((await cart(u)).item_count).toBe(1);
  });
  it("orders the usual from real history only", async () => {
    const u = await t.user();
    expect((await u.chat("Order my usual")).text).toMatch(/haven't ordered/);
    const a = await u.chat("order two masala dosas"); await u.chat("yes", a.id);
    const [first] = await orders(u);
    const b = await u.chat("order my usual");
    expect(b.state).toBe("AWAITING_CONFIRMATION"); expect((await cart(u)).items[0].dish_id).toBe(first!.items[0]!.dish_id);
  });
  it("remembers an allergy for the chat, and saves it only when asked", async () => {
    const u = await t.user();
    const a = await u.chat("I'm allergic to gluten, show me street food");
    expect((await u.get("/profile")).body.data.allergens).toEqual([]);
    const b = await u.chat("order vada pav", a.id); // lists gluten
    expect((await cart(u)).item_count).toBe(0); expect(b.text).toMatch(/allergy/);
    await u.chat("save my allergy", a.id);
    expect((await u.get("/profile")).body.data.allergens).toEqual(["gluten"]);
  });
  it("keeps the confirmation id out of the database and the transcript, but restores the card", async () => {
    const u = await t.user();
    const a = await u.chat("order a masala dosa");
    const raw = a.preview!.confirmation_id;
    const dump = JSON.stringify([await t.services.db.message.findMany(), await t.services.db.conversation.findMany(), await t.services.db.auditLog.findMany()]);
    expect(dump).not.toContain(raw);
    const detail = (await u.get(`/conversations/${a.id}`)).body.data;
    expect(detail.pending_preview.confirmation_id).toBe(raw);
    const c = await u.post(`/conversations/${a.id}/confirm`, { confirmation_id: raw });
    expect(c.body.data).toMatchObject({ result: { status: "placed" }, state: "ORDER_PLACED" });
    expect((await u.post(`/conversations/${a.id}/confirm`, { confirmation_id: raw })).status).toBe(409);
  });
});
