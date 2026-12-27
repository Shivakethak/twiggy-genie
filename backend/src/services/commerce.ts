/**
 * The only place carts, confirmations and orders change. REST, MCP and Genie all
 * call this class, so no client can reach a path that skips the rules.
 */
import {
  AddToCartInput as AddToCartSchema, CANCELLABLE_STATUSES, CITY_NAMES, CommerceError, MAX_CART_LINES, MAX_ITEM_QUANTITY, ORDER_FLOW,
  allergenLabel, dietLabel, isTrackedAllergen, normalizeAllergens, normalizeCity, travelEstimate, validateDishFor,
  type AddToCartInput, type AddToCartOutput, type CancelOutput, type Cart, type CartItem, type CommerceOperations, type MenuInput,
  type Order, type OrderPreview, type PlaceOrderOutput, type PreviewInput, type Profile, type ProfilePatch, type SearchInput, type TasteProfile,
} from "@twiggy/shared";
import type { Config } from "../config.ts";
import type { Db, Tx } from "../db.ts";
import type { Prisma } from "../generated/prisma/client.ts";
import { newConfirmationId, sha256 } from "../utils/crypto.ts";
import type { UserEvents } from "../utils/events.ts";
import { Catalog, deliveryPoint, dishFacts, eaterOf, type UserRow } from "./catalog.ts";

