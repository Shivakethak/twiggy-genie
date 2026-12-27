/**
 * A model-free provider. It plans with ordinary code over the same tools, guards and
 * state machine as Claude, so the product works without an API key and the test
 * suite is repeatable. It understands common phrasing, not open conversation.
 */
import { allergenLabel, dietLabel, type CartItem } from "@twiggy/shared";
import { stem } from "../orchestration/extract.ts";
import type { SeenDish } from "../memory/memory.ts";
import type { ToolOutcome } from "../tools/executor.ts";
import { emptyUsage, type AgentProvider, type Step, type TurnContext, type TurnSession } from "./types.ts";

type Call = { name: string; input: Record<string, unknown> };
type Plan = Generator<Call, string, ToolOutcome>;
interface SearchDish { id: string; name: string; price: number; spice: number | null; eta_min: number | null; lists_allergens: string[]; type: string; why: string[]; rating: number | null }
interface SearchData { total_dishes: number; notes: string[]; results: { id: string; name: string; cuisine: string; dishes: SearchDish[] }[] }
interface CartData { restaurant: string | null; restaurant_id: string | null; total: number; over_budget_by: number; items: { dish_id: string; name: string; quantity: number; unit_price: number }[] }
interface PreviewData { restaurant: string; items: { name: string; quantity: number }[]; total: number; delivery_address: string; eta_min: number; over_budget_by: number; warnings: string[]; needs_second_approval: boolean }
interface OrderData { id: string; status: string; restaurant: string; total: number; estimated_delivery: string; can_cancel: boolean }
type Pick = SearchDish & { restaurant: string; restaurant_id: string };

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
/** Tool errors carry advice for a model ("Ask the user..."); people should only see the facts. */
const err = (o: ToolOutcome) => {
  const text = ((o.data as { error?: { message: string } }).error?.message ?? o.summary).replaceAll(/\s*\b(Ask|Offer|Leave|Look it up|Show it)\b[^.]*\./g, "").trim();
  return o.code === "BUDGET_EXCEEDED" ? `${text} You can raise your budget or ask for something cheaper.` : text;
};
const listItems = (items: { name: string; quantity: number }[]) => items.map((i) => `${i.quantity} x ${i.name}`).join(", ");
const SPICE_MIN = { low: undefined, medium: 2, high: 4 } as const;
const SPICE_MAX = { low: 1, medium: 3, high: undefined } as const;

export class RulesProvider implements AgentProvider {
  readonly name = "rules" as const;
  readonly model = null;
  startTurn(ctx: TurnContext): TurnSession {
    const plan = planTurn(ctx);
    let n = 0;
    return {
      usage: emptyUsage(),
      async next(results, onText): Promise<Step> {
        const step = results ? plan.next(results[0]!) : plan.next(undefined as never);
        if (!step.done) return { text: "", calls: [{ id: `call_${++n}`, name: step.value.name, input: step.value.input }] };
        for (const part of step.value.match(/\S+\s*/g) ?? []) onText(part);
        return { text: step.value, calls: [] };
      },
    };
  }
}

function* planTurn(ctx: TurnContext): Plan {
  const { extraction: x, cart, memory: m } = ctx;
  const i = x.intent;
  switch (i.intent) {
    case "confirm_order": return yield* place();
    case "decline_order": return "No problem, I haven't placed anything. Your cart is still here. What would you like to change?";
    case "smalltalk": return /thank/i.test(ctx.text) ? "You're welcome. Enjoy your food!" : `Hi ${ctx.profile.name.split(" ")[0]}! Tell me what you feel like, with a budget or a time limit if you have one. For example: "something spicy under ₹300 in 30 minutes".`;
    case "track_order": return yield* track();
    case "cancel_order": {
      const r = yield { name: "cancel_order", input: {} };
      return r.ok ? `${r.summary} Nothing more to do.` : err(r);
    }
    case "order_history": {
      const r = yield { name: "get_order_history", input: {} };
      const { recent_orders } = r.data as { recent_orders: OrderData[] };
      return recent_orders.length ? `Here are your last ${recent_orders.length === 1 ? "order" : `${recent_orders.length} orders`}. Say "order my usual" to repeat a favourite.` : "You haven't ordered yet. Tell me what you're craving and we'll fix that.";
    }
    case "reorder_usual": return yield* usual(ctx);
    case "update_preferences": return yield* savePreference(ctx);
    case "view_cart": {
      const r = yield { name: "view_cart", input: {} };
      const c = r.data as CartData;
      return c.items.length ? `You have ${listItems(c.items)} from ${c.restaurant}. The total is **${rupees(c.total)}**. Shall I prepare the order?` : "Your cart is empty. What are you in the mood for?";
    }
    case "checkout":
      if (!cart.items.length) return m.candidates.length ? "Your cart is empty. Which of these dishes should I add?" : "Your cart is empty. What would you like to order?";
      return yield* preview();
    case "remove_item": return yield* removeItem(ctx);
    case "modify_cart": return yield* modify(ctx);
    case "replace_item": return yield* replace(ctx);
    case "add_to_cart":
    case "order_food": return yield* orderFood(ctx);
    case "find_food": return yield* find(ctx);
    default:
      if (ctx.approved || !m.candidates.length) return cart.items.length ? "Would you like to change something in your cart, or order what's there?" : "Happy to help. What kind of food do you feel like: something spicy, a light meal, biryani, or dessert?";
      return "Which dish would you like? You can say \"the first one\", or tell me what to change.";
  }
}

