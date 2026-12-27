import { CUISINES } from "@twiggy/shared";
import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { DishArt } from "../components/DishArt.tsx";
import { DishCard, Rating } from "../components/DishCard.tsx";
import { plural } from "../components/format.ts";
import { Button, Empty, Notice, PageHead, Skeleton } from "../components/ui.tsx";
import { useDebounced, useLoad, useTitle } from "../hooks/index.ts";
import { api } from "../services/api.ts";
import { useAuth } from "../stores/auth.ts";

const SELECTS = [
  ["price", "Price", [["", "Any price"], ["150", "Under ₹150"], ["250", "Under ₹250"], ["400", "Under ₹400"]]],
  ["eta", "Delivery time", [["", "Any time"], ["25", "Within 25 min"], ["35", "Within 35 min"], ["45", "Within 45 min"]]],
  ["spice", "Spice", [["", "Any spice"], ["2", "Mild and up"], ["3", "Medium and up"], ["4", "Hot and up"]]],
  ["rating", "Rating", [["", "Any rating"], ["3.5", "3.5 and up"], ["4", "4.0 and up"], ["4.5", "4.5 and up"]]],
] as const;
export function DiscoverPage() {
  useTitle("Discover");
  const city = useAuth((s) => s.user?.city);
  const [q, setQ] = useSearchParams();
  const [text, setText] = useState(q.get("q") ?? "");
  const query = useDebounced(text.trim());
  const put = (k: string, v: string) => setQ((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); if (k !== "page") n.delete("page"); return n; }, { replace: true });
  useEffect(() => { if (query !== (q.get("q") ?? "")) put("q", query); }, [query]);
  const num = (k: string) => (q.get(k) ? Number(q.get(k)) : undefined);
  const page = num("page") ?? 1;
  const { data, error, loading, reload } = useLoad(() => api.restaurants({ query: q.get("q") || undefined, cuisine: q.get("cuisine") || undefined, max_price: num("price"), max_eta_minutes: num("eta"), spice_level: num("spice"), min_rating: num("rating"), open_only: q.get("closed") !== "1", page, page_size: 10 }), q.toString() + city);
  const filtered = [...q.keys()].some((k) => k !== "page");
  const reset = () => { setText(""); setQ({}, { replace: true }); };
  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-8 sm:py-9">
      <PageHead title={`Eat well in ${city ?? "your city"}`}>Dishes here already fit your diet and allergy settings.</PageHead>
      <div className="relative"><Search size={18} aria-hidden className="absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" /><label htmlFor="q" className="sr-only">Search dishes and restaurants</label><input id="q" type="search" className="field !pl-11" placeholder="Search a dish or restaurant" maxLength={80} value={text} onChange={(e) => setText(e.target.value)} /></div>
      <div role="group" aria-label="Cuisine" className="no-scrollbar -mx-4 mt-4 flex gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:flex-wrap sm:px-0">
        {["", ...CUISINES].map((c) => { const on = (q.get("cuisine") ?? "") === c; return <button key={c} type="button" aria-pressed={on} onClick={() => put("cuisine", c)} className={`min-h-11 shrink-0 rounded-full px-4 text-[15px] font-semibold lg:min-h-9 ${on ? "bg-ink text-white" : "bg-sunk text-soft hover:text-ink"}`}>{c || "All"}</button>; })}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        {SELECTS.map(([k, label, opts]) => <select key={k} aria-label={label} className="field sm:!w-auto" value={q.get(k) ?? ""} onChange={(e) => put(k, e.target.value)}>{opts.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>)}
        <label className="flex min-h-11 cursor-pointer items-center gap-2 px-1 text-[15px] font-medium"><input type="checkbox" className="size-4.5 accent-coral" checked={q.get("closed") !== "1"} onChange={(e) => put("closed", e.target.checked ? "" : "1")} />Open now</label>
        {filtered && <Button variant="quiet" small onClick={reset}>Clear filters</Button>}
      </div>
      <p role="status" className="mb-4 mt-6 text-sm font-medium text-soft">{loading ? "Searching" : data ? `${plural(data.pagination.total, "restaurant")} found` : ""}</p>
      {error && <Notice tone="error" action={<Button small variant="outline" onClick={reload}>Try again</Button>}>{error}</Notice>}
      {data?.notes.map((n) => <div key={n} className="mb-3"><Notice>{n}</Notice></div>)}
      {!data && loading && <div className="space-y-4">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-60" />)}</div>}
      {data && !data.results.length && <Empty title="Nothing matches" action={filtered && <Button onClick={reset}>Clear filters</Button>}>Try a wider price or time, or turn off "Open now" to see restaurants that are closed.</Empty>}
      <div className={`space-y-9 transition-opacity ${loading ? "opacity-50" : ""}`}>
        {data?.results.map((r) => (
          <section key={r.id} aria-labelledby={r.id}>
            <div className="mb-3 flex items-center gap-3.5"><DishArt name={r.cuisine} className="size-13 rounded-xl" />
              <div className="min-w-0 flex-1"><h2 id={r.id} className="truncate text-xl font-bold"><Link to={`/restaurants/${r.id}`} className="hover:text-coral">{r.name}</Link></h2>
                <p className="flex flex-wrap items-center gap-x-2 text-sm text-soft"><Rating value={r.rating} /><span>{r.cuisine}</span>{r.distance_km !== null && <span>{r.distance_km} km</span>}{!r.is_open && <span className="font-semibold text-chilli">{r.closed_reason ?? "Closed"}</span>}</p></div>
              <Link to={`/restaurants/${r.id}`} aria-label={`Full menu at ${r.name}`} className="inline-flex min-h-11 shrink-0 items-center text-sm font-semibold text-coral underline underline-offset-2">Full menu</Link></div>
            <div className="grid gap-3 sm:grid-cols-[repeat(auto-fill,minmax(300px,1fr))]">{r.dishes.slice(0, 4).map((d) => <DishCard key={d.id} compact dish={d} disabled={r.is_open ? null : "Closed"} />)}</div>
          </section>
        ))}
      </div>
      {data && data.pagination.total_pages > 1 && <nav aria-label="Pages" className="mt-10 flex items-center justify-center gap-4"><Button variant="outline" disabled={page <= 1} onClick={() => { put("page", String(page - 1)); document.getElementById("main")?.scrollTo(0, 0); }}>Previous</Button><span className="text-sm tabular">Page {page} of {data.pagination.total_pages}</span><Button variant="outline" disabled={page >= data.pagination.total_pages} onClick={() => { put("page", String(page + 1)); document.getElementById("main")?.scrollTo(0, 0); }}>Next</Button></nav>}
    </div>
  );
}
