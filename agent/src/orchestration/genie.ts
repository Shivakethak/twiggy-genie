/** Runs one conversational turn: extract, constrain, plan, act, persist, stream. */
import {
  normalizeAllergens, stricterDiet, type AgentEvent, type AgentState, type ChatMessage, type CommerceOperations, type Intent, type MessageCards, type OrderPreview, type PlaceOrderOutput, type ToolTrace,
} from "@twiggy/shared";
import { loadMemory, type Memory } from "../memory/memory.ts";
import { isDecline, isExplicitApproval } from "../safety/approval.ts";
import { transition } from "../state/machine.ts";
import { TOOL_LABELS, isGenieTool } from "../tools/definitions.ts";
import { ToolExecutor, type Sealer, type ToolOutcome } from "../tools/executor.ts";
import { ProviderError, type AgentProvider, type Usage } from "../providers/types.ts";
import { extract, type Extraction, type Vocabulary } from "./extract.ts";

export interface StoredConversation { id: string; title: string; memory: unknown; messages: { role: "user" | "assistant"; content: string }[] }
export interface ConversationStore {
  load(userId: string, conversationId: string): Promise<StoredConversation>;
  addMessage(conversationId: string, role: "user" | "assistant", content: string, cards: MessageCards): Promise<ChatMessage>;
  save(conversationId: string, memory: Memory, title?: string): Promise<void>;
}
export interface TurnReport { tools: { name: string; ok: boolean; code?: string }[]; usage: Usage; latency_ms: number; intent: Intent; state: AgentState }
export interface GenieDeps { commerce: CommerceOperations; store: ConversationStore; provider: AgentProvider; sealer: Sealer; vocabulary: () => Promise<Vocabulary>; onTurn?: (r: TurnReport) => void }

const MAX_STEPS = 14;
const HISTORY = 20;

export class Genie {
  constructor(private readonly deps: GenieDeps) {}

  async handleMessage(userId: string, conversationId: string, text: string, emit: (e: AgentEvent) => void): Promise<TurnReport> {
    const started = performance.now();
    const { commerce, store, provider, sealer } = this.deps;
    const conv = await store.load(userId, conversationId);
    const memory = loadMemory(conv.memory);
    memory.turn++;
    const [profile, cart, vocabulary] = await Promise.all([commerce.getProfile(userId), commerce.viewCart(userId), this.deps.vocabulary()]);
    await this.dropDeadConfirmation(userId, memory);

    await store.addMessage(conv.id, "user", text, {});
    emit({ type: "message_start", conversation_id: conv.id, message_id: `turn-${memory.turn}` });
    emit({ type: "activity", label: "Understanding your request" });

    const awaiting = memory.state === "AWAITING_CONFIRMATION" && memory.pending !== null;
    const extraction = extract(text, vocabulary, { hasCart: cart.items.length > 0, hasCandidates: memory.candidates.length > 0, awaiting });
    const approved = isExplicitApproval(text);
    if (awaiting && isDecline(text)) {
      extraction.intent.intent = "decline_order";
      memory.pending = null; memory.state = transition(memory.state, "DECLINED");
    }
    const session = { usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, llm_calls: 0, fallbacks: 0, waited_ms: 0 } as Usage };
    const history = conv.messages.slice(-HISTORY);
    while (history[0]?.role === "assistant") history.shift();
    if (provider.extractIntent && !(awaiting && approved) && (!provider.extractWhenUnclearOnly || extraction.intent.intent === "unclear")) {
      const model = await provider.extractIntent(text, history, session.usage);
      if (model) mergeIntent(extraction, model, text);
    }
    applyConstraints(memory, extraction, approved, text);
    if (extraction.intent.diet) extraction.intent.diet = stricterDiet(profile.diet, extraction.intent.diet);

    const turn = { userId, profile, extraction, approved, userMessages: [...conv.messages.filter((m) => m.role === "user").map((m) => m.content), text] };
    const tools = new ToolExecutor(commerce, sealer, memory, turn);
    const traces: ToolTrace[] = [];
    const log: TurnReport["tools"] = [];
    let reply = "";
    const say = (d: string) => { reply += d; emit({ type: "message_delta", text: d }); };
    let usage = session.usage;

