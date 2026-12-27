import type { Order } from "@twiggy/shared";
import { create } from "zustand";
import { api, getToken } from "../services/api.ts";
import { streamEvents } from "../services/sse.ts";
import { STATUS_COPY } from "../components/format.ts";
import { useCart } from "./cart.ts";
import { toast } from "./toast.ts";

export const isActive = (o: Order) => o.status !== "DELIVERED" && o.status !== "CANCELLED";
interface LiveState { orders: Record<string, Order>; connected: boolean; put: (o: Order, announce?: boolean) => void; putAll: (o: Order[]) => void; reset: () => void }
export const useLive = create<LiveState>((set, get) => ({
  orders: {}, connected: false,
  put: (o, announce = false) => {
    const prev = get().orders[o.id];
    // History only grows, so a shorter one is a stale response arriving late.
    if (prev && prev.status_history.length > o.status_history.length) return;
    set({ orders: { ...get().orders, [o.id]: o } });
    if (announce && prev && prev.status !== o.status) toast(`${o.restaurant.name}: ${STATUS_COPY[o.status].toLowerCase()}`);
  },
  putAll: (list) => list.forEach((o) => get().put(o)),
  reset: () => set({ orders: {} }),
}));

/** Opens the live channel; returns a function that closes it. */
export function connectLive(): () => void {
  const stop = new AbortController();
  let wait = 1000;
  const loop = async () => {
    while (!stop.signal.aborted && getToken()) {
      try {
        await streamEvents("/api/events", {
          signal: stop.signal,
          onOpen: () => { wait = 1000; useLive.setState({ connected: true }); },
          onEvent: (e) => {
            if (e.type === "cart_update") useCart.getState().set(e.cart);
            else if (e.type === "order_update") useLive.getState().put(e.order, true);
          },
        });
      } catch { /* reconnect below */ }
      useLive.setState({ connected: false });
      if (stop.signal.aborted) return;
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, 30_000);
    }
  };
  void loop();
  const poll = setInterval(() => {
    const { connected, orders, put } = useLive.getState();
    if (connected || !Object.values(orders).some(isActive)) return;
    api.orders().then((l) => l.forEach((o) => put(o, true)), () => {});
  }, 10_000);
  return () => { stop.abort(); clearInterval(poll); useLive.setState({ connected: false }); };
}
