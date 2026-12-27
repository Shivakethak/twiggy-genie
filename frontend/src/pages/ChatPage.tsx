import type { ChatMessage, ToolTrace } from "@twiggy/shared";
import { ArrowUp, Check, ChevronDown, CircleAlert, Loader2, Mic, Square, Volume2, VolumeX } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ConfirmCard } from "../components/ConfirmCard.tsx";
import { DishCard } from "../components/DishCard.tsx";
import { Mark } from "../components/Logo.tsx";
import { OrderCard } from "../components/OrderBits.tsx";
import { RichText, plainText } from "../components/RichText.tsx";
import { plural, rupees } from "../components/format.ts";
import { Button, Empty, Loading, Notice, Skeleton } from "../components/ui.tsx";
import { canListen, canSpeak, speak, useLoad, useSpeechInput, useTitle } from "../hooks/index.ts";
import { api } from "../services/api.ts";
import { useAuth } from "../stores/auth.ts";
import { setReplyHandler, useChat } from "../stores/chat.ts";
import { toast } from "../stores/toast.ts";

const PROMPTS = ["Spicy food under ₹300", "Vegetarian lunch in 30 minutes", "Jain-friendly options", "Something healthy and affordable"];

function Trace({ traces, activity }: { traces: ToolTrace[]; activity?: string }) {
  const live = activity !== undefined;
  const [open, setOpen] = useState(false);
  if (!live && !traces.length) return null;
  const rows = (
    <ul className="space-y-1.5 border-l-2 border-line pl-3.5 text-sm text-soft">
      {traces.map((t) => <li key={t.id} className="flex items-start gap-2">{t.ok === null ? <Loader2 size={14} className="mt-1 shrink-0 animate-spin text-coral" aria-hidden /> : t.ok ? <Check size={14} strokeWidth={3} className="mt-1 shrink-0 text-leaf" aria-hidden /> : <CircleAlert size={14} className="mt-1 shrink-0 text-turmeric-ink" aria-hidden />}<span>{t.label}{t.summary && <span className="text-faint"> · {t.summary}</span>}</span></li>)}
      {activity && !traces.some((t) => t.ok === null) && <li className="flex items-center gap-2"><Loader2 size={14} className="shrink-0 animate-spin text-coral" aria-hidden />{activity}</li>}
    </ul>
  );
  if (live) return traces.length || activity ? rows : null;
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="-my-1.5 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-soft hover:text-ink lg:min-h-8">{plural(traces.length, "step")} taken<ChevronDown size={15} aria-hidden className={`transition-transform ${open ? "rotate-180" : ""}`} /></button>
      {open && <div className="mt-1.5">{rows}</div>}
    </div>
  );
}
function Cards({ cards, previewLive }: { cards: ChatMessage["cards"]; previewLive?: boolean }) {
  return (
    <>
      {!!cards.recommendations?.length && <div className="grid gap-3 sm:grid-cols-[repeat(auto-fit,minmax(300px,1fr))]">{cards.recommendations.map((r) => <DishCard key={r.dish.id} compact dish={r.dish} restaurant={r.restaurant} />)}</div>}
      {cards.cart && !cards.preview && !cards.order && cards.cart.items.length > 0 && (
        <div className="max-w-lg rounded-2xl border border-line bg-card px-4 py-3 text-[15px]"><p className="font-semibold">Cart at {cards.cart.restaurant?.name}</p><ul className="mt-1.5 space-y-1 text-soft">{cards.cart.items.map((i) => <li key={i.id} className="flex justify-between gap-4 tabular"><span>{i.quantity} × {i.name}</span><span>{rupees(i.subtotal)}</span></li>)}</ul><p className="mt-2 flex justify-between border-t border-line pt-2 font-bold tabular"><span>Total</span><span>{rupees(cards.cart.total)}</span></p></div>
      )}
      {cards.preview && !previewLive && !cards.order && <p className="max-w-lg rounded-xl bg-sunk px-3.5 py-2.5 text-sm text-soft">Order summary: {cards.preview.restaurant.name}, {rupees(cards.preview.total)}. This summary is no longer active.</p>}
      {cards.order && <OrderCard order={cards.order} />}
      {cards.orders?.map((o) => <OrderCard key={o.id} order={o} />)}
    </>
  );
}
function Bubble({ m, previewLive }: { m: ChatMessage; previewLive: boolean }) {
  if (m.role === "user") return <div className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-ink px-4 py-2.5 text-white [overflow-wrap:anywhere]"><span className="sr-only">You said: </span>{m.content}</div>;
  return <div className="flex gap-3"><Mark size={30} /><div className="min-w-0 flex-1 space-y-3.5 pt-0.5"><span className="sr-only">Genie said: </span><Trace traces={m.cards.traces ?? []} />{m.content && <RichText text={m.content} />}<Cards cards={m.cards} previewLive={previewLive} /></div></div>;
}