    try {
      const run = provider.startTurn({ text, history, extraction, approved, memory, profile, cart, vocabulary });
      let results: ToolOutcome[] | null = null;
      for (let step = 0; ; step++) {
        const { calls } = await run.next(results, say);
        if (!calls.length) break;
        if (step >= MAX_STEPS) { say(`${reply ? "\n\n" : ""}That took more steps than expected, so I stopped. Could you ask in a simpler way?`); break; }
        if (reply && !/\s$/.test(reply)) say("\n\n");
        results = [];
        for (const call of calls) {
          // Sequential on purpose: cart operations depend on each other.
          const label = isGenieTool(call.name) ? TOOL_LABELS[call.name] : "Working";
          emit({ type: "tool_start", id: call.id, tool: call.name, label });
          const outcome = await tools.run(call.name, call.input);
          results.push(outcome); log.push({ name: call.name, ok: outcome.ok, code: outcome.code });
          traces.push({ id: call.id, tool: call.name, label, ok: outcome.ok, summary: outcome.summary });
          emit({ type: "tool_result", id: call.id, tool: call.name, label, ok: outcome.ok, summary: outcome.summary, cards: outcome.cards });
          if (tools.latestCart) { emit({ type: "cart_update", cart: tools.latestCart }); tools.latestCart = null; }
          if (outcome.cards?.order) emit({ type: "order_update", order: outcome.cards.order });
        }
      }
      usage = addUsage(session.usage, run.usage);
      if (provider.name !== "rules") await tools.showMentioned(reply);
      // The model can't be the source of truth on whether an order exists.
      if (!tools.placed && /\border (is|has been|was) (now )?(placed|confirmed)\b/i.test(reply) && !tools.cards.order) say("\n\nTo be clear, no new order has been placed yet.");
    } catch (e) {
      const message = e instanceof ProviderError ? e.message : "Something went wrong on our side. Your cart is unchanged since the last step.";
      emit({ type: "error", code: e instanceof ProviderError ? e.code : "INTERNAL_ERROR", message });
      reply = reply ? `${reply}\n\n${message}` : message;
      if (!(e instanceof ProviderError)) { await this.persist(conv, memory, reply, { traces }, text, emit, null); throw e; }
    }

    const cards: MessageCards = { ...tools.cards, traces, suggestions: suggestions(memory, extraction, tools, cart.items.length > 0), provider: provider.name };
    // A preview from an earlier turn may still be waiting, for example after "where is my last order?".
    const heldId = !tools.preview && memory.pending ? sealer.open(memory.pending.sealed) : null;
    await this.persist(conv, memory, reply.trim(), cards, text, emit, tools.preview ?? (heldId ? await commerce.getPreview(userId, heldId) : null));
    const report: TurnReport = { tools: log, usage, latency_ms: Math.round(performance.now() - started), intent: extraction.intent, state: memory.state };
    this.deps.onTurn?.(report);
    return report;
  }

  /** The Confirm button. Same confirmation, same rules, no model involved. */
  async confirm(userId: string, conversationId: string, confirmationId: string): Promise<{ result: PlaceOrderOutput; message: ChatMessage; state: AgentState; pending_preview: OrderPreview | null }> {
    const { commerce, store, sealer } = this.deps;
    const conv = await store.load(userId, conversationId);
    const memory = loadMemory(conv.memory);
    memory.turn++;
    const result = await commerce.placeOrder(userId, confirmationId);
    let text: string; const cards: MessageCards = {};
    if (result.next_confirmation) {
      const p = result.next_confirmation;
      memory.pending = { sealed: sealer.seal(p.confirmation_id), stage: p.stage, total: p.total, expires_at: p.expires_at, turn: memory.turn };
      memory.state = "AWAITING_CONFIRMATION";
      text = `One more check, because this is a large order: the total is **₹${p.total.toLocaleString("en-IN")}**. It isn't placed yet. Do you want to go ahead at this amount?`;
    } else {
      const o = result.order!;
      memory.pending = null; memory.state = "ORDER_PLACED"; memory.last_order_id = o.id; memory.candidates = [];
      cards.order = o;
      text = `Your order from ${o.restaurant.name} is placed. The total is **₹${o.total.toLocaleString("en-IN")}** and the order id is ${o.id.slice(0, 8)}. I'll keep the status here up to date.`;
    }
    const message = await store.addMessage(conv.id, "assistant", text, cards);
    await store.save(conv.id, memory);
    return { result, message, state: memory.state, pending_preview: result.next_confirmation };
  }

  async decline(userId: string, conversationId: string): Promise<{ message: ChatMessage; state: AgentState }> {
    const { store } = this.deps;
    const conv = await store.load(userId, conversationId);
    const memory = loadMemory(conv.memory);
    memory.pending = null;
    if (memory.state === "AWAITING_CONFIRMATION") memory.state = transition(memory.state, "DECLINED");
    const message = await store.addMessage(conv.id, "assistant", "No problem, I haven't placed anything. Your cart is still here. What would you like to change?", {});
    await store.save(conv.id, memory);
    return { message, state: memory.state };
  }

  private async persist(conv: StoredConversation, memory: Memory, reply: string, cards: MessageCards, text: string, emit: (e: AgentEvent) => void, preview: OrderPreview | null) {
    const title = conv.messages.length ? undefined : text.slice(0, 60);
    const message = await this.deps.store.addMessage(conv.id, "assistant", reply || "Done.", cards);
    await this.deps.store.save(conv.id, memory, title);
    emit({ type: "message_complete", message, state: memory.state, pending_preview: memory.pending ? preview : null, title: title ?? conv.title });
  }

  /** Expired, used or voided confirmations (for example after a cart edit in the UI) are dropped before planning. */
  private async dropDeadConfirmation(userId: string, m: Memory) {
    if (m.state !== "AWAITING_CONFIRMATION") { m.pending = null; if (m.state === "PREVIEW_PENDING") m.state = "CART_MODIFICATION"; return; }
    const id = m.pending && this.deps.sealer.open(m.pending.sealed);
    if (id && await this.deps.commerce.getPreview(userId, id)) return;
    m.pending = null;
    m.state = transition(m.state, "CONFIRMATION_LOST");
  }
}

