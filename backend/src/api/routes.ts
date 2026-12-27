import {
  AddToCartInput, CancelOrderInput, CommerceError, EvalTokenInput, LoginInput, MenuInput, PlaceOrderInput, PreviewInput, ProfilePatch, RegisterInput, SearchInput,
} from "@twiggy/shared";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import type { Services } from "../container.ts";
import { ok, openSse, parse, requireAuth, uid } from "../middleware/http.ts";
import { recommend } from "../services/recommendations.ts";

const flag = z.enum(["true", "false"]).transform((v) => v === "true");
const RestaurantQuery = SearchInput.omit({ limit: true, include_closed: true, allergens: true }).extend({
  max_price: z.coerce.number().positive().optional(), min_rating: z.coerce.number().min(0).max(5).optional(), max_eta_minutes: z.coerce.number().positive().optional(),
  spice_level: z.coerce.number().int().min(0).max(5).optional(), max_spice_level: z.coerce.number().int().min(0).max(5).optional(),
  allergens: z.string().max(300).transform((s) => s.split(",").filter(Boolean)).optional(), vegetarian: flag.optional(), jain: flag.optional(),
  open_only: flag.default(true), page: z.coerce.number().int().min(1).max(500).default(1), page_size: z.coerce.number().int().min(1).max(50).default(12),
});
const MenuQuery = MenuInput.omit({ restaurant_id: true }).extend({
  max_price: z.coerce.number().positive().optional(), spice_level: z.coerce.number().int().min(0).max(5).optional(),
  allergens: z.string().max(300).transform((s) => s.split(",").filter(Boolean)).optional(),
});
const Quantity = z.object({ quantity: z.number().int().min(0).max(50) });
const MessageBody = z.object({ text: z.string().trim().min(1).max(1000) });
const PreferenceBody = z.object({ kind: z.enum(["cuisine", "dish", "note"]), value: z.string().trim().min(1).max(100) });

