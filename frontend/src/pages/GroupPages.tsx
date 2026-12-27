import type { Dish, GroupView, RestaurantWithDishes } from "@twiggy/shared";
import { ArrowLeft, Search, Share2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CheckoutDialog } from "../components/CheckoutDialog.tsx";
import { Totals } from "../components/ConfirmCard.tsx";
import { DishCard } from "../components/DishCard.tsx";
import { DIET_COPY } from "../components/ProfileFields.tsx";
import { plural, rupees, time } from "../components/format.ts";
import { Button, Empty, Field, Loading, Notice, PageHead, Skeleton, Stepper } from "../components/ui.tsx";
import { useDebounced, useLoad, useTitle } from "../hooks/index.ts";
import { ApiError, api, errorText } from "../services/api.ts";
import { useAuth } from "../stores/auth.ts";
import { toast } from "../stores/toast.ts";

export function GroupListPage() {
  useTitle("Group order");
  const nav = useNavigate();
  const me = useAuth((s) => s.user);
  const { data, error, loading, reload } = useLoad(api.groups, "groups");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:px-8 sm:py-9">
      <PageHead title="Group order">One cart for everyone. Each person's dishes are checked against their own diet and allergies, and you confirm at the end.</PageHead>
      <form className="flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-card p-5" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { nav(`/group/${(await api.createGroup(name.trim())).code}`); } catch (x) { toast(errorText(x), "error"); setBusy(false); } }}>
        <Field className="min-w-52 flex-1" label="What's the occasion?" required pattern=".*\S.*" maxLength={60} placeholder={`${me?.name.split(" ")[0]}'s office lunch`} value={name} onChange={(e) => setName(e.target.value)} /><Button type="submit" busy={busy}>Start group order</Button></form>
      <h2 className="mb-2 mt-10 text-xl font-bold">Your groups</h2>
      {error && <Notice tone="error" action={<Button small variant="outline" onClick={reload}>Try again</Button>}>{error}</Notice>}
      {!data && loading && <Skeleton className="h-20" />}
      {data && !data.length && <p className="text-soft">Start one above, or open a link a friend sent you.</p>}
      <ul className="divide-y divide-line">{data?.map((g) => <li key={g.id}><Link to={`/group/${g.code}`} className="flex min-h-16 items-center justify-between gap-4 rounded-xl py-3 hover:bg-sunk/60"><span><span className="block font-semibold">{g.name}</span><span className="text-sm text-soft">{g.is_organizer ? "You're organising" : `By ${g.organizer.name}`} · {plural(g.participants.length, "person", "people")}</span></span><span className="text-right text-sm"><span className="block font-bold tabular">{rupees(g.cart.total)}</span><span className={g.status === "OPEN" ? "font-semibold text-leaf" : "text-soft"}>{g.status === "OPEN" ? "Open" : g.status === "ORDERED" ? "Ordered" : "Closed"}</span></span></Link></li>)}</ul>
    </div>
  );
}

function Adder({ group, onAdd }: { group: GroupView; onAdd: (d: Dish) => Promise<void> }) {
  const fixed = group.cart.restaurant;
  const [text, setText] = useState("");
  const q = useDebounced(text.trim());
  const { data, error, loading } = useLoad<RestaurantWithDishes[]>(async () => {
    if (fixed) { const m = await api.menu(fixed.id); return [{ ...m.restaurant, dishes: m.dishes }]; }
    return (await api.restaurants({ query: q || undefined, open_only: true, page: 1, page_size: 6 })).results;
  }, fixed ? fixed.id : `q:${q}`);
  const match = (d: Dish) => !fixed || !q || d.name.toLowerCase().includes(q.toLowerCase());
  const shown = data?.map((r) => ({ ...r, dishes: r.dishes.filter(match).slice(0, fixed ? 30 : 4) })).filter((r) => r.dishes.length) ?? [];
  return (
    <section><h2 className="text-xl font-bold">{fixed ? `Add from ${fixed.name}` : "Pick the first dish"}</h2>
      <p className="mt-1 text-sm text-soft">{fixed ? "Showing dishes that fit your own diet and allergies." : "The first dish sets the restaurant for the whole group."}</p>
      <div className="relative my-4"><Search size={18} aria-hidden className="absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" /><label htmlFor="gq" className="sr-only">Search dishes</label><input id="gq" type="search" className="field !pl-11" placeholder={fixed ? "Search this menu" : "Search a dish or restaurant"} value={text} onChange={(e) => setText(e.target.value)} /></div>
      {error && <Notice tone="error">{error}</Notice>}{!data && loading && <Skeleton className="h-44" />}
      {data && !shown.length && <p className="text-soft">Nothing matches that and fits your profile.</p>}
      <div className={`space-y-6 ${loading ? "opacity-50" : ""}`}>{shown.map((r) => <div key={r.id}>{!fixed && <h3 className="mb-2 font-sans font-bold">{r.name} <span className="font-medium text-soft">{r.cuisine}</span></h3>}<div className="grid gap-3 sm:grid-cols-[repeat(auto-fill,minmax(290px,1fr))]">{r.dishes.map((d) => <DishCard key={d.id} compact dish={d} addLabel="Add mine" onAdd={onAdd} disabled={r.is_open ? null : "Closed"} />)}</div></div>)}</div>
    </section>
  );
}

