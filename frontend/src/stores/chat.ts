import type { AgentState, ChatMessage, ConversationSummary, OrderPreview, ToolTrace } from "@twiggy/shared";
import { create } from "zustand";
import { ApiError, api, errorText } from "../services/api.ts";
import { streamEvents } from "../services/sse.ts";
import { setCartChangeHandler, useCart } from "./cart.ts";
import { useLive } from "./live.ts";
import { toast } from "./toast.ts";

interface Draft { text: string; activity: string; traces: ToolTrace[]; cards: ChatMessage["cards"] }
interface ChatState {
  list: ConversationSummary[]; listLoaded: boolean;
  id: string | null; messages: ChatMessage[]; state: AgentState; pending: OrderPreview | null; voided: boolean;
  loading: boolean; missing: boolean; draft: Draft | null; error: { message: string; retry: string | null } | null; confirming: boolean;
  loadList: () => Promise<void>; open: (id: string) => Promise<void>; blank: () => void; reset: () => void; remove: (id: string) => Promise<boolean>;
  send: (text: string, onReady?: (id: string) => void) => Promise<void>; stop: () => void;
  confirm: () => Promise<void>; decline: () => Promise<void>;
}
const empty = { id: null, messages: [], state: "IDLE" as AgentState, pending: null, voided: false, draft: null, error: null, missing: false, loading: false, confirming: false };
let abort: AbortController | null = null;
let onReply: (text: string) => void = () => {};
export const setReplyHandler = (fn: (text: string) => void) => { onReply = fn; };

export const useChat = create<ChatState>((set, get) => ({
  list: [], listLoaded: false, ...empty,
  loadList: async () => { try { set({ list: await api.conversations(), listLoaded: true }); } catch { set({ listLoaded: true }); } },
  blank: () => { abort?.abort(); set({ ...empty }); },
  reset: () => { abort?.abort(); set({ list: [], listLoaded: false, ...empty }); },
  open: async (id) => {
    if (get().id === id && !get().missing) return;
    abort?.abort();
    set({ ...empty, id, loading: true });
    try {
      const c = await api.conversation(id);
      if (get().id !== id) return;
      set({ messages: c.messages, state: c.state, pending: c.pending_preview, loading: false });
    } catch (e) {
      if (get().id !== id) return;
      const gone = e instanceof ApiError && (e.status === 404 || e.status === 400);
      set({ loading: false, missing: gone, error: gone ? null : { message: errorText(e), retry: null } });
    }
  },
  remove: async (id) => {
    try {
      await api.deleteConversation(id);
      set({ list: get().list.filter((c) => c.id !== id) });
      if (get().id !== id) return false;
      get().blank();
      return true;
    } catch (e) { toast(errorText(e), "error"); return false; }
  },
  stop: () => abort?.abort(),
  send: async (raw, onReady) => {
    const text = raw.trim();
    if (!text || get().draft || get().confirming) return;
    const mine: ChatMessage = { id: `local-${Date.now()}`, role: "user", content: text, cards: {}, created_at: new Date().toISOString() };
    set({ messages: [...get().messages, mine], draft: { text: "", activity: "Understanding your request", traces: [], cards: {} }, error: null, voided: false });
    const ctl = (abort = new AbortController());
    const patch = (fn: (d: Draft) => Partial<Draft>) => { const d = get().draft; if (d && abort === ctl) set({ draft: { ...d, ...fn(d) } }); };
    let done = false;
    let failure: string | null = null;
    try {
      let id = get().id;
      if (!id) {
        const c = await api.newConversation();
        if (ctl.signal.aborted) return;
        id = c.id;
        set({ id });
        onReady?.(id);
      }
      await streamEvents(`/api/conversations/${id}/messages`, {
        body: { text }, signal: ctl.signal,
        onEvent: (e) => {
          if (abort !== ctl) return;
          switch (e.type) {
            case "message_delta": patch((d) => ({ text: d.text + e.text, activity: "" })); break;
            case "activity": patch(() => ({ activity: e.label })); break;
            case "tool_start": patch((d) => ({ activity: e.label, traces: [...d.traces, { id: e.id, tool: e.tool, label: e.label, ok: null }] })); break;
            case "tool_result": patch((d) => ({
              traces: d.traces.some((t) => t.id === e.id)
                ? d.traces.map((t) => (t.id === e.id ? { ...t, label: e.label || t.label, ok: e.ok, summary: e.summary } : t))
                : [...d.traces, { id: e.id, tool: e.tool, label: e.label, ok: e.ok, summary: e.summary }],
              cards: { ...d.cards, ...e.cards },
            })); break;
            case "cart_update": useCart.getState().set(e.cart); break;
            case "order_update": useLive.getState().put(e.order); break;
            case "message_complete": {
              done = true;
              const traces = get().draft?.traces;
              const message = e.message.cards.traces || !traces?.length ? e.message : { ...e.message, cards: { ...e.message.cards, traces } };
              if (message.cards.order) useLive.getState().put(message.cards.order);
              set({
                messages: [...get().messages, message], draft: null, state: e.state, pending: e.pending_preview,
                list: [{ id: get().id!, title: e.title, updated_at: message.created_at }, ...get().list.filter((c) => c.id !== get().id)],
              });
              onReply(message.content);
              break;
            }
            case "error": failure = e.message; break;
          }
        },
      });
      if (!done && !failure) failure = "The connection dropped before Genie finished.";
    } catch (e) { if (!ctl.signal.aborted) failure = errorText(e); }
    if (abort !== ctl) return;
    abort = null;
    if (done) return;
    // Keep whatever was already on screen when the reply is stopped or cut off.
    const d = get().draft;
    const partial: ChatMessage[] = d?.text ? [{ id: `partial-${Date.now()}`, role: "assistant", content: d.text, cards: { ...d.cards, traces: d.traces }, created_at: new Date().toISOString() }] : [];
    set({ draft: null, messages: [...get().messages, ...partial], error: failure ? { message: failure, retry: text } : null });
  },
  confirm: async () => {
    const { id, pending, confirming } = get();
    if (!id || !pending || confirming) return;
    set({ confirming: true, error: null });
    try {
      const r = await api.confirmInChat(id, pending.confirmation_id);
      if (r.result.order) useLive.getState().put(r.result.order);
      if (get().id === id) set({ messages: [...get().messages, r.message], state: r.state, pending: r.pending_preview });
      void useCart.getState().load();
    } catch (e) {
      const dead = e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429;
      if (get().id === id) set({ error: { message: errorText(e), retry: null }, ...(dead ? { pending: null } : {}) });
    } finally { set({ confirming: false }); }
  },
  decline: async () => {
    const { id, confirming } = get();
    if (!id || confirming) return;
    set({ confirming: true });
    try {
      const r = await api.declineInChat(id);
      if (get().id === id) set({ messages: [...get().messages, r.message], state: r.state, pending: null });
    } catch (e) { toast(errorText(e), "error"); } finally { set({ confirming: false }); }
  },
}));

setCartChangeHandler(() => { if (useChat.getState().pending) useChat.setState({ pending: null, voided: true }); });
