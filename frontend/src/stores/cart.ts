import type { Cart, Dish } from "@twiggy/shared";
import { create } from "zustand";
import { ApiError, api, errorText } from "../services/api.ts";
import { toast } from "./toast.ts";

interface CartState {
  cart: Cart | null; loading: boolean; error: string | null; busy: Record<string, boolean>; drawer: boolean;
  conflict: { dish: Pick<Dish, "id" | "name">; quantity: number; message: string } | null;
  set: (c: Cart) => void; load: () => Promise<void>; reset: () => void; setDrawer: (v: boolean) => void;
  add: (dish: Pick<Dish, "id" | "name">, quantity?: number, replace?: boolean) => Promise<boolean>;
  quantity: (itemId: string, q: number) => Promise<void>; clear: () => Promise<void>; dismissConflict: () => void;
}
/** Fired after a change made with a button, because it voids any order summary already on screen. */
let onManualChange = () => {};
export const setCartChangeHandler = (fn: () => void) => { onManualChange = fn; };

export const useCart = create<CartState>((set, get) => {
  const run = async (key: string, fn: () => Promise<Cart>) => {
    if (get().busy[key]) return false;
    set({ busy: { ...get().busy, [key]: true } });
    try { set({ cart: await fn(), error: null }); onManualChange(); return true; }
    catch (e) { toast(errorText(e), "error"); return false; }
    finally { const { [key]: _, ...busy } = get().busy; set({ busy }); }
  };
  return {
    cart: null, loading: false, error: null, busy: {}, drawer: false, conflict: null,
    set: (cart) => set({ cart, error: null }),
    reset: () => set({ cart: null, conflict: null, drawer: false }),
    setDrawer: (drawer) => set({ drawer }),
    load: async () => {
      set({ loading: true });
      try { set({ cart: await api.cart(), error: null }); } catch (e) { set({ error: errorText(e) }); } finally { set({ loading: false }); }
    },
    add: async (dish, quantity = 1, replace = false) => {
      if (get().busy[dish.id]) return false;
      set({ busy: { ...get().busy, [dish.id]: true } });
      try {
        const r = await api.addToCart({ dish_id: dish.id, quantity, ...(replace ? { replace_cart: true } : {}) });
        set({ cart: r.cart, conflict: null, error: null });
        onManualChange();
        toast(`Added ${dish.name}`);
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.code === "CART_RESTAURANT_CONFLICT") set({ conflict: { dish, quantity, message: e.message } });
        else toast(errorText(e), "error");
        return false;
      } finally { const { [dish.id]: _, ...busy } = get().busy; set({ busy }); }
    },
    quantity: async (id, q) => { await run(id, () => (q > 0 ? api.setQuantity(id, q) : api.removeItem(id))); },
    clear: async () => { await run("clear", api.clearCart); },
    dismissConflict: () => set({ conflict: null }),
  };
});