/** The model may add detail, but it can't invent limits, drop allergens or approve anything. */
export function mergeIntent(x: Extraction, model: Intent, text: string) {
  const r = x.intent;
  const said = (n: number | null) => n !== null && new RegExp(`(?<!\\d)${Math.round(n)}(?!\\d)`).test(text.replaceAll(",", ""));
  const explicitLook = r.intent === "find_food" && /\b(find|show|search|suggest|recommend|dikhao|batao)\b/i.test(text);
  if (model.intent !== "confirm_order" && r.intent !== "confirm_order" && r.intent !== "decline_order" && !explicitLook) r.intent = model.intent;
  r.allergens = normalizeAllergens([...r.allergens, ...model.allergens]);
  r.max_budget ??= said(model.max_budget) ? model.max_budget : null;
  r.max_eta_minutes ??= said(model.max_eta_minutes) ? model.max_eta_minutes : null;
  r.min_rating ??= said(model.min_rating) ? model.min_rating : null;
  r.dish_query = model.dish_query ?? r.dish_query; r.restaurant_query ??= model.restaurant_query; r.cuisine ??= model.cuisine;
  r.diet ??= model.diet; r.spice_level ??= model.spice_level; r.quantity ??= model.quantity;
}

/** A new request starts fresh; a refinement keeps earlier limits. Allergens never reset within a chat. */
export function applyConstraints(m: Memory, x: Extraction, approved: boolean, _text: string) {
  const c = m.constraints; const i = x.intent;
  c.allergens = [...new Set([...c.allergens, ...i.allergens])].sort();
  if (x.lift_budget || (approved && m.budget_blocked)) c.max_budget = null;
  m.budget_blocked = false;
  const discovering = i.intent === "find_food" || i.intent === "order_food" || i.intent === "add_to_cart";
  const fresh = discovering && !x.refine && !x.ordinal && Boolean(i.dish_query || i.cuisine || i.spice_level || i.diet || i.restaurant_query);
  if (fresh) {
    c.diet = i.diet; c.dish_query = i.dish_query; c.cuisine = i.cuisine; c.spice_level = i.spice_level; c.quantity = i.quantity;
    c.max_eta_minutes = i.max_eta_minutes; c.min_rating = i.min_rating;
    // Adding to an existing order keeps the limit the user set for it.
    if (i.max_budget !== null || i.intent !== "add_to_cart") c.max_budget = i.max_budget;
    return;
  }
  if (i.max_budget !== null) c.max_budget = i.max_budget;
  if (i.max_eta_minutes !== null) c.max_eta_minutes = i.max_eta_minutes;
  if (i.min_rating !== null) c.min_rating = i.min_rating;
  if (i.cuisine) c.cuisine = i.cuisine;
  if (i.spice_level && i.intent === "find_food") c.spice_level = i.spice_level;
}

function suggestions(m: Memory, x: Extraction, t: ToolExecutor, hadCart: boolean): string[] {
  if (m.state === "AWAITING_CONFIRMATION") return [];
  if (t.placed) return ["Where is my order?"];
  if (t.cards.cart?.items.length) return ["Order this", "Make it two", "Find something cheaper"];
  if (t.cards.recommendations) return t.cards.recommendations.length > 1 ? ["Add the first one", "Something cheaper", "Show other options"] : ["Add the first one", "Show other options"];
  if (x.intent.intent === "unclear") return hadCart ? ["Show my cart", "Order this"] : ["Something spicy under ₹300", "Biryani for two", "A dessert under ₹150"];
  return [];
}
const addUsage = (a: Usage, b: Usage): Usage => ({
  input_tokens: a.input_tokens + b.input_tokens, output_tokens: a.output_tokens + b.output_tokens, cache_read_tokens: a.cache_read_tokens + b.cache_read_tokens,
  cache_write_tokens: a.cache_write_tokens + b.cache_write_tokens, llm_calls: a.llm_calls + b.llm_calls, fallbacks: a.fallbacks + b.fallbacks, waited_ms: a.waited_ms + b.waited_ms,
});
