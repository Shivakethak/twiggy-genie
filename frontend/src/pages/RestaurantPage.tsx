import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { DishArt } from "../components/DishArt.tsx";
import { DishCard, Rating } from "../components/DishCard.tsx";
import { plural } from "../components/format.ts";
import { Button, Empty, Notice, Skeleton } from "../components/ui.tsx";
import { useLoad, useTitle } from "../hooks/index.ts";
import { api } from "../services/api.ts";

export function RestaurantPage() {
  const { id = "" } = useParams();
  const [sort, setSort] = useState("rating");
  const [spice, setSpice] = useState("");
  const { data, error, loading, reload } = useLoad(() => api.menu(id, spice ? { spice_level: Number(spice) } : {}), id + spice);
  const r = data?.restaurant;
  useTitle(r?.name ?? "Restaurant");
  const dishes = [...(data?.dishes ?? [])].sort((a, b) => sort === "price" ? a.price - b.price : sort === "time" ? a.prep_minutes - b.prep_minutes : (b.rating ?? 0) - (a.rating ?? 0));
  return (
    <div className="mx-auto max-w-5xl px-4 py-4 sm:px-8 sm:py-6">
      <Link to="/discover" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-soft hover:text-ink"><ArrowLeft size={16} aria-hidden />Discover</Link>
      {error && <Notice tone="error" action={<Button small variant="outline" onClick={reload}>Try again</Button>}>{error}</Notice>}
      {!data && loading && <div className="mt-3 space-y-4"><Skeleton className="h-32" /><Skeleton className="h-48" /></div>}
      {r && data && (
        <>
          <header className="mt-1 flex flex-wrap items-center gap-5"><DishArt name={r.cuisine} className="h-28 w-32 rounded-2xl" />
            <div className="min-w-0 flex-1"><h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl">{r.name}</h1>
              <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-soft"><Rating value={r.rating} /><span>{r.cuisine}</span>{r.distance_km !== null && <span>{r.distance_km} km away</span>}{r.opening_hours && <span>Open {r.opening_hours.replace("-", " to ")}</span>}</p>
              <p className="mt-1 text-sm text-soft">{r.description}</p></div></header>
          {!r.is_open && <div className="mt-5"><Notice tone="warn">{r.closed_reason ?? "Closed right now."} You can look at the menu, but not order.</Notice></div>}
          <div className="mb-4 mt-7 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-soft"><strong className="text-ink">{plural(data.dishes.length, "dish", "dishes")}</strong>{data.hidden_count > 0 && `. ${data.hidden_count} hidden because of your diet, allergies or filters.`}</p>
            <div className="flex gap-2"><select aria-label="Spice" className="field !w-auto" value={spice} onChange={(e) => setSpice(e.target.value)}><option value="">Any spice</option><option value="3">Medium and up</option><option value="4">Hot and up</option></select>
              <select aria-label="Sort by" className="field !w-auto" value={sort} onChange={(e) => setSort(e.target.value)}><option value="rating">Top rated</option><option value="price">Lowest price</option><option value="time">Fastest</option></select></div></div>
          {data.notes.map((n) => <div key={n} className="mb-3"><Notice>{n}</Notice></div>)}
          {dishes.length ? <div className={`grid gap-3 sm:grid-cols-[repeat(auto-fill,minmax(300px,1fr))] ${loading ? "opacity-50" : ""}`}>{dishes.map((d) => <DishCard key={d.id} dish={d} disabled={r.is_open ? null : "Closed"} />)}</div>
            : <Empty title="Nothing here fits">No dish at this restaurant matches your diet, allergies and filters.</Empty>}
        </>
      )}
    </div>
  );
}