// ---------- ordering ----------
function* place(): Plan {
  const r = yield { name: "place_order", input: {} };
  if (!r.ok) return `I couldn't place that order. ${err(r)}`;
  const d = r.data as { status?: string; preview?: PreviewData } & OrderData;
  if (d.status === "additional_confirmation_required") return `One more check, because this is a large order: the total is **${rupees(d.preview!.total)}**. It isn't placed yet. Do you want to go ahead at this amount?`;
  return `Your order from ${d.restaurant} is placed. The total is **${rupees(d.total)}** and the order id is ${d.id.slice(0, 8)}. I'll keep the status here up to date.`;
}
function* preview(lead = ""): Plan {
  const r = yield { name: "preview_order", input: {} };
  if (!r.ok) return `${lead}${err(r)}`;
  const p = r.data as PreviewData;
  const extra = p.warnings.filter((w) => !w.includes("second confirmation"));
  return `${lead}Here's your order from ${p.restaurant}: ${listItems(p.items)}. The total is **${rupees(p.total)}**, going to ${p.delivery_address}, in about ${p.eta_min} minutes.${extra.length ? ` Please note: ${extra.join(" ")}` : ""}${p.needs_second_approval ? " It's a large order, so I'll ask you twice." : ""} Shall I place it?`;
}
function* track(): Plan {
  const r = yield { name: "track_order", input: {} };
  if (!r.ok) return err(r);
  const o = r.data as OrderData;
  const line: Record<string, string> = {
    PLACED: "is placed and waiting for the restaurant to accept it", ACCEPTED: "was accepted by the restaurant", PREPARING: "is being prepared",
    OUT_FOR_DELIVERY: "is on its way", DELIVERED: "was delivered", CANCELLED: "was cancelled",
  };
  return `Your order from ${o.restaurant} ${line[o.status]}.${o.can_cancel ? " You can still cancel it." : ""}`;
}

// ---------- discovery ----------
function searchInput(ctx: TurnContext): Record<string, unknown> {
  const c = ctx.memory.constraints;
  return {
    query: c.dish_query ?? undefined, cuisine: c.dish_query ? undefined : c.cuisine ?? undefined, diet: c.diet ?? undefined,
    spice_level: c.spice_level ? SPICE_MIN[c.spice_level] : undefined, max_spice_level: c.spice_level ? SPICE_MAX[c.spice_level] : undefined,
    max_price: c.max_budget === null ? undefined : Math.floor(c.max_budget / (c.quantity ?? 1)), max_eta_minutes: c.max_eta_minutes ?? undefined, min_rating: c.min_rating ?? undefined,
  };
}
const flatten = (d: SearchData): Pick[] => d.results.flatMap((r) => r.dishes.map((x) => ({ ...x, restaurant: r.name, restaurant_id: r.id })));
/** Best dish per restaurant first, so choices are varied. */
function shortlist(d: SearchData, n = 4): Pick[] {
  const first = d.results.flatMap((r) => (r.dishes[0] ? [{ ...r.dishes[0], restaurant: r.name, restaurant_id: r.id }] : []));
  const rest = flatten(d).filter((x) => !first.some((f) => f.id === x.id));
  return [...first, ...rest].slice(0, n);
}

