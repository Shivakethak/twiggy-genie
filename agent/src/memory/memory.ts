/** Working memory for one conversation, stored as JSON and validated on every read. */
import { AgentStateSchema, DietSchema, VEG_TYPES, type Dish } from "@twiggy/shared";
import { z } from "zod";

export const SeenDish = z.object({
  id: z.string(), name: z.string(), restaurant_id: z.string(), restaurant_name: z.string(), price: z.number(),
  spice_level: z.number().nullable(), veg_type: z.enum(VEG_TYPES), jain_friendly: z.boolean(), allergens: z.array(z.string()), allergens_known: z.boolean(),
  eta_minutes: z.number().nullable(),
});
export type SeenDish = z.infer<typeof SeenDish>;
export const Constraints = z.object({
  max_budget: z.number().nullable().default(null), max_eta_minutes: z.number().nullable().default(null), min_rating: z.number().nullable().default(null),
  spice_level: z.enum(["low", "medium", "high"]).nullable().default(null), cuisine: z.string().nullable().default(null),
  dish_query: z.string().nullable().default(null), diet: DietSchema.nullable().default(null), quantity: z.number().nullable().default(null),
  /** Allergens mentioned in this chat. They only ever accumulate. */
  allergens: z.array(z.string()).default([]),
});
export type Constraints = z.infer<typeof Constraints>;
export const MemorySchema = z.object({
  state: AgentStateSchema.catch("IDLE").default("IDLE"),
  turn: z.number().default(0),
  constraints: Constraints.catch(() => Constraints.parse({})).default(() => Constraints.parse({})),
  /** What the user is looking at, in display order, for "the second one". */
  candidates: z.array(SeenDish).catch([]).default([]),
  /** Dishes looked up in this chat. Only these can be added. */
  seen: z.array(SeenDish).catch([]).default([]),
  pending: z.object({ sealed: z.string(), stage: z.number(), total: z.number(), expires_at: z.string(), turn: z.number() }).nullable().catch(null).default(null),
  last_order_id: z.string().nullable().default(null),
  budget_blocked: z.boolean().default(false),
});
export type Memory = z.infer<typeof MemorySchema>;
export const loadMemory = (raw: unknown): Memory => MemorySchema.catch(() => MemorySchema.parse({})).parse(raw ?? {});

const MAX_SEEN = 80;
export const toSeen = (d: Dish, restaurantName: string): SeenDish => ({
  id: d.id, name: d.name, restaurant_id: d.restaurant_id, restaurant_name: restaurantName, price: d.price, spice_level: d.spice_level, veg_type: d.veg_type,
  jain_friendly: d.jain_friendly, allergens: d.allergens, allergens_known: d.allergens_known, eta_minutes: d.eta_minutes,
});
export function remember(m: Memory, dishes: SeenDish[]) {
  const ids = new Set(dishes.map((d) => d.id));
  m.seen = [...dishes, ...m.seen.filter((d) => !ids.has(d.id))].slice(0, MAX_SEEN);
}
