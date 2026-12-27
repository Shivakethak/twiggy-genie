/**
 * Runs tool calls for one turn. Whatever the model asks for passes through the
 * guards here first, then through the commerce service's own rules.
 */
import {
  CommerceError, stricterDiet, validateDishFor, type Cart, type CommerceOperations, type Diet, type MessageCards, type Order, type OrderPreview, type Profile,
} from "@twiggy/shared";
import { z } from "zod";
import type { Extraction } from "../orchestration/extract.ts";
import { remember, toSeen, type Memory, type SeenDish } from "../memory/memory.ts";
import { addressCameFromUser } from "../safety/approval.ts";
import { transition, type AgentEventName } from "../state/machine.ts";
import { GENIE_TOOLS, isGenieTool, type GenieToolName } from "./definitions.ts";

export interface Sealer { seal(s: string): string; open(s: string): string | null }
export interface ToolOutcome { ok: boolean; summary: string; /** What the model sees. */ data: unknown; cards?: MessageCards; code?: string }
export interface TurnFacts { userId: string; profile: Profile; extraction: Extraction; approved: boolean; userMessages: string[] }

const READ_ONLY_INTENTS = new Set(["find_food", "track_order", "order_history", "view_cart", "smalltalk", "unclear", "decline_order"]);
const CART_TOOLS = new Set<GenieToolName>(["add_to_cart", "update_cart_item", "clear_cart"]);
const deny = (code: string, message: string) => new CommerceError(code, message);
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export class ToolExecutor {
  /** Cards to attach to the assistant message. */
  readonly cards: MessageCards = {};
  latestCart: Cart | null = null;
  placed: Order | null = null;
  preview: OrderPreview | null = null;

  constructor(private readonly commerce: CommerceOperations, private readonly sealer: Sealer, private readonly memory: Memory, private readonly turn: TurnFacts) {}

  private fire(event: AgentEventName) { this.memory.state = transition(this.memory.state, event); }

  async run(name: string, rawInput: unknown): Promise<ToolOutcome> {
    if (!isGenieTool(name)) return { ok: false, summary: "Unknown action", data: { error: { code: "UNKNOWN_TOOL", message: `There is no tool called ${name}.` } } };
    const parsed = GENIE_TOOLS[name].input.safeParse(rawInput ?? {});
    if (!parsed.success) {
      return { ok: false, summary: "Invalid request", code: "INVALID_INPUT", data: { error: { code: "INVALID_INPUT", message: z.prettifyError(parsed.error) } } };
    }
    try {
      this.checkPermission(name);
      return await this[name](parsed.data as never);
    } catch (e) {
      if (!(e instanceof CommerceError)) throw e;
      if (e.code === "BUDGET_EXCEEDED") this.memory.budget_blocked = true;
      return { ok: false, summary: e.message, code: e.code, data: { error: { code: e.code, message: e.message } } };
    }
  }

  /** Saying "find me food" must never change the cart, whatever the model decides. */
  private checkPermission(name: GenieToolName) {
    const { intent } = this.turn.extraction.intent;
    const reading = READ_ONLY_INTENTS.has(intent);
    if (reading && (CART_TOOLS.has(name) || name === "preview_order")) {
      throw deny("NOT_REQUESTED", "The user only asked to look, so the cart was left alone. Offer to add something instead.");
    }
    if (name === "preview_order" && intent === "add_to_cart") throw deny("NOT_REQUESTED", "The user only asked to add to the cart. Ask if they want to order now.");
    if (name === "cancel_order" && intent !== "cancel_order") throw deny("NOT_REQUESTED", "The user didn't ask to cancel an order.");
    if (name === "update_profile" && intent !== "update_preferences") throw deny("NOT_REQUESTED", "The user didn't ask to save a preference. Offer to save it.");
  }

  private get diet(): Diet { return stricterDiet(this.turn.profile.diet, this.memory.constraints.diet); }
  private get allergens() { return [...new Set([...this.turn.profile.allergens, ...this.memory.constraints.allergens])]; }

  // ---------- reading ----------
  private async search_restaurants(input: z.output<typeof GENIE_TOOLS.search_restaurants.input>): Promise<ToolOutcome> {
    const c = this.memory.constraints;
    const perDish = c.max_budget === null ? undefined : Math.floor(c.max_budget / (c.quantity ?? 1));
    const tightest = (a?: number, b?: number | null) => (a === undefined ? b ?? undefined : b == null ? a : Math.min(a, b));
    // The user's stated limits are applied here even if the model forgot them.
    const out = await this.commerce.searchRestaurants(this.turn.userId, {
      ...input, diet: stricterDiet(this.diet, input.diet), allergens: [...this.allergens, ...(input.allergens ?? [])],
      max_price: tightest(input.max_price, perDish), max_eta_minutes: tightest(input.max_eta_minutes, c.max_eta_minutes),
      min_rating: c.min_rating === null ? input.min_rating : Math.max(input.min_rating ?? 0, c.min_rating),
    });
    const found = out.results.flatMap((r) => r.dishes.map((d) => toSeen(d, r.name)));
    remember(this.memory, found);
    this.lookup(out.results.flatMap((r) => r.dishes.map((dish) => ({ dish, restaurant: { id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, distance_km: r.distance_km } }))));
    this.fire("SEARCHED");
    return {
      ok: true, summary: out.total_dishes ? `${out.total_dishes} dishes at ${out.total_restaurants} restaurants` : "No matches",
      data: {
        total_dishes: out.total_dishes, notes: out.notes, filters: out.applied_filters,
        results: out.results.map((r) => ({ id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, is_open: r.is_open, distance_km: r.distance_km, dishes: r.dishes.map(dishForModel) })),
      },
    };
  }

  private async get_menu(input: z.output<typeof GENIE_TOOLS.get_menu.input>): Promise<ToolOutcome> {
    const out = await this.commerce.getMenu(this.turn.userId, { ...input, diet: stricterDiet(this.diet, input.diet), allergens: [...this.allergens, ...(input.allergens ?? [])] });
    const r = out.restaurant;
    remember(this.memory, out.dishes.map((d) => toSeen(d, r.name)));
    this.lookup(out.dishes.map((dish) => ({ dish, restaurant: { id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, distance_km: r.distance_km } })));
    this.fire("SEARCHED");
    return {
      ok: true, summary: `${out.dishes.length} suitable dishes at ${r.name}`,
      data: { restaurant: { id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, is_open: r.is_open, closed_reason: r.closed_reason }, hidden_count: out.hidden_count, notes: out.notes, dishes: out.dishes.map(dishForModel) },
    };
  }

  private readonly found = new Map<string, NonNullable<MessageCards["recommendations"]>[number]>();
  private lookup(items: NonNullable<MessageCards["recommendations"]>) { for (const i of items) this.found.set(i.dish.id, i); }

  private async show_recommendations({ dish_ids }: { dish_ids: string[] }): Promise<ToolOutcome> {
    const picks = [...new Set(dish_ids)].flatMap((id) => this.found.get(id) ?? []);
    if (!picks.length) throw deny("NOT_FOUND", "Search first, then recommend dishes from those results.");
    this.cards.recommendations = picks;
    this.memory.candidates = picks.map((p) => toSeen(p.dish, p.restaurant.name));
    this.fire("RECOMMENDED");
    return { ok: true, summary: `${picks.length} ${picks.length === 1 ? "pick" : "picks"}`, data: { shown: picks.map((p, i) => ({ position: i + 1, id: p.dish.id, name: p.dish.name })) }, cards: { recommendations: picks } };
  }

  /** If the model names dishes it found but forgets the cards, show them, so "add the first one" works. */
  async showMentioned(reply: string) {
    if (this.cards.recommendations || this.cards.cart || this.cards.order || this.preview || this.memory.pending) return;
    const text = reply.toLowerCase();
    const named = new Map<string, string>();
    for (const { dish } of this.found.values()) if (text.includes(dish.name.toLowerCase()) && !named.has(dish.name)) named.set(dish.name, dish.id);
    const ids = [...named].sort(([a], [b]) => text.indexOf(a.toLowerCase()) - text.indexOf(b.toLowerCase())).slice(0, 4).map(([, id]) => id);
    if (ids.length) await this.show_recommendations({ dish_ids: ids });
  }

  private async view_cart(): Promise<ToolOutcome> {
    const cart = await this.commerce.viewCart(this.turn.userId);
    this.latestCart = cart; this.cards.cart = cart;
    return { ok: true, summary: cart.item_count ? `${cart.item_count} items, ${rupees(cart.total)}` : "Your cart is empty", data: cartForModel(cart) };
  }

  // ---------- cart ----------
  private assertBudget(projected: number) {
    const limit = this.memory.constraints.max_budget;
    if (limit !== null && projected > limit) {
      throw deny("BUDGET_EXCEEDED", `That would bring the total to ${rupees(projected)}, over the ${rupees(limit)} limit for this chat. Nothing was changed. Ask whether to go over it or find something cheaper.`);
    }
  }
  private seenDish(id: string): SeenDish {
    const dish = this.memory.seen.find((d) => d.id === id.toUpperCase());
    if (!dish) throw deny("UNKNOWN_DISH", "Only dishes found through search or a menu in this chat can be added. Look it up first.");
    const check = validateDishFor({ diet: this.diet, allergens: this.allergens }, dish);
    if (check.violations[0]) throw deny(check.violations[0].code, check.violations.map((v) => v.message).join(" "));
    return dish;
  }
  private cartChanged(cart: Cart, summary: string, extra: object = {}): ToolOutcome {
    this.latestCart = cart; this.cards.cart = cart;
    this.memory.pending = null; this.memory.budget_blocked = false;
    this.fire("CART_CHANGED");
    return { ok: true, summary, data: { ...extra, cart: cartForModel(cart) } };
  }

  private async add_to_cart(input: z.output<typeof GENIE_TOOLS.add_to_cart.input>): Promise<ToolOutcome> {
    const dish = this.seenDish(input.dish_id);
    const cart = await this.commerce.viewCart(this.turn.userId);
    if (input.replace_cart && cart.items.length && cart.restaurant?.id !== dish.restaurant_id && !this.maySwitchRestaurant()) {
      throw deny("CART_RESTAURANT_CONFLICT", `The cart has items from ${cart.restaurant?.name}. Ask the user before replacing them.`);
    }
    // "Order 10 biryanis", then "add the first one": still ten, even if the model forgot.
    if (input.quantity === 1 && !cart.items.length && (this.turn.extraction.intent.quantity ?? 1) === 1) input.quantity = this.memory.constraints.quantity ?? 1;
    this.assertBudget((input.replace_cart ? 0 : cart.total) + dish.price * input.quantity);
    const out = await this.commerce.addToCart(this.turn.userId, { ...input, dish_id: dish.id });
    return this.cartChanged(out.cart, `${input.quantity} x ${dish.name} added`, { warnings: out.validation.warnings });
  }
  private maySwitchRestaurant() {
    return /\b(yes|haan|ok|okay|sure|start (a )?(new|fresh)|new cart|replace|clear|empty|switch)\b/i.test(this.turn.userMessages.at(-1) ?? "");
  }

  private async update_cart_item({ dish_id, quantity }: { dish_id: string; quantity: number }): Promise<ToolOutcome> {
    const cart = await this.commerce.viewCart(this.turn.userId);
    const item = cart.items.find((i) => i.dish_id === dish_id.toUpperCase());
    if (!item) throw deny("CART_ITEM_NOT_FOUND", "That dish isn't in the cart.");
    if (quantity > item.quantity) this.assertBudget(cart.total + (quantity - item.quantity) * item.unit_price);
    const next = await this.commerce.updateCartItem(this.turn.userId, item.id, quantity);
    return this.cartChanged(next, quantity === 0 ? `${item.name} removed` : `${item.name} set to ${quantity}`);
  }
  private async clear_cart(): Promise<ToolOutcome> { return this.cartChanged(await this.commerce.clearCart(this.turn.userId), "Cart emptied"); }

  // ---------- ordering ----------
  private async preview_order(input: z.output<typeof GENIE_TOOLS.preview_order.input>): Promise<ToolOutcome> {
    if (input.delivery_address && input.delivery_address !== this.turn.profile.address && !addressCameFromUser(input.delivery_address, this.turn.userMessages)) {
      throw deny("ADDRESS_NOT_FROM_USER", "That address didn't come from the user. Leave it out to use their saved address.");
    }
    const cart = await this.commerce.viewCart(this.turn.userId);
    // Chat-only constraints are checked too, not just the saved profile.
    for (const i of cart.items) {
      const v = validateDishFor({ diet: this.diet, allergens: this.allergens }, { ...i, allergens_known: true }).violations[0];
      if (v) throw deny(v.code, `${v.message} Remove it before ordering.`);
    }
    this.assertBudget(cart.total);
    this.fire("PREVIEW_STARTED");
    try {
      const preview = await this.commerce.previewOrder(this.turn.userId, input);
      this.hold(preview);
      this.fire("PREVIEW_READY");
      return { ok: true, summary: `${rupees(preview.total)}, about ${preview.eta_minutes} min`, data: previewForModel(preview), cards: { preview } };
    } catch (e) { this.fire("PREVIEW_FAILED"); this.memory.pending = null; throw e; }
  }
  /** Keeps the id encrypted server-side. The model never sees it. */
  private hold(preview: OrderPreview) {
    this.preview = preview; delete this.cards.cart;
    this.memory.pending = { sealed: this.sealer.seal(preview.confirmation_id), stage: preview.stage, total: preview.total, expires_at: preview.expires_at, turn: this.memory.turn };
  }

  private async place_order(): Promise<ToolOutcome> {
    const { pending, state, turn } = this.memory;
    if (!pending || state !== "AWAITING_CONFIRMATION") throw deny("CONFIRMATION_REQUIRED", "There is no order waiting for approval. Preview the order first.");
    if (pending.turn >= turn) throw deny("APPROVAL_REQUIRED", "The user hasn't seen this preview yet. Show it and wait for their reply.");
    if (!this.turn.approved) throw deny("APPROVAL_REQUIRED", "The user's last message isn't a clear approval. Ask them to confirm.");
    const id = this.sealer.open(pending.sealed);
    if (!id) { this.memory.pending = null; this.fire("CONFIRMATION_LOST"); throw deny("CONFIRMATION_INVALID", "That preview can't be used any more. Preview the order again."); }
    try {
      const out = await this.commerce.placeOrder(this.turn.userId, id);
      if (out.next_confirmation) {
        this.hold(out.next_confirmation);
        this.fire("SECOND_CONFIRMATION");
        return { ok: true, summary: "Needs a second confirmation", data: { status: out.status, message: `Not placed yet. The total ${rupees(out.next_confirmation.total)} is high, so the user must approve it once more.`, preview: previewForModel(out.next_confirmation) }, cards: { preview: out.next_confirmation } };
      }
      return this.orderPlaced(out.order!);
    } catch (e) {
      if (e instanceof CommerceError) { this.memory.pending = null; this.fire("CONFIRMATION_LOST"); }
      throw e;
    }
  }
  orderPlaced(order: Order): ToolOutcome {
    this.placed = order; this.cards.order = order; delete this.cards.cart;
    this.memory.pending = null; this.memory.last_order_id = order.id; this.memory.candidates = [];
    this.fire("ORDER_PLACED");
    return { ok: true, summary: `Order placed, ${rupees(order.total)}`, data: orderForModel(order), cards: { order } };
  }

  private async resolveOrder(id?: string): Promise<Order> {
    if (id) return this.commerce.trackOrder(this.turn.userId, id);
    const recent = (await this.commerce.listOrders(this.turn.userId, 1))[0];
    if (!recent) throw deny("NO_ORDERS", "There are no orders yet.");
    return recent;
  }
  private async track_order({ order_id }: { order_id?: string }): Promise<ToolOutcome> {
    const order = await this.resolveOrder(order_id);
    this.cards.order = order; this.memory.last_order_id = order.id; this.fire("TRACKED");
    return { ok: true, summary: order.status.replaceAll("_", " ").toLowerCase(), data: orderForModel(order), cards: { order } };
  }
  private async cancel_order({ order_id, reason }: { order_id?: string; reason?: string }): Promise<ToolOutcome> {
    const target = await this.resolveOrder(order_id);
    const out = await this.commerce.cancelOrder(this.turn.userId, target.id, reason);
    this.cards.order = out.order; this.fire("TRACKED");
    return { ok: true, summary: out.message, data: { message: out.message, order: orderForModel(out.order) }, cards: { order: out.order } };
  }

  // ---------- memory ----------
  private async get_order_history(): Promise<ToolOutcome> {
    const [orders, taste] = await Promise.all([this.commerce.listOrders(this.turn.userId, 5), this.commerce.getTaste(this.turn.userId)]);
    if (orders.length && this.turn.extraction.intent.intent === "order_history") this.cards.orders = orders;
    // Only currently valid menu entries become addable, so a "usual" still passes every rule.
    const restaurants = [...new Set(taste.frequent_dishes.map((d) => d.restaurant_id))].slice(0, 4);
    for (const id of restaurants) {
      const menu = await this.commerce.getMenu(this.turn.userId, { restaurant_id: id });
      const usual = menu.dishes.filter((d) => taste.frequent_dishes.some((f) => f.dish_id === d.id));
      remember(this.memory, usual.map((d) => toSeen(d, menu.restaurant.name)));
    }
    return { ok: true, summary: orders.length ? `${taste.order_count} past orders` : "No past orders", data: { recent_orders: orders.map(orderForModel), taste } };
  }
  private async update_profile(input: z.output<typeof GENIE_TOOLS.update_profile.input>): Promise<ToolOutcome> {
    const patch = {
      ...(input.add_allergens?.length ? { allergens: [...new Set([...this.turn.profile.allergens, ...input.add_allergens])] } : {}),
      ...(input.diet ? { diet: input.diet } : {}), ...(input.default_budget ? { default_budget: input.default_budget } : {}),
    };
    if (!Object.keys(patch).length) throw deny("NOTHING_TO_SAVE", "Say what to save: a diet, an allergy or a default budget.");
    this.turn.profile = await this.commerce.updateProfile(this.turn.userId, patch);
    const { diet, allergens, default_budget } = this.turn.profile;
    return { ok: true, summary: "Saved to your profile", data: { diet, allergens, default_budget } };
  }
}