export function GroupPage() {
  const { code = "" } = useParams();
  const me = useAuth((s) => s.user)!;
  const [g, setG] = useState<GroupView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needJoin, setNeedJoin] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [checkout, setCheckout] = useState(false);
  useTitle(g?.name ?? "Group order");
  const status = g?.status;
  const load = async () => {
    try { const v = await api.group(code); setG(v); setNeedJoin(!v.participants.some((p) => p.is_you)); setError(null); }
    catch (e) { if (e instanceof ApiError && e.status === 403) setNeedJoin(true); else setError(errorText(e)); }
  };
  useEffect(() => { setG(null); void load(); }, [code]);
  useEffect(() => { if (status && status !== "OPEN") return; const t = setInterval(() => { if (!document.hidden) void load(); }, 4000); return () => clearInterval(t); }, [code, status]);
  const act = async (key: string, fn: () => Promise<GroupView>, ok?: string) => { setBusy(key); try { setG(await fn()); setNeedJoin(false); if (ok) toast(ok); } catch (e) { toast(errorText(e), "error"); } finally { setBusy(null); } };
  const share = async () => {
    const url = `${location.origin}/group/${code}`;
    try { if (navigator.share && matchMedia("(pointer: coarse)").matches) await navigator.share({ title: g?.name, url }); else { await navigator.clipboard.writeText(url); toast("Link copied"); } }
    catch (e) { if (!(e instanceof DOMException && e.name === "AbortError")) toast(url); }
  };
  if (!g && !needJoin) return <div className="mx-auto max-w-3xl p-6">{error ? <Empty title="We couldn't open this group" action={<Button onClick={load}>Try again</Button>}>{error}</Empty> : <Loading label="Opening group" />}</div>;
  if (needJoin) return <div className="mx-auto max-w-lg px-4 py-16 text-center"><h1 className="text-3xl font-extrabold">{g ? `Join ${g.name}?` : "Join this group order?"}</h1><p className="mt-3 text-soft">{g ? `${g.organizer.name} is organising. ` : ""}You'll add your own dishes, checked against your diet ({DIET_COPY[me.diet][0].toLowerCase()}) and allergies. The others will see your name, diet and dishes.</p><Button className="mt-6" busy={busy === "join"} onClick={() => act("join", () => api.joinGroup(code))}>Join group order</Button></div>;
  if (!g) return null;
  const open = g.status === "OPEN";
  return (
    <div className="mx-auto max-w-5xl px-4 py-4 sm:px-8 sm:py-6">
      <Link to="/group" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-soft hover:text-ink"><ArrowLeft size={16} aria-hidden />Group orders</Link>
      <PageHead title={g.name} action={open && <Button variant="outline" onClick={share}><Share2 size={16} aria-hidden />Share link</Button>}>{g.is_organizer ? "You're organising." : `${g.organizer.name} is organising.`} {open ? `Open until ${time(g.expires_at)}. Code ${g.code}.` : g.status === "ORDERED" ? "This order has been placed." : "This group is closed."}</PageHead>
      {error && <div className="mb-4"><Notice tone="error">{error}</Notice></div>}
      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="order-2 lg:order-1">{open ? <Adder group={g} onAdd={(d) => act(d.id, () => api.addGroupItem(code, d.id, 1), `Added ${d.name}`)} /> : g.order_id && g.is_organizer ? <Link to={`/orders/${g.order_id}`} className="inline-flex min-h-11 items-center rounded-xl bg-coral px-4 font-semibold text-white">Track the order</Link> : <p className="text-soft">{g.status === "ORDERED" ? `${g.organizer.name} can track this order.` : "No more dishes can be added."}</p>}</div>
        <aside aria-label="Group cart" className="slip-wrap order-1 lg:order-2"><div className="slip space-y-4 rounded-t-2xl px-4 pt-4">
          <p className="font-display text-lg font-semibold">{g.cart.restaurant?.name ?? "Nothing added yet"}</p>
          {g.participants.map((p) => { const items = g.cart.items.filter((i) => i.owner_id === p.id); return (
            <div key={p.id}><p className="flex justify-between gap-3 text-[15px] font-bold"><span>{p.name}{p.is_you && " (you)"} <span className="text-sm font-medium text-soft">{DIET_COPY[p.diet as keyof typeof DIET_COPY]?.[0] ?? p.diet}</span></span><span className="tabular">{rupees(p.subtotal)}</span></p>
              {!items.length && <p className="text-sm text-soft">Still choosing</p>}
              <ul className="mt-1.5 space-y-2">{items.map((i) => <li key={i.id} className="flex items-center justify-between gap-3 text-[15px]"><span>{(!p.is_you || !open) && <span className="font-semibold tabular">{i.quantity} × </span>}{i.name}</span>{p.is_you && open ? <Stepper value={i.quantity} label={i.name} busy={busy === i.id} onChange={(n) => act(i.id, () => (n > 0 ? api.setGroupItem(code, i.id, n) : api.removeGroupItem(code, i.id)))} /> : <span className="text-sm text-soft tabular">{rupees(i.subtotal)}</span>}</li>)}</ul></div>); })}
          <div className="perf" /><Totals t={g.cart} />
          {open && (g.is_organizer ? <Button className="w-full" disabled={!g.cart.items.length} onClick={() => setCheckout(true)}>Review group order</Button> : <p className="text-sm text-soft">{g.organizer.name} will place the order when everyone is ready.</p>)}
        </div></aside>
      </div>
      {g.is_organizer && <CheckoutDialog open={checkout} onClose={() => { setCheckout(false); void load(); }} group={code} />}
    </div>
  );
}