/** Searches, then relaxes one limit at a time, always saying which one. */
function* discover(ctx: TurnContext, override: Record<string, unknown> = {}): Generator<Call, { data: SearchData; note: string }, ToolOutcome> {
  const base = { ...searchInput(ctx), ...override };
  const run = function* (input: Record<string, unknown>): Generator<Call, SearchData, ToolOutcome> {
    const r = yield { name: "search_restaurants", input: JSON.parse(JSON.stringify(input)) as Record<string, unknown> };
    return r.ok ? (r.data as SearchData) : { total_dishes: 0, notes: [err(r)], results: [] };
  };
  const hit = yield* run(base);
  if (hit.total_dishes) return { data: hit, note: "" };
  if (hit.notes.some((n) => n.includes("open right now"))) return { data: hit, note: hit.notes.join(" ") };
  const allergy = hit.notes.some((n) => n.includes("because of allergies"));
  const wanted = String(base.query ?? base.cuisine ?? "that");
  const why = allergy ? `Every ${wanted} option I found lists something on your allergy list, so I left them out.` : null;
  const attempts: [string, Record<string, unknown>][] = [];
  if (base.query && base.cuisine === undefined && ctx.memory.constraints.cuisine) attempts.push([`I couldn't find ${wanted}.`, { ...base, query: undefined, cuisine: ctx.memory.constraints.cuisine }]);
  if (base.max_eta_minutes) attempts.push([`Nothing matches within ${String(base.max_eta_minutes)} minutes, so these take longer.`, { ...base, max_eta_minutes: undefined, sort_by: "eta" }]);
  if (base.spice_level || base.max_spice_level) attempts.push(["I couldn't match the spice level, so these are the closest.", { ...base, spice_level: undefined, max_spice_level: undefined }]);
  const missing = why ?? `I couldn't find ${wanted} that fits your ${dietLabel(ctx.memory.constraints.diet ?? ctx.profile.diet)} preference${ctx.memory.constraints.max_budget ? " and budget" : ""}.`;
  if (base.query) {
    // Closest first: a dish sharing a word, then the same cuisine.
    const terms = String(base.query).split(" ");
    if (terms.length > 1) for (const term of terms.filter((w) => w !== "veg" && w !== "masala")) attempts.push([missing, { ...base, query: term }]);
    const like = Object.entries(ctx.vocabulary.cuisines ?? {}).find(([name]) => matching([{ name }], String(base.query)).length)?.[1];
    if (like) attempts.push([missing, { ...base, query: undefined, cuisine: like }]);
  }
  if (base.query || base.cuisine) attempts.push([missing, { ...base, query: undefined, cuisine: undefined, spice_level: undefined, max_spice_level: undefined }]);
  for (const [note, input] of attempts) {
    // The executor re-applies the time limit, so relaxing it needs the constraint lifted too.
    if ("max_eta_minutes" in base && input.max_eta_minutes === undefined) ctx.memory.constraints.max_eta_minutes = null;
    const data = yield* run(input);
    // Pudding isn't a substitute for dinner.
    if (base.cuisine !== "Desserts" && data.results.some((r) => r.cuisine !== "Desserts")) data.results = data.results.filter((r) => r.cuisine !== "Desserts");
    if (data.total_dishes) return { data, note: `${note} ` };
  }
  return { data: hit, note: "" };
}

