/** The seam for swapping models. A provider turns context into tool calls and text; it never runs a tool itself. */
import type { Cart, Intent, Profile } from "@twiggy/shared";
import type { Memory } from "../memory/memory.ts";
import type { Extraction, Vocabulary } from "../orchestration/extract.ts";
import type { ToolOutcome } from "../tools/executor.ts";

export interface TurnContext {
  text: string; history: { role: "user" | "assistant"; content: string }[]; extraction: Extraction; approved: boolean;
  memory: Memory; profile: Profile; cart: Cart; vocabulary: Vocabulary;
}
export interface ToolCall { id: string; name: string; input: unknown }
export interface Usage { input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number; llm_calls: number; /** Turns answered by the rules engine because the model was unavailable. */ fallbacks: number; /** Time spent waiting for a rate limit. */ waited_ms: number }
export interface Step { text: string; calls: ToolCall[] }
export interface TurnSession { next(results: ToolOutcome[] | null, onText: (delta: string) => void): Promise<Step>; usage: Usage }
export interface AgentProvider {
  readonly name: "anthropic" | "llm" | "rules"; readonly model: string | null;
  readonly extractWhenUnclearOnly?: boolean;
  /** Optional model-based extraction. The orchestrator validates it against the text. */
  extractIntent?(text: string, history: TurnContext["history"], usage: Usage): Promise<Intent | null>;
  startTurn(ctx: TurnContext): TurnSession;
}
export const emptyUsage = (): Usage => ({ input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, llm_calls: 0, fallbacks: 0, waited_ms: 0 });
export class ProviderError extends Error { constructor(readonly code: "RATE_LIMITED" | "UNAVAILABLE" | "REFUSED" | "AUTH", message: string) { super(message); } }