function Composer({ onSend, voiceSends }: { onSend: (t: string) => void; voiceSends: boolean }) {
  const [text, setText] = useState("");
  const working = useChat((s) => !!s.draft);
  const stop = useChat((s) => s.stop);
  const box = useRef<HTMLTextAreaElement>(null);
  const voice = useSpeechInput({
    interim: setText, error: (m) => toast(m, "error"),
    // With an order waiting, misheard words could approve it, so the person presses send.
    final: (t) => { if (voiceSends && !useChat.getState().draft) { setText(""); onSend(t); } else { setText(t); box.current?.focus(); } },
  });
  useEffect(() => { const b = box.current; if (b) { b.style.height = "auto"; b.style.height = `${Math.min(b.scrollHeight, 150)}px`; } }, [text]);
  const submit = () => { if (!text.trim() || working) return; onSend(text); setText(""); };
  const icon = "grid size-11 shrink-0 place-items-center rounded-xl";
  return (
    <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="flex items-end gap-1.5 rounded-2xl border border-line-strong bg-card p-1.5 shadow-slip focus-within:border-coral focus-within:ring-2 focus-within:ring-coral/30">
      <label htmlFor="ask" className="sr-only">Message Genie</label>
      <textarea id="ask" ref={box} rows={1} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder={voice.listening ? "Listening…" : "Ask for food, any way you like"}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
        className="min-h-11 flex-1 resize-none bg-transparent px-3 py-2.5 text-base leading-6 outline-none placeholder:text-faint" />
      {canListen() && <button type="button" onClick={voice.toggle} aria-pressed={voice.listening} aria-label={voice.listening ? "Stop listening" : "Speak your request"} className={`${icon} ${voice.listening ? "bg-coral-wash text-coral" : "text-soft hover:bg-sunk hover:text-ink"}`}><Mic size={19} aria-hidden /></button>}
      {working ? <button type="button" onClick={stop} aria-label="Stop Genie" className={`${icon} bg-ink text-white`}><Square size={15} fill="currentColor" aria-hidden /></button>
        : <button type="submit" disabled={!text.trim()} aria-label="Send" className={`${icon} bg-coral text-white hover:bg-coral-deep disabled:bg-sunk disabled:text-faint`}><ArrowUp size={20} aria-hidden /></button>}
    </form>
  );
}

function Home({ onSend }: { onSend: (t: string) => void }) {
  const recs = useLoad(api.recommendations, "recs");
  return (
    <div className="mx-auto w-full max-w-4xl px-4 pb-8 pt-8 sm:px-8 sm:pt-14">
      <h1 className="max-w-xl text-[40px] font-extrabold leading-[1.02] tracking-[-0.03em] sm:text-[60px]">What are you craving today?</h1>
      <p className="mt-4 max-w-md text-lg text-soft">Tell Genie what you want. We'll find the right food for you.</p>
      <ul className="mt-7 flex flex-wrap gap-2">{PROMPTS.map((p) => <li key={p}><button type="button" onClick={() => onSend(p)} className="min-h-11 rounded-full border border-line-strong bg-card px-4 text-[15px] font-medium hover:border-coral hover:bg-coral-wash">{p}</button></li>)}</ul>
      {(recs.loading || !!recs.data?.items.length) && (
        <section className="mt-12" aria-labelledby="recs">
          <h2 id="recs" className="text-2xl font-bold">{recs.data?.heading ?? "Looking at the menus"}</h2>
          {recs.data?.reason && <p className="mt-1 text-soft">{recs.data.reason}</p>}
          <div className="mt-4 grid gap-3 sm:grid-cols-[repeat(auto-fill,minmax(300px,1fr))]">{recs.data ? recs.data.items.map((r) => <DishCard key={r.dish.id} compact dish={r.dish} restaurant={r.restaurant} />) : [1, 2].map((i) => <Skeleton key={i} className="h-44" />)}</div>
        </section>
      )}
    </div>
  );
}

