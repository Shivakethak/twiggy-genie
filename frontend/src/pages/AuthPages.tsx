import type { Diet } from "@twiggy/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { DishArt } from "../components/DishArt.tsx";
import { Wordmark } from "../components/Logo.tsx";
import { AllergenPicker, CitySelect, DietPicker } from "../components/ProfileFields.tsx";
import { Button, Field, Notice } from "../components/ui.tsx";
import { useTitle } from "../hooks/index.ts";
import { ApiError, api, errorText } from "../services/api.ts";
import { useAuth } from "../stores/auth.ts";

const TILES = ["Paneer Biryani", "Masala Dosa", "Rasmalai", "Veg Thali", "Prawn Curry", "Pav Bhaji", "Hakka Noodles", "Quinoa Salad", "Butter Chicken", "Kathi Roll", "Idli Sambar", "Aloo Paratha"];
function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,46%)]">
      <main className="flex flex-col px-5 py-6 sm:px-10"><Wordmark /><div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-10">{children}</div></main>
      <aside aria-hidden className="relative hidden overflow-hidden bg-coral lg:block">
        <div className="grid h-full grid-cols-3 grid-rows-4 gap-3 p-3">{TILES.map((n) => <DishArt key={n} name={n} className="size-full rounded-2xl" />)}</div>
      </aside>
    </div>
  );
}
export function LoginPage() {
  useTitle("Log in");
  const q = useLocation().search;
  const start = useAuth((s) => s.start);
  const [f, set] = useState({ email: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Frame>
      <h1 className="text-4xl font-extrabold tracking-tight">Welcome back</h1>
      <p className="mt-2 text-soft">Log in and tell Genie what you feel like eating.</p>
      <form className="mt-8 space-y-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setError(null); try { start(await api.login(f)); } catch (x) { setError(errorText(x)); setBusy(false); } }}>
        {error && <Notice tone="error">{error}</Notice>}
        <Field label="Email" type="email" required autoComplete="email" value={f.email} onChange={(e) => set({ ...f, email: e.target.value })} />
        <Field label="Password" type="password" required autoComplete="current-password" value={f.password} onChange={(e) => set({ ...f, password: e.target.value })} />
        <Button type="submit" busy={busy} className="w-full">Log in</Button>
      </form>
      <p className="mt-6 text-soft">New here? <Link to={`/register${q}`} className="font-semibold text-coral underline underline-offset-2">Create an account</Link></p>
    </Frame>
  );
}
export function RegisterPage() {
  useTitle("Create account");
  const q = useLocation().search;
  const startSession = useAuth((s) => s.start);
  const [step, setStep] = useState(1);
  const [f, set] = useState({ name: "", email: "", password: "", address: "", city: "Bengaluru", diet: null as Diet | null, allergens: [] as string[], budget: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const head = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } head.current?.focus(); scrollTo(0, 0); }, [step]);
  const submit = async () => {
    if (!f.diet) return;
    setBusy(true); setError(null);
    try {
      startSession(await api.register({ name: f.name.trim(), email: f.email.trim(), password: f.password, address: f.address.trim(), city: f.city, diet: f.diet, allergens: f.allergens, default_budget: f.budget ? Number(f.budget) : null }));
    } catch (e) { setError(errorText(e)); setBusy(false); if (e instanceof ApiError && e.status === 409) setStep(1); }
  };
  return (
    <Frame>
      <p className="text-sm font-semibold text-soft">Step {step} of 2</p>
      <h1 ref={head} tabIndex={-1} className="mt-1 text-4xl font-extrabold tracking-tight outline-none">{step === 1 ? "Create your account" : "How do you eat?"}</h1>
      <p className="mt-2 text-soft">{step === 1 ? "Then a few questions about food." : "Genie applies this to every search and every order. You can change it any time."}</p>
      {error && <div className="mt-6"><Notice tone="error">{error}</Notice></div>}
      {step === 1 ? (
        <form key="1" className="mt-8 space-y-4" onSubmit={(e) => { e.preventDefault(); setError(null); setStep(2); }}>
          <Field label="Name" required maxLength={80} pattern=".*\S.*" autoComplete="name" value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} />
          <Field label="Email" type="email" required autoComplete="email" value={f.email} onChange={(e) => set({ ...f, email: e.target.value })} />
          <Field label="Password" type="password" required minLength={8} maxLength={72} autoComplete="new-password" hint="At least 8 characters." value={f.password} onChange={(e) => set({ ...f, password: e.target.value })} />
          <Button type="submit" className="w-full">Continue</Button>
        </form>
      ) : (
        <form key="2" className="mt-8 space-y-7" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <DietPicker value={f.diet} onChange={(diet) => set({ ...f, diet })} />
          <AllergenPicker value={f.allergens} onChange={(allergens) => set({ ...f, allergens })} />
          <Field label="Usual budget per order, in rupees (optional)" type="number" inputMode="numeric" min={1} max={100000} step={1} value={f.budget} onChange={(e) => set({ ...f, budget: e.target.value })} hint="Genie warns you when an order goes over this." />
          <div className="grid gap-4 sm:grid-cols-[1fr_150px]"><Field label="Delivery address" required minLength={5} maxLength={300} autoComplete="street-address" value={f.address} onChange={(e) => set({ ...f, address: e.target.value })} /><CitySelect value={f.city} onChange={(city) => set({ ...f, city })} /></div>
          <div className="flex gap-2.5"><Button variant="outline" onClick={() => setStep(1)}>Back</Button><Button type="submit" busy={busy} className="flex-1">Create account</Button></div>
        </form>
      )}
      <p className="mt-6 text-soft">Have an account? <Link to={`/login${q}`} className="font-semibold text-coral underline underline-offset-2">Log in</Link></p>
    </Frame>
  );
}