type DishLike = Parameters<typeof toSeen>[0];
const dishForModel = (d: DishLike) => ({
  id: d.id, name: d.name, price: d.price, type: d.veg_type, jain: d.jain_friendly, spice: d.spice_level, lists_allergens: d.allergens, rating: d.rating, eta_min: d.eta_minutes, why: d.match_reasons,
  ...(d.warnings.length ? { warnings: d.warnings } : {}),
});
export const cartForModel = (c: Cart) => ({
  restaurant: c.restaurant?.name ?? null, restaurant_id: c.restaurant?.id ?? null, total: c.total, budget: c.budget, over_budget_by: c.over_budget_by, eta_min: c.eta_minutes, warnings: c.warnings,
  items: c.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price, subtotal: i.subtotal })),
});
const previewForModel = (p: OrderPreview) => ({
  status: "awaiting_user_approval", restaurant: p.restaurant.name, items: p.items.map((i) => ({ name: i.name, quantity: i.quantity, subtotal: i.subtotal })), total: p.total,
  delivery_address: p.delivery_address, eta_min: p.eta_minutes, over_budget_by: p.over_budget_by, warnings: p.warnings, needs_second_approval: p.requires_additional_confirmation,
});
/** The model repeats times as written, so give it Indian time, not UTC. */
const ist = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
export const orderForModel = (o: Order) => ({
  id: o.id, status: o.status, restaurant: o.restaurant.name, restaurant_id: o.restaurant.id, total: o.total, placed_at: ist(o.created_at), estimated_delivery: ist(o.estimated_delivery), can_cancel: o.can_cancel,
  items: o.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity })), history: o.status_history.map((h) => ({ status: h.status, at: ist(h.at) })),
});
