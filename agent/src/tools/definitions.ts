/** Genie's toolset: the shared commerce tools plus chat-only helpers. */
import { COMMERCE_TOOLS, DietSchema, MAX_ITEM_QUANTITY } from "@twiggy/shared";
import { z } from "zod";

const C = COMMERCE_TOOLS;
export const GENIE_TOOLS = {
  search_restaurants: { description: C.search_restaurants.description, input: C.search_restaurants.input },
  get_menu: { description: C.get_menu.description, input: C.get_menu.input },
  show_recommendations: {
    description: "Show dish cards to the user for the dishes you are recommending, best first. Use ids returned by search_restaurants or get_menu. Call this whenever you suggest dishes; the cards already show price, spice, allergens and delivery time, so keep your text short.",
    input: z.object({ dish_ids: z.array(z.string().max(20)).min(1).max(6) }),
  },
  add_to_cart: { description: C.add_to_cart.description, input: C.add_to_cart.input },
  update_cart_item: {
    description: "Set the quantity of a dish already in the cart. 0 removes it.",
    input: z.object({ dish_id: z.string().max(20), quantity: z.number().int().min(0).max(MAX_ITEM_QUANTITY) }),
  },
  clear_cart: { description: "Remove everything from the cart.", input: z.object({}) },
  view_cart: { description: C.view_cart.description, input: C.view_cart.input },
  preview_order: { description: C.preview_order.description, input: C.preview_order.input },
  place_order: {
    description: "Place the order the user has just approved. Takes no arguments: the server holds the confirmation. It only works when the user's latest message explicitly approves a preview they were already shown.",
    input: z.object({}),
  },
  track_order: { description: "Get the status of an order. Leave order_id out for the most recent order.", input: z.object({ order_id: z.string().max(64).optional() }) },
  cancel_order: { description: "Cancel an order. Leave order_id out for the most recent order. Only when the user asks to cancel.", input: z.object({ order_id: z.string().max(64).optional(), reason: z.string().max(200).optional() }) },
  get_order_history: { description: "Get the user's past orders, most-ordered dishes and restaurants, and confirmed preferences. Use for 'my usual' and 'previous orders'.", input: z.object({}) },
  update_profile: {
    description: "Save a lasting preference, only when the user asks for it to be saved or remembered.",
    input: z.object({ add_allergens: z.array(z.string().max(40)).max(10).optional(), diet: DietSchema.optional(), default_budget: z.number().int().positive().max(100000).optional() }),
  },
} as const;
export type GenieToolName = keyof typeof GENIE_TOOLS;
export const isGenieTool = (n: string): n is GenieToolName => Object.hasOwn(GENIE_TOOLS, n);

export const TOOL_LABELS: Record<GenieToolName, string> = {
  search_restaurants: "Searching restaurants", get_menu: "Reading the menu", show_recommendations: "Picking the best matches",
  add_to_cart: "Adding to your cart", update_cart_item: "Updating your cart", clear_cart: "Emptying your cart", view_cart: "Checking your cart",
  preview_order: "Preparing your order summary", place_order: "Placing your order", track_order: "Checking your order", cancel_order: "Cancelling your order",
  get_order_history: "Looking at your past orders", update_profile: "Saving your preference",
};
