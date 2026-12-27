import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useAuth } from "../stores/auth.ts";
import { useCart } from "../stores/cart.ts";
import { CheckoutDialog } from "./CheckoutDialog.tsx";
import { Totals } from "./ConfirmCard.tsx";
import { DishArt } from "./DishArt.tsx";
import { plural, rupees } from "./format.ts";
import { Button, Dialog, Notice, Skeleton, Stepper } from "./ui.tsx";

function BudgetBar({ total, budget }: { total: number; budget: number }) {
  const over = total > budget;
  return (
    <div>
      <div className="mb-1.5 flex justify-between text-sm font-semibold tabular"><span>{over ? `${rupees(total - budget)} over budget` : `${rupees(budget - total)} left`}</span><span className="font-medium text-soft">Budget {rupees(budget)}</span></div>
      <div role="meter" aria-label="Budget used" aria-valuemin={0} aria-valuemax={budget} aria-valuenow={Math.min(total, budget)} aria-valuetext={`${rupees(total)} of ${rupees(budget)}`} className="h-2.5 overflow-hidden rounded-full bg-sunk">
        <div className={`h-full rounded-full transition-[width] duration-500 ${over ? "bg-chilli" : "bg-leaf"}`} style={{ width: `${Math.min(100, (total / budget) * 100)}%` }} />
      </div>
    </div>
  );
}
export function CartPanel() {
  const { cart, loading, error, busy, load, quantity, clear } = useCart();
  const budgetPref = useAuth((s) => s.user?.default_budget ?? null);
  const [checkout, setCheckout] = useState(false);
  const [askClear, setAskClear] = useState(false);
  if (!cart) return <div className="p-5">{error && !loading ? <Notice tone="error" action={<Button small variant="outline" onClick={load}>Retry</Button>}>{error}</Notice> : <div className="space-y-3"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-16" /><Skeleton className="h-16" /></div>}</div>;
  const budget = cart.budget ?? budgetPref;
  if (!cart.items.length) return (
    <div className="p-5">
      <div className="slip-wrap"><div className="slip rounded-t-2xl px-5 pt-6 text-center">
        <svg viewBox="0 0 120 70" className="mx-auto h-20" aria-hidden><ellipse cx="60" cy="58" rx="46" ry="9" fill="#F3EBDF" /><ellipse cx="60" cy="50" rx="44" ry="14" fill="#fff" stroke="#E6DBCA" strokeWidth="2" /><ellipse cx="60" cy="48" rx="30" ry="8.500" fill="#F3EBDF" /></svg>
        <p className="mt-2 font-display text-lg font-semibold">Your plate is empty</p>
        <p className="mt-1 text-sm text-soft">Ask Genie for something, or add a dish from Discover.</p>
        {budget !== null && <p className="mt-4 border-t-2 border-dashed border-line pt-3 text-sm text-soft">Budget per order: <strong className="text-ink">{rupees(budget)}</strong></p>}
      </div></div>
    </div>
  );
  return (
    <div className="p-4">
      <div className="slip-wrap"><div className="slip space-y-4 rounded-t-2xl px-4 pt-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0"><p className="font-display text-lg font-semibold leading-tight">{cart.restaurant?.name}</p><p className="mt-0.5 text-sm text-soft">{plural(cart.item_count, "item")}{cart.eta_minutes !== null && ` · about ${cart.eta_minutes} min`}</p></div>
          <Button variant="quiet" small className="-mr-1 !px-2.5" onClick={() => setAskClear(true)}><Trash2 size={15} aria-hidden />Clear</Button>
        </div>
        {cart.restaurant && !cart.restaurant.is_open && <Notice tone="warn">This restaurant is closed right now, so it can't take orders.</Notice>}
        <ul className="space-y-3.5">
          {cart.items.map((i) => (
            <li key={i.id} className="grid grid-cols-[auto_1fr] gap-x-3">
              <DishArt name={i.name} className="h-14 w-15 rounded-lg" />
              <div className="min-w-0"><p className="text-[15px] font-semibold leading-snug">{i.name}</p>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2"><Stepper value={i.quantity} label={i.name} busy={busy[i.id]} onChange={(q) => quantity(i.id, q)} />
                  <span className="text-right text-[15px] font-bold tabular">{rupees(i.subtotal)}{i.quantity > 1 && <span className="block text-[13px] font-medium text-soft">{rupees(i.unit_price)} each</span>}</span></div></div>
            </li>
          ))}
        </ul>
        <div className="perf" />
        <Totals t={cart} />
        {budget !== null && budget > 0 && <BudgetBar total={cart.total} budget={budget} />}
        {cart.warnings.filter((w) => !/budget/i.test(w)).map((w) => <Notice key={w} tone="warn">{w}</Notice>)}
        <Button className="w-full" onClick={() => setCheckout(true)} disabled={cart.restaurant ? !cart.restaurant.is_open : false}>Review order</Button>
      </div></div>
      <CheckoutDialog open={checkout} onClose={() => setCheckout(false)} />
      <Dialog open={askClear} onClose={() => setAskClear(false)} title="Clear your cart?"><div className="space-y-5 p-5"><p className="text-soft">This removes {plural(cart.item_count, "item")} from {cart.restaurant?.name}.</p><div className="flex gap-2.5"><Button className="flex-1" busy={busy.clear} onClick={async () => { await clear(); setAskClear(false); }}>Clear cart</Button><Button variant="outline" onClick={() => setAskClear(false)}>Keep it</Button></div></div></Dialog>
    </div>
  );
}
export function ConflictDialog() {
  const { conflict, dismissConflict, add, busy, cart } = useCart();
  return (
    <Dialog open={!!conflict} onClose={dismissConflict} title="Start a new cart?">
      {conflict && <div className="space-y-5 p-5"><p className="text-soft">Your cart has food from {cart?.restaurant?.name ?? "another restaurant"}, and an order comes from one restaurant. Adding {conflict.dish.name} means emptying it first.</p>
        <div className="flex flex-wrap gap-2.5"><Button className="flex-1" busy={!!busy[conflict.dish.id]} onClick={() => add(conflict.dish, conflict.quantity, true)}>Start a new cart</Button><Button variant="outline" onClick={dismissConflict}>Keep my cart</Button></div></div>}
    </Dialog>
  );
}
