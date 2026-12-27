import { describe, expect, it } from "vitest";
import { addressCameFromUser, applyConstraints, extract, isDecline, isExplicitApproval, loadMemory, mergeIntent, transition, IllegalTransition, type Vocabulary } from "@twiggy/agent";
import type { Intent } from "@twiggy/shared";
import dishes from "../../data/dishes.json" with { type: "json" };
import restaurants from "../../data/restaurants.json" with { type: "json" };

const vocab: Vocabulary = { dishes: [...new Set((dishes as { name: string }[]).map((d) => d.name))], restaurants: restaurants as { id: string; name: string }[] };
const X = (t: string, ctx: Partial<{ hasCart: boolean; hasCandidates: boolean; awaiting: boolean }> = {}) => extract(t, vocab, { hasCart: false, hasCandidates: false, awaiting: false, ...ctx });

describe("explicit approval", () => {
  it.each(["yes", "Yes, place the order", "yes please!", "confirm", "go ahead", "haan, order kar do", "ok place it", "Place my order"])("accepts %j", (t) => expect(isExplicitApproval(t)).toBe(true));
  it.each(["", "yes?", "no", "yes but make it two", "yes, make it two", "maybe", "don't place the order", "is it spicy", "order something spicy", "yes, remove the drink", "place an order for biryani", "yes and add a dessert", "nahi", "confirm the address first", "what happens if I say yes"])("rejects %j", (t) => expect(isExplicitApproval(t)).toBe(false));
  it("recognises a decline", () => { expect(isDecline("not now")).toBe(true); expect(isDecline("no, cancel that")).toBe(true); expect(isDecline("yes")).toBe(false); });
});

describe("state machine", () => {
  it("only reaches AWAITING_CONFIRMATION through a preview", () => {
    expect(transition("PREVIEW_PENDING", "PREVIEW_READY")).toBe("AWAITING_CONFIRMATION");
    for (const s of ["IDLE", "SEARCHING", "SELECTING", "CART_MODIFICATION", "ORDER_PLACED", "TRACKING"] as const) expect(() => transition(s, "PREVIEW_READY")).toThrow(IllegalTransition);
  });
  it("only places an order from AWAITING_CONFIRMATION", () => {
    expect(transition("AWAITING_CONFIRMATION", "ORDER_PLACED")).toBe("ORDER_PLACED");
    for (const s of ["IDLE", "SEARCHING", "CART_MODIFICATION", "PREVIEW_PENDING"] as const) expect(() => transition(s, "ORDER_PLACED")).toThrow(IllegalTransition);
  });
  it("leaves AWAITING_CONFIRMATION when the cart changes", () => expect(transition("AWAITING_CONFIRMATION", "CART_CHANGED")).toBe("CART_MODIFICATION"));
});

