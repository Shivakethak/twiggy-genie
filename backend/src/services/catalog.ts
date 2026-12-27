import {
  CITIES, CUISINES, CommerceError, allergenLabel, checkAllergens, dietAllows, dietLabel, normalizeAllergens, normalizeCity, safeDescription,
  stricterDiet, travelEstimate, type Dish, type EaterProfile, type MenuInput, type MenuOutput, type Point, type Restaurant,
  type SearchInput, type SearchOutput, type DishFacts,
} from "@twiggy/shared";
import type { Config } from "../config.ts";
import type { Db, Tx } from "../db.ts";
import type { Prisma } from "../generated/prisma/client.ts";
import { withinHours } from "../utils/hours.ts";

export type RestaurantRow = Prisma.RestaurantGetPayload<{ include: { schedules: true } }>;
export type DishRow = Prisma.DishGetPayload<object>;
export type UserRow = Prisma.UserGetPayload<object>;
export const DISHES_PER_RESULT = 5;

export const dishFacts = (d: DishRow): DishFacts => ({
  name: d.name, veg_type: d.dietType, jain_friendly: d.isJainFriendly, allergens: d.allergens, allergens_known: d.allergensKnown,
});
export const eaterOf = (u: Pick<UserRow, "diet" | "allergens">): EaterProfile => ({ diet: u.diet, allergens: u.allergens });
export function deliveryPoint(u: Pick<UserRow, "latitude" | "longitude" | "city">): Point | null {
  if (u.latitude !== null && u.longitude !== null) return { lat: u.latitude, lng: u.longitude };
  const city = normalizeCity(u.city);
  return city ? CITIES[city] : null;
}

/** Words that carry no search meaning on their own. */
const STOP = new Set(["the", "a", "an", "some", "for", "of", "with", "and", "please", "food", "dish", "dishes", "from", "me", "my"]);
const stem = (w: string) => w.replace(/ies$/, "y").replace(/([^s])s$/, "$1");
export const searchTokens = (q: string) =>
  q.toLowerCase().replaceAll(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)).map(stem);

export class Catalog {
  constructor(private readonly db: Db, private readonly cfg: Config, private readonly now: () => Date) {}

  openState(r: Pick<RestaurantRow, "isOpen" | "schedules" | "openingHours">): { open: boolean; reason: string | null } {
    if (!r.isOpen) return { open: false, reason: "Not accepting orders." };
    if (this.cfg.enforceHours && !withinHours(r.schedules, this.now())) {
      return { open: false, reason: r.openingHours ? `Outside opening hours (${r.openingHours} IST).` : "Opening hours are not available." };
    }
    return { open: true, reason: null };
  }

  restaurantView(r: RestaurantRow, to: Point | null): Restaurant {
    const travel = to && r.latitude !== null && r.longitude !== null ? travelEstimate({ lat: r.latitude, lng: r.longitude }, to) : null;
    const state = this.openState(r);
    return {
      id: r.id, name: r.name, cuisine: r.cuisine, city: r.city,
      description: safeDescription({ description: r.description, cuisine: r.cuisine, city: r.city, flagged: r.descriptionFlagged }),
      latitude: r.latitude, longitude: r.longitude, rating: r.rating, opening_hours: r.openingHours, price_band: r.priceBand,
      is_open: state.open, closed_reason: state.reason, distance_km: travel?.distance_km ?? null, travel_minutes: travel?.travel_minutes ?? null,
    };
  }