const cartInclude = {
  user: true, restaurant: { include: { schedules: true } },
  items: { include: { dish: true, owner: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
} satisfies Prisma.CartInclude;
export type CartRow = Prisma.CartGetPayload<{ include: typeof cartInclude }>;
const orderInclude = { restaurant: true, items: { include: { owner: true } }, history: { orderBy: { at: "asc" } } } satisfies Prisma.OrderInclude;
type OrderRow = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string) => UUID.test(s);
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export class Commerce implements CommerceOperations {
  constructor(
    readonly db: Db, readonly cfg: Config, readonly catalog: Catalog, private readonly events: UserEvents, private readonly now: () => Date,
  ) {}

  // ---------- discovery ----------
  async searchRestaurants(userId: string, input: SearchInput) { return this.catalog.search(await this.user(userId), input); }
  async getMenu(userId: string, input: MenuInput) { return this.catalog.menu(await this.user(userId), input); }

  // ---------- profile ----------
  async getProfile(userId: string): Promise<Profile> { return profileView(await this.user(userId)); }
  async updateProfile(userId: string, patch: ProfilePatch): Promise<Profile> {
    const before = await this.user(userId);
    const cityChanged = patch.city !== undefined && patch.city !== before.city;
    const user = await this.db.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: userId },
        data: {
          name: patch.name, address: patch.address, city: patch.city, diet: patch.diet, defaultBudget: patch.default_budget,
          allergens: patch.allergens ? normalizeAllergens(patch.allergens) : undefined,
          // Old coordinates are meaningless in a new city.
          latitude: patch.latitude ?? (cityChanged ? null : patch.latitude), longitude: patch.longitude ?? (cityChanged ? null : patch.longitude),
        },
      });
      // Anything that affects a preview makes outstanding ones stale.
      await tx.orderConfirmation.updateMany({
        where: { userId, usedAt: null, invalidatedAt: null }, data: { invalidatedAt: this.now(), invalidatedReason: "Your profile changed." },
      });
      await this.audit(tx, userId, "profile.update", userId, { fields: Object.keys(patch) });
      return updated;
    });
    return profileView(user);
  }

  // ---------- cart ----------
  async viewCart(userId: string): Promise<Cart> {
    const cart = await this.db.cart.findFirst({ where: { userId, status: "ACTIVE", kind: "PERSONAL" }, include: cartInclude });
    return this.cartView(cart, await this.user(userId));
  }

  async addToCart(userId: string, raw: AddToCartInput): Promise<AddToCartOutput> {
    const input = AddToCartSchema.parse(raw);
    const { cart, itemSubtotal, warnings } = await this.db.$transaction(async (tx) => {
      const user = await this.lockUser(tx, userId);
      const row = await tx.cart.findFirst({ where: { userId, status: "ACTIVE", kind: "PERSONAL" } })
        ?? await tx.cart.create({ data: { userId } });
      if (input.replace_cart) {
        // Validate first so a rejected dish never costs the user their existing cart.
        await this.checkDish(tx, input.dish_id, user, user);
        await tx.cartItem.deleteMany({ where: { cartId: row.id } });
        await tx.cart.update({ where: { id: row.id }, data: { restaurantId: null } });
      }
      return this.addItem(tx, row.id, user, user, input.dish_id, input.quantity);
    });
    this.events.emit(userId, { type: "cart_update", cart });
    return {
      cart, item_subtotal: itemSubtotal, cart_total: cart.total,
      validation: { diet_ok: true, allergens_ok: true, restaurant_open: true, warnings },
    };
  }

  private async checkDish(tx: Tx, dishId: string, eater: UserRow, payer: UserRow) {
    const dish = await tx.dish.findUnique({ where: { id: dishId.toUpperCase() }, include: { restaurant: { include: { schedules: true } } } });
    if (!dish) throw new CommerceError("DISH_NOT_FOUND", `No dish with id ${dishId}.`, 404);
    if (!dish.isAvailable) throw new CommerceError("DISH_UNAVAILABLE", `${dish.name} isn't available right now.`, 409);
    const state = this.catalog.openState(dish.restaurant);
    if (!state.open) throw new CommerceError("RESTAURANT_CLOSED", `${dish.restaurant.name} can't take orders right now. ${state.reason}`, 409);
    if (dish.restaurant.city !== normalizeCity(payer.city)) {
      throw new CommerceError("OUT_OF_DELIVERY_AREA", `${dish.restaurant.name} is in ${dish.restaurant.city} and can't deliver to ${payer.city}.`, 409);
    }
    const check = validateDishFor(eaterOf(eater), dishFacts(dish));
    if (check.violations[0]) throw new CommerceError(check.violations[0].code, check.violations.map((v) => v.message).join(" "), 422, check.violations);
    return { dish, warnings: check.warnings };
  }

  /** Shared by personal and group carts. `eater` is whose diet applies, `payer` who the cart belongs to. */
  async addItem(tx: Tx, cartId: string, payer: UserRow, eater: UserRow, dishId: string, quantity: number) {
    await this.lockCart(tx, cartId);
    const { dish, warnings } = await this.checkDish(tx, dishId, eater, payer);
    const current = await tx.cart.findUniqueOrThrow({ where: { id: cartId }, include: { restaurant: true, items: true } });
    if (current.status !== "ACTIVE") throw new CommerceError("CART_CLOSED", "This cart was already ordered.", 409);
    if (current.items.length && current.restaurantId !== dish.restaurantId) {
      throw new CommerceError("CART_RESTAURANT_CONFLICT",
        `The cart has items from ${current.restaurant?.name}. An order comes from one restaurant, so start a new cart to add this.`, 409,
        { current_restaurant_id: current.restaurantId, dish_restaurant_id: dish.restaurantId });
    }
    const existing = current.items.find((i) => i.dishId === dish.id && i.ownerId === eater.id);
    const total = (existing?.quantity ?? 0) + quantity;
    if (total > MAX_ITEM_QUANTITY) throw new CommerceError("QUANTITY_LIMIT", `You can order at most ${MAX_ITEM_QUANTITY} of one dish.`, 422);
    if (!existing && current.items.length >= MAX_CART_LINES) throw new CommerceError("CART_FULL", `A cart holds at most ${MAX_CART_LINES} different dishes.`, 422);
    await tx.cartItem.upsert({
      where: { cartId_dishId_ownerId: { cartId, dishId: dish.id, ownerId: eater.id } },
      create: { cartId, dishId: dish.id, ownerId: eater.id, quantity, unitPrice: dish.price },
      update: { quantity: total, unitPrice: dish.price },
    });
    const cart = await this.touchCart(tx, cartId, dish.restaurantId);
    return { cart: this.cartView(cart, payer), itemSubtotal: dish.price * total, warnings };
  }

  async updateCartItem(userId: string, itemId: string, quantity: number): Promise<Cart> {
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_ITEM_QUANTITY) {
      throw new CommerceError("INVALID_QUANTITY", `Quantity must be between 0 and ${MAX_ITEM_QUANTITY}.`, 422);
    }
    const cart = await this.db.$transaction(async (tx) => {
      const user = await this.lockUser(tx, userId);
      const item = isUuid(itemId) ? await tx.cartItem.findFirst({ where: { id: itemId, cart: { userId, status: "ACTIVE", kind: "PERSONAL" } } }) : null;
      if (!item) throw new CommerceError("CART_ITEM_NOT_FOUND", "That item isn't in your cart.", 404);
      return this.setQuantity(tx, item.cartId, item.id, quantity, user);
    });
    this.events.emit(userId, { type: "cart_update", cart });
    return cart;
  }
  removeCartItem(userId: string, itemId: string) { return this.updateCartItem(userId, itemId, 0); }

  async setQuantity(tx: Tx, cartId: string, itemId: string, quantity: number, payer: UserRow): Promise<Cart> {
    await this.lockCart(tx, cartId);
    const { status } = await tx.cart.findUniqueOrThrow({ where: { id: cartId } });
    if (status !== "ACTIVE") throw new CommerceError("CART_CLOSED", "This cart was already ordered.", 409);
    if (quantity === 0) await tx.cartItem.delete({ where: { id: itemId } });
    else {
      const item = await tx.cartItem.findUniqueOrThrow({ where: { id: itemId }, include: { owner: true } });
      const { dish } = await this.checkDish(tx, item.dishId, item.owner, payer);
      await tx.cartItem.update({ where: { id: itemId }, data: { quantity, unitPrice: dish.price } });
    }
    const left = await tx.cartItem.count({ where: { cartId } });
    return this.cartView(await this.touchCart(tx, cartId, left ? undefined : null), payer);
  }

  async clearCart(userId: string): Promise<Cart> {
    const cart = await this.db.$transaction(async (tx) => {
      const user = await this.lockUser(tx, userId);
      const row = await tx.cart.findFirst({ where: { userId, status: "ACTIVE", kind: "PERSONAL" } });
      if (!row) return this.cartView(null, user);
      await this.lockCart(tx, row.id);
      await tx.cartItem.deleteMany({ where: { cartId: row.id } });
      return this.cartView(await this.touchCart(tx, row.id, null), user);
    });
    this.events.emit(userId, { type: "cart_update", cart });
    return cart;
  }

  /** Every mutation ends here: bump the version and void any outstanding confirmation. */
  private async touchCart(tx: Tx, cartId: string, restaurantId?: string | null): Promise<CartRow> {
    await tx.orderConfirmation.updateMany({
      where: { cartId, usedAt: null, invalidatedAt: null }, data: { invalidatedAt: this.now(), invalidatedReason: "The cart changed after the preview." },
    });
    return tx.cart.update({ where: { id: cartId }, data: { version: { increment: 1 }, restaurantId }, include: cartInclude });
  }

  // ---------- preview ----------
  previewOrder(userId: string, input: PreviewInput): Promise<OrderPreview> { return this.previewCart(userId, input); }

  async previewCart(userId: string, input: PreviewInput, cartId?: string): Promise<OrderPreview> {
    return this.db.$transaction(async (tx) => {
      const user = await this.lockUser(tx, userId);
      const row = await tx.cart.findFirst({
        where: cartId ? { id: cartId, userId, status: "ACTIVE" } : { userId, status: "ACTIVE", kind: "PERSONAL" }, include: cartInclude,
      });
      if (!row || !row.items.length) throw new CommerceError("CART_EMPTY", "The cart is empty. Add something first.", 409);
      await this.lockCart(tx, row.id);
      const cart = await tx.cart.findUniqueOrThrow({ where: { id: row.id }, include: cartInclude });
      const problem = this.findProblem(cart, user);
      if (problem) throw problem;

      const address = (input.delivery_address ?? user.address).trim();
      if (address.length < 5) throw new CommerceError("ADDRESS_REQUIRED", "Add a delivery address before ordering.", 422);
      const otherCity = CITY_NAMES.find((c) => c !== normalizeCity(user.city) && new RegExp(`\\b${c}\\b`, "i").test(address));
      if (otherCity && !new RegExp(`\\b${user.city}\\b`, "i").test(address)) {
        throw new CommerceError("OUT_OF_DELIVERY_AREA", `${cart.restaurant!.name} delivers in ${user.city}, not ${otherCity}.`, 422);
      }
      await tx.orderConfirmation.updateMany({
        where: { cartId: cart.id, usedAt: null, invalidatedAt: null }, data: { invalidatedAt: this.now(), invalidatedReason: "A newer preview replaced it." },
      });
      const preview = await this.issueConfirmation(tx, cart, user, address, input.special_instructions?.trim() || null, 1);
      await this.audit(tx, userId, "order.preview", cart.id, { total: preview.total, address });
      return preview;
    });
  }

  private async issueConfirmation(tx: Tx, cart: CartRow, user: UserRow, address: string, instructions: string | null, stage: 1 | 2): Promise<OrderPreview> {
    const view = this.cartView(cart, user);
    const token = newConfirmationId();
    const expiresAt = new Date(this.now().getTime() + this.cfg.confirmationTtlMs);
    const snapshot = snapshotOf(view, address, instructions);
    await tx.orderConfirmation.create({
      data: {
        userId: user.id, cartId: cart.id, confirmationTokenHash: sha256(token), cartVersion: cart.version, cartSnapshot: snapshot,
        snapshotHash: sha256(JSON.stringify(snapshot)), deliveryAddress: address, specialInstructions: instructions,
        totalAmount: view.total, stage, expiresAt,
      },
    });
    return this.previewView(cart, user, token, { deliveryAddress: address, specialInstructions: instructions, stage, expiresAt });
  }

  private previewView(cart: CartRow, user: UserRow, token: string, c: { deliveryAddress: string; specialInstructions: string | null; stage: number; expiresAt: Date }): OrderPreview {
    const view = this.cartView(cart, user);
    const { deliveryAddress: address, specialInstructions: instructions, stage, expiresAt } = c;
    const allergens = [...new Set(cart.items.flatMap((i) => normalizeAllergens(i.owner.allergens)))];
    const warnings = [...view.warnings];
    if (address !== user.address.trim()) warnings.push("This is a different address from the one in your profile.");
    const highValue = view.total > this.cfg.highValueLimit;
    if (highValue) warnings.push(`This order is above ${rupees(this.cfg.highValueLimit)}, so it needs a second confirmation.`);
    const eta = view.eta_minutes ?? 0;
    return {
      confirmation_id: token, expires_at: expiresAt.toISOString(), stage, requires_additional_confirmation: highValue && stage === 1,
      restaurant: { id: cart.restaurant!.id, name: cart.restaurant!.name }, items: view.items,
      subtotal: view.subtotal, delivery_fee: view.delivery_fee, taxes: view.taxes, total: view.total,
      budget: view.budget, over_budget_by: view.over_budget_by, delivery_address: address, special_instructions: instructions,
      eta_minutes: eta, estimated_delivery: new Date(this.now().getTime() + eta * 60_000).toISOString(),
      dietary_validation: { ok: true, checked_for: [...new Set(cart.items.map((i) => dietLabel(i.owner.diet)))] },
      allergen_validation: { ok: true, checked_for: allergens, unverified: allergens.filter((a) => !isTrackedAllergen(a)) },
      warnings,
    };
  }

  /** Everything that must be true for this cart to be ordered right now. */
  private findProblem(cart: CartRow, payer: UserRow): CommerceError | null {
    if (!cart.restaurant || !cart.items.length) return new CommerceError("CART_EMPTY", "The cart is empty.", 409);
    const state = this.catalog.openState(cart.restaurant);
    if (!state.open) return new CommerceError("RESTAURANT_CLOSED", `${cart.restaurant.name} can't take orders right now. ${state.reason}`, 409);
    if (cart.restaurant.city !== normalizeCity(payer.city)) {
      return new CommerceError("OUT_OF_DELIVERY_AREA", `${cart.restaurant.name} is in ${cart.restaurant.city} and can't deliver to ${payer.city}.`, 409);
    }
    for (const item of cart.items) {
      if (!item.dish.isAvailable) return new CommerceError("DISH_UNAVAILABLE", `${item.dish.name} isn't available any more. Remove it to continue.`, 409);
      const v = validateDishFor(eaterOf(item.owner), dishFacts(item.dish)).violations;
      if (v[0]) return new CommerceError(v[0].code, `${v.map((x) => x.message).join(" ")} Remove it to continue.`, 422, v);
    }
    return null;
  }

  async getPreview(userId: string, confirmationId: string): Promise<OrderPreview | null> {
    const c = await this.db.orderConfirmation.findFirst({ where: { confirmationTokenHash: sha256(confirmationId), userId } });
    if (!c || c.usedAt || c.invalidatedAt || c.expiresAt <= this.now()) return null;
    const cart = await this.cartRow(c.cartId);
    return cart.version === c.cartVersion && cart.status === "ACTIVE" ? this.previewView(cart, await this.user(userId), confirmationId, c) : null;
  }

  // ---------- placement ----------
  async placeOrder(userId: string, confirmationId: string): Promise<PlaceOrderOutput> {
    if (!confirmationId?.trim()) throw new CommerceError("CONFIRMATION_REQUIRED", "A confirmation id from preview_order is required.", 400);
    const hash = sha256(confirmationId.trim());

    type Outcome = { error: CommerceError } | { next: OrderPreview } | { orderId: string };
    // Failures that must also void the confirmation are returned, not thrown, so the write commits.
    const outcome = await this.db.$transaction(async (tx): Promise<Outcome> => {
      const user = await this.lockUser(tx, userId);
      const conf = await tx.orderConfirmation.findFirst({ where: { confirmationTokenHash: hash, userId } });
      // Another user's id looks exactly like one that never existed.
      if (!conf) return { error: new CommerceError("CONFIRMATION_INVALID", "That confirmation id isn't valid. Preview the order again.", 400) };
      if (conf.usedAt) return { error: new CommerceError("CONFIRMATION_USED", "That confirmation was already used. Preview the order again.", 409) };
      if (conf.invalidatedAt) return { error: new CommerceError("CONFIRMATION_INVALIDATED", `${conf.invalidatedReason ?? "That confirmation is no longer valid."} Preview the order again.`, 409) };
      if (conf.expiresAt <= this.now()) return { error: new CommerceError("CONFIRMATION_EXPIRED", "That confirmation has expired. Preview the order again.", 410) };

      await this.lockCart(tx, conf.cartId);
      const cart = await tx.cart.findUniqueOrThrow({ where: { id: conf.cartId }, include: cartInclude });
      const reject = async (error: CommerceError): Promise<Outcome> => {
        await tx.orderConfirmation.update({ where: { id: conf.id }, data: { invalidatedAt: this.now(), invalidatedReason: error.message } });
        await this.audit(tx, userId, "order.rejected", conf.id, { code: error.code });
        return { error };
      };
      if (cart.status !== "ACTIVE" || cart.userId !== userId || cart.version !== conf.cartVersion) {
        return reject(new CommerceError("CART_CHANGED", "The cart changed after the preview. Preview the order again.", 409));
      }
      const problem = this.findProblem(cart, user);
      if (problem) return reject(problem);
      const view = this.cartView(cart, user);
      const snapshot = snapshotOf(view, conf.deliveryAddress, conf.specialInstructions);
      if (view.total !== conf.totalAmount || sha256(JSON.stringify(snapshot)) !== conf.snapshotHash) {
        return reject(new CommerceError("PRICE_CHANGED", `Prices changed: the total is now ${rupees(view.total)}, not ${rupees(conf.totalAmount)}. Preview the order again.`, 409));
      }

      // Atomic single use: only one request can flip used_at.
      const consumed = await tx.orderConfirmation.updateMany({
        where: { id: conf.id, usedAt: null, invalidatedAt: null, expiresAt: { gt: this.now() } }, data: { usedAt: this.now() },
      });
      if (consumed.count !== 1) return { error: new CommerceError("CONFIRMATION_USED", "That confirmation was already used.", 409) };

      if (view.total > this.cfg.highValueLimit && conf.stage < 2) {
        const next = await this.issueConfirmation(tx, cart, user, conf.deliveryAddress, conf.specialInstructions, 2);
        await this.audit(tx, userId, "order.second_confirmation_requested", cart.id, { total: view.total });
        return { next };
      }

      const now = this.now();
      const order = await tx.order.create({
        data: {
          userId, restaurantId: cart.restaurantId!, subtotal: view.subtotal, deliveryFee: view.delivery_fee, taxes: view.taxes, totalAmount: view.total,
          deliveryAddress: conf.deliveryAddress, specialInstructions: conf.specialInstructions, etaMinutes: view.eta_minutes ?? 0,
          distanceKm: this.travel(cart, user)?.distance_km, estimatedDelivery: new Date(now.getTime() + (view.eta_minutes ?? 0) * 60_000),
          nextTransitionAt: new Date(now.getTime() + this.cfg.simStageMs[0]!), createdAt: now,
          items: { create: cart.items.map((i) => ({ dishId: i.dishId, ownerId: i.ownerId, dishName: i.dish.name, quantity: i.quantity, unitPrice: i.dish.price })) },
          history: { create: { status: "PLACED", at: now } },
        },
      });
      await tx.orderConfirmation.update({ where: { id: conf.id }, data: { orderId: order.id } });
      await tx.cart.update({ where: { id: cart.id }, data: { status: "ORDERED" } });
      if (cart.kind === "GROUP") await tx.groupSession.update({ where: { cartId: cart.id }, data: { status: "ORDERED", orderId: order.id } });
      await this.audit(tx, userId, "order.placed", order.id, { total: view.total, confirmation: conf.id });
      return { orderId: order.id };
    }, { timeout: 15_000 });

    if ("error" in outcome) throw outcome.error;
    if ("next" in outcome) {
      return {
        status: "additional_confirmation_required", order: null, next_confirmation: outcome.next,
        message: `Not placed yet. The total is ${rupees(outcome.next.total)}, above ${rupees(this.cfg.highValueLimit)}. Ask the user to approve this amount again, then use the new confirmation id.`,
      };
    }
    const order = await this.trackOrder(userId, outcome.orderId);
    this.events.emit(userId, { type: "order_update", order });
    this.events.emit(userId, { type: "cart_update", cart: await this.viewCart(userId) });
    return { status: "placed", message: `Order placed with ${order.restaurant.name}.`, order, next_confirmation: null };
  }

  // ---------- orders ----------
  async listOrders(userId: string, limit = 50): Promise<Order[]> {
    const rows = await this.db.order.findMany({ where: { userId }, include: orderInclude, orderBy: { createdAt: "desc" }, take: limit });
    return rows.map(orderView);
  }
  async trackOrder(userId: string, orderId: string): Promise<Order> {
    const row = isUuid(orderId) ? await this.db.order.findFirst({ where: { id: orderId, userId }, include: orderInclude }) : null;
    if (!row) throw new CommerceError("ORDER_NOT_FOUND", "No order with that id.", 404);
    return orderView(row);
  }
  async cancelOrder(userId: string, orderId: string, reason?: string): Promise<CancelOutput> {
    const before = await this.trackOrder(userId, orderId);
    if (before.status === "CANCELLED") return { cancelled: true, message: "This order was already cancelled.", order: before };
    await this.db.$transaction(async (tx) => {
      // Conditional update: loses cleanly if the simulator advances the order first.
      const done = await tx.order.updateMany({
        where: { id: orderId, userId, status: { in: [...CANCELLABLE_STATUSES] } },
        data: { status: "CANCELLED", nextTransitionAt: null, cancelReason: reason?.trim() || null },
      });
      if (done.count !== 1) {
        throw new CommerceError("CANCEL_NOT_ALLOWED", before.status === "DELIVERED" ? "This order was already delivered." : "The restaurant has started preparing this order, so it can't be cancelled.", 409);
      }
      await tx.orderStatusHistory.create({ data: { orderId, status: "CANCELLED", note: reason?.trim() || null, at: this.now() } });
      await this.audit(tx, userId, "order.cancelled", orderId, { reason: reason ?? null });
    });
    const order = await this.trackOrder(userId, orderId);
    this.events.emit(userId, { type: "order_update", order });
    return { cancelled: true, message: "Your order is cancelled.", order };
  }

  /** Called by the simulator. Returns how many orders moved. */
  async advanceDueOrders(limit = 100): Promise<number> {
    const due = await this.db.order.findMany({
      where: { nextTransitionAt: { lte: this.now() }, status: { notIn: ["DELIVERED", "CANCELLED"] } }, orderBy: { nextTransitionAt: "asc" }, take: limit,
    });
    let moved = 0;
    for (const o of due) {
      const at = ORDER_FLOW.indexOf(o.status as (typeof ORDER_FLOW)[number]);
      const next = ORDER_FLOW[at + 1]!;
      const delay = this.cfg.simStageMs[at + 1];
      const ok = await this.db.$transaction(async (tx) => {
        const done = await tx.order.updateMany({
          where: { id: o.id, status: o.status },
          data: { status: next, nextTransitionAt: next === "DELIVERED" || delay === undefined ? null : new Date(this.now().getTime() + delay) },
        });
        if (done.count !== 1) return false;
        await tx.orderStatusHistory.create({ data: { orderId: o.id, status: next, at: this.now() } });
        return true;
      });
      if (!ok) continue;
      moved++;
      this.events.emit(o.userId, { type: "order_update", order: await this.trackOrder(o.userId, o.id) });
    }
    return moved;
  }

  // ---------- memory ----------
  async getTaste(userId: string): Promise<TasteProfile> {
    const [orders, confirmed] = await Promise.all([
      this.db.order.findMany({
        where: { userId, status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, take: 200,
        include: { restaurant: true, items: { where: { ownerId: userId }, include: { dish: true } } },
      }),
      this.db.userPreference.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    ]);
    const dishes = new Map<string, TasteProfile["frequent_dishes"][number]>();
    const restaurants = new Map<string, TasteProfile["frequent_restaurants"][number]>();
    const cuisines = new Map<string, number>();
    for (const o of orders) {
      const r = restaurants.get(o.restaurantId) ?? { id: o.restaurantId, name: o.restaurant.name, orders: 0 };
      r.orders++; restaurants.set(o.restaurantId, r);
      cuisines.set(o.restaurant.cuisine, (cuisines.get(o.restaurant.cuisine) ?? 0) + 1);
      for (const i of o.items) {
        const d = dishes.get(i.dishId) ?? { dish_id: i.dishId, name: i.dish.name, restaurant_id: o.restaurantId, restaurant_name: o.restaurant.name, times: 0, price: i.dish.price };
        d.times++; dishes.set(i.dishId, d);
      }
    }
    const spend = orders.map((o) => o.totalAmount).sort((a, b) => a - b);
    return {
      order_count: orders.length,
      frequent_dishes: [...dishes.values()].sort((a, b) => b.times - a.times).slice(0, 8),
      frequent_restaurants: [...restaurants.values()].sort((a, b) => b.orders - a.orders).slice(0, 5),
      cuisines: [...cuisines].map(([cuisine, n]) => ({ cuisine, orders: n })).sort((a, b) => b.orders - a.orders),
      typical_spend: spend.length ? { min: spend[0]!, median: spend[Math.floor(spend.length / 2)]!, max: spend.at(-1)! } : null,
      confirmed: confirmed.map(({ id, kind, value }) => ({ id, kind, value })),
    };
  }

  // ---------- helpers ----------
  async user(id: string, tx: Db | Tx = this.db): Promise<UserRow> {
    const u = await tx.user.findUnique({ where: { id } });
    if (!u) throw new CommerceError("UNAUTHENTICATED", "Please sign in again.", 401);
    return u;
  }
  private async lockUser(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${id}::uuid FOR UPDATE`;
    return this.user(id, tx);
  }
  private lockCart(tx: Tx, id: string) { return tx.$queryRaw`SELECT id FROM carts WHERE id = ${id}::uuid FOR UPDATE`; }
  audit(tx: Tx | Db, userId: string | null, action: string, entityId: string | null, detail: Prisma.InputJsonObject = {}) {
    return tx.auditLog.create({ data: { userId, action, entityId, detail } });
  }
  private travel(cart: CartRow, payer: UserRow) {
    const to = deliveryPoint(payer);
    const r = cart.restaurant;
    return to && r?.latitude != null && r.longitude != null ? travelEstimate({ lat: r.latitude, lng: r.longitude }, to) : null;
  }

  cartView(cart: CartRow | null, payer: UserRow): Cart {
    const budget = payer.defaultBudget;
    if (!cart || !cart.items.length) {
      return { id: cart?.id ?? null, version: cart?.version ?? 0, restaurant: null, items: [], item_count: 0, subtotal: 0, delivery_fee: 0, taxes: 0, total: 0, budget, over_budget_by: 0, eta_minutes: null, warnings: [] };
    }
    const warnings: string[] = [];
    // Always priced from the live menu, never from what the cart remembered.
    const items: CartItem[] = cart.items.map((i) => {
      if (i.unitPrice !== i.dish.price) warnings.push(`${i.dish.name} is now ₹${i.dish.price} (was ₹${i.unitPrice}).`);
      if (!i.dish.isAvailable) warnings.push(`${i.dish.name} isn't available any more.`);
      const check = validateDishFor(eaterOf(i.owner), dishFacts(i.dish));
      warnings.push(...check.violations.map((v) => v.message), ...check.warnings);
      return {
        id: i.id, dish_id: i.dishId, name: i.dish.name, quantity: i.quantity, unit_price: i.dish.price, subtotal: i.dish.price * i.quantity,
        veg_type: i.dish.dietType, jain_friendly: i.dish.isJainFriendly, spice_level: i.dish.spiceLevel, allergens: i.dish.allergens,
        prep_minutes: i.dish.preparationTime, owner_id: i.ownerId, owner_name: i.owner.name,
      };
    });
    const subtotal = items.reduce((n, i) => n + i.subtotal, 0);
    const taxes = Math.round((subtotal * this.cfg.taxPercent) / 100);
    const total = subtotal + this.cfg.deliveryFee + taxes;
    const over = budget !== null ? Math.max(0, total - budget) : 0;
    if (over) warnings.push(`The total is ${rupees(over)} over your ${rupees(budget!)} budget.`);
    const r = cart.restaurant!;
    const state = this.catalog.openState(r);
    if (!state.open) warnings.push(`${r.name} can't take orders right now. ${state.reason}`);
    const travel = this.travel(cart, payer);
    return {
      id: cart.id, version: cart.version, restaurant: { id: r.id, name: r.name, cuisine: r.cuisine, city: r.city, is_open: state.open },
      items, item_count: items.reduce((n, i) => n + i.quantity, 0), subtotal, delivery_fee: this.cfg.deliveryFee, taxes, total, budget, over_budget_by: over,
      eta_minutes: Math.max(...items.map((i) => i.prep_minutes)) + (travel?.travel_minutes ?? 0), warnings,
    };
  }
  cartRow(id: string) { return this.db.cart.findUniqueOrThrow({ where: { id }, include: cartInclude }); }
}

