import { Loader2, Minus, Plus, X } from "lucide-react";
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { useToasts } from "../stores/toast.ts";

const VARIANTS = {
  primary: "bg-coral text-white hover:bg-coral-deep",
  dark: "bg-ink text-white hover:bg-black",
  outline: "border border-line-strong bg-card text-ink hover:border-ink",
  quiet: "text-soft hover:bg-sunk hover:text-ink",
  danger: "border border-chilli/40 bg-card text-chilli hover:bg-chilli-wash",
} as const;
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof VARIANTS; busy?: boolean; small?: boolean };
export function Button({ variant = "primary", busy, small, className = "", children, disabled, type = "button", ...rest }: ButtonProps) {
  return (
    <button type={type} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}
      className={`inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${small ? "px-3 text-sm lg:min-h-9" : "px-4 text-[15px]"} ${VARIANTS[variant]} ${className}`}>
      {busy && <Loader2 size={16} className="animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export function Field({ label, hint, error, className = "", ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; error?: string | null }) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-sm font-semibold">{label}</label>
      <input id={id} className="field" aria-invalid={error ? true : undefined} aria-describedby={error || hint ? `${id}-d` : undefined} {...rest} />
      {(error || hint) && <p id={`${id}-d`} className={`mt-1.5 text-sm ${error ? "font-medium text-chilli" : "text-soft"}`}>{error || hint}</p>}
    </div>
  );
}

export const Skeleton = ({ className = "" }: { className?: string }) => <div aria-hidden className={`skeleton rounded-xl ${className}`} />;
export const Loading = ({ label = "Loading" }: { label?: string }) => (
  <div role="status" className="flex items-center gap-2 py-10 text-soft"><Loader2 size={18} className="animate-spin" aria-hidden />{label}</div>
);
export function Notice({ tone = "info", children, action }: { tone?: "info" | "warn" | "error"; children: ReactNode; action?: ReactNode }) {
  const c = { info: "bg-sunk text-soft", warn: "bg-turmeric-wash text-turmeric-ink", error: "bg-chilli-wash text-chilli" }[tone];
  return <div role={tone === "error" ? "alert" : undefined} className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl px-3.5 py-2.5 text-sm font-medium ${c}`}><div className="min-w-0 flex-1">{children}</div>{action}</div>;
}
export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="rounded-2xl border border-dashed border-line-strong/60 px-6 py-12 text-center"><h2 className="text-xl font-semibold">{title}</h2>{children && <p className="mx-auto mt-2 max-w-md text-soft">{children}</p>}{action && <div className="mt-5">{action}</div>}</div>;
}

export function Stepper({ value, onChange, busy, label, min = 0 }: { value: number; onChange: (n: number) => void; busy?: boolean; label: string; min?: number }) {
  const b = "grid size-11 place-items-center rounded-lg text-ink hover:bg-sunk disabled:opacity-40 lg:size-8";
  return (
    <div role="group" aria-label={`Quantity of ${label}`} className="inline-flex items-center rounded-xl border border-line-strong/70 bg-card">
      <button type="button" className={b} disabled={busy || value <= min} onClick={() => onChange(value - 1)} aria-label={value === 1 && min === 0 ? `Remove ${label}` : `One fewer ${label}`}><Minus size={15} aria-hidden /></button>
      <span className="min-w-6 text-center text-sm font-bold tabular" aria-live="polite">{value}</span>
      <button type="button" className={b} disabled={busy || value >= 50} onClick={() => onChange(value + 1)} aria-label={`One more ${label}`}><Plus size={15} aria-hidden /></button>
    </div>
  );
}

/** Native dialog: focus trap, Escape and focus return come from the browser. */
export function Dialog({ open, onClose, title, children, side }: { open: boolean; onClose: () => void; title: string; children: ReactNode; side?: "left" | "right" }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  const shape = side
    ? `my-0 h-dvh max-h-none w-[min(92vw,390px)] ${side === "right" ? "ml-auto mr-0" : "ml-0 mr-auto"}`
    : "m-auto max-h-[92dvh] w-[min(94vw,480px)] rounded-2xl";
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }} onClose={() => open && onClose()}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className={`max-w-none overflow-hidden bg-paper p-0 text-ink shadow-pop backdrop:bg-ink/45 ${shape}`}>
      {open && (
        <div className="flex max-h-[inherit] flex-col" style={side ? { height: "100%" } : undefined}>
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 py-2.5">
            <h2 id={id} className="text-lg font-semibold">{title}</h2>
            <button type="button" onClick={onClose} aria-label="Close" className="-mr-2 grid size-11 place-items-center rounded-xl text-soft hover:bg-sunk hover:text-ink"><X size={20} aria-hidden /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </div>
      )}
    </dialog>
  );
}

export function Toaster() {
  const { items, drop } = useToasts();
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 top-3 z-50 flex flex-col items-center gap-2 px-4">
      {items.map((t) => (
        <button type="button" key={t.id} onClick={() => drop(t.id)} className={`pointer-events-auto max-w-md animate-rise rounded-xl px-4 py-2.5 text-left text-sm font-semibold text-white shadow-pop ${t.tone === "error" ? "bg-chilli" : "bg-ink"}`}>{t.text}</button>
      ))}
    </div>
  );
}

export function PageHead({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <header className="mb-6 flex flex-wrap items-end justify-between gap-4"><div><h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>{children && <p className="mt-2 max-w-2xl text-soft">{children}</p>}</div>{action}</header>;
}
