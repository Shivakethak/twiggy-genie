/** Contextual suggestions from time of day, real order history and confirmed tastes. No model involved. */
import type { Recommendation } from "@twiggy/shared";
import { istParts } from "../utils/hours.ts";
import type { Commerce } from "./commerce.ts";

const SLOTS = [
  { until: 11, name: "breakfast", cuisines: ["South Indian", "Healthy", "Street Food"] },
  { until: 16, name: "lunch", cuisines: ["North Indian", "South Indian", "Biryani", "Healthy"] },
  { until: 19, name: "an evening snack", cuisines: ["Street Food", "Desserts", "South Indian"] },
  { until: 24, name: "dinner", cuisines: ["Biryani", "North Indian", "Chinese", "Seafood"] },
];
export async function recommend(commerce: Commerce, userId: string, now: Date) {
  const hour = istParts(now).hour;
  const slot = hour < 4 ? { name: "a late-night bite", cuisines: ["Biryani", "Street Food", "Chinese", "Desserts"] } : SLOTS.find((s) => hour < s.until)!;
  const [taste, profile] = await Promise.all([commerce.getTaste(userId), commerce.getProfile(userId)]);
  const confirmed = taste.confirmed.filter((p) => p.kind === "cuisine").map((p) => p.value);
  const ordered = taste.cuisines.map((c) => c.cuisine);
  const usual = new Set(taste.frequent_dishes.map((d) => d.dish_id));
  const { results } = await commerce.searchRestaurants(userId, { limit: 20, max_price: profile.default_budget ?? undefined });
  const scored = results.map((r) => {
    let score = (r.rating ?? 3) + (slot.cuisines.includes(r.cuisine) ? 2 : 0);
    if (confirmed.includes(r.cuisine)) score += 3;
    if (ordered.includes(r.cuisine)) score += 1.5;
    if (r.dishes.some((d) => usual.has(d.id))) score += 1;
    return { r, score };
  }).sort((a, b) => b.score - a.score);
  const items: Recommendation[] = scored.filter(({ r }) => r.dishes.length).slice(0, 6).map(({ r }) => {
    const dish = r.dishes.find((d) => usual.has(d.id)) ?? r.dishes[0]!;
    const why = [
      confirmed.includes(r.cuisine) ? `You said you like ${r.cuisine}` : ordered.includes(r.cuisine) ? `You've ordered ${r.cuisine} before` : null,
      usual.has(dish.id) ? "You've ordered this before" : null,
      profile.default_budget ? `₹${dish.price}, within your ₹${profile.default_budget} budget` : null,
    ].filter((x): x is string => x !== null);
    return { dish: { ...dish, match_reasons: [...why, ...dish.match_reasons].slice(0, 3) }, restaurant: { id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, distance_km: r.distance_km } };
  });
  return { heading: `Ideas for ${slot.name}`, reason: taste.order_count || confirmed.length ? "Based on the time of day and what you like." : "Based on the time of day and your profile.", items };
}