function* find(ctx: TurnContext): Plan {
  const { extraction: x, memory: m, cart } = ctx;
  const override: Record<string, unknown> = {};
  const current: (SeenDish | CartItem)[] = m.candidates.length ? m.candidates : cart.items;
  if (x.refine === "cheaper" && current.length) {
    override.max_price = Math.max(1, Math.min(...current.map((c) => ("price" in c ? c.price : c.unit_price))) - 1);
    override.sort_by = "price";
  }
  if (x.refine === "faster") override.sort_by = "eta";
  if (x.refine === "milder" && current.length) override.max_spice_level = Math.max(0, Math.min(...current.map((c) => c.spice_level ?? 1)) - 1);

  const place = yield* chosenRestaurant(ctx);
  if (place.kind === "found") return yield* fromMenu(ctx, place.id, place.name);
  const { data, note } = yield* discover(ctx, override);
  const shown = new Set(m.candidates.map((c) => c.id));
  let picks = shortlist(data, 8);
  if (x.refine === "other") picks = picks.filter((p) => !shown.has(p.id));
  picks = picks.slice(0, 4);
  if (!picks.length) return `${place.kind === "missing" ? `I couldn't find a restaurant called ${place.name}. ` : ""}${x.refine === "cheaper" ? "Those are already the cheapest matches I can find." : nothing(ctx, data)}`;
  yield { name: "show_recommendations", input: { dish_ids: picks.map((p) => p.id) } };
  return `${place.kind === "missing" ? `I couldn't find a restaurant called ${place.name} in ${ctx.profile.city}. ` : ""}${note}${describe(picks[0]!)} ${picks.length > 1 ? "Tell me which one to add, or what to change." : "Shall I add it to your cart?"}`;
}
function describe(p: Pick): string {
  const why = p.why.filter((w) => !w.startsWith("₹")).slice(0, 2).map((w) => w.charAt(0).toLowerCase() + w.slice(1));
  return `My top pick is **${p.name}** from ${p.restaurant} at ${rupees(p.price)}${p.eta_min ? `, about ${p.eta_min} minutes away` : ""}${why.length ? ` (${why.join(", ")})` : ""}.`;
}
function nothing(ctx: TurnContext, data: SearchData): string {
  const closed = data.notes.find((n) => n.includes("open right now"));
  if (closed) return `${closed} Try again during opening hours.`;
  const c = ctx.memory.constraints;
  const limits = [c.max_budget && `under ${rupees(c.max_budget)}`, c.max_eta_minutes && `within ${c.max_eta_minutes} minutes`, `for a ${dietLabel(c.diet ?? ctx.profile.diet)} diet`].filter(Boolean).join(", ");
  return `I couldn't find anything ${limits}. Would you like to raise the budget or allow more time?`;
}

function* chosenRestaurant(ctx: TurnContext): Generator<Call, { kind: "none" } | { kind: "missing"; name: string } | { kind: "found"; id: string; name: string }, ToolOutcome> {
  const q = ctx.extraction.intent.restaurant_query;
  if (!q) return { kind: "none" };
  const low = q.toLowerCase();
  const hit = ctx.vocabulary.restaurants.find((r) => r.name.toLowerCase() === low) ?? ctx.vocabulary.restaurants.find((r) => r.name.toLowerCase().startsWith(`${low} `));
  return hit ? { kind: "found", ...hit } : { kind: "missing", name: q };
}
function* fromMenu(ctx: TurnContext, id: string, name: string): Plan {
  const c = ctx.memory.constraints;
  const r = yield { name: "get_menu", input: { restaurant_id: id, ...(c.max_budget ? { max_price: c.max_budget } : {}) } };
  if (!r.ok) return err(r);
  const { dishes, notes } = r.data as { dishes: SearchDish[]; notes: string[] };
  if (notes.length) return `${notes.join(" ")} Shall I look elsewhere?`;
  const picks = matching(dishes, c.dish_query).sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0)).slice(0, 4);
  if (!picks.length) return `Nothing at ${name} fits your preferences${c.dish_query ? ` for ${c.dish_query}` : ""}. Shall I look elsewhere?`;
  yield { name: "show_recommendations", input: { dish_ids: picks.map((p) => p.id) } };
  return `These are the best-rated dishes at ${name} that fit your profile. ${describe({ ...picks[0]!, restaurant: name, restaurant_id: id })} Which one should I add?`;
}
function matching<T extends { name: string }>(dishes: T[], query: string | null): T[] {
  if (!query) return [...dishes];
  const want = query.split(" ").map(stem);
  return dishes.filter((d) => { const have = d.name.toLowerCase().split(/[^a-z0-9]+/).map(stem); return want.every((w) => have.includes(w)); });
}

