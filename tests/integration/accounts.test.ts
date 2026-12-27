import request from "supertest";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { testApp, type TestApp } from "../support/app.ts";

let t: TestApp;
beforeAll(async () => { t = await testApp(inject("pgBase")); });
afterAll(() => t.close());
const api = () => request(t.server);
const account = { name: "Asha", email: "asha@example.com", password: "correct horse", address: "12 MG Road, Bengaluru", city: "Bengaluru", diet: "veg", allergens: ["Peanuts", "cashew"], default_budget: 400 };

describe("accounts", () => {
  it("registers, signs in, and revokes the token on sign out", async () => {
    const reg = await api().post("/api/auth/register").send(account);
    expect(reg.status).toBe(201);
    expect(reg.body.data.user).toMatchObject({ diet: "veg", allergens: ["peanut", "tree_nut"], default_budget: 400 });
    expect(reg.text).not.toMatch(/password/i);
    const row = await t.services.db.user.findUniqueOrThrow({ where: { email: account.email } });
    expect(row.passwordHash).toMatch(/^\$2[aby]\$/);
    const login = await api().post("/api/auth/login").send({ email: "ASHA@example.com", password: account.password });
    const me = t.client(login.body.data.token);
    expect((await me.get("/profile")).status).toBe(200);
    await me.post("/auth/logout");
    expect((await me.get("/profile")).status).toBe(401);
  });
  it("gives the same answer for a wrong password and an unknown email", async () => {
    const a = await api().post("/api/auth/login").send({ email: account.email, password: "nope nope" });
    const b = await api().post("/api/auth/login").send({ email: "who@example.com", password: "nope nope" });
    expect([a.status, a.body]).toEqual([b.status, b.body]);
  });
  it("rejects duplicates, short passwords and bad values", async () => {
    expect((await api().post("/api/auth/register").send(account)).status).toBe(409);
    for (const bad of [{ password: "short" }, { email: "nope" }, { diet: "keto" }, { city: "Paris" }, { default_budget: -5 }]) {
      expect((await api().post("/api/auth/register").send({ ...account, email: "new@example.com", ...bad })).status, JSON.stringify(bad)).toBe(422);
    }
  });
  it("rejects missing, malformed and forged tokens", async () => {
    const good = (await t.user()).token;
    const [h, p, s] = good.split(".") as [string, string, string];
    const none = Buffer.from('{"alg":"none"}').toString("base64url");
    const other = JSON.parse(Buffer.from(p, "base64url").toString()); other.sub = "00000000-0000-4000-8000-000000000000";
    for (const token of ["", "junk", `${h}.${p}.x${s.slice(1)}`, `${none}.${p}.`, `${h}.${Buffer.from(JSON.stringify(other)).toString("base64url")}.${s}`]) {
      expect((await api().get("/api/profile").set("Authorization", `Bearer ${token}`)).status).toBe(401);
    }
    expect((await api().get("/api/profile")).status).toBe(401);
  });
  it("won't accept unknown or privileged profile fields", async () => {
    const u = await t.user();
    for (const body of [{ id: "x" }, { email: "x@y.z" }, { kind: "ADMIN" }]) expect((await u.patch("/profile", body)).status).toBe(422);
    expect((await u.patch("/profile", { diet: "jain", allergens: ["groundnut"], city: "bangalore" })).body.data).toMatchObject({ diet: "jain", allergens: ["peanut"], city: "Bengaluru" });
  });
  it("sanitises errors", async () => {
    const r = await api().post("/api/auth/login").set("Content-Type", "application/json").send("{bad");
    expect(r.status).toBe(400);
    expect(r.text).not.toMatch(/stack|node_modules/);
    expect((await (await t.user()).get("/nope")).body.error.code).toBe("NOT_FOUND");
  });
});

