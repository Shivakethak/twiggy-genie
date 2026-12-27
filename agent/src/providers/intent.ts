/** What a model is asked when it helps read a message. Shared by the model providers. */
import { INTENTS } from "@twiggy/shared";
import { z } from "zod";

/** Range limits live in IntentSchema; the API-facing schema stays simple. */
export const WireIntent = z.object({
  intent: z.enum(INTENTS), dish_query: z.string().nullable(), restaurant_query: z.string().nullable(), cuisine: z.string().nullable(),
  diet: z.enum(["veg", "nonveg", "jain", "eggetarian"]).nullable(), allergens: z.array(z.string()), max_budget: z.number().nullable(), max_eta_minutes: z.number().nullable(),
  spice_level: z.enum(["low", "medium", "high"]).nullable(), min_rating: z.number().nullable(), quantity: z.number().nullable(),
});
export const EXTRACT_PROMPT = `Extract what the user wants from their newest message to a food ordering assistant. The message may mix Hindi and English.
Fill a field only if the newest message states it; otherwise use null, or an empty list for allergens. Use the earlier messages only to understand what words like "it" refer to.
Intents: find_food (look or get suggestions only), order_food (wants food ordered now), add_to_cart, modify_cart (quantity), remove_item, replace_item, view_cart, checkout (order what is in the cart), confirm_order, decline_order, track_order, cancel_order, order_history, reorder_usual, update_preferences (asks to save something), smalltalk, unclear (nothing to search on).`;