// ---------- cart ----------
function* orderFood(ctx: TurnContext): Plan {
  const { extraction: x, memory: m, cart, profile } = ctx;
  const i = x.intent;
  // "Ten paneer biryanis", then "add the first one" still means ten.
  const quantity = i.quantity ?? (m.candidates.length ? m.constraints.quantity : null) ?? 1;
  const wantsOrder = i.intent === "order_food";

  // A dish already on screen: "the second one", "add the rasmalai", or a bare "yes".
  let target: { id: string; name: string } | null = null;
  if (x.ordinal && m.candidates.length) target = (x.ordinal === -1 ? m.candidates.at(-1) : m.candidates[x.ordinal - 1]) ?? null;
  if (!target && i.dish_query && !i.restaurant_query) target = matching(m.candidates, i.dish_query)[0] ?? null;
  const pointing = !i.dish_query && !i.cuisine && !i.spice_level && !i.restaurant_query && !i.max_budget && !i.diet && !i.max_eta_minutes && !i.min_rating && !i.allergens.length;
  if (!target && pointing) {
    if (m.candidates.length === 1 || (m.candidates.length && ctx.approved)) target = m.candidates[0]!;
    else if (m.candidates.length) return "Which one would you like? You can say \"the first one\" or use the dish name.";
    else return cart.items.length ? "What would you like to add?" : "What would you like to order? A dish, a cuisine or a budget is enough to start.";
  }

  let lead = "";
  if (!target) {
    const place = yield* chosenRestaurant(ctx);
    if (place.kind === "found") {
      const r = yield { name: "get_menu", input: { restaurant_id: place.id, ...(m.constraints.max_budget ? { max_price: Math.floor(m.constraints.max_budget / quantity) } : {}) } };
      if (!r.ok) return err(r);
      const { dishes, notes } = r.data as { dishes: SearchDish[]; notes: string[] };
      if (notes.length) return `${notes.join(" ")} Shall I look elsewhere?`;
      const best = matching(dishes, i.dish_query).sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))[0];
      if (!best) return `Nothing at ${place.name} fits${i.dish_query ? ` "${i.dish_query}" and` : ""} your preferences. Shall I look elsewhere?`;
      target = best;
    } else {
      if (place.kind === "missing") {
        const alt = yield* find(ctx);
        return alt;
      }
      // Stay with the cart's restaurant when it can serve this too.
      const { data, note } = yield* discover(ctx);
      const all = shortlist(data, 50);
      if (!all.length) return nothing(ctx, data);
      if (note) {
        const picks = all.slice(0, 4);
        yield { name: "show_recommendations", input: { dish_ids: picks.map((p) => p.id) } };
        return `${note}${describe(picks[0]!)} Would you like one of these instead?`;
      }
      const best = flatten(data).find((d) => d.restaurant_id === cart.restaurant?.id) ?? all[0]!;
      yield { name: "show_recommendations", input: { dish_ids: [best, ...all.filter((p) => p.id !== best.id)].slice(0, 3).map((p) => p.id) } };
      target = best;
      lead = `${describe(best)} `;
    }
  }

  const r = yield { name: "add_to_cart", input: { dish_id: target.id, quantity } };
  if (!r.ok) {
    if (r.code === "CART_RESTAURANT_CONFLICT") {
      if (/\b(new cart|replace|clear|switch|start)\b/i.test(ctx.text)) {
        const again = yield { name: "add_to_cart", input: { dish_id: target.id, quantity, replace_cart: true } };
        if (again.ok) return wantsOrder ? yield* preview(lead) : added(target.name, quantity, again);
      }
      return `${err(r)} Say "start a new cart with ${target.name}" and I'll switch.`;
    }
    return err(r);
  }
  // Chat-only allergies aren't in the profile, so offer to keep them.
  const unsaved = m.constraints.allergens.filter((a) => !profile.allergens.includes(a));
  const tip = unsaved.length ? ` I'm avoiding ${unsaved.map(allergenLabel).join(", ")} for this chat. Say "save my allergy" to keep it in your profile.` : "";
  return (wantsOrder ? yield* preview(lead) : added(target.name, quantity, r)) + tip;
}
function added(name: string, quantity: number, r: ToolOutcome): string {
  const c = (r.data as { cart: CartData }).cart;
  return `Added ${quantity} x **${name}**. Your total is ${rupees(c.total)}.${c.over_budget_by ? ` That's ${rupees(c.over_budget_by)} over your usual budget.` : ""} Anything else, or shall I prepare the order?`;
}

function targetItem(ctx: TurnContext): CartItem | null {
  const { cart, extraction: x } = ctx;
  if (x.ordinal) return (x.ordinal === -1 ? cart.items.at(-1) : cart.items[x.ordinal - 1]) ?? null;
  const said = new Set(ctx.text.toLowerCase().split(/[^a-z0-9]+/).map(stem));
  const scored = cart.items.map((i) => ({ i, n: i.name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && said.has(stem(w))).length })).sort((a, b) => b.n - a.n);
  if (scored[0]?.n) return scored[0].i;
  // "it" and "that" mean the most recently added item.
  return cart.items.length === 1 || /\b(it|that|this|iska|isko|usko)\b/i.test(ctx.text) ? cart.items.at(-1) ?? null : null;
}
const which = (ctx: TurnContext) => `Which one do you mean? Your cart has ${listItems(ctx.cart.items)}.`;

