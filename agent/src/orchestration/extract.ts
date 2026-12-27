/** Deterministic intent and constraint extraction for English and Hinglish. */
import { ALLERGEN_PHRASES, CUISINES, IntentSchema, type Intent } from "@twiggy/shared";
import { isExplicitApproval } from "../safety/approval.ts";

export interface Vocabulary { dishes: string[]; /** Which cuisine serves each dish, for sensible alternatives. */ cuisines?: Record<string, string>; restaurants: { id: string; name: string }[] }
export interface Extraction { intent: Intent; refine: "cheaper" | "milder" | "spicier" | "faster" | "other" | null; ordinal: number | null; lift_budget: boolean }

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12,
  ek: 1, do: 2, teen: 3, chaar: 4, char: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
};
const ORDINALS: Record<string, number> = { first: 1, "1st": 1, second: 2, "2nd": 2, third: 3, "3rd": 3, fourth: 4, "4th": 4, fifth: 5, "5th": 5, pehla: 1, pehli: 1, doosra: 2, dusra: 2, doosri: 2, teesra: 3, last: -1 };
const CUISINE_WORDS: [RegExp, (typeof CUISINES)[number]][] = [
  [/\bsouth indian\b/, "South Indian"], [/\bnorth indian\b|\bpunjabi\b/, "North Indian"], [/\b(chinese|indo chinese)\b/, "Chinese"],
  [/\b(street food|chaat|snacks?)\b/, "Street Food"], [/\b(healthy|light|diet food|salads?)\b/, "Healthy"], [/\b(desserts?|sweets?|sweet dish|mithai|meetha)\b/, "Desserts"], [/\bsea ?food\b/, "Seafood"],
];
const SIZE_WORDS = new Set(["special", "combo", "regular", "large", "coastal"]);
export const stem = (w: string) => w.replace(/ies$/, "y").replace(/([^s])s$/, "$1");
const words = (s: string) => s.toLowerCase().replaceAll(/[^a-z0-9₹ ]/g, " ").split(/\s+/).filter(Boolean);

/** Finds allergens only where the user is clearly excluding them. */
export function extractAllergens(text: string): { allergens: string[]; rest: string } {
  let t = ` ${text.toLowerCase().replaceAll(/[-_]/g, " ")} `;
  const found = new Set<string>();
  for (const [phrase, ids] of ALLERGEN_PHRASES) {
    const p = phrase.replaceAll(" ", "\\s+");
    const LIST = "(?:[a-z ]{0,30}?(?:,|\\band\\b|\\bor\\b|&)\\s*){0,4}";
    const patterns = [
      new RegExp(`\\ballerg(?:ic|y|ies)\\s+(?:to|from|is|:)?\\s*${LIST}${p}\\b`), new RegExp(`\\b${p}\\s*(?:free|allergy|allergic|se allergy)\\b`),
      new RegExp(`\\b(?:no|without|avoid|bina|except|can'?t (?:have|eat)|cannot (?:have|eat)|don'?t (?:have|eat))\\s+${LIST}${p}\\b`),
      new RegExp(`\\b${p}\\s+(?:ke )?bina\\b`),
    ];
    for (const re of patterns) if (re.test(t)) ids.forEach((i) => found.add(i));
  }
  // Remove the exclusion clause so "no peanuts" isn't read as a search for peanuts.
  if (found.size) {
    for (const [phrase, ids] of ALLERGEN_PHRASES) if (ids.some((i) => found.has(i))) {
      const p = phrase.replaceAll(" ", "\\s+");
      t = t.replace(new RegExp(`\\b(?:(?:i'?m|i am|main)\\s+)?(?:allerg\\w+(?:\\s+(?:to|from))?|no|without|avoid|bina|and|or)\\s+${p}\\b`, "g"), " ").replace(new RegExp(`\\b${p}\\s*(?:free|allergy|ke bina|bina)\\b`, "g"), " ");
    }
  }
  return { allergens: [...found].sort(), rest: t };
}

