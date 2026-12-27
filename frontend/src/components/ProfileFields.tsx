import { CITY_NAMES, DIETS, TRACKED_ALLERGENS, normalizeAllergens, isTrackedAllergen, type Diet } from "@twiggy/shared";
import { Plus, X } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "./ui.tsx";

export const DIET_COPY: Record<Diet, [string, string]> = {
  veg: ["Vegetarian", "No egg, meat or seafood"], eggetarian: ["Eggetarian", "Vegetarian plus egg"],
  jain: ["Jain", "Only dishes marked Jain-friendly"], nonveg: ["Everything", "Veg and non-veg"],
};
const title = (a: string) => a.charAt(0).toUpperCase() + a.slice(1).replaceAll("_", " ");
export function DietPicker({ value, onChange }: { value: Diet | null; onChange: (d: Diet) => void }) {
  const name = useId();
  return (
    <fieldset><legend className="mb-2 text-sm font-semibold">What do you eat?</legend>
      <div className="grid gap-2 sm:grid-cols-2">{(["veg", "eggetarian", "jain", "nonveg"] satisfies (typeof DIETS)[number][]).map((d) => (
        <label key={d} className={`flex min-h-14 cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2 has-focus-visible:outline-2 has-focus-visible:outline-coral ${value === d ? "border-coral bg-coral-wash" : "border-line-strong/70 bg-card hover:border-ink"}`}>
          <input type="radio" required name={name} checked={value === d} onChange={() => onChange(d)} className="size-4.5 shrink-0 accent-coral" />
          <span><span className="block text-[15px] font-semibold leading-tight">{DIET_COPY[d][0]}</span><span className="text-[13px] text-soft">{DIET_COPY[d][1]}</span></span>
        </label>))}</div>
    </fieldset>
  );
}
export function AllergenPicker({ value, onChange }: { value: string[]; onChange: (a: string[]) => void }) {
  const [text, setText] = useState("");
  const id = useId();
  const others = value.filter((a) => !isTrackedAllergen(a));
  const add = () => { if (!text.trim()) return; onChange(normalizeAllergens([...value, ...text.split(",")])); setText(""); };
  const chip = "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-[15px] font-medium lg:min-h-9";
  return (
    <fieldset><legend className="mb-2 text-sm font-semibold">Any allergies?</legend>
      <div className="flex flex-wrap gap-2">
        {TRACKED_ALLERGENS.map((a) => { const on = value.includes(a); return <button key={a} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== a) : [...value, a])} className={`${chip} ${on ? "border-chilli bg-chilli-wash text-chilli" : "border-line-strong/70 bg-card hover:border-ink"}`}>{title(a)}</button>; })}
        {others.map((a) => <button key={a} type="button" onClick={() => onChange(value.filter((x) => x !== a))} aria-label={`Remove ${a.replaceAll("_", " ")}`} className={`${chip} border-chilli bg-chilli-wash text-chilli`}>{title(a)}<X size={14} aria-hidden /></button>)}
      </div>
      <div className="mt-3 flex gap-2"><label htmlFor={id} className="sr-only">Another allergy</label><input id={id} className="field" placeholder="Something else, e.g. sesame" maxLength={40} value={text} onChange={(e) => setText(e.target.value)} onBlur={add} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} /><Button variant="outline" onClick={add} aria-label="Add allergy"><Plus size={17} aria-hidden />Add</Button></div>
      {others.length > 0 && <p className="mt-2 text-sm text-turmeric-ink">Menus don't list {others.map((a) => a.replaceAll("_", " ")).join(", ")}, so Genie will flag this but can't check it. Ask the restaurant.</p>}
      <p className="mt-2 text-sm text-soft">Dishes that list these are never added to your cart. Listings come from restaurants, so check with them if a reaction would be serious.</p>
    </fieldset>
  );
}
export function CitySelect({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  const id = useId();
  return <div><label htmlFor={id} className="mb-1.5 block text-sm font-semibold">City</label><select id={id} className="field" value={value} onChange={(e) => onChange(e.target.value)}>{CITY_NAMES.map((c) => <option key={c}>{c}</option>)}</select></div>;
}