  dishView(d: DishRow, restaurant: Restaurant, eater: EaterProfile, wanted: Partial<SearchInput> = {}): Dish {
    const eta = restaurant.travel_minutes === null ? null : d.preparationTime + restaurant.travel_minutes;
    const verdict = checkAllergens(eater.allergens, dishFacts(d));
    const reasons: string[] = [];
    if (eater.diet !== "nonveg") {
      reasons.push(eater.diet === "jain" ? "Marked Jain-friendly" : d.dietType === "veg" ? "Marked vegetarian" : "Contains egg, no meat");
    }
    if (verdict.status === "clear" && eater.allergens.length) reasons.push(`Doesn't list ${normalizeAllergens(eater.allergens).map(allergenLabel).join(" or ")}`);
    if (wanted.max_price) reasons.push(`₹${d.price}, within ₹${wanted.max_price}`);
    if (wanted.spice_level !== undefined && d.spiceLevel !== null) reasons.push(`Spice level ${d.spiceLevel} of 5`);
    else if (wanted.max_spice_level !== undefined && d.spiceLevel !== null) reasons.push(`Mild, spice level ${d.spiceLevel} of 5`);
    if (wanted.max_eta_minutes && eta !== null) reasons.push(`About ${eta} min, within ${wanted.max_eta_minutes}`);
    if (d.rating !== null && d.rating >= 4.3) reasons.push(`Rated ${d.rating}`);
    return {
      id: d.id, restaurant_id: d.restaurantId, name: d.name, description: d.description, price: d.price, veg_type: d.dietType,
      jain_friendly: d.isJainFriendly, spice_level: d.spiceLevel, allergens: d.allergens, allergens_known: d.allergensKnown,
      prep_minutes: d.preparationTime, rating: d.rating, is_available: d.isAvailable, eta_minutes: eta, match_reasons: reasons,
      warnings: verdict.unverified.length ? [`Menu data doesn't track ${verdict.unverified.map(allergenLabel).join(", ")}, so this can't be verified.`] : [],
    };
  }

  async search(user: UserRow, input: SearchInput & { offset?: number }): Promise<SearchOutput> {
    const city = input.city ? normalizeCity(input.city) : normalizeCity(user.city);
    if (!city) throw new CommerceError("UNSUPPORTED_CITY", "Twiggy delivers in Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune.");
    const eater: EaterProfile = { diet: stricterDiet(user.diet, input.diet), allergens: normalizeAllergens([...user.allergens, ...(input.allergens ?? [])]) };
    const notes: string[] = [];
    if (input.diet && input.diet !== eater.diet) notes.push(`The saved ${dietLabel(eater.diet)} preference was kept.`);

    let cuisine: string | undefined;
    if (input.cuisine) {
      const want = input.cuisine.toLowerCase().replace(/ (food|cuisine)$/, "");
      cuisine = CUISINES.find((c) => c.toLowerCase() === want) ?? CUISINES.find((c) => c.toLowerCase().includes(want) || want.includes(c.toLowerCase().replace(/s$/, "")));
      if (!cuisine) notes.push(`No cuisine called "${input.cuisine}". Available: ${CUISINES.join(", ")}.`);
    }
    // Delivery is within one city, so the travel point only applies to the user's own city.
    const to = city === normalizeCity(user.city) ? deliveryPoint(user) : CITIES[city];
    const rows = input.cuisine && !cuisine ? [] : await this.db.restaurant.findMany({
      where: { city, cuisine, ...(input.min_rating ? { rating: { gte: input.min_rating } } : {}), ...(input.include_closed ? {} : { isOpen: true }) },
      include: {
        schedules: true,
        dishes: { where: {
          isAvailable: true,
          ...(input.max_price ? { price: { lte: Math.floor(input.max_price) } } : {}),
          ...(eater.diet === "nonveg" ? {} : eater.diet === "eggetarian" ? { dietType: { in: ["veg", "egg"] } } : { dietType: "veg", ...(eater.diet === "jain" ? { isJainFriendly: true } : {}) }),
          ...(input.spice_level !== undefined || input.max_spice_level !== undefined ? { spiceLevel: { gte: input.spice_level ?? 0, lte: input.max_spice_level ?? 5 } } : {}),
        } },
      },
    });

    const tokens = searchTokens(input.query ?? "");
    let blockedByAllergy = 0;
    const matches = rows.flatMap((r) => {
      const restaurant = this.restaurantView(r, to);
      if (!restaurant.is_open && !input.include_closed) return [];
      const nameHit = tokens.length > 0 && tokens.every((t) => searchTokens(`${r.name} ${r.cuisine}`).includes(t));
      const dishes = r.dishes.flatMap((d) => {
        const words = searchTokens(d.name);
        const hits = tokens.filter((t) => words.includes(t)).length;
        if (tokens.length && !nameHit && hits < tokens.length) return [];
        const facts = dishFacts(d);
        // The SQL above is only an optimisation; these rules are what actually decide.
        if (!dietAllows(eater.diet, facts)) return [];
        const verdict = checkAllergens(eater.allergens, facts);
        if (verdict.status === "contains" || verdict.status === "unknown") { blockedByAllergy++; return []; }
        const view = this.dishView(d, restaurant, eater, input);
        if (input.max_eta_minutes && (view.eta_minutes === null || view.eta_minutes > input.max_eta_minutes)) return [];
        return [view];
      });
      return dishes.length || nameHit ? [{ restaurant, dishes }] : [];
    });

    const score = (d: Dish, r: Restaurant) => (d.rating ?? 3) * 2 + (r.rating ?? 3) - (d.eta_minutes ?? 60) / 30 - d.price / 400;
    const compare = (a: [Dish, Restaurant], b: [Dish, Restaurant]) => {
      if (input.sort_by === "price") return a[0].price - b[0].price || a[0].id.localeCompare(b[0].id);
      if (input.sort_by === "eta") return (a[0].eta_minutes ?? 999) - (b[0].eta_minutes ?? 999) || a[0].price - b[0].price;
      if (input.sort_by === "rating") return (b[0].rating ?? 0) - (a[0].rating ?? 0) || a[0].price - b[0].price;
      return score(...b) - score(...a) || a[0].id.localeCompare(b[0].id);
    };
    for (const m of matches) m.dishes.sort((a, b) => compare([a, m.restaurant], [b, m.restaurant]));
    matches.sort((a, b) => {
      if (a.restaurant.is_open !== b.restaurant.is_open) return a.restaurant.is_open ? -1 : 1;
      if (!a.dishes[0] || !b.dishes[0]) return b.dishes.length - a.dishes.length;
      return compare([a.dishes[0], a.restaurant], [b.dishes[0], b.restaurant]);
    });

    if (blockedByAllergy) notes.push(`${blockedByAllergy} otherwise matching ${blockedByAllergy === 1 ? "dish was" : "dishes were"} left out because of allergies.`);
    if (!matches.length) {
      const anyOpen = await this.anyOpen(city);
      notes.push(anyOpen ? "Nothing matches all of these filters." : `No restaurants in ${city} are open right now.`);
    }
    const offset = input.offset ?? 0;
    return {
      results: matches.slice(offset, offset + (input.limit ?? 8)).map((m) => ({ ...m.restaurant, dishes: m.dishes.slice(0, DISHES_PER_RESULT) })),
      total_restaurants: matches.length, total_dishes: matches.reduce((n, m) => n + m.dishes.length, 0),
      applied_filters: { ...input, offset: undefined, city, cuisine, diet: eater.diet, allergens: eater.allergens }, notes,
    };
  }

