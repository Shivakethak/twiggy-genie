export const DIETS = ["veg", "nonveg", "jain", "eggetarian"] as const;
export type Diet = (typeof DIETS)[number];
export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

/** Allergens the dataset actually labels. Anything else cannot be verified. */
export const TRACKED_ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"] as const;
export type TrackedAllergen = (typeof TRACKED_ALLERGENS)[number];

/**
 * City centres (public geographic coordinates), used as the delivery point when a
 * profile has no coordinates of its own.
 */
export const CITIES = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
} as const;
export type City = keyof typeof CITIES;
export const CITY_NAMES = Object.keys(CITIES) as City[];

const CITY_ALIASES: Record<string, City> = {
  bangalore: "Bengaluru", blr: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi",
  hyd: "Hyderabad", madras: "Chennai", poona: "Pune",
};
export function normalizeCity(input: string): City | null {
  const key = input.trim().toLowerCase();
  return CITY_NAMES.find((c) => c.toLowerCase() === key) ?? CITY_ALIASES[key] ?? null;
}

export const CUISINES = ["South Indian", "North Indian", "Chinese", "Biryani", "Street Food", "Healthy", "Desserts", "Seafood"] as const;

export const ORDER_FLOW = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export const ORDER_STATUSES = [...ORDER_FLOW, "CANCELLED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
/** Once the kitchen starts cooking, an order can no longer be cancelled. */
export const CANCELLABLE_STATUSES: readonly OrderStatus[] = ["PLACED", "ACCEPTED"];

export const MAX_ITEM_QUANTITY = 50;
export const MAX_CART_LINES = 40;

export const AGENT_STATES = [
  "IDLE", "SEARCHING", "SELECTING", "CART_MODIFICATION", "PREVIEW_PENDING",
  "AWAITING_CONFIRMATION", "ORDER_PLACED", "TRACKING",
] as const;
export type AgentState = (typeof AGENT_STATES)[number];
