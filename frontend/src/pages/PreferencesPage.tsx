import type { Diet } from "@twiggy/shared";
import { X } from "lucide-react";
import { Suspense, lazy, useState } from "react";
import { AllergenPicker, DietPicker } from "../components/ProfileFields.tsx";
import { plural, rupees } from "../components/format.ts";
import { Button, Field, Notice, PageHead, Skeleton } from "../components/ui.tsx";
import { useLoad, useTitle } from "../hooks/index.ts";
import { api, errorText } from "../services/api.ts";
import { useAuth } from "../stores/auth.ts";
import { useCart } from "../stores/cart.ts";
import { toast } from "../stores/toast.ts";

const SpendChart = lazy(() => import("../components/SpendChart.tsx"));
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
export function PreferencesPage() {
  useTitle("Preferences");
  const user = useAuth((s) => s.user)!;
  const save = useAuth((s) => s.save);
  const [diet, setDiet] = useState<Diet>(user.diet);
  const [allergens, setAllergens] = useState(user.allergens);
  const [budget, setBudget] = useState(user.default_budget?.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const taste = useLoad(api.taste, "taste");
  const orders = useLoad(api.orders, "orders");
  const [kind, setKind] = useState<"cuisine" | "dish" | "note">("dish");
  const [value, setValue] = useState("");
  const [adding, setAdding] = useState(false);
  const dirty = diet !== user.diet || !same(allergens, user.allergens) || budget !== (user.default_budget?.toString() ?? "");
  const t = taste.data;
  const paid = orders.data?.filter((o) => o.status !== "CANCELLED") ?? [];
  const pref = async (fn: () => ReturnType<typeof api.taste>) => { setAdding(true); try { taste.setData(await fn()); setValue(""); } catch (e) { toast(errorText(e), "error"); } finally { setAdding(false); } };
  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:px-8 sm:py-9">
      <PageHead title="Preferences">Your diet and allergies apply to every search, cart and order, whoever places it: you, Genie or a connected assistant.</PageHead>
      <form className="space-y-7 rounded-2xl border border-line bg-card p-5 sm:p-6" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setError(null); try { await save({ diet, allergens, default_budget: budget ? Number(budget) : null }); toast("Preferences saved"); void useCart.getState().load(); } catch (x) { setError(errorText(x)); } finally { setBusy(false); } }}>
        <DietPicker value={diet} onChange={setDiet} />
        <AllergenPicker value={allergens} onChange={setAllergens} />
        <Field className="max-w-xs" label="Budget per order, in rupees" type="number" inputMode="numeric" min={1} max={100000} step={1} placeholder="No budget" value={budget} onChange={(e) => setBudget(e.target.value)} />
        {error && <Notice tone="error">{error}</Notice>}
        <Button type="submit" busy={busy} disabled={!dirty}>Save preferences</Button>
      </form>
      <section className="mt-11"><h2 className="text-2xl font-bold">What you've told Genie</h2><p className="mt-1 text-soft">Tastes to lean towards. Remove one any time.</p>
        <ul className="mt-4 flex flex-wrap gap-2">{t?.confirmed.map((c) => <li key={c.id} className="inline-flex min-h-11 items-center gap-1 rounded-full bg-sunk pl-4 text-[15px] font-medium lg:min-h-9">{c.value}<button type="button" disabled={adding} aria-label={`Remove ${c.value}`} onClick={() => pref(() => api.removePreference(c.id))} className="grid size-11 place-items-center rounded-full text-soft hover:text-chilli lg:size-9"><X size={15} aria-hidden /></button></li>)}{t && !t.confirmed.length && <li className="text-soft">Nothing yet.</li>}</ul>
        <form className="mt-4 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (value.trim()) void pref(() => api.addPreference(kind, value.trim())); }}>
          <select aria-label="Type of preference" className="field !w-auto" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}><option value="dish">Dish I like</option><option value="cuisine">Cuisine I like</option><option value="note">Note</option></select>
          <label htmlFor="pv" className="sr-only">Preference</label><input id="pv" className="field !w-auto min-w-0 flex-1" maxLength={80} placeholder={kind === "dish" ? "Masala dosa" : kind === "cuisine" ? "South Indian" : "Less oil"} value={value} onChange={(e) => setValue(e.target.value)} />
          <Button type="submit" variant="outline" busy={adding} disabled={!value.trim()}>Add</Button></form></section>
      <section className="mt-11"><h2 className="text-2xl font-bold">Learned from your orders</h2>
        {taste.error && <div className="mt-3"><Notice tone="error" action={<Button small variant="outline" onClick={taste.reload}>Try again</Button>}>{taste.error}</Notice></div>}
        {!t && taste.loading && <Skeleton className="mt-4 h-32" />}
        {t && t.order_count === 0 && <p className="mt-2 text-soft">Order a few times and Genie will know your usual.</p>}
        {t && t.order_count > 0 && <>
          <p className="mt-1 text-soft">From {plural(t.order_count, "order")}{t.typical_spend && `, usually around ${rupees(t.typical_spend.median)}`}.</p>
          <div className="mt-5 grid gap-x-10 gap-y-6 sm:grid-cols-2">{([["Dishes", t.frequent_dishes.map((d) => [d.name, d.restaurant_name, `${d.times}×`])], ["Restaurants", t.frequent_restaurants.map((r) => [r.name, "", plural(r.orders, "order")])]] as const).map(([h, rows]) => <div key={h}><h3 className="font-sans text-sm font-bold">{h}</h3><ul className="mt-1 divide-y divide-line">{rows.slice(0, 5).map(([a, b, c], i) => <li key={i} className="flex justify-between gap-3 py-2"><span>{a}{b && <span className="block text-sm text-soft">{b}</span>}</span><span className="shrink-0 text-sm text-soft tabular">{c}</span></li>)}</ul></div>)}</div></>}
        {paid.length >= 3 && <div className="mt-8"><h3 className="mb-3 font-sans text-sm font-bold">Spend on your last {Math.min(10, paid.length)} orders</h3><Suspense fallback={<Skeleton className="h-52" />}><SpendChart orders={paid} /></Suspense></div>}
      </section>
    </div>
  );
}
