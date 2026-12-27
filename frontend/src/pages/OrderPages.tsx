import type { Order } from "@twiggy/shared";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Totals } from "../components/ConfirmCard.tsx";
import { DishArt } from "../components/DishArt.tsx";
import { OrderCard, StatusPill, Timeline } from "../components/OrderBits.tsx";
import { dayTime, rupees, shortId, time } from "../components/format.ts";
import { Button, Dialog, Empty, Field, Loading, Notice, PageHead, Skeleton } from "../components/ui.tsx";
import { useLoad, useTitle } from "../hooks/index.ts";
import { api, errorText } from "../services/api.ts";
import { isActive, useLive } from "../stores/live.ts";

export function OrdersPage() {
  useTitle("Orders");
  const nav = useNavigate();
  const live = useLive((s) => s.orders);
  const { data, error, loading, reload } = useLoad(async () => { const l = await api.orders(); useLive.getState().putAll(l); return l; }, "orders");
  const all = data?.map((o) => live[o.id] ?? o) ?? [];
  const [now, past] = [all.filter(isActive), all.filter((o) => !isActive(o))];
  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8 sm:py-9">
      <PageHead title="Orders" />
      {error && <Notice tone="error" action={<Button small variant="outline" onClick={reload}>Try again</Button>}>{error}</Notice>}
      {!data && loading && <div className="space-y-3"><Skeleton className="h-32" /><Skeleton className="h-32" /></div>}
      {data && !all.length && <Empty title="No orders yet" action={<Button onClick={() => nav("/")}>Ask Genie for food</Button>}>Your orders and their status will show up here.</Empty>}
      {now.length > 0 && <section className="mb-9"><h2 className="mb-3 text-xl font-bold">On the way</h2><div className="grid gap-3 md:grid-cols-2">{now.map((o) => <OrderCard key={o.id} order={o} />)}</div></section>}
      {past.length > 0 && <section><h2 className="mb-1 text-xl font-bold">Earlier</h2><ul className="divide-y divide-line">{past.map((o) => <li key={o.id}><Link to={`/orders/${o.id}`} className="flex items-center gap-4 rounded-xl py-3.5 hover:bg-sunk/60"><DishArt name={o.items[0]?.name ?? o.restaurant.cuisine} className="h-14 w-15 rounded-lg" /><span className="min-w-0 flex-1"><span className="block font-semibold">{o.restaurant.name}</span><span className="block truncate text-sm text-soft">{o.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</span><span className="block text-sm text-faint">{dayTime(o.created_at)}</span></span><span className="shrink-0 text-right"><span className="block font-bold tabular">{rupees(o.total)}</span><span className={`text-sm font-semibold ${o.status === "CANCELLED" ? "text-chilli" : "text-leaf"}`}>{o.status === "CANCELLED" ? "Cancelled" : "Delivered"}</span></span></Link></li>)}</ul></section>}
    </div>
  );
}
export function OrderPage() {
  const { id = "" } = useParams();
  const live = useLive((s) => s.orders[id]);
  const { data, error, loading, reload } = useLoad(async () => { const o = await api.order(id); useLive.getState().put(o); return o; }, id);
  const connected = useLive((s) => s.connected);
  const o: Order | null = live ?? (data?.id === id ? data : null);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState<string | null>(null);
  useTitle(o ? `Order from ${o.restaurant.name}` : "Order");
  const canCancel = !!o?.can_cancel;
  useEffect(() => { if (!canCancel) setAsking(false); }, [canCancel]);
  const cancel = async () => {
    setBusy(true); setFail(null);
    try { const r = await api.cancelOrder(id, reason.trim() || undefined); useLive.getState().put(r.order); if (!r.cancelled) setFail(r.message); }
    catch (e) { setFail(errorText(e)); void reload(); } finally { setBusy(false); setAsking(false); }
  };
  return (
    <div className="mx-auto max-w-4xl px-4 py-4 sm:px-8 sm:py-6">
      <Link to="/orders" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-soft hover:text-ink"><ArrowLeft size={16} aria-hidden />Orders</Link>
      {!o && loading && <Loading label="Finding your order" />}
      {!o && error && <Empty title="We couldn't open this order" action={<Button onClick={reload}>Try again</Button>}>{error}</Empty>}
      {o && (
        <>
          <header className="mb-6 mt-1"><StatusPill status={o.status} /><h1 className="mt-2.5 text-3xl font-extrabold tracking-tight sm:text-4xl">{o.restaurant.name}</h1><p className="mt-1.5 text-soft">Order {shortId(o.id)}, placed {dayTime(o.created_at)}</p></header>
          <p role="status" className="sr-only">Status: {o.status}</p>
          {fail && <div className="mb-4"><Notice tone="error">{fail}</Notice></div>}
          <div className="grid items-start gap-6 md:grid-cols-2">
            <section className="rounded-2xl border border-line bg-card p-5" aria-label="Order progress">
              {isActive(o) && <div className="mb-5 border-b border-line pb-4"><p className="font-display text-2xl font-bold tabular">Expected around {time(o.estimated_delivery)}</p><p className="mt-1 text-sm text-soft">{o.eta_minutes} min estimate from cooking time and distance. Simulated delivery, runs faster than real time.</p></div>}
              <Timeline order={o} />
              {isActive(o) && !connected && <p className="mt-5 text-sm text-faint">Live updates are reconnecting. Checking every 10 seconds.</p>}
              {isActive(o) && (canCancel ? <Button variant="danger" className="mt-6 w-full" onClick={() => setAsking(true)}>Cancel order</Button> : <p className="mt-6 text-sm text-soft">The kitchen has started, so this order can't be cancelled.</p>)}
            </section>
            <section aria-label="Receipt" className="slip-wrap"><div className="slip space-y-4 rounded-t-2xl px-5 pt-5">
              <h2 className="text-lg font-semibold">Receipt</h2>
              <ul className="space-y-2">{o.items.map((i) => <li key={i.dish_id + i.owner_id} className="flex justify-between gap-4"><span><span className="font-bold tabular">{i.quantity} ×</span> {i.name}{new Set(o.items.map((x) => x.owner_id)).size > 1 && <span className="text-soft"> for {i.owner_name}</span>}</span><span className="tabular">{rupees(i.subtotal)}</span></li>)}</ul>
              <div className="perf" /><Totals t={o} />
              <div className="text-sm text-soft"><p className="font-semibold text-ink">Deliver to</p><p>{o.delivery_address}</p>{o.special_instructions && <p className="mt-2">Note: {o.special_instructions}</p>}</div>
            </div></section>
          </div>
          <Dialog open={asking} onClose={() => setAsking(false)} title="Cancel this order?"><div className="space-y-5 p-5"><p className="text-soft">The restaurant hasn't started cooking, so you can still cancel.</p><Field label="Reason (optional)" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /><div className="flex gap-2.5"><Button className="flex-1" busy={busy} onClick={cancel}>Cancel order</Button><Button variant="outline" onClick={() => setAsking(false)}>Keep order</Button></div></div></Dialog>
        </>
      )}
    </div>
  );
}