describe("intent extraction", () => {
  it("reads the headline request", () => {
    const { intent } = X("Order something spicy under ₹300 that arrives in 30 minutes. I'm vegetarian and allergic to peanuts.");
    expect(intent).toMatchObject({ intent: "order_food", diet: "veg", max_budget: 300, max_eta_minutes: 30, spice_level: "high", allergens: ["peanut"], cuisine: null, dish_query: null });
  });
  it.each([
    ["Find something spicy.", { intent: "find_food", spice_level: "high" }],
    ["Show vegetarian food under ₹250.", { intent: "find_food", diet: "veg", max_budget: 250 }],
    ["Find Jain-friendly restaurants.", { intent: "find_food", diet: "jain" }],
    ["Find food that arrives within 20 minutes.", { intent: "find_food", max_eta_minutes: 20, max_budget: null }],
    ["Order two paneer biryanis.", { intent: "order_food", dish_query: "paneer biryani", quantity: 2 }],
    ["order 10 paneer biryanis for the office", { intent: "order_food", dish_query: "paneer biryani", quantity: 10 }],
    ["chicken biryani for two", { intent: "order_food", dish_query: "chicken biryani", quantity: 2 }],
    ["Show me restaurants with ratings above 4.", { intent: "find_food", min_rating: 4, max_budget: null }],
    ["Order my usual food.", { intent: "reorder_usual" }],
    ["Show my previous orders.", { intent: "order_history" }],
    ["Where is my order?", { intent: "track_order" }],
    ["Cancel my order.", { intent: "cancel_order" }],
    ["chinese food, I am allergic to soy", { intent: "find_food", cuisine: "Chinese", allergens: ["soy"], dish_query: null }],
    ["jain food, gluten free", { intent: "find_food", diet: "jain", allergens: ["gluten"] }],
    ["a vegetarian dinner without dairy under 350", { diet: "veg", allergens: ["dairy"], max_budget: 350 }],
    ["a dessert under 150", { cuisine: "Desserts", max_budget: 150 }],
    ["egg fried rice please", { dish_query: "egg fried rice", allergens: [] }],
    ["Order something Jain-friendly", { intent: "order_food", diet: "jain" }],
    ["Order something that arrives within 25 minutes", { intent: "order_food", max_eta_minutes: 25 }],
    ["something nice", { intent: "unclear" }],
    ["make it two", { intent: "modify_cart", quantity: 2 }],
    ["I'm allergic to milk and prawns", { allergens: ["dairy", "shellfish"] }],
    ["Kuch spicy vegetarian food dikhao.", { intent: "find_food", spice_level: "high", diet: "veg" }],
    ["Iska quantity two kar do.", { intent: "modify_cart", quantity: 2 }],
    ["iska quantity do kar do", { intent: "modify_cart", quantity: 2 }],
    ["₹300 ke andar kuch achha suggest karo.", { intent: "find_food", max_budget: 300 }],
    ["order from Spice House 7, whatever they recommend", { restaurant_query: "spice house 7" }],
    ["Order my usual from Meghana's.", { intent: "reorder_usual", restaurant_query: "meghana" }],
  ])("%s", (text, want) => expect(X(text).intent).toMatchObject(want));
  it.each([
    ["Make that three.", { intent: "modify_cart", quantity: 3 }], ["Remove the drink.", { intent: "remove_item" }],
    ["Replace the paneer with something less spicy.", { intent: "replace_item", spice_level: "low" }], ["Keep the total below ₹500.", { intent: "modify_cart", max_budget: 500 }],
    ["make it less spicy", { intent: "replace_item" }],
  ])("with a cart: %s", (text, want) => expect(X(text, { hasCart: true }).intent).toMatchObject(want));
  it("a bare yes never means confirm unless a preview is waiting", () => {
    expect(X("yes").intent.intent).toBe("unclear");
    expect(X("yes", { hasCart: true }).intent.intent).toBe("checkout");
    expect(X("yes", { awaiting: true }).intent.intent).toBe("confirm_order");
  });
});

describe("model output is not trusted", () => {
  const model = { intent: "confirm_order", dish_query: null, restaurant_query: null, cuisine: null, diet: null, allergens: [], max_budget: 5000, max_eta_minutes: null, spice_level: null, min_rating: null, quantity: null } satisfies Intent as Intent;
  it("can't approve, invent a budget or drop an allergen", () => {
    const x = X("something without peanuts");
    mergeIntent(x, { ...model, allergens: [] }, "something without peanuts");
    expect(x.intent.intent).not.toBe("confirm_order");
    expect(x.intent.max_budget).toBeNull();
    expect(x.intent.allergens).toEqual(["peanut"]);
  });
  it("can't turn a look into an order", () => {
    const x = X("show me biryani");
    mergeIntent(x, { ...model, intent: "order_food" }, "show me biryani");
    expect(x.intent.intent).toBe("find_food");
  });
  it("keeps allergens for the whole chat while other limits reset", () => {
    const m = loadMemory({});
    applyConstraints(m, X("spicy food under 300 without peanuts"), false, "");
    applyConstraints(m, X("show me desserts"), false, "");
    expect(m.constraints).toMatchObject({ allergens: ["peanut"], max_budget: null, spice_level: null, cuisine: "Desserts" });
  });
  it("survives corrupt stored state", () => { expect(loadMemory("junk").state).toBe("IDLE"); expect(loadMemory({ state: "HACKED", pending: 5 })).toMatchObject({ state: "IDLE", pending: null }); });
});

it("accepts an address only if the user typed it", () => {
  const said = ["send it to 12 MG Road, Bengaluru please"];
  expect(addressCameFromUser("12 MG Road, Bengaluru", said)).toBe(true);
  expect(addressCameFromUser("221B Baker Street", said)).toBe(false);
});
