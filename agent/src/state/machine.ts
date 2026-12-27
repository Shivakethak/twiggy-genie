/** Deterministic state machine. Only the orchestrator fires events; the model has no way to. */
import type { AgentState } from "@twiggy/shared";

export type AgentEventName =
  | "SEARCHED" | "RECOMMENDED" | "CART_CHANGED" | "PREVIEW_STARTED" | "PREVIEW_READY" | "PREVIEW_FAILED"
  | "SECOND_CONFIRMATION" | "ORDER_PLACED" | "CONFIRMATION_LOST" | "DECLINED" | "TRACKED";

const ALWAYS: Partial<Record<AgentEventName, AgentState>> = {
  SEARCHED: "SEARCHING", RECOMMENDED: "SELECTING", CART_CHANGED: "CART_MODIFICATION", PREVIEW_STARTED: "PREVIEW_PENDING", TRACKED: "TRACKING",
};
const TABLE: Partial<Record<AgentState, Partial<Record<AgentEventName, AgentState>>>> = {
  PREVIEW_PENDING: { PREVIEW_READY: "AWAITING_CONFIRMATION", PREVIEW_FAILED: "CART_MODIFICATION" },
  AWAITING_CONFIRMATION: {
    ORDER_PLACED: "ORDER_PLACED", SECOND_CONFIRMATION: "AWAITING_CONFIRMATION", CONFIRMATION_LOST: "CART_MODIFICATION", DECLINED: "CART_MODIFICATION",
    // Browsing or checking an old order doesn't void a live preview.
    SEARCHED: "AWAITING_CONFIRMATION", RECOMMENDED: "AWAITING_CONFIRMATION", TRACKED: "AWAITING_CONFIRMATION",
  },
};
export class IllegalTransition extends Error {}
export function transition(from: AgentState, event: AgentEventName): AgentState {
  const to = TABLE[from]?.[event] ?? ALWAYS[event];
  if (!to) throw new IllegalTransition(`${event} is not allowed in ${from}`);
  return to;
}