export function apiRouter(s: Services): Router {
  const { auth, commerce, groups, conversations, genie, events, cfg, db } = s;
  const r = Router();
  const limiter = (limit: number, windowMs = 60_000, byUser = true) => rateLimit({
    windowMs, limit: cfg.env === "test" ? 100_000 : limit, standardHeaders: "draft-7", legacyHeaders: false,
    ...(byUser ? { keyGenerator: (req) => req.identity?.userId ?? "anonymous" } : {}),
    handler: (_req, res) => { res.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many requests. Wait a moment and try again." } }); },
  });

  // ---------- public ----------
  const authLimit = limiter(20, 15 * 60_000, false);
  r.post("/auth/register", authLimit, async (req, res) => ok(res, await auth.register(parse(RegisterInput, req.body)), 201));
  r.post("/auth/login", authLimit, async (req, res) => ok(res, await auth.login(parse(LoginInput, req.body))));
  // Integration endpoint: fixed contract, so no {data} envelope.
  r.post("/eval/token", limiter(120, 60_000, false), async (req, res) => {
    if (!cfg.evalEnabled) throw new CommerceError("NOT_FOUND", "Not found.", 404);
    res.json(await auth.createEvalUser(parse(EvalTokenInput, req.body)));
  });
  r.get("/meta", (_req, res) => ok(res, { provider: s.provider.name, model: s.provider.model, opening_hours_enforced: cfg.enforceHours, simulated_delivery: true }));

  // ---------- everything below needs a token ----------
  r.use(requireAuth(auth), limiter(cfg.rateLimit));
  r.post("/auth/logout", async (req, res) => { await auth.revoke(req.identity!.sessionId); ok(res, { signed_out: true }); });
  r.post("/auth/mcp-token", limiter(10), async (req, res) => {
    // A leaked connector token must not be able to mint more tokens.
    if (req.identity!.kind !== "WEB") throw new CommerceError("FORBIDDEN", "Create connection tokens from the web app.", 403);
    ok(res, { ...(await auth.issue(uid(req), "MCP")), mcp_url: `${cfg.publicUrl}/mcp` }, 201);
  });
  r.get("/profile", async (req, res) => ok(res, await commerce.getProfile(uid(req))));
  r.patch("/profile", async (req, res) => ok(res, await commerce.updateProfile(uid(req), parse(ProfilePatch, req.body))));

  // ---------- discovery ----------
  r.get("/restaurants", async (req, res) => {
    const { page, page_size, open_only, vegetarian, jain, diet, ...q } = parse(RestaurantQuery, req.query);
    const user = await commerce.user(uid(req));
    const out = await s.catalog.search(user, { ...q, diet: jain ? "jain" : vegetarian ? "veg" : diet, include_closed: !open_only, limit: page_size, offset: (page - 1) * page_size });
    ok(res, { results: out.results, notes: out.notes, pagination: { page, page_size, total: out.total_restaurants, total_pages: Math.ceil(out.total_restaurants / page_size) } });
  });
  r.get("/restaurants/:id", async (req, res) => ok(res, (await commerce.getMenu(uid(req), { restaurant_id: String(req.params.id) })).restaurant));
  r.get("/restaurants/:id/menu", async (req, res) => ok(res, await commerce.getMenu(uid(req), { ...parse(MenuQuery, req.query), restaurant_id: String(req.params.id) })));
  r.get("/recommendations", async (req, res) => ok(res, await recommend(commerce, uid(req), s.now())));

  // ---------- cart ----------
  r.get("/cart", async (req, res) => ok(res, await commerce.viewCart(uid(req))));
  r.post("/cart/items", async (req, res) => ok(res, await commerce.addToCart(uid(req), parse(AddToCartInput, req.body)), 201));
  r.patch("/cart/items/:id", async (req, res) => ok(res, await commerce.updateCartItem(uid(req), String(req.params.id), parse(Quantity, req.body).quantity)));
  r.delete("/cart/items/:id", async (req, res) => ok(res, await commerce.removeCartItem(uid(req), String(req.params.id))));
  r.delete("/cart", async (req, res) => ok(res, await commerce.clearCart(uid(req))));
  r.post("/cart/preview", async (req, res) => ok(res, await commerce.previewOrder(uid(req), parse(PreviewInput, req.body)), 201));

  // ---------- orders ----------
  r.post("/orders", async (req, res) => {
    const out = await commerce.placeOrder(uid(req), parse(PlaceOrderInput, req.body).confirmation_id);
    ok(res, out, out.status === "placed" ? 201 : 202);
  });
  r.get("/orders", async (req, res) => ok(res, await commerce.listOrders(uid(req))));
  r.get("/orders/:id", async (req, res) => ok(res, await commerce.trackOrder(uid(req), String(req.params.id))));
  r.post("/orders/:id/cancel", async (req, res) => {
    const { order_id, reason } = parse(CancelOrderInput, { ...(req.body as object | undefined), order_id: req.params.id });
    ok(res, await commerce.cancelOrder(uid(req), order_id, reason));
  });
  r.get("/events", (req, res) => {
    const sse = openSse(res);
    res.on("close", events.subscribe(uid(req), (e) => sse.send(e)));
  });

  // ---------- Genie ----------
  const busy = new Set<string>();
  const exclusive = async <T>(id: string, fn: () => Promise<T>): Promise<T> => {
    if (busy.has(id)) throw new CommerceError("TURN_IN_PROGRESS", "Genie is still working on your last message.", 409);
    busy.add(id);
    try { return await fn(); } finally { busy.delete(id); }
  };
  r.get("/conversations", async (req, res) => ok(res, await conversations.list(uid(req))));
  r.post("/conversations", async (req, res) => ok(res, await conversations.create(uid(req)), 201));
  r.get("/conversations/:id", async (req, res) => ok(res, await conversations.detail(uid(req), String(req.params.id))));
  r.delete("/conversations/:id", async (req, res) => { await conversations.remove(uid(req), String(req.params.id)); ok(res, { deleted: true }); });
  r.post("/conversations/:id/messages", limiter(30), async (req, res) => {
    const { text } = parse(MessageBody, req.body);
    const id = String(req.params.id);
    await conversations.load(uid(req), id); // 404 before the stream opens
    await exclusive(id, async () => {
      const sse = openSse(res);
      try { await genie.handleMessage(uid(req), id, text, (e) => sse.send(e)); }
      catch (e) { s.log.error({ err: e, conversation: id }, "genie turn failed"); }
      finally { sse.end(); }
    });
  });
  r.post("/conversations/:id/confirm", async (req, res) => {
    const { confirmation_id } = parse(PlaceOrderInput, req.body);
    const id = String(req.params.id);
    ok(res, await exclusive(id, () => genie.confirm(uid(req), id, confirmation_id)));
  });
  r.post("/conversations/:id/decline", async (req, res) => {
    const id = String(req.params.id);
    ok(res, await exclusive(id, () => genie.decline(uid(req), id)));
  });

  // ---------- preferences ----------
  r.get("/preferences", async (req, res) => ok(res, await commerce.getTaste(uid(req))));
  r.post("/preferences", async (req, res) => {
    const { kind, value } = parse(PreferenceBody, req.body);
    const userId = uid(req);
    if (await db.userPreference.count({ where: { userId } }) >= 50) throw new CommerceError("LIMIT_REACHED", "You can save up to 50 preferences.", 422);
    await db.userPreference.upsert({ where: { userId_kind_value: { userId, kind, value } }, create: { userId, kind, value }, update: {} });
    ok(res, await commerce.getTaste(userId), 201);
  });
  r.delete("/preferences/:id", async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    if (id.success) await db.userPreference.deleteMany({ where: { id: id.data, userId: uid(req) } });
    ok(res, await commerce.getTaste(uid(req)));
  });

  // ---------- group orders ----------
  r.get("/groups", async (req, res) => ok(res, await groups.mine(uid(req))));
  r.post("/groups", async (req, res) => ok(res, await groups.create(uid(req), parse(z.object({ name: z.string().trim().min(1).max(60) }), req.body).name), 201));
  r.get("/groups/:code", async (req, res) => ok(res, await groups.view(uid(req), String(req.params.code))));
  r.post("/groups/:code/join", async (req, res) => ok(res, await groups.join(uid(req), String(req.params.code))));
  r.post("/groups/:code/items", async (req, res) => {
    const { dish_id, quantity } = parse(AddToCartInput, req.body);
    ok(res, await groups.addItem(uid(req), String(req.params.code), dish_id, quantity), 201);
  });
  r.patch("/groups/:code/items/:item", async (req, res) => ok(res, await groups.setItem(uid(req), String(req.params.code), String(req.params.item), parse(Quantity, req.body).quantity)));
  r.delete("/groups/:code/items/:item", async (req, res) => ok(res, await groups.setItem(uid(req), String(req.params.code), String(req.params.item), 0)));
  r.post("/groups/:code/preview", async (req, res) => ok(res, await groups.preview(uid(req), String(req.params.code), parse(PreviewInput, req.body)), 201));

  r.use((_req, _res, next) => next(new CommerceError("NOT_FOUND", "There is nothing at this address.", 404)));
  return r;
}
