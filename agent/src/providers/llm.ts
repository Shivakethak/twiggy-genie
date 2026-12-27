/**
 * Any model behind an OpenAI-compatible chat API: Gemini (the default), Groq, OpenRouter.
 * If the service is down or out of quota before the turn has done anything, the
 * rules engine answers instead, so a chat never dies because of a rate limit.
 */
import { IntentSchema, type Intent } from "@twiggy/shared";
import { z } from "zod";
import { SYSTEM_PROMPT, turnContext } from "../prompts/system.ts";
import { GENIE_TOOLS } from "../tools/definitions.ts";
import type { ToolOutcome } from "../tools/executor.ts";
import { EXTRACT_PROMPT, WireIntent } from "./intent.ts";
import { RulesProvider } from "./rules.ts";
import { ProviderError, emptyUsage, type AgentProvider, type Step, type TurnContext, type TurnSession, type Usage } from "./types.ts";

export interface LlmOptions { apiKey: string; baseURL: string; model: string; backupModel?: string; /** Off in evals, so results measure the model alone. */ rulesFallback: boolean; retryWaitMs?: number[]; /** Least time between requests. Used by evals to stay inside a free tier. */ minGapMs?: number }
/** Extra fields matter: Gemini attaches a signature that must be sent back unchanged. */
interface WireCall { id: string; type: "function"; function: { name: string; arguments: string }; [extra: string]: unknown }
interface Delta { content?: string | null; tool_calls?: (Partial<WireCall> & { index?: number })[] }
interface Chunk { choices?: { delta?: Delta; finish_reason?: string | null }[]; usage?: { prompt_tokens?: number; total_tokens?: number } | null }

