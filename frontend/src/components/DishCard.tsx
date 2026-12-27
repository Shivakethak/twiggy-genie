import type { Dish, VegType } from "@twiggy/shared";
import { Check, Clock, Flame, Plus, Star, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useCart } from "../stores/cart.ts";
import { DishArt } from "./DishArt.tsx";
import { SPICE, allergenText, rupees } from "./format.ts";
import { Button } from "./ui.tsx";

const VEG = { veg: ["#1C7443", "Veg"], egg: ["#8A5B00", "Egg"], nonveg: ["#9B2C1D", "Non-veg"] } as const;
/** The Indian square-and-dot food mark, always paired with a word. */
export function VegMark({ type, label = true }: { type: VegType; label?: boolean }) {
  const [c, text] = VEG[type];
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold" style={{ color: c }}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden><rect x="1" y="1" width="12" height="12" rx="2" fill="none" stroke={c} strokeWidth="1.700" />{type === "nonveg" ? <path d="M7 3.800 10.300 10H3.700Z" fill={c} /> : <circle cx="7" cy="7" r="3" fill={c} />}</svg>
      <span className={label ? "" : "sr-only"}>{text}</span>
    </span>
  );
}
export function Spice({ level }: { level: number | null }) {
  if (level === null) return <span className="text-[13px] text-faint">Spice not listed</span>;
  return <span className="inline-flex items-center gap-1 text-[13px] font-medium text-soft"><Flame size={14} aria-hidden className={level >= 4 ? "text-chilli" : "text-faint"} fill={level >= 4 ? "currentColor" : "none"} />{SPICE[level]}</span>;
}
export const Rating = ({ value }: { value: number | null }) => value === null ? null : <span className="inline-flex items-baseline gap-1 font-semibold tabular"><Star size={13} className="translate-y-px text-turmeric-ink" fill="currentColor" aria-hidden /><span className="sr-only">Rated </span>{value.toFixed(1)}</span>;

interface Props {
  dish: Dish; restaurant?: { id: string; name: string; rating?: number | null }; compact?: boolean; disabled?: string | null;
  addLabel?: string; onAdd?: (dish: Dish) => Promise<unknown>;
}
export function DishCard({ dish, restaurant, compact, disabled, addLabel = "Add", onAdd }: Props) {
  const busy = useCart((s) => !!s.busy[dish.id]);
  const add = useCart((s) => s.add);
  const inCart = useCart((s) => (onAdd ? 0 : s.cart?.items.filter((i) => i.dish_id === dish.id).reduce((n, i) => n + i.quantity, 0) ?? 0));
  const [own, setOwn] = useState(false);
  const click = async () => { if (!onAdd) return void add(dish); setOwn(true); try { await onAdd(dish); } finally { setOwn(false); } };
  const blocked = disabled || (dish.is_available ? null : "Not available");
  return (
    <article className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-card">
      <div className="flex gap-3.5 p-3.5">
        <DishArt name={dish.name} className={`rounded-xl ${compact ? "h-19 w-21" : "h-24 w-26"}`} />
        <div className="min-w-0 flex-1">
          <h3 className="font-sans text-[16px] font-bold leading-snug">{dish.name}</h3>
          {restaurant && <p className="mt-0.5 truncate text-sm text-soft"><Link to={`/restaurants/${restaurant.id}`} className="underline decoration-line-strong underline-offset-2 hover:text-ink">{restaurant.name}</Link>{restaurant.rating != null && <> · <Rating value={restaurant.rating} /></>}</p>}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <VegMark type={dish.veg_type} />
            {dish.jain_friendly && <span className="text-[13px] font-semibold text-leaf">Jain-friendly</span>}
            <Spice level={dish.spice_level} />
          </div>
          <p className="mt-1 text-[13px] text-soft">{allergenText(dish)}</p>
        </div>
      </div>
      {dish.match_reasons.length > 0 && (
        <ul className="flex flex-wrap gap-x-3.5 gap-y-1 px-3.5 pb-3 text-[13px] text-leaf" aria-label="Why this matches">
          {dish.match_reasons.map((r) => <li key={r} className="inline-flex items-center gap-1"><Check size={13} aria-hidden strokeWidth={3} />{r}</li>)}
        </ul>
      )}
      {dish.warnings.map((w) => <p key={w} className="mx-3.5 mb-3 flex gap-2 rounded-lg bg-turmeric-wash px-2.5 py-2 text-[13px] font-medium text-turmeric-ink"><TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />{w}</p>)}
      <div className="mt-auto flex items-center justify-between gap-3 border-t border-line px-3.5 py-2">
        <div className="flex flex-wrap items-baseline gap-x-3"><span className="text-lg font-bold tabular">{rupees(dish.price)}</span>
          {dish.eta_minutes !== null && <span className="inline-flex items-center gap-1 whitespace-nowrap text-[13px] text-soft"><Clock size={13} aria-hidden className="self-center" />about {dish.eta_minutes} min</span>}</div>
        {blocked ? <span className="py-3 text-sm font-semibold text-faint lg:py-2">{blocked}</span>
          : <Button small variant={inCart ? "dark" : "primary"} busy={busy || own} onClick={click} aria-label={`${addLabel} ${dish.name}${inCart ? `, ${inCart} already in cart` : ""}`}>{!(busy || own) && <Plus size={16} aria-hidden />}{inCart ? `${inCart} in cart` : addLabel}</Button>}
      </div>
    </article>
  );
}