function snapshotOf(cart: Cart, address: string, instructions: string | null) {
  return {
    cart_id: cart.id, version: cart.version, restaurant_id: cart.restaurant!.id,
    items: cart.items.map((i) => ({ dish_id: i.dish_id, owner_id: i.owner_id, quantity: i.quantity, unit_price: i.unit_price })),
    subtotal: cart.subtotal, delivery_fee: cart.delivery_fee, taxes: cart.taxes, total: cart.total, delivery_address: address, special_instructions: instructions,
  };
}
export function profileView(u: UserRow): Profile {
  return { id: u.id, name: u.name, email: u.email, address: u.address, city: u.city, latitude: u.latitude, longitude: u.longitude, diet: u.diet, allergens: u.allergens, default_budget: u.defaultBudget };
}
function orderView(o: OrderRow): Order {
  return {
    id: o.id, status: o.status, restaurant: { id: o.restaurant.id, name: o.restaurant.name, cuisine: o.restaurant.cuisine },
    items: o.items.map((i) => ({ dish_id: i.dishId, name: i.dishName, quantity: i.quantity, unit_price: i.unitPrice, subtotal: i.unitPrice * i.quantity, owner_id: i.ownerId, owner_name: i.owner.name })),
    subtotal: o.subtotal, delivery_fee: o.deliveryFee, taxes: o.taxes, total: o.totalAmount, delivery_address: o.deliveryAddress, special_instructions: o.specialInstructions,
    eta_minutes: o.etaMinutes, estimated_delivery: o.estimatedDelivery.toISOString(), created_at: o.createdAt.toISOString(),
    can_cancel: CANCELLABLE_STATUSES.includes(o.status), cancel_reason: o.cancelReason,
    status_history: o.history.map((h) => ({ status: h.status, at: h.at.toISOString(), note: h.note })),
  };
}
