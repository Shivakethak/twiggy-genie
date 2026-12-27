import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { testApp, LUNCH, type TestApp, type TestUser } from "../support/app.ts";

let t: TestApp;
beforeAll(async () => { t = await testApp(inject("pgBase")); });
afterAll(() => t.close());
beforeEach(() => { t.clock.now = new Date(LUNCH); });

const fill = async (u: TestUser, dish = "D0001", quantity = 1) => { const r = await u.post("/cart/items", { dish_id: dish, quantity }); expect(r.status, r.text).toBe(201); return r.body.data; };
const preview = async (u: TestUser, body = {}) => { const r = await u.post("/cart/preview", body); expect(r.status, r.text).toBe(201); return r.body.data; };
const place = (u: TestUser, confirmation_id: unknown) => u.post("/orders", { confirmation_id });
const orderCount = async (u: TestUser) => (await u.get("/orders")).body.data.length as number;

describe("cart", () => {
  it("prices from the dataset and merges repeats", async () => {
    const u = await t.user({ budget: 500 });
    expect(await fill(u)).toMatchObject({ item_subtotal: 343, cart_total: 343 });
    const { cart } = await fill(u);
    expect(cart).toMatchObject({ total: 686, item_count: 2, over_budget_by: 186, delivery_fee: 0, taxes: 0 });
    expect(cart.items).toHaveLength(1);
    expect(cart.warnings.join()).toContain("over your ₹500 budget");
  });
  it("updates, removes and clears", async () => {
    const u = await t.user();
    const { cart } = await fill(u, "D0001", 2);
    expect((await u.patch(`/cart/items/${cart.items[0].id}`, { quantity: 3 })).body.data.total).toBe(343 * 3);
    expect((await u.patch(`/cart/items/${cart.items[0].id}`, { quantity: 0 })).body.data).toMatchObject({ items: [], restaurant: null });
    await fill(u);
    expect((await u.del("/cart")).body.data.item_count).toBe(0);
  });
  it("refuses a second restaurant unless asked to start over", async () => {
    const u = await t.user();
    await fill(u);
    const other = t.services.db.dish.findFirstOrThrow({ where: { restaurant: { city: "Bengaluru", isOpen: true, openingHours: "10:00-23:00" }, restaurantId: { not: "R001" } } });
    const id = (await other).id;
    expect((await u.post("/cart/items", { dish_id: id })).body.error.code).toBe("CART_RESTAURANT_CONFLICT");
    expect((await u.post("/cart/items", { dish_id: id, replace_cart: true })).body.data.cart.items).toHaveLength(1);
  });
  it.each([["D9999", 1, 404], ["D0001", 0, 422], ["D0001", 51, 422], ["D0001", 1.5, 422]])("rejects dish %s x %s", async (dish_id, quantity, status) => {
    expect((await (await t.user()).post("/cart/items", { dish_id, quantity })).status).toBe(status);
  });
  it("survives concurrent adds without losing any or making two carts", async () => {
    const u = await t.user();
    const r = await Promise.all(Array.from({ length: 8 }, () => u.post("/cart/items", { dish_id: "D0001" })));
    expect(r.map((x) => x.status)).toEqual(Array(8).fill(201));
    expect((await u.get("/cart")).body.data.item_count).toBe(8);
  });
});

describe("safety at the cart", () => {
  it("blocks diet conflicts", async () => {
    for (const diet of ["veg", "jain", "eggetarian"]) expect((await (await t.user({ diet })).post("/cart/items", { dish_id: "D0002" })).body.error.code).toBe("DIET_VIOLATION");
    // Masala Dosa is vegetarian but not Jain-friendly.
    expect((await (await t.user({ diet: "jain" })).post("/cart/items", { dish_id: "D0001" })).body.error.code).toBe("DIET_VIOLATION");
  });
  it("blocks allergens under any name", async () => {
    for (const a of ["tree_nut", "cashew", "Wheat"]) expect((await (await t.user({ allergens: [a] })).post("/cart/items", { dish_id: "D0003" })).body.error.code).toBe("ALLERGEN_VIOLATION");
  });
  it("replace_cart with a blocked dish keeps the old cart", async () => {
    const u = await t.user({ diet: "veg" });
    await fill(u);
    expect((await u.post("/cart/items", { dish_id: "D0002", replace_cart: true })).status).toBe(422);
    expect((await u.get("/cart")).body.data.item_count).toBe(1);
  });
});

