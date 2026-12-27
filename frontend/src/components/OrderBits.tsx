import { ORDER_FLOW, type Order } from "@twiggy/shared";
import { Bike, Check, ChefHat, CircleX, Home, ReceiptText, Store } from "lucide-react";
import { Link } from "react-router-dom";
import { useLive } from "../stores/live.ts";
import { STATUS_COPY, plural, rupees, shortId, time } from "./format.ts";

const ICON = { PLACED: ReceiptText, ACCEPTED: Store, PREPARING: ChefHat, OUT_FOR_DELIVERY: Bike, DELIVERED: Home } as const;
export function StatusPill({ status }: { status: Order["status"] }) {
  const c = status === "DELIVERED" ? "bg-leaf-wash text-leaf" : status === "CANCELLED" ? "bg-chilli-wash text-chilli" : "bg-turmeric-wash text-turmeric-ink";
  return <span className={`inline-block rounded-full px-2.5 py-1 text-[13px] font-bold ${c}`}>{STATUS_COPY[status]}</span>;
}
export function Timeline({ order }: { order: Order }) {
  const at = new Map(order.status_history.map((h) => [h.status, h]));
  const cancelled = at.get("CANCELLED");
  const steps = cancelled ? ORDER_FLOW.filter((s) => at.has(s)) : ORDER_FLOW;
  return (
    <ol className="relative">
      {steps.map((s, i) => {
        const hit = at.get(s);
        const now = !cancelled && order.status === s && s !== "DELIVERED";
        const Icon = hit && !now ? Check : ICON[s];
        return (
          <li key={s} aria-current={now ? "step" : undefined} className="relative flex gap-4 pb-7 last:pb-0">
            {(i < steps.length - 1 || cancelled) && <span aria-hidden className={`absolute left-[19px] top-10 bottom-0 w-0.5 ${at.has(steps[i + 1]!) || cancelled ? "bg-leaf" : "bg-line"}`} />}
            <span className={`grid size-10 shrink-0 place-items-center rounded-full ${now ? "bg-coral text-white ring-4 ring-coral-wash" : hit ? "bg-leaf text-white" : "bg-sunk text-faint"}`}><Icon size={19} aria-hidden /></span>
            <div className="pt-2"><p className={`leading-snug ${hit ? "font-bold" : "text-faint"}`}>{STATUS_COPY[s]}{!hit && <span className="sr-only"> (not yet)</span>}</p>{hit && <p className="text-sm text-soft tabular">{time(hit.at)}</p>}</div>
          </li>
        );
      })}
      {cancelled && <li aria-current="step" className="flex gap-4"><span className="grid size-10 shrink-0 place-items-center rounded-full bg-chilli text-white"><CircleX size={19} aria-hidden /></span><div className="pt-2"><p className="font-bold">Cancelled</p><p className="text-sm text-soft">{time(cancelled.at)}{order.cancel_reason && ` · ${order.cancel_reason}`}</p></div></li>}
    </ol>
  );
}
export function OrderCard({ order: given }: { order: Order }) {
  const live = useLive((s) => s.orders[given.id]);
  const o = live && live.status_history.length >= given.status_history.length ? live : given;
  const step = ORDER_FLOW.indexOf(o.status as (typeof ORDER_FLOW)[number]);
  return (
    <Link to={`/orders/${o.id}`} className="block max-w-lg rounded-2xl border border-line bg-card p-4 transition-colors hover:border-line-strong">
      <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-display text-lg font-semibold">{o.restaurant.name}</p><StatusPill status={o.status} /></div>
      <p className="mt-1 text-sm text-soft">{o.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</p>
      {step >= 0 && <div aria-hidden className="mt-3 flex gap-1">{ORDER_FLOW.map((s, i) => <span key={s} className={`h-1.5 flex-1 rounded-full ${i <= step ? (step === 4 ? "bg-leaf" : "bg-coral") : "bg-sunk"}`} />)}</div>}
      <p className="mt-3 flex flex-wrap justify-between gap-2 text-sm text-soft tabular"><span>Order {shortId(o.id)} · {plural(o.items.reduce((n, i) => n + i.quantity, 0), "item")} · {rupees(o.total)}</span><span className="font-semibold text-coral">{step >= 0 && step < 4 ? "Track order" : "View order"}</span></p>
    </Link>
  );
}
