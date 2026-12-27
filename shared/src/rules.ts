/**
 * Pure dietary and allergen rules. Every layer (search, cart, preview, placement,
 * MCP, agent) calls these; nothing else is allowed to decide what is safe.
 */
import { TRACKED_ALLERGENS, type Diet, type TrackedAllergen, type VegType } from "./constants.ts";

export interface DishFacts {
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
  allergens_known: boolean;
}

const ALLOWED_VEG_TYPES: Record<Diet, readonly VegType[]> = {
  veg: ["veg"], jain: ["veg"], eggetarian: ["veg", "egg"], nonveg: ["veg", "egg", "nonveg"],
};

export function dietAllows(diet: Diet, dish: Pick<DishFacts, "veg_type" | "jain_friendly">): boolean {
  if (!ALLOWED_VEG_TYPES[diet].includes(dish.veg_type)) return false;
  return diet !== "jain" || dish.jain_friendly === true;
}

const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
/** A request may tighten the profile's diet but can never loosen it. */
export function stricterDiet(a: Diet, b?: Diet | null): Diet {
  return b && STRICTNESS[b] > STRICTNESS[a] ? b : a;
}

const ALLERGEN_ALIASES: Record<TrackedAllergen, readonly string[]> = {
  peanut: ["peanuts", "groundnut", "groundnuts", "ground nut", "ground nuts", "moongphali", "mungfali", "mungphali", "monkey nut", "monkey nuts"],
  tree_nut: ["tree nut", "tree nuts", "treenut", "treenuts", "cashew", "cashews", "kaju", "almond", "almonds", "badam", "walnut", "walnuts", "akhrot", "pistachio", "pistachios", "pista", "hazelnut", "hazelnuts", "pecan", "pecans"],
  dairy: ["milk", "lactose", "cheese", "paneer", "butter", "ghee", "curd", "yogurt", "yoghurt", "dahi", "cream", "doodh", "dairy products", "milk products"],
  gluten: ["wheat", "maida", "atta", "rava", "semolina", "suji", "barley", "rye", "celiac", "coeliac"],
  soy: ["soya", "soybean", "soybeans", "soya bean", "soya beans", "soy sauce", "tofu"],
  egg: ["eggs", "anda", "ande"],
  shellfish: ["shell fish", "crustacean", "crustaceans", "prawn", "prawns", "shrimp", "shrimps", "crab", "crabs", "lobster", "lobsters", "jhinga"],
};
/** Words that cover more than one tracked allergen. */
const BROAD_ALIASES: Record<string, readonly string[]> = {
  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"], "all nuts": ["peanut", "tree_nut"],
  seafood: ["shellfish", "fish"], "sea food": ["shellfish", "fish"],
};
const ALIAS_LOOKUP = new Map<string, string[]>();
for (const id of TRACKED_ALLERGENS) {
  ALIAS_LOOKUP.set(id, [id]);
  ALIAS_LOOKUP.set(id.replaceAll("_", " "), [id]);
  for (const alias of ALLERGEN_ALIASES[id]) ALIAS_LOOKUP.set(alias, [id]);
}
for (const [alias, ids] of Object.entries(BROAD_ALIASES)) ALIAS_LOOKUP.set(alias, [...ids]);

const clean = (s: string) => s.trim().toLowerCase().replaceAll(/[_-]+/g, " ").replaceAll(/\s+/g, " ");

/** Maps free-text allergens to canonical ids. Unknown ones are kept, not dropped. */
export function normalizeAllergens(input: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const key = clean(raw).replace(/^(no|without) /, "").replace(/ (allergy|allergies|free)$/, "");
    if (!key || key === "none") continue;
    for (const id of ALIAS_LOOKUP.get(key) ?? [key.replaceAll(" ", "_")]) out.add(id);
  }
  return [...out].sort();
}

export const isTrackedAllergen = (a: string): a is TrackedAllergen =>
  (TRACKED_ALLERGENS as readonly string[]).includes(a);

/** Every phrase that maps to an allergen, longest first, for text scanning. */
export const ALLERGEN_PHRASES: readonly (readonly [string, readonly string[]])[] =
  [...ALIAS_LOOKUP.entries()].sort((a, b) => b[0].length - a[0].length);

export interface AllergenVerdict {
  /** contains: blocked. unknown: blocked because data is missing. unverified: allowed with a warning. */
  status: "clear" | "contains" | "unknown" | "unverified";
  matched: string[];
  unverified: string[];
}

export function checkAllergens(userAllergens: readonly string[], dish: DishFacts): AllergenVerdict {
  const wanted = normalizeAllergens(userAllergens);
  if (wanted.length === 0) return { status: "clear", matched: [], unverified: [] };
  if (!dish.allergens_known) return { status: "unknown", matched: [], unverified: wanted };

  const listed = new Set(normalizeAllergens(dish.allergens));
  const name = ` ${clean(dish.name).replaceAll(/[^a-z ]/g, " ")} `;
  // A dish name can only ever add risk, never remove it.
  const namedInTitle = (id: string) => {
    const words = isTrackedAllergen(id) ? [id.replaceAll("_", " "), ...ALLERGEN_ALIASES[id]] : [id.replaceAll("_", " ")];
    return words.some((w) => name.includes(` ${w} `));
  };
  const matched = wanted.filter((a) => listed.has(a) || namedInTitle(a));
  const unverified = wanted.filter((a) => !isTrackedAllergen(a) && !matched.includes(a));
  if (matched.length) return { status: "contains", matched, unverified };
  return { status: unverified.length ? "unverified" : "clear", matched, unverified };
}

export interface EaterProfile { diet: Diet; allergens: string[] }
export interface DishViolation { code: "DIET_VIOLATION" | "ALLERGEN_VIOLATION" | "ALLERGEN_UNKNOWN"; message: string }

const DIET_LABEL: Record<Diet, string> = { veg: "vegetarian", nonveg: "non-vegetarian", jain: "Jain", eggetarian: "eggetarian" };
export const dietLabel = (d: Diet) => DIET_LABEL[d];
export const allergenLabel = (a: string) => a.replaceAll("_", " ");

/** The single gate for "may this person be served this dish?" */
export function validateDishFor(eater: EaterProfile, dish: DishFacts): { violations: DishViolation[]; warnings: string[] } {
  const violations: DishViolation[] = [];
  const warnings: string[] = [];
  if (!dietAllows(eater.diet, dish)) {
    violations.push({ code: "DIET_VIOLATION", message: `${dish.name} is not marked as suitable for a ${dietLabel(eater.diet)} diet.` });
  }
  const verdict = checkAllergens(eater.allergens, dish);
  if (verdict.status === "contains") {
    violations.push({ code: "ALLERGEN_VIOLATION", message: `${dish.name} lists ${verdict.matched.map(allergenLabel).join(", ")}, which is on the allergy list.` });
  } else if (verdict.status === "unknown") {
    violations.push({ code: "ALLERGEN_UNKNOWN", message: `${dish.name} has no allergen information, so it can't be checked against the allergy list.` });
  }
  if (verdict.unverified.length && verdict.status !== "unknown") {
    warnings.push(`${dish.name}: the menu data does not track ${verdict.unverified.map(allergenLabel).join(", ")}, so this can't be verified. Check with the restaurant.`);
  }
  return { violations, warnings };
}