function* modify(ctx: TurnContext): Plan {
  const { cart, extraction: x, memory: m } = ctx;
  if (!cart.items.length) return m.candidates.length ? "Your cart is empty. Which of these dishes should I add, and how many?" : "I'd be glad to, but your cart is empty. Which dish would you like?";
  if (x.intent.max_budget && !x.intent.quantity) {
    const limit = x.intent.max_budget;
    return cart.total <= limit ? `Your total is ${rupees(cart.total)}, so you're within ${rupees(limit)}. I'll hold to that limit.` : `Your total is ${rupees(cart.total)}, which is ${rupees(cart.total - limit)} over ${rupees(limit)}. Should I remove something or look for a cheaper swap?`;
  }
  const item = targetItem(ctx);
  if (!item) return which(ctx);
  const more = /\b(more|aur|increase)\b/i.test(ctx.text);
  const step = x.intent.quantity ?? (Number(/\b(\d{1,2}) more\b/.exec(ctx.text)?.[1]) || (/\btwo more\b/i.test(ctx.text) ? 2 : 1));
  const quantity = more ? item.quantity + step : /\b(decrease|reduce)\b/i.test(ctx.text) ? Math.max(0, item.quantity - 1) : x.intent.quantity;
  if (!quantity) return `How many of ${item.name} would you like?`;
  const r = yield { name: "update_cart_item", input: { dish_id: item.dish_id, quantity } };
  if (!r.ok) return err(r);
  const c = (r.data as { cart: CartData }).cart;
  return `Done, that's ${quantity} x **${item.name}**. Your total is now ${rupees(c.total)}.${c.over_budget_by ? ` That's ${rupees(c.over_budget_by)} over your usual budget.` : ""} Shall I prepare the order?`;
}
function* removeItem(ctx: TurnContext): Plan {
  if (!ctx.cart.items.length) return "Your cart is already empty.";
  if (/\b(clear|empty|everything|all|sab)\b/i.test(ctx.text)) { const r = yield { name: "clear_cart", input: {} }; return r.ok ? "Your cart is empty now. What would you like instead?" : err(r); }
  const item = targetItem(ctx);
  if (!item) return `I don't see that in your cart. It has ${listItems(ctx.cart.items)}.`;
  const r = yield { name: "update_cart_item", input: { dish_id: item.dish_id, quantity: 0 } };
  if (!r.ok) return err(r);
  const c = (r.data as { cart: CartData }).cart;
  return `Removed ${item.name}. ${c.items.length ? `Your total is now ${rupees(c.total)}.` : "Your cart is empty now."}`;
}
function* replace(ctx: TurnContext): Plan {
  const { cart, extraction: x, memory: m } = ctx;
  if (!cart.items.length) return m.candidates.length ? yield* find(ctx) : "Your cart is empty, so there's nothing to replace yet. What would you like?";
  // In "replace X with Y", only X identifies the item to swap out.
  const [before, after = ""] = ctx.text.split(/\bwith\b/i) as [string, string?];
  const item = targetItem({ ...ctx, text: before });
  if (!item) return which(ctx);
  const r = yield { name: "get_menu", input: { restaurant_id: cart.restaurant!.id } };
  if (!r.ok) return err(r);
  const menu = (r.data as { dishes: SearchDish[] }).dishes.filter((d) => d.id !== item.dish_id && !cart.items.some((c) => c.dish_id === d.id));
  const spice = item.spice_level ?? 3;
  const base = (n: string) => n.replace(/ \((Special|Combo|Regular|Large)\)$/i, "");
  const names = [...new Set(ctx.vocabulary.dishes.map(base))].sort((a, b) => b.length - a.length);
  const wanted = names.find((n) => after.toLowerCase().includes(n.toLowerCase())) ?? (after ? x.intent.dish_query && matching(menu, x.intent.dish_query).length ? x.intent.dish_query : null : null);
  let options = wanted ? matching(menu, wanted.toLowerCase()) : menu.filter((d) => base(d.name) !== base(item.name) || x.refine === "cheaper" || x.refine === "milder");
  if (x.refine === "milder") options = options.filter((d) => (d.spice ?? 5) < spice);
  if (x.refine === "spicier") options = options.filter((d) => (d.spice ?? 0) > spice);
  if (x.refine === "cheaper") options = options.filter((d) => d.price < item.unit_price);
  const limit = m.constraints.max_budget;
  if (limit !== null) options = options.filter((d) => cart.total - item.subtotal + d.price * item.quantity <= limit);
  const best = options.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))[0];
  if (!best) return `I couldn't find a ${x.refine === "milder" ? "milder" : x.refine === "cheaper" ? "cheaper" : "suitable"} swap for ${item.name} at ${cart.restaurant!.name}. Should I look at other restaurants?`;
  // Remove first so a budget limit applies to the final cart; put it back if the add fails.
  const gone = yield { name: "update_cart_item", input: { dish_id: item.dish_id, quantity: 0 } };
  if (!gone.ok) return err(gone);
  const add = yield { name: "add_to_cart", input: { dish_id: best.id, quantity: item.quantity } };
  if (!add.ok) { yield { name: "add_to_cart", input: { dish_id: item.dish_id, quantity: item.quantity } }; return `I kept ${item.name}. ${err(add)}`; }
  const c = (add.data as { cart: CartData }).cart;
  return `Swapped ${item.name} for **${best.name}** (spice ${best.spice ?? "not listed"} of 5, ${rupees(best.price)}). Your total is now ${rupees(c.total)}. Shall I prepare the order?`;
}

