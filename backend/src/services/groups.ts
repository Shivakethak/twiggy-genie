/** Group ordering: friends add to one shared cart, each checked against their own diet and allergies. */
import { randomBytes } from "node:crypto";
import { CommerceError, type GroupView, type OrderPreview, type PreviewInput } from "@twiggy/shared";
import type { Db } from "../db.ts";
import { isUuid, type Commerce } from "./commerce.ts";

const include = { organizer: true, participants: { include: { user: true }, orderBy: { joinedAt: "asc" as const } } };
export class Groups {
  constructor(private readonly db: Db, private readonly commerce: Commerce) {}

  async create(userId: string, name: string): Promise<GroupView> {
    const code = randomBytes(9).toString("base64url");
    await this.db.$transaction(async (tx) => {
      const cart = await tx.cart.create({ data: { userId, kind: "GROUP" } });
      await tx.groupSession.create({
        data: { code, name, organizerId: userId, cartId: cart.id, expiresAt: new Date(Date.now() + 6 * 3_600_000), participants: { create: { userId } } },
      });
    });
    return this.view(userId, code);
  }
  async mine(userId: string): Promise<GroupView[]> {
    const rows = await this.db.groupSession.findMany({ where: { participants: { some: { userId } } }, orderBy: { createdAt: "desc" }, take: 20 });
    return Promise.all(rows.map((r) => this.view(userId, r.code)));
  }
  async join(userId: string, code: string): Promise<GroupView> {
    const g = await this.find(code);
    this.assertOpen(g);
    await this.db.groupParticipant.upsert({ where: { groupId_userId: { groupId: g.id, userId } }, create: { groupId: g.id, userId }, update: {} });
    return this.view(userId, code);
  }
  async addItem(userId: string, code: string, dishId: string, quantity: number): Promise<GroupView> {
    const g = await this.member(userId, code);
    this.assertOpen(g);
    await this.db.$transaction(async (tx) => {
      const eater = await this.commerce.user(userId, tx);
      await this.commerce.addItem(tx, g.cartId, g.organizer, eater, dishId, quantity);
    });
    return this.view(userId, code);
  }
  /** People can change their own items; the organizer can change anyone's. */
  async setItem(userId: string, code: string, itemId: string, quantity: number): Promise<GroupView> {
    const g = await this.member(userId, code);
    this.assertOpen(g);
    await this.db.$transaction(async (tx) => {
      const item = isUuid(itemId) ? await tx.cartItem.findFirst({ where: { id: itemId, cartId: g.cartId } }) : null;
      if (!item) throw new CommerceError("CART_ITEM_NOT_FOUND", "That item isn't in this group order.", 404);
      if (item.ownerId !== userId && g.organizerId !== userId) throw new CommerceError("FORBIDDEN", "Only the person who added this, or the organizer, can change it.", 403);
      await this.commerce.setQuantity(tx, g.cartId, item.id, quantity, g.organizer);
    });
    return this.view(userId, code);
  }
  async preview(userId: string, code: string, input: PreviewInput): Promise<OrderPreview> {
    const g = await this.member(userId, code);
    this.assertOpen(g);
    if (g.organizerId !== userId) throw new CommerceError("FORBIDDEN", "Only the organizer can place the group order.", 403);
    return this.commerce.previewCart(userId, input, g.cartId);
  }

  async view(userId: string, code: string): Promise<GroupView> {
    const g = await this.member(userId, code);
    const cart = this.commerce.cartView(await this.commerce.cartRow(g.cartId), g.organizer);
    return {
      id: g.id, code: g.code, name: g.name, is_organizer: g.organizerId === userId, organizer: { id: g.organizerId, name: g.organizer.name },
      status: g.status === "OPEN" && g.expiresAt < new Date() ? "CLOSED" : (g.status as GroupView["status"]),
      participants: g.participants.map((p) => {
        const own = cart.items.filter((i) => i.owner_id === p.userId);
        return { id: p.userId, name: p.user.name, diet: p.user.diet, item_count: own.reduce((n, i) => n + i.quantity, 0), subtotal: own.reduce((n, i) => n + i.subtotal, 0), is_you: p.userId === userId };
      }),
      cart, order_id: g.organizerId === userId ? g.orderId : null, expires_at: g.expiresAt.toISOString(),
    };
  }
  private async find(code: string) {
    const g = await this.db.groupSession.findUnique({ where: { code }, include });
    if (!g) throw new CommerceError("GROUP_NOT_FOUND", "This group order link isn't valid.", 404);
    return g;
  }
  private async member(userId: string, code: string) {
    const g = await this.find(code);
    if (!g.participants.some((p) => p.userId === userId)) throw new CommerceError("GROUP_NOT_JOINED", "Join this group order first.", 403, { name: g.name, organizer: g.organizer.name });
    return g;
  }
  private assertOpen(g: { status: string; expiresAt: Date }) {
    if (g.status !== "OPEN" || g.expiresAt < new Date()) throw new CommerceError("GROUP_CLOSED", "This group order is closed.", 409);
  }
}
