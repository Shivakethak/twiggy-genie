import { EventEmitter } from "node:events";
import type { Cart, Order } from "@twiggy/shared";

export type UserEvent = { type: "cart_update"; cart: Cart } | { type: "order_update"; order: Order };
/** In-process pub/sub keyed by user id, so one user's events can never reach another. */
export class UserEvents {
  private readonly bus = new EventEmitter().setMaxListeners(0);
  emit(userId: string, event: UserEvent) { this.bus.emit(userId, event); }
  subscribe(userId: string, fn: (e: UserEvent) => void) {
    this.bus.on(userId, fn);
    return () => { this.bus.off(userId, fn); };
  }
}