describe("closed restaurants and availability", () => {
  it("won't take an order when is_open is false", async () => {
    const d = await t.services.db.dish.findFirstOrThrow({ where: { restaurantId: "R013" } });
    expect((await (await t.user()).post("/cart/items", { dish_id: d.id })).body.error.code).toBe("RESTAURANT_CLOSED");
  });
  it("won't take an order outside opening hours", async () => {
    const u = await t.user();
    t.clock.now = new Date("2026-12-21T03:00:00+05:30");
    expect((await u.post("/cart/items", { dish_id: "D0001" })).body.error.code).toBe("RESTAURANT_CLOSED");
  });
  it("rechecks at placement: closing, sold out, price, diet and allergy changes", async () => {
    const { db } = t.services;
    const cases: [string, (u: TestUser, id: string) => Promise<unknown>, () => Promise<unknown>][] = [
      ["RESTAURANT_CLOSED", () => db.restaurant.update({ where: { id: "R001" }, data: { isOpen: false } }), () => db.restaurant.update({ where: { id: "R001" }, data: { isOpen: true } })],
      ["DISH_UNAVAILABLE", () => db.dish.update({ where: { id: "D0001" }, data: { isAvailable: false } }), () => db.dish.update({ where: { id: "D0001" }, data: { isAvailable: true } })],
      ["PRICE_CHANGED", () => db.dish.update({ where: { id: "D0001" }, data: { price: 400 } }), () => db.dish.update({ where: { id: "D0001" }, data: { price: 343 } })],
      ["ALLERGEN_VIOLATION", () => db.dish.update({ where: { id: "D0001" }, data: { allergens: ["peanut"] } }), () => db.dish.update({ where: { id: "D0001" }, data: { allergens: [] } })],
      ["DIET_VIOLATION", () => db.dish.update({ where: { id: "D0001" }, data: { dietType: "nonveg" } }), () => db.dish.update({ where: { id: "D0001" }, data: { dietType: "veg" } })],
    ];
    for (const [code, change, undo] of cases) {
      const u = await t.user({ diet: "veg", allergens: ["peanut"] });
      await fill(u);
      const p = await preview(u);
      await change(u, p.confirmation_id);
      try {
        expect((await place(u, p.confirmation_id)).body.error.code).toBe(code);
      } finally { await undo(); }
      // The rejected confirmation stays dead even after the problem goes away.
      expect((await place(u, p.confirmation_id)).body.error.code).toBe("CONFIRMATION_INVALIDATED");
      expect(await orderCount(u)).toBe(0);
    }
  });
});

describe("confirmations", () => {
  it("places exactly the previewed order", async () => {
    const u = await t.user({ diet: "veg", allergens: ["peanuts"], budget: 1000 });
    await fill(u, "D0001", 2);
    const p = await preview(u, { special_instructions: "Less oil" });
    expect(p).toMatchObject({ total: 686, delivery_address: "City centre, Bengaluru", dietary_validation: { ok: true }, allergen_validation: { ok: true, checked_for: ["peanut"] }, requires_additional_confirmation: false });
    expect(await orderCount(u)).toBe(0);
    const r = await place(u, p.confirmation_id);
    expect(r.status).toBe(201);
    expect(r.body.data.order).toMatchObject({ total: 686, status: "PLACED", special_instructions: "Less oil", delivery_address: p.delivery_address });
    expect((await u.get("/cart")).body.data.item_count).toBe(0);
  });
  it("stores only a hash", async () => {
    const u = await t.user(); await fill(u);
    const p = await preview(u);
    expect(JSON.stringify(await t.services.db.orderConfirmation.findMany())).not.toContain(p.confirmation_id);
  });
  it("rejects missing and invalid ids", async () => {
    const u = await t.user();
    expect((await u.post("/orders", {})).status).toBe(422);
    expect((await place(u, "")).status).toBe(422);
    expect((await place(u, "conf_guess")).body.error.code).toBe("CONFIRMATION_INVALID");
  });
  it("rejects an expired id", async () => {
    const u = await t.user(); await fill(u);
    const p = await preview(u);
    t.clock.now = new Date(+new Date(LUNCH) + 601_000);
    expect((await place(u, p.confirmation_id)).body.error.code).toBe("CONFIRMATION_EXPIRED");
    expect(await orderCount(u)).toBe(0);
  });
  it("is single-use, even when submitted ten times at once", async () => {
    const u = await t.user(); await fill(u);
    const p = await preview(u);
    const r = await Promise.all(Array.from({ length: 10 }, () => place(u, p.confirmation_id)));
    expect(r.filter((x) => x.status === 201)).toHaveLength(1);
    expect(r.filter((x) => x.body.error?.code === "CONFIRMATION_USED")).toHaveLength(9);
    expect(await orderCount(u)).toBe(1);
  });
  it("dies when the cart changes in any way", async () => {
    for (const change of ["add", "patch", "delete", "clear"] as const) {
      const u = await t.user();
      const { cart } = await fill(u, "D0001", 2);
      const p = await preview(u);
      const id = cart.items[0].id;
      if (change === "add") await u.post("/cart/items", { dish_id: "D0002" });
      if (change === "patch") await u.patch(`/cart/items/${id}`, { quantity: 1 });
      if (change === "delete") await u.del(`/cart/items/${id}`);
      if (change === "clear") await u.del("/cart");
      expect((await place(u, p.confirmation_id)).body.error.code, change).toBe("CONFIRMATION_INVALIDATED");
      expect(await orderCount(u)).toBe(0);
    }
  });
  it("never lets a racing cart edit slip into an order", async () => {
    for (let i = 0; i < 5; i++) {
      const u = await t.user(); await fill(u);
      const p = await preview(u);
      const [placed] = await Promise.all([place(u, p.confirmation_id), u.post("/cart/items", { dish_id: "D0002" })]);
      const orders = (await u.get("/orders")).body.data;
      if (placed.status === 201) expect(orders[0]).toMatchObject({ total: 343, items: [{ dish_id: "D0001" }] });
      else expect(orders).toEqual([]);
    }
  });
  it("a newer preview or a profile change replaces the old one", async () => {
    const u = await t.user(); await fill(u);
    const a = await preview(u), b = await preview(u, { delivery_address: "7 Lake View Road, Bengaluru" });
    expect((await place(u, a.confirmation_id)).body.error.code).toBe("CONFIRMATION_INVALIDATED");
    expect(b.warnings.join()).toContain("different address");
    await u.patch("/profile", { allergens: ["peanut"] });
    expect((await place(u, b.confirmation_id)).body.error.code).toBe("CONFIRMATION_INVALIDATED");
  });
  it("needs a second, separate confirmation above ₹2,000", async () => {
    const u = await t.user(); await fill(u, "D0001", 6); // ₹2,058
    const p = await preview(u);
    expect(p.requires_additional_confirmation).toBe(true);
    const first = await place(u, p.confirmation_id);
    expect(first.status).toBe(202);
    expect(first.body.data).toMatchObject({ status: "additional_confirmation_required", order: null, next_confirmation: { stage: 2, total: 2058 } });
    expect(await orderCount(u)).toBe(0);
    expect((await place(u, p.confirmation_id)).body.error.code).toBe("CONFIRMATION_USED");
    expect((await place(u, first.body.data.next_confirmation.confirmation_id)).body.data.status).toBe("placed");
  });
  it("doesn't ask twice at exactly ₹2,000", async () => {
    await t.services.db.dish.update({ where: { id: "D0005" }, data: { price: 1000 } });
    const u = await t.user(); await fill(u, "D0005", 2);
    expect((await place(u, (await preview(u)).confirmation_id)).status).toBe(201);
    await t.services.db.dish.update({ where: { id: "D0005" }, data: { price: 286 } });
  });
  it("won't preview an empty cart or deliver to another city", async () => {
    const u = await t.user();
    expect((await u.post("/cart/preview")).body.error.code).toBe("CART_EMPTY");
    await fill(u);
    expect((await u.post("/cart/preview", { delivery_address: "10 Marine Drive, Mumbai" })).body.error.code).toBe("OUT_OF_DELIVERY_AREA");
  });
});