export function ChatPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const c = useChat();
  const provider = useAuth((s) => s.meta?.provider);
  const [voiceOn, setVoiceOn] = useState(() => localStorage.getItem("twiggy.speak") === "1");
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const route = useRef(id);
  route.current = id;
  useTitle(id ? c.list.find((x) => x.id === id)?.title ?? "Chat" : "");
  useEffect(() => { stick.current = true; if (id) void useChat.getState().open(id); else if (useChat.getState().id) useChat.getState().blank(); }, [id]);
  useEffect(() => {
    setReplyHandler((t) => voiceOn && speak(plainText(t)));
    localStorage.setItem("twiggy.speak", voiceOn ? "1" : "0");
    return () => { setReplyHandler(() => {}); if (canSpeak()) speechSynthesis.cancel(); };
  }, [voiceOn]);
  useEffect(() => { const s = scroller.current; if (s && stick.current && c.messages.length) s.scrollTop = s.scrollHeight; }, [c.messages, c.draft, c.pending, c.error]);
  const send = (t: string) => { stick.current = true; void c.send(t, (cid) => { if (!route.current) nav(`/c/${cid}`, { replace: true }); }); };
  const last = c.messages.at(-1);
  const lastPreview = c.messages.findLast((m) => m.cards.preview)?.id;
  const suggestions = !c.draft && !c.pending && last?.role === "assistant" ? last.cards.suggestions ?? [] : [];
  if (id && c.missing) return <div className="p-6 pt-16"><Empty title="This chat isn't here" action={<Button onClick={() => nav("/")}>Start a new chat</Button>}>It may have been deleted, or it belongs to another account.</Empty></div>;
  const thread = c.messages.length > 0 || c.draft;
  return (
    <div className="flex h-full flex-col">
      <div ref={scroller} onScroll={(e) => { const s = e.currentTarget; stick.current = s.scrollHeight - s.scrollTop - s.clientHeight < 90; }} className="min-h-0 flex-1 overflow-y-auto">
        {!thread && !id ? <Home onSend={send} /> : (
          <div className="mx-auto max-w-3xl space-y-7 px-4 py-6 sm:px-6 lg:pt-16 xl:pt-8">
            {c.loading && <Loading label="Opening chat" />}
            {!c.loading && !thread && !c.error && <p className="pt-10 text-center text-soft">Say what you feel like eating.</p>}
            {c.messages.map((m) => <Fragment key={m.id}><Bubble m={m} previewLive={!!c.pending && m.id === lastPreview} /></Fragment>)}
            {c.draft && <div className="flex gap-3"><Mark size={30} working /><div className="min-w-0 flex-1 space-y-3.5 pt-0.5"><Trace traces={c.draft.traces} activity={c.draft.activity} />{c.draft.text && <RichText text={c.draft.text} />}<Cards cards={c.draft.cards} previewLive /></div></div>}
            {c.pending && !c.draft && <div className="sm:pl-[42px]"><ConfirmCard preview={c.pending} busy={c.confirming} onConfirm={c.confirm} onDecline={c.decline} onRefresh={() => send("Show me the order summary again")} /></div>}
            {c.voided && <Notice tone="warn" action={<Button small variant="dark" onClick={() => send("Show me the order summary again")}>New summary</Button>}>Your cart changed, so the earlier summary no longer applies.</Notice>}
            {c.error && <Notice tone="error" action={c.error.retry ? <Button small variant="outline" onClick={() => send(c.error!.retry!)}>Try again</Button> : undefined}>{c.error.message}</Notice>}
            {suggestions.length > 0 && <ul className="flex flex-wrap gap-2 sm:pl-[42px]">{suggestions.map((s) => <li key={s}><button type="button" onClick={() => send(s)} className="min-h-11 rounded-full border border-line-strong bg-card px-4 text-sm font-medium hover:border-coral hover:bg-coral-wash lg:min-h-9">{s}</button></li>)}</ul>}
          </div>
        )}
      </div>
      <p role="status" aria-live="polite" className="sr-only">{c.draft ? c.draft.activity : last?.role === "assistant" ? `Genie: ${plainText(last.content)}` : ""}</p>
      <div className="shrink-0 px-3 pb-3 pt-1 sm:px-6"><div className="mx-auto max-w-3xl"><Composer onSend={send} voiceSends={!c.pending} />
        <div className="mt-1.5 flex items-center justify-between gap-3 text-[13px] text-faint"><p>{provider === "rules" && "Basic mode, no AI model. "}Genie always asks before it orders.</p>{canSpeak() && <Speaker on={voiceOn} set={setVoiceOn} />}</div></div></div>
    </div>
  );
}
const Speaker = ({ on, set }: { on: boolean; set: (v: boolean) => void }) => <button type="button" aria-pressed={on} onClick={() => set(!on)} className="inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 text-[13px] font-semibold text-soft hover:bg-sunk hover:text-ink lg:min-h-9">{on ? <Volume2 size={16} aria-hidden /> : <VolumeX size={16} aria-hidden />}{on ? "Reading aloud" : "Read aloud"}</button>;
