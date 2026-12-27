import { normalizeCity } from "@twiggy/shared";
import { Copy, LocateFixed } from "lucide-react";
import { useState } from "react";
import { CitySelect } from "../components/ProfileFields.tsx";
import { dayTime } from "../components/format.ts";
import { Button, Field, Notice, PageHead } from "../components/ui.tsx";
import { useTitle } from "../hooks/index.ts";
import { api, errorText } from "../services/api.ts";
import { useAuth } from "../stores/auth.ts";
import { toast } from "../stores/toast.ts";

const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); toast("Copied"); } catch { toast("Copying is blocked here. Select the text instead.", "error"); } };
function Assistants() {
  const [t, setT] = useState<{ token: string; expires_at: string; mcp_url: string } | null>(null);
  const [tab, setTab] = useState<"claude" | "cursor">("claude");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = t?.mcp_url ?? "";
  const config = JSON.stringify({ mcpServers: { "twiggy-genie": tab === "cursor" ? { url, headers: { Authorization: `Bearer ${t?.token}` } }
    : { command: "npx", args: ["-y", "mcp-remote", url, ...(url.startsWith("http://") ? ["--allow-http"] : []), "--header", "Authorization:${TWIGGY_AUTH}"], env: { TWIGGY_AUTH: `Bearer ${t?.token}` } } } }, null, 2);
  return (
    <section className="mt-11"><h2 className="text-2xl font-bold">Connect an AI assistant</h2>
      <p className="mt-1 max-w-xl text-soft">Order from Claude Desktop, Cursor or any MCP client. Your diet, allergies and confirmation step apply there too.</p>
      {error && <div className="mt-4"><Notice tone="error">{error}</Notice></div>}
      <Button variant={t ? "outline" : "primary"} className="mt-4" busy={busy} onClick={async () => { setBusy(true); setError(null); try { setT(await api.mcpToken()); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } }}>{t ? "Create another token" : "Create access token"}</Button>
      {t && <div className="mt-5 space-y-4">
        <Notice tone="warn">Anyone with this token can use your cart and orders. It is shown once and works until {dayTime(t.expires_at)}.</Notice>
        <div role="group" aria-label="Assistant" className="flex gap-2">{([["claude", "Claude Desktop"], ["cursor", "Cursor"]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)} className={`min-h-11 rounded-full px-4 text-[15px] font-semibold ${tab === k ? "bg-ink text-white" : "bg-sunk text-soft"}`}>{l}</button>)}</div>
        <p className="text-sm text-soft">{tab === "claude" ? "In Claude Desktop, open Settings, Developer, Edit Config. Add this, then restart the app. It needs Node.js installed." : "Add this to .cursor/mcp.json in your project, or to ~/.cursor/mcp.json for every project."}</p>
        <div className="relative"><pre tabIndex={0} aria-label="Configuration" className="max-h-80 overflow-auto whitespace-pre-wrap rounded-xl bg-ink p-4 pr-24 font-mono text-[13px] leading-relaxed text-white [overflow-wrap:anywhere]">{config}</pre><Button small variant="outline" className="absolute right-2.5 top-2.5" onClick={() => copy(config)}><Copy size={14} aria-hidden />Copy</Button></div>
      </div>}
    </section>
  );
}
export function ProfilePage() {
  useTitle("Profile");
  const user = useAuth((s) => s.user)!;
  const { save, logout } = useAuth();
  const [f, set] = useState({ name: user.name, address: user.address, city: user.city, latitude: user.latitude, longitude: user.longitude });
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = (Object.keys(f) as (keyof typeof f)[]).some((k) => f[k] !== user[k]);
  const locate = () => {
    if (!navigator.geolocation) return setError("Your browser can't share a location.");
    setLocating(true); setError(null);
    navigator.geolocation.getCurrentPosition((p) => { setLocating(false); set((x) => ({ ...x, latitude: +p.coords.latitude.toFixed(5), longitude: +p.coords.longitude.toFixed(5) })); }, () => { setLocating(false); setError("We couldn't get your location. Check your browser's permission."); }, { timeout: 10_000 });
  };
  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:px-8 sm:py-9">
      <PageHead title="Profile">{user.email}</PageHead>
      <form className="space-y-5 rounded-2xl border border-line bg-card p-5 sm:p-6" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setError(null); try { await save({ ...f, city: normalizeCity(f.city) ?? undefined, name: f.name.trim(), address: f.address.trim() }); toast("Profile saved"); } catch (x) { setError(errorText(x)); } finally { setBusy(false); } }}>
        <Field label="Name" required maxLength={80} autoComplete="name" value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} />
        <div className="grid gap-4 sm:grid-cols-[1fr_180px]"><Field label="Delivery address" required minLength={5} maxLength={300} autoComplete="street-address" value={f.address} onChange={(e) => set({ ...f, address: e.target.value })} /><CitySelect value={f.city} onChange={(city) => set({ ...f, city, latitude: null, longitude: null })} /></div>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-sunk px-4 py-3"><p className="min-w-52 flex-1 text-sm text-soft">{f.latitude !== null ? "Delivery times use the location you shared." : `Delivery times are estimated from the centre of ${f.city}. Share your location for a closer estimate.`}</p>{f.latitude !== null ? <Button small variant="outline" onClick={() => set({ ...f, latitude: null, longitude: null })}>Remove location</Button> : <Button small variant="outline" busy={locating} onClick={locate}><LocateFixed size={16} aria-hidden />Use my location</Button>}</div>
        {error && <Notice tone="error">{error}</Notice>}
        <Button type="submit" busy={busy} disabled={!dirty}>Save profile</Button>
      </form>
      <Assistants />
      <div className="mt-11 border-t border-line pt-6"><Button variant="outline" onClick={() => void logout()}>Log out</Button></div>
    </div>
  );
}