  private async anyOpen(city: string) {
    const all = await this.db.restaurant.findMany({ where: { city, isOpen: true }, include: { schedules: true } });
    return all.some((r) => this.openState(r).open);
  }

  async restaurant(id: string, tx: Db | Tx = this.db): Promise<RestaurantRow> {
    const r = await tx.restaurant.findUnique({ where: { id: id.toUpperCase() }, include: { schedules: true } });
    if (!r) throw new CommerceError("RESTAURANT_NOT_FOUND", `No restaurant with id ${id}.`, 404);
    return r;
  }

  async menu(user: UserRow, input: MenuInput): Promise<MenuOutput> {
    const row = await this.restaurant(input.restaurant_id);
    const restaurant = this.restaurantView(row, row.city === normalizeCity(user.city) ? deliveryPoint(user) : null);
    const eater: EaterProfile = { diet: stricterDiet(user.diet, input.diet), allergens: normalizeAllergens([...user.allergens, ...(input.allergens ?? [])]) };
    const all = await this.db.dish.findMany({ where: { restaurantId: row.id }, orderBy: { id: "asc" } });
    const dishes = all.filter((d) => {
      const verdict = checkAllergens(eater.allergens, dishFacts(d));
      return d.isAvailable && dietAllows(eater.diet, dishFacts(d)) && verdict.status !== "contains" && verdict.status !== "unknown" &&
        (!input.max_price || d.price <= input.max_price) && (input.spice_level === undefined || (d.spiceLevel ?? -1) >= input.spice_level);
    }).map((d) => this.dishView(d, restaurant, eater, input));
    const notes: string[] = [];
    if (!restaurant.is_open) notes.push(`${restaurant.name} can't take orders right now. ${restaurant.closed_reason}`);
    if (restaurant.city !== normalizeCity(user.city)) notes.push(`${restaurant.name} is in ${restaurant.city} and doesn't deliver to ${user.city}.`);
    return { restaurant, dishes, hidden_count: all.length - dishes.length, notes };
  }
}
