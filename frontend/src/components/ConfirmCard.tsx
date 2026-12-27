import type { OrderPreview } from "@twiggy/shared";
import { Clock, MapPin, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { useSecondsLeft } from "../hooks/index.ts";
import { rupees, shortId } from "./format.ts";
import { Button, Notice } from "./ui.tsx";

export function Totals({ t }: { t: { subtotal: number; delivery_fee: number; taxes: number; total: number } }) {
  const row = "flex justify-between gap-4";
  return (
    <dl className="space-y-1 text-sm text-soft tabular">
      <div className={row}><dt>Subtotal</dt><dd>{rupees(t.subtotal)}</dd></div>
      <div className={row}><dt>Delivery</dt><dd>{t.delivery_fee ? rupees(t.delivery_fee) : "Free"}</dd></div>
      <div className={row}><dt>Taxes</dt><dd>{t.taxes ? rupees(t.taxes) : "None added"}</dd></div>
      <div className={`${row} pt-1 text-lg font-bold text-ink`}><dt>Total</dt><dd>{rupees(t.total)}</dd></div>
    </dl>
  );
}

interface Props { preview: OrderPreview; busy: boolean; onConfirm: () => void; onDecline: () => void; onRefresh: () => void }
export function ConfirmCard({ preview: p, busy, onConfirm, onDecline, onRefresh }: Props) {
  const left = useSecondsLeft(p.expires_at);
  const second = p.stage >= 2;
  const [ticked, setTicked] = useState<string | null>(null);
  const agreed = ticked === p.confirmation_id;
  const many = new Set(p.items.map((i) => i.owner_id)).size > 1;
  return (
    <section aria-label={second ? "Second confirmation" : "Confirm your order"} className="slip-wrap max-w-lg animate-rise">
      <div className="slip rounded-t-2xl">
        <header className={`rounded-t-2xl px-5 py-3.5 ${second ? "bg-turmeric text-ink" : "bg-ink text-white"}`}>
          <h3 className="text-lg font-semibold">{second ? "One more check: this is a large order" : "Check your order"}</h3>
          <p className={`text-sm ${second ? "text-ink" : "text-white/80"}`}>{second ? `It comes to ${rupees(p.total)}. Orders above ₹2,000 need a second yes.` : "Nothing is ordered until you confirm."}</p>
        </header>
        <div className="space-y-4 px-5 pt-4">
          <p className="font-display text-lg font-semibold">{p.restaurant.name}</p>
          <ul className="space-y-1.5 text-[15px]">
            {p.items.map((i) => <li key={i.id} className="flex justify-between gap-4"><span><span className="font-bold tabular">{i.quantity} ×</span> {i.name}{many && <span className="text-soft"> for {i.owner_name}</span>}</span><span className="tabular">{rupees(i.subtotal)}</span></li>)}
          </ul>
          <div className="perf" />
          <Totals t={p} />
          {p.over_budget_by > 0 && <Notice tone="warn">This is {rupees(p.over_budget_by)} over your {rupees(p.budget ?? 0)} budget.</Notice>}
          {p.warnings.filter((w) => !(p.over_budget_by > 0 && /budget/i.test(w))).map((w) => <Notice key={w} tone="warn">{w}</Notice>)}
          <div className="space-y-1.5 text-sm text-soft">
            <p className="flex gap-2"><MapPin size={16} className="mt-0.5 shrink-0" aria-hidden /><span>Deliver to <strong className="text-ink">{p.delivery_address}</strong></span></p>
            <p className="flex gap-2"><Clock size={16} className="mt-0.5 shrink-0" aria-hidden />About {p.eta_minutes} min (estimate)</p>
            {p.special_instructions && <p>Note to restaurant: {p.special_instructions}</p>}
            {p.allergen_validation.checked_for.length > 0 && <p>Checked against menu listings for {p.allergen_validation.checked_for.map((a) => a.replaceAll("_", " ")).join(", ")}.</p>}
          </div>
          {second && left > 0 && (
            <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-line-strong px-3.5 py-2 text-[15px] font-medium">
              <input type="checkbox" className="size-5 accent-coral" checked={agreed} onChange={(e) => setTicked(e.target.checked ? p.confirmation_id : null)} />Yes, I want to spend {rupees(p.total)}
            </label>
          )}
          {left > 0 ? (
            <div className="flex flex-wrap gap-2.5">
              <Button className="flex-1 whitespace-nowrap" busy={busy} disabled={second && !agreed} onClick={onConfirm}>{second && <ShieldAlert size={17} aria-hidden />}{second ? "Confirm again and order" : `Confirm order · ${rupees(p.total)}`}</Button>
              <Button variant="outline" disabled={busy} onClick={onDecline}>Not now</Button>
            </div>
          ) : <Notice tone="warn" action={<Button small variant="dark" onClick={onRefresh}>Get a new summary</Button>}>This summary has expired.</Notice>}
          <p className="pb-1 text-[13px] text-faint tabular">Confirmation {shortId(p.confirmation_id.replace(/^[a-z]+_/i, ""))}{left > 0 && <> · expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</>}</p>
        </div>
      </div>
    </section>
  );
}