// ---------- memory ----------
function* usual(ctx: TurnContext): Plan {
  const r = yield { name: "get_order_history", input: {} };
  const { recent_orders, taste } = r.data as { recent_orders: (OrderData & { restaurant_id: string; items: { dish_id: string; name: string; quantity: number }[] })[]; taste: { frequent_dishes: { dish_id: string; name: string; restaurant_name: string; times: number }[] } };
  if (!recent_orders.length) return "You haven't ordered anything yet, so I don't know your usual. What do you feel like today?";
  const q = ctx.extraction.intent.restaurant_query?.toLowerCase();
  const again = /\b(yesterday|last|again|same|wahi)\b/i.test(ctx.text) && !q;
  let picks: { dish_id: string; name: string; quantity: number }[];
  if (again) picks = recent_orders.find((o) => o.status !== "CANCELLED")?.items ?? [];
  else picks = taste.frequent_dishes.filter((d) => !q || d.restaurant_name.toLowerCase().includes(q)).slice(0, 1).map((d) => ({ dish_id: d.dish_id, name: d.name, quantity: ctx.extraction.intent.quantity ?? 1 }));
  if (!picks.length) return q ? `You haven't ordered from ${ctx.extraction.intent.restaurant_query} before. Would you like me to search for it?` : "I couldn't find an earlier order to repeat. What would you like?";
  const problems: string[] = [];
  for (const p of picks) {
    const a = yield { name: "add_to_cart", input: { dish_id: p.dish_id, quantity: p.quantity } };
    if (!a.ok) problems.push(a.code === "UNKNOWN_DISH" ? `${p.name} isn't available for your current preferences.` : err(a));
  }
  if (problems.length === picks.length) return `I couldn't add your usual. ${problems[0]}`;
  return yield* preview(problems.length ? `${problems.join(" ")} ` : `Your usual, ${picks.map((p) => p.name).join(" and ")}. `);
}
function* savePreference(ctx: TurnContext): Plan {
  const i = ctx.extraction.intent;
  const add = i.allergens.length ? i.allergens : /allerg/i.test(ctx.text) ? ctx.memory.constraints.allergens : [];
  const input = { ...(add.length ? { add_allergens: add } : {}), ...(i.diet ? { diet: i.diet } : {}), ...(i.max_budget ? { default_budget: Math.round(i.max_budget) } : {}) };
  if (!Object.keys(input).length) return "What should I remember? I can save a diet, an allergy or a default budget. Favourite cuisines are on the Preferences page.";
  const r = yield { name: "update_profile", input };
  if (!r.ok) return err(r);
  const p = r.data as { diet: "veg"; allergens: string[]; default_budget: number | null };
  return `Saved. Your profile now says ${dietLabel(p.diet)}${p.allergens.length ? `, avoiding ${p.allergens.map(allergenLabel).join(", ")}` : ""}${p.default_budget ? `, with a budget of ${rupees(p.default_budget)}` : ""}.`;
}