/** Keeps only the JSON Schema keywords these APIs agree on. Zod still enforces the full rules on every call. */
function simplify(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(simplify);
  if (!node || typeof node !== "object") return node;
  const drop = new Set(["$schema", "additionalProperties", "exclusiveMinimum", "exclusiveMaximum", "maximum", "minimum", "pattern", "format", "default", "maxLength", "minLength"]);
  return Object.fromEntries(Object.entries(node).filter(([k, v]) => !(drop.has(k) && typeof v !== "object") && k !== "additionalProperties").map(([k, v]) => [k, simplify(v)]));
}
const TOOLS = Object.entries(GENIE_TOOLS).map(([name, t]) => ({ type: "function", function: { name, description: t.description, parameters: simplify(z.toJSONSchema(t.input, { io: "input" })) } }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class LlmProvider implements AgentProvider {
  readonly name = "llm" as const;
  readonly model: string;
  /** The free tier counts requests, so ask the model for intent only when the local parser is unsure. */
  readonly extractWhenUnclearOnly = true;
  private nextSlot = 0;
  private readonly rules = new RulesProvider();
  constructor(private readonly opts: LlmOptions) { this.model = opts.model; }

  async extractIntent(text: string, history: TurnContext["history"], usage: Usage): Promise<Intent | null> {
    try {
      const recent = history.slice(-4).map((h) => `${h.role}: ${h.content.slice(0, 400)}`).join("\n");
      const res = await this.request({
        messages: [{ role: "system", content: EXTRACT_PROMPT }, { role: "user", content: `<earlier>\n${recent}\n</earlier>\n<newest>\n${text}\n</newest>` }],
        response_format: { type: "json_schema", json_schema: { name: "intent", schema: simplify(z.toJSONSchema(WireIntent)) } },
      }, usage, () => {});
      const checked = IntentSchema.safeParse(JSON.parse(res.text));
      return checked.success ? checked.data : null;
    } catch { return null; } // The local parser already produced a usable answer.
  }

  startTurn(ctx: TurnContext): TurnSession {
    const usage = emptyUsage();
    const messages: object[] = [
      { role: "system", content: SYSTEM_PROMPT }, ...ctx.history.map((h) => ({ role: h.role, content: h.content })),
      { role: "user", content: `${turnContext(ctx)}\n\n${ctx.text}` },
    ];
    let pending: WireCall[] = [];
    let backup: TurnSession | null = null;
    const next = async (results: ToolOutcome[] | null, onText: (d: string) => void): Promise<Step> => {
      if (backup) return backup.next(results, onText);
      results?.forEach((r, i) => messages.push({ role: "tool", tool_call_id: pending[i]!.id, content: JSON.stringify(r.data) }));
      let spoke = false;
      try {
        const res = await this.request({ messages, tools: TOOLS }, usage, (d) => { spoke = true; onText(d); });
        pending = res.calls;
        messages.push({ role: "assistant", content: res.text || null, ...(pending.length ? { tool_calls: pending } : {}) });
        return { text: res.text, calls: pending.map((c) => ({ id: c.id, name: c.function.name, input: parseArgs(c.function.arguments) })) };
      } catch (e) {
        // Restarting is safe only before any tool has run or any text was shown.
        if (!(e instanceof ProviderError) || !this.opts.rulesFallback || results || spoke) throw e;
        usage.fallbacks++;
        backup = this.rules.startTurn(ctx);
        return backup.next(null, onText);
      }
    };
    return { next, usage };
  }

  private async request(body: object, usage: Usage, onText: (d: string) => void) {
    const waits = this.opts.retryWaitMs ?? [700];
    const pause = async (ms: number) => { usage.waited_ms += ms; await sleep(ms); };
    for (let attempt = 0; ; attempt++) {
      if (this.opts.minGapMs) {
        const slot = Math.max(Date.now(), this.nextSlot);
        this.nextSlot = slot + this.opts.minGapMs;
        await pause(slot - Date.now());
      }
      const model = attempt % 2 === 1 && this.opts.backupModel ? this.opts.backupModel : this.opts.model;
      let res: Response;
      try {
        res = await fetch(`${this.opts.baseURL.replace(/\/$/, "")}/chat/completions`, {
          method: "POST", headers: { authorization: `Bearer ${this.opts.apiKey}`, "content-type": "application/json" }, signal: AbortSignal.timeout(30_000),
          body: JSON.stringify({ model, max_tokens: 4000, reasoning_effort: "low", stream: true, stream_options: { include_usage: true }, ...body }),
        });
      } catch {
        if (attempt < waits.length) { await pause(waits[attempt]!); continue; }
        throw new ProviderError("UNAVAILABLE", "Genie's AI service didn't respond. Try again.");
      }
      if (res.ok && res.body) return this.read(res.body, usage, onText);
      const detail = await res.text();
      if (process.env.LLM_DEBUG) console.error(model, res.status, detail.replace(/\s+/g, " ").slice(0, 500));
      if (res.status === 401 || res.status === 403) throw new ProviderError("AUTH", "Genie's AI service isn't set up correctly.");
      if ((res.status === 429 || res.status >= 500) && attempt < waits.length) { await pause(waits[attempt]!); continue; }
      throw res.status === 429 ? new ProviderError("RATE_LIMITED", "Genie is busy right now. Try again in a moment.") : new ProviderError("UNAVAILABLE", `Genie's AI service returned an error (${res.status}). Try again.`);
    }
  }

  private async read(body: ReadableStream<Uint8Array>, usage: Usage, onText: (d: string) => void) {
    let text = "", buffer = "", finish: string | null = null, tokens: Chunk["usage"] = null;
    const calls: WireCall[] = [];
    const decoder = new TextDecoder();
    const take = (line: string) => {
      if (!line.startsWith("data:") || line.includes("[DONE]")) return;
      const chunk = JSON.parse(line.slice(5)) as Chunk;
      if (chunk.usage) tokens = chunk.usage;
      const choice = chunk.choices?.[0];
      finish = choice?.finish_reason ?? finish;
      if (choice?.delta?.content) { text += choice.delta.content; onText(choice.delta.content); }
      for (const { index, ...d } of choice?.delta?.tool_calls ?? []) {
        const open = index !== undefined ? calls[index] : d.id ? undefined : calls.at(-1);
        if (open) open.function.arguments += d.function?.arguments ?? "";
        else calls.push({ ...d, id: d.id ?? `call_${calls.length}`, type: "function", function: { name: d.function?.name ?? "", arguments: d.function?.arguments ?? "" } });
      }
    };
    try {
      for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(part, { stream: true });
        const lines = buffer.split(/\r?\n/); buffer = lines.pop()!;
        lines.forEach(take);
      }
      take(buffer);
    } catch { throw new ProviderError("UNAVAILABLE", "Genie's AI service was cut off. Try again."); }
    usage.llm_calls++;
    const seen = tokens as Chunk["usage"];
    usage.input_tokens += seen?.prompt_tokens ?? 0;
    usage.output_tokens += Math.max(0, (seen?.total_tokens ?? 0) - (seen?.prompt_tokens ?? 0));
    if (finish === "content_filter") throw new ProviderError("REFUSED", "Genie can't help with that one. Try asking about food or an order.");
    // A reply cut off by the length limit may hold half a tool call. Run none of it.
    return { text, calls: finish === "length" ? [] : calls };
  }
}
/** Broken JSON is passed on as text, which the tool's schema then rejects with a clear message. */
const parseArgs = (s: string): unknown => { try { return s.trim() ? JSON.parse(s) : {}; } catch { return s; } };
