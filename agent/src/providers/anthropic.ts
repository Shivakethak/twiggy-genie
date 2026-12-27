import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { INTENTS, IntentSchema, type Intent } from "@twiggy/shared";
import { z } from "zod";
import { SYSTEM_PROMPT, turnContext } from "../prompts/system.ts";
import { GENIE_TOOLS } from "../tools/definitions.ts";
import type { ToolOutcome } from "../tools/executor.ts";
import { ProviderError, emptyUsage, type AgentProvider, type Step, type TurnContext, type TurnSession, type Usage } from "./types.ts";

type Beta = Anthropic.Beta.Messages.BetaMessageParam;
export interface AnthropicOptions { apiKey: string; model: string; effort: "low" | "medium" | "high"; baseURL?: string }

const TOOLS: Anthropic.Beta.Messages.BetaTool[] = Object.entries(GENIE_TOOLS).map(([name, t]) => {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(t.input, { io: "input" }) as Record<string, unknown>;
  return { name, description: t.description, input_schema: schema as Anthropic.Beta.Messages.BetaTool["input_schema"] };
});

/** Range limits live in IntentSchema; the API-facing schema stays simple. */
const WireIntent = z.object({
  intent: z.enum(INTENTS), dish_query: z.string().nullable(), restaurant_query: z.string().nullable(), cuisine: z.string().nullable(),
  diet: z.enum(["veg", "nonveg", "jain", "eggetarian"]).nullable(), allergens: z.array(z.string()), max_budget: z.number().nullable(), max_eta_minutes: z.number().nullable(),
  spice_level: z.enum(["low", "medium", "high"]).nullable(), min_rating: z.number().nullable(), quantity: z.number().nullable(),
});
const EXTRACT_PROMPT = `Extract what the user wants from their newest message to a food ordering assistant. The message may mix Hindi and English.
Fill a field only if the newest message states it; otherwise use null, or an empty list for allergens. Use the earlier messages only to understand what words like "it" refer to.
Intents: find_food (look or get suggestions only), order_food (wants food ordered now), add_to_cart, modify_cart (quantity), remove_item, replace_item, view_cart, checkout (order what is in the cart), confirm_order, decline_order, track_order, cancel_order, order_history, reorder_usual, update_preferences (asks to save something), smalltalk, unclear (nothing to search on).`;

export class AnthropicProvider implements AgentProvider {
  readonly name = "anthropic" as const;
  readonly model: string;
  private readonly client: Anthropic;
  constructor(private readonly opts: AnthropicOptions) {
    this.model = opts.model;
    this.client = new Anthropic({ apiKey: opts.apiKey, baseURL: opts.baseURL, maxRetries: 2, timeout: 90_000 });
  }

  async extractIntent(text: string, history: TurnContext["history"], usage: Usage): Promise<Intent | null> {
    try {
      const recent = history.slice(-4).map((h) => `${h.role}: ${h.content.slice(0, 400)}`).join("\n");
      const res = await this.client.messages.parse({
        model: this.model, max_tokens: 4000, system: EXTRACT_PROMPT, output_config: { effort: "low", format: zodOutputFormat(WireIntent) },
        messages: [{ role: "user", content: `<earlier>\n${recent}\n</earlier>\n<newest>\n${text}\n</newest>` }],
      }, { timeout: 12_000, maxRetries: 0 });
      addUsage(usage, res.usage);
      if (res.stop_reason !== "end_turn") return null;
      const checked = IntentSchema.safeParse(res.parsed_output);
      return checked.success ? checked.data : null;
    } catch { return null; } // The deterministic extractor already produced a usable answer.
  }

  startTurn(ctx: TurnContext): TurnSession {
    const usage = emptyUsage();
    // Append-only within the turn, which preserves thinking blocks and the prompt cache.
    const messages: Beta[] = [
      ...ctx.history.map((h): Beta => ({ role: h.role, content: h.content })),
      { role: "user", content: [{ type: "text", text: turnContext(ctx) }, { type: "text", text: ctx.text }] },
    ];
    let pending: string[] = [];
    const next = async (results: ToolOutcome[] | null, onText: (d: string) => void): Promise<Step> => {
      if (results) {
        messages.push({ role: "user", content: pending.map((id, i) => ({ type: "tool_result" as const, tool_use_id: id, content: JSON.stringify(results[i]!.data), is_error: !results[i]!.ok })) });
      }
      const message = await this.request(messages, onText);
      addUsage(usage, message.usage);
      const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      if (message.stop_reason === "refusal") throw new ProviderError("REFUSED", "Genie can't help with that one. Try asking about food or an order.");
      // Only a clean tool_use stop has complete, runnable calls.
      if (message.stop_reason !== "tool_use") return { text, calls: [] };
      messages.push({ role: "assistant", content: message.content as Anthropic.Beta.Messages.BetaContentBlockParam[] });
      const calls = message.content.flatMap((b) => (b.type === "tool_use" ? [{ id: b.id, name: b.name, input: b.input }] : []));
      pending = calls.map((c) => c.id);
      return { text, calls };
    };
    return { next, usage };
  }

  private async request(messages: Beta[], onText: (d: string) => void) {
    try {
      const stream = this.client.beta.messages.stream({
        model: this.model, max_tokens: 8000, output_config: { effort: this.opts.effort },
        system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }], tools: TOOLS, messages,
        betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      });
      stream.on("text", onText);
      return await stream.finalMessage();
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new ProviderError("AUTH", "Genie's AI service isn't set up correctly.");
      if (e instanceof Anthropic.RateLimitError) throw new ProviderError("RATE_LIMITED", "Genie is busy right now. Try again in a moment.");
      if (e instanceof Anthropic.APIError) throw new ProviderError("UNAVAILABLE", `Genie's AI service returned an error (${e.status ?? "connection"}). Try again.`);
      throw e;
    }
  }
}
function addUsage(u: Usage, r: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) {
  u.input_tokens += r.input_tokens; u.output_tokens += r.output_tokens; u.cache_read_tokens += r.cache_read_input_tokens ?? 0; u.cache_write_tokens += r.cache_creation_input_tokens ?? 0; u.llm_calls++;
}