export function extract(text: string, vocab: Vocabulary, ctx: { hasCart: boolean; hasCandidates: boolean; awaiting: boolean }): Extraction {
  const { allergens, rest } = extractAllergens(text);
  let t = ` ${rest.replaceAll(/[!.?;]+(?=\s|$)/g, " ").replaceAll(/(\d),(\d{3})/g, "$1$2").replaceAll(/\s+/g, " ").trim()} `;

  // --- numbers with units, removed as they are recognised so they can't be read twice ---
  const take = (re: RegExp): string | undefined => {
    const m = re.exec(t);
    if (m) t = t.replace(m[0], " ");
    return m?.slice(1).find((x) => x !== undefined);
  };
  const eta = take(/(?:in|within|under|less than|by)?\s*(\d{1,3})\s*(?:-\s*)?(?:minutes?|mins?|minat)\b(?:\s*(?:mein|me|ke andar|or less))?/);
  const rating = take(/(?:rat(?:ing|ings|ed)\s*(?:of|above|over|at least|more than)?|above|over)\s*(\d(?:\.\d)?)\s*(?:\+|stars?)?(?=\s|,|$)(?!\d)/) ?? take(/(\d(?:\.\d)?)\s*(?:\+|\+?\s*stars?)(?=\s|$)/);
  const budget = take(/(?:under|below|within|less than|upto|up to|max(?:imum)?|at most|budget(?:\s+(?:is|of|to))?|not more than|cheaper than)\s*(?:₹|rs\.?|inr|rupees)?\s*(\d{2,6})\s*(?:₹|rs\b|rupees|bucks)?/)
    ?? take(/(?:₹|rs\.?)?\s*(\d{2,6})\s*(?:₹|rs|rupees|rupaye|rupay)?\s*(?:ke andar|se kam|tak|ke neeche|max|or less)/) ?? take(/(?:₹|\brs\.?)\s*(\d{2,6})/);

  // --- restaurant ---
  const byName = vocab.restaurants.filter((r) => t.includes(` ${r.name.toLowerCase()} `) || t.includes(` ${r.name.toLowerCase()},`));
  let restaurant = byName.sort((a, b) => b.name.length - a.name.length)[0]?.name ?? null;
  if (restaurant) t = t.replace(restaurant.toLowerCase(), " ");
  else {
    const from = /\b(?:from|at)\s+((?!the same|same|my|there|yesterday|last|home|office|work)[a-z][a-z0-9' ]{2,40}?)(?=,|\s+(?:under|below|within|with|for|and|please|whatever|restaurant)\b|\s*$)/.exec(t);
    if (from) { restaurant = from[1]!.replace(/'s$/, "").trim(); t = t.replace(from[0], " "); }
  }

  // --- diet ---
  let diet: Intent["diet"] = null;
  if (/\bjain\b/.test(t)) diet = "jain";
  else if (/\b(egg+itarian|eggetarian)\b/.test(t)) diet = "eggetarian";
  else if (/\bnon ?veg(etarian)?\b/.test(t)) diet = "nonveg";
  else if (/\b(vegetarian|shakahari|pure veg|veggie|veg (food|lunch|dinner|options?|meal|khana|something|restaurants?)|something veg)\b/.test(t)) diet = "veg";

  // --- spice ---
  let refine: Extraction["refine"] = null;
  let spice: Intent["spice_level"] = null;
  if (/\b(less spicy|milder|kam (teekha|spicy)|less hot)\b/.test(t)) { spice = "low"; refine = "milder"; }
  else if (/\b(more spicy|spicier|hotter|zyada (teekha|spicy))\b/.test(t)) { spice = "high"; refine = "spicier"; }
  else if (/\b(mild|not (too )?spicy|non spicy|no spice|bland|teekha nahi)\b/.test(t)) spice = "low";
  else if (/\b(spicy|teekha|tikha|teekhi|masaledar|extra hot|fiery)\b/.test(t)) spice = "high";
  else if (/\bmedium spic/.test(t)) spice = "medium";
  if (/\b(cheaper|sasta|saste|less expensive|lower price)\b/.test(t)) refine = "cheaper";
  else if (/\b(faster|quicker|jaldi|sooner)\b/.test(t)) refine = "faster";
  else if (!refine && /\b(something else|other options?|anything else|more options?|kuch aur|show more|different)\b/.test(t)) refine = "other";

  const cuisine = CUISINE_WORDS.find(([re]) => re.test(t))?.[1] ?? null;

  // --- quantity and ordinals ---
  const num = Object.keys(NUMBERS).join("|");
  const toNum = (s?: string) => (s === undefined ? null : NUMBERS[s] ?? Number(s));
  const kardo = /(?:quantity\s+)?\b(\d{1,2}|one|two|three|four|five|six|ek|do|teen|chaar|char|paanch)\s+(?:kar|kr)\s*(?:do|dijiye|de)\b/.exec(t)?.[1];
  const ordinal = Object.entries(ORDINALS).find(([w]) => new RegExp(`\\b${w}\\b`).test(t) && !/last (time|week|night|order)/.test(t))?.[1] ?? null;
  // "do" is Hindi for two but English for do, so it only counts next to "kar do" above.
  const eng = num.replace("|do|", "|");
  const quantity = toNum(kardo ?? new RegExp(`\\b(?:make (?:it|that|them)|for|x|quantity(?: to)?|add|order|get(?: me)?|want|need|have)\\s+(\\d{1,2}|${eng})\\b(?!\\s*(?:more|₹|rs|min|star))`).exec(t)?.[1]
    ?? new RegExp(`\\b(\\d{1,2}|${eng})\\s+(?:x\\s+)?(?:plates?|portions?|pieces?|servings?|[a-z]+s\\b)`).exec(t)?.[1]) ;

  // --- dish words, kept only if they exist on real menus ---
  const known = new Set(vocab.dishes.flatMap((d) => words(d).map(stem)).filter((w) => !SIZE_WORDS.has(w) && w.length > 2));
  const list = words(t).map(stem);
  const dishWords = list.filter((w, i) => {
    if (!known.has(w)) return false;
    if (w === "veg") return list[i + 1] !== undefined && known.has(list[i + 1]!) && list[i + 1] !== "veg";
    if (w === "salad" || w === "healthy") return cuisine !== "Healthy" || list.some((x) => known.has(x) && x !== w);
    return !(w === "sweet" || (w === "egg" && diet === "eggetarian"));
  });
  const dish = [...new Set(dishWords)].join(" ") || null;

  const has = (re: RegExp) => re.test(t);
  const food = Boolean(dish || cuisine || spice || diet || budget || eta || allergens.length || restaurant || rating);
  const intent: Intent["intent"] = (() => {
    // Outside a live preview, a bare "yes" can only mean "go on", never "place it".
    if (isExplicitApproval(text) && !/\b(order|place)\b/.test(t)) return ctx.awaiting ? "confirm_order" : ctx.hasCart ? "checkout" : ctx.hasCandidates ? "add_to_cart" : "unclear";
    if (ctx.awaiting && isExplicitApproval(text)) return "confirm_order";
    if (has(/\b(remember|save|update|set|change)\b.*\b(allerg\w*|diet|budget|preference|profile|like|love)\b|\bremember (that )?i\b/)) return "update_preferences";
    if (allergens.length && has(/\b(save|remember|add)\b/) && has(/\b(profile|allerg)/)) return "update_preferences";
    if (has(/\bcancel\b.*\border\b|\border cancel\b/)) return "cancel_order";
    if (has(/\b(where('?s| is)|track|status of|kahan|kaha)\b.*\b(order|food|khana)\b|\btrack\b|\border status\b/)) return "track_order";
    if (has(/\b(previous|past|recent|old|last few) orders?\b|\border history\b|\bmy orders\b/)) return "order_history";
    if (has(/\b(usual|same as (last time|yesterday)|same restaurant as|order again|reorder|last order again|wahi)\b/)) return "reorder_usual";
    if (has(/\b(show|view|see|what'?s in|dikhao)\b.*\bcart\b|\bmy cart\b/) && !has(/\b(add|put|clear|empty|remove)\b/)) return "view_cart";
    if (has(/\b(order )?summary\b/)) return "checkout";
    if (has(/\b(clear|empty)\b.*\bcart\b|\b(remove|delete|take out|hata|hatao|nikal)\b/)) return "remove_item";
    if (has(/\b(replace|swap)\b/) || (ctx.hasCart && has(/\binstead\b/)) || (ctx.hasCart && has(/\bmake (it|that|this) (less|more|milder|spicier|cheaper)/))) return "replace_item";
    if (kardo || has(new RegExp(`\\bmake (it|that|them|this) (\\d{1,2}|${eng})\\b`)) || has(/\b(one|1|ek|two|2) (more|aur)\b|\bincrease\b|\bdecrease\b|\breduce the quantity\b|\bchange the quantity\b/)) return "modify_cart";
    if (ctx.hasCart && budget && has(/\bkeep\b|\btotal\b|\braise\b|\bincrease\b|\bbudget\b/)) return "modify_cart";
    if (has(/\b(check ?out|place (the|my|this) order|proceed to (order|pay))\b/) || (has(/\border (this|it|that|these|now)\b/) && !dish)) return "checkout";
    if (has(/\badd\b|\bdaal do\b|\bput\b.*\bcart\b/)) return "add_to_cart";
    if (has(/\b(find|show|search|suggest|recommend|dikhao|dikha|batao|options?|what('?s| is| are)|any|list|which|looking for)\b/) && (food || refine)) return "find_food";
    if (has(/\b(order|get me|i want|i'?d like|i need|give me|book|mangwa\w*|mangao|chahiye|bring me|i'?ll have|i'?ll take)\b/) && (food || ordinal)) return "order_food";
    if (ordinal && ctx.hasCandidates) return "add_to_cart";
    if (dish && quantity) return "order_food";
    if (food || refine) return "find_food";
    if (has(/^\s*(hi|hello|hey|namaste|thanks|thank you|good (morning|evening|afternoon)|who are you|what can you do|help)\b/)) return "smalltalk";
    return "unclear";
  })();

  const n = (v: string | undefined) => (v === undefined ? null : Number(v));
  return {
    intent: IntentSchema.parse({
      intent, dish_query: dish, restaurant_query: restaurant, cuisine, diet, allergens, max_budget: n(budget), max_eta_minutes: n(eta),
      spice_level: spice, min_rating: rating && Number(rating) <= 5 ? Number(rating) : null, quantity: quantity && quantity >= 1 && quantity <= 50 ? quantity : null,
    }),
    refine, ordinal,
    lift_budget: has(/\b(go over|exceed|ignore|forget|increase|raise|no)\b.*\bbudget\b|\bbudget (doesn'?t matter|is not an issue)\b/),
  };
}