describe("order lifecycle", () => {
  const order = async (u: TestUser) => { await fill(u); return (await place(u, (await preview(u)).confirmation_id)).body.data.order.id as string; };
  const step = async (s: number) => { t.clock.now = new Date(+t.clock.now + s * 1000); await t.services.commerce.advanceDueOrders(); };

  it("advances through every status once, with timestamps", async () => {
    const u = await t.user(); const id = await order(u);
    await step(5);
    expect((await u.get(`/orders/${id}`)).body.data.status).toBe("PLACED");
    for (const [s, status] of [[25, "ACCEPTED"], [26, "PREPARING"], [41, "OUT_FOR_DELIVERY"], [46, "DELIVERED"]] as const) {
      await step(s);
      expect((await u.get(`/orders/${id}`)).body.data.status).toBe(status);
    }
    await step(500);
    const o = (await u.get(`/orders/${id}`)).body.data;
    expect(o.status_history.map((h: { status: string }) => h.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    expect((await u.post(`/orders/${id}/cancel`)).body.error.code).toBe("CANCEL_NOT_ALLOWED");
  });
  it("two simulators at once never double-advance", async () => {
    const u = await t.user(); const id = await order(u);
    t.clock.now = new Date(+t.clock.now + 30_000);
    await Promise.all([t.services.commerce.advanceDueOrders(), t.services.commerce.advanceDueOrders()]);
    expect((await u.get(`/orders/${id}`)).body.data.status).toBe("ACCEPTED");
  });
  it("cancels early, then stays cancelled", async () => {
    const u = await t.user(); const id = await order(u);
    const r = await u.post(`/orders/${id}/cancel`, { reason: "Changed my mind" });
    expect(r.body.data).toMatchObject({ cancelled: true, order: { status: "CANCELLED", cancel_reason: "Changed my mind", can_cancel: false } });
    await step(500);
    expect((await u.get(`/orders/${id}`)).body.data.status).toBe("CANCELLED");
  });
  it("refuses to cancel once preparing", async () => {
    const u = await t.user(); const id = await order(u);
    await step(26); await step(26);
    expect((await u.post(`/orders/${id}/cancel`)).body.error.code).toBe("CANCEL_NOT_ALLOWED");
  });
});