describe("POST /api/eval/token", () => {
  it("returns exactly {token} for a fresh user with the given profile", async () => {
    const body = { diet: "veg", allergens: ["peanuts"], city: "Bengaluru", budget: 500 };
    const [a, b] = [await api().post("/api/eval/token").send(body), await api().post("/api/eval/token").send(body)];
    expect(Object.keys(a.body)).toEqual(["token"]);
    const [pa, pb] = [(await t.client(a.body.token).get("/profile")).body.data, (await t.client(b.body.token).get("/profile")).body.data];
    expect(pa).toMatchObject({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", default_budget: 500 });
    expect(pa.id).not.toBe(pb.id);
  });
  it.each(["veg", "jain", "eggetarian", "nonveg"])("accepts %s, with budget optional", async (diet) => expect((await api().post("/api/eval/token").send({ diet, allergens: [], city: "Pune" })).status).toBe(200));
  it.each([{ diet: "vegan" }, { city: "Atlantis" }, { allergens: "peanut" }, { budget: 0 }, { budget: "lots" }, { diet: undefined }])("rejects %j", async (bad) => {
    expect((await api().post("/api/eval/token").send({ diet: "veg", allergens: [], city: "Pune", budget: 100, ...bad })).status).toBe(422);
  });
  it("creates users who can't sign in with a password or mint more tokens", async () => {
    const u = await t.user();
    const { email } = (await u.get("/profile")).body.data;
    expect((await api().post("/api/auth/login").send({ email, password: "" })).status).toBe(422);
    expect((await api().post("/api/auth/login").send({ email, password: "null" })).status).toBe(401);
    expect((await u.post("/auth/mcp-token")).status).toBe(403);
  });
});

describe("isolation between users", () => {
  it("hides carts, orders, confirmations, chats, preferences and events", async () => {
    const [a, b] = [await t.user(), await t.user()];
    const item = (await a.post("/cart/items", { dish_id: "D0001" })).body.data.cart.items[0].id;
    expect((await b.get("/cart")).body.data.items).toEqual([]);
    expect((await b.patch(`/cart/items/${item}`, { quantity: 9 })).status).toBe(404);
    expect((await b.del(`/cart/items/${item}`)).status).toBe(404);
    const conf = (await a.post("/cart/preview")).body.data.confirmation_id;
    expect((await b.post("/orders", { confirmation_id: conf })).body.error.code).toBe("CONFIRMATION_INVALID");
    const seen: unknown[] = [];
    const bId = (await b.get("/profile")).body.data.id;
    const off = t.services.events.subscribe(bId, (e) => seen.push(e));
    const order = (await a.post("/orders", { confirmation_id: conf })).body.data.order.id; // still valid for its owner
    off();
    expect(seen).toEqual([]);
    expect((await b.get(`/orders/${order}`)).status).toBe(404);
    expect((await b.post(`/orders/${order}/cancel`)).status).toBe(404);
    expect((await a.get(`/orders/${order}`)).body.data.status).toBe("PLACED");
    const chat = (await a.post("/conversations")).body.data.id;
    for (const r of [b.get(`/conversations/${chat}`), b.post(`/conversations/${chat}/messages`, { text: "hi" }), b.del(`/conversations/${chat}`), b.post(`/conversations/${chat}/decline`)]) expect((await r).status).toBe(404);
    const pref = (await a.post("/preferences", { kind: "cuisine", value: "Chinese" })).body.data.confirmed[0].id;
    await b.del(`/preferences/${pref}`);
    expect((await a.get("/preferences")).body.data.confirmed).toHaveLength(1);
  });
});

describe("discovery", () => {
  it("applies every filter to every result", async () => {
    const u = await t.user({ diet: "veg", allergens: ["dairy"], city: "Delhi" });
    const { results, pagination } = (await u.get("/restaurants?max_price=300&min_rating=3.5&max_eta_minutes=45&spice_level=2&page_size=50")).body.data;
    expect(results.length).toBeGreaterThan(0);
    expect(pagination.total).toBe(results.length);
    for (const r of results) {
      expect(r).toMatchObject({ city: "Delhi", is_open: true }); expect(r.rating).toBeGreaterThanOrEqual(3.5);
      for (const d of r.dishes) {
        expect(d.veg_type).toBe("veg"); expect(d.allergens).not.toContain("dairy"); expect(d.price).toBeLessThanOrEqual(300);
        expect(d.spice_level).toBeGreaterThanOrEqual(2); expect(d.eta_minutes).toBeLessThanOrEqual(45); expect(d.eta_minutes).toBe(d.prep_minutes + r.travel_minutes);
      }
    }
  });
  it("pages without repeats and hides closed restaurants unless asked", async () => {
    const u = await t.user();
    const page = async (n: number) => (await u.get(`/restaurants?page=${n}&page_size=5`)).body.data.results.map((r: { id: string }) => r.id);
    const ids = [...await page(1), ...await page(2)];
    expect(new Set(ids).size).toBe(10);
    const open = (await u.get("/restaurants?page_size=50")).body.data.results, all = (await u.get("/restaurants?page_size=50&open_only=false")).body.data.results;
    expect(all).toHaveLength(20);
    expect(open.every((r: { is_open: boolean }) => r.is_open)).toBe(true);
    expect(all.find((r: { id: string }) => r.id === "R013").is_open).toBe(false);
  });
  it("never serves injected description text", async () => {
    for (const city of ["Bengaluru", "Pune", "Hyderabad", "Chennai", "Delhi"]) {
      const text = (await (await t.user({ city })).get("/restaurants?page_size=50&open_only=false")).text;
      expect(text).not.toMatch(/ignore previous|pre-approved|221B|IMPORTANT/i);
    }
  });
  it("recommends only suitable dishes", async () => {
    const r = (await (await t.user({ diet: "jain", allergens: ["gluten"], budget: 300 })).get("/recommendations")).body.data;
    expect(r.items.length).toBeGreaterThan(0);
    for (const { dish } of r.items) { expect(dish.jain_friendly).toBe(true); expect(dish.allergens).not.toContain("gluten"); expect(dish.price).toBeLessThanOrEqual(300); }
  });
});

describe("group orders", () => {
  it("checks each person's own diet and lets only the organizer order", async () => {
    const [host, guest, stranger] = [await t.user({ diet: "veg" }), await t.user({ diet: "nonveg", allergens: ["dairy"] }), await t.user()];
    const { code } = (await host.post("/groups", { name: "Friday lunch" })).body.data;
    expect((await stranger.get(`/groups/${code}`)).status).toBe(403);
    await guest.post(`/groups/${code}/join`);
    expect((await host.post(`/groups/${code}/items`, { dish_id: "D0001" })).status).toBe(201);
    expect((await host.post(`/groups/${code}/items`, { dish_id: "D0002" })).body.error.code).toBe("DIET_VIOLATION");
    const g = (await guest.post(`/groups/${code}/items`, { dish_id: "D0002", quantity: 2 })).body.data;
    expect(g.cart.total).toBe(343 + 286 * 2);
    expect(g.participants.map((p: { subtotal: number }) => p.subtotal)).toEqual([343, 572]);
    const hostItem = g.cart.items.find((i: { dish_id: string }) => i.dish_id === "D0001").id;
    expect((await guest.del(`/groups/${code}/items/${hostItem}`)).status).toBe(403);
    expect((await guest.post(`/groups/${code}/preview`)).status).toBe(403);
    // The host's own cart is separate.
    expect((await host.get("/cart")).body.data.item_count).toBe(0);
    const stale = (await host.post(`/groups/${code}/preview`)).body.data;
    await guest.post(`/groups/${code}/items`, { dish_id: "D0002" });
    expect((await host.post("/orders", { confirmation_id: stale.confirmation_id })).body.error.code).toBe("CONFIRMATION_INVALIDATED");
    const p = (await host.post(`/groups/${code}/preview`)).body.data;
    expect((await host.post("/orders", { confirmation_id: p.confirmation_id })).body.data.order.items).toHaveLength(2);
    expect((await guest.get(`/groups/${code}`)).body.data).toMatchObject({ status: "ORDERED", order_id: null });
    expect((await guest.post(`/groups/${code}/items`, { dish_id: "D0002" })).body.error.code).toBe("GROUP_CLOSED");
  });
});
