import { Compass, LogOut, Menu, MessageCircle, Plus, ReceiptText, ShoppingBag, SlidersHorizontal, Trash2, UserRound, UsersRound } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { CartPanel, ConflictDialog } from "../components/CartPanel.tsx";
import { Wordmark } from "../components/Logo.tsx";
import { rupees } from "../components/format.ts";
import { Button, Dialog } from "../components/ui.tsx";
import { useAuth } from "../stores/auth.ts";
import { useCart } from "../stores/cart.ts";
import { useChat } from "../stores/chat.ts";
import { connectLive, isActive, useLive } from "../stores/live.ts";
import { api } from "../services/api.ts";

const NAV = [["/discover", "Discover", Compass], ["/orders", "Orders", ReceiptText], ["/group", "Group order", UsersRound], ["/preferences", "Preferences", SlidersHorizontal], ["/profile", "Profile", UserRound]] as const;
const activeCount = (s: { orders: Record<string, Parameters<typeof isActive>[0]> }) => Object.values(s.orders).filter(isActive).length;

function Sidebar({ onNavigate }: { onNavigate: () => void }) {
  const nav = useNavigate();
  const { list, listLoaded, remove, id } = useChat();
  const user = useAuth((s) => s.user);
  const logout = useAuth((s) => s.logout);
  const active = useLive(activeCount);
  const [asking, setAsking] = useState<{ id: string; title: string } | null>(null);
  const cls = ({ isActive }: { isActive: boolean }) => `flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px] font-semibold lg:min-h-10 ${isActive ? "bg-ink text-white" : "text-soft hover:bg-sunk hover:text-ink"}`;
  return (
    <div className="flex h-full flex-col gap-4 p-4">
      <Link to="/" onClick={onNavigate} className="hidden rounded-lg px-1 py-1 lg:block"><Wordmark /></Link>
      <Button variant="outline" className="w-full" onClick={() => { useChat.getState().blank(); nav("/"); onNavigate(); }}><Plus size={17} aria-hidden />New chat</Button>
      <nav aria-label="Main" className="space-y-0.5">
        {NAV.map(([to, label, Icon]) => <NavLink key={to} to={to} onClick={onNavigate} className={cls}><Icon size={18} aria-hidden />{label}{to === "/orders" && active > 0 && <span className="ml-auto grid min-w-5.5 place-items-center rounded-full bg-coral px-1.5 text-[13px] font-bold text-white">{active}<span className="sr-only"> in progress</span></span>}</NavLink>)}
      </nav>
      <section aria-labelledby="chats" className="flex min-h-0 flex-1 flex-col">
        <h2 id="chats" className="px-3 pb-1.5 font-sans text-sm font-semibold text-faint">Chats</h2>
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {listLoaded && !list.length && <li className="px-3 text-sm text-faint">Your chats will show up here.</li>}
          {list.map((c) => (
            <li key={c.id} className="group relative">
              <NavLink to={`/c/${c.id}`} onClick={onNavigate} className={({ isActive }) => `flex min-h-11 items-center rounded-xl pl-3 pr-11 text-sm lg:min-h-9 ${isActive ? "bg-sunk font-semibold text-ink" : "text-soft hover:bg-sunk"}`}><span className="truncate">{c.title}</span></NavLink>
              <button type="button" aria-label={`Delete chat: ${c.title}`} onClick={() => setAsking(c)} className="absolute right-0 top-0 grid h-full w-10 place-items-center rounded-xl text-faint hover:text-chilli lg:opacity-0 lg:focus-visible:opacity-100 lg:group-hover:opacity-100"><Trash2 size={15} aria-hidden /></button>
            </li>
          ))}
        </ul>
      </section>
      <div className="flex items-center gap-3 border-t border-line pt-3">
        <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-turmeric font-bold">{user?.name.charAt(0).toUpperCase()}</span>
        <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{user?.name}</p><p className="truncate text-[13px] text-soft">{user?.city}</p></div>
        <button type="button" onClick={() => void logout()} aria-label="Log out" title="Log out" className="grid size-11 place-items-center rounded-xl text-soft hover:bg-sunk hover:text-ink"><LogOut size={17} aria-hidden /></button>
      </div>
      <Dialog open={!!asking} onClose={() => setAsking(null)} title="Delete this chat?"><div className="space-y-5 p-5"><p className="text-soft">"{asking?.title}" will be gone for good. Your orders stay.</p><div className="flex gap-2.5"><Button className="flex-1" onClick={async () => { const cur = asking!.id === id; setAsking(null); if ((await remove(asking!.id)) && cur) nav("/"); }}>Delete chat</Button><Button variant="outline" onClick={() => setAsking(null)}>Keep it</Button></div></div></Dialog>
    </div>
  );
}

export function AppShell() {
  const at = useLocation();
  const [menu, setMenu] = useState(false);
  const { cart, drawer, setDrawer } = useCart();
  const active = useLive(activeCount);
  useEffect(() => {
    void useCart.getState().load();
    void useChat.getState().loadList();
    api.orders().then((o) => useLive.getState().putAll(o), () => {});
    return connectLive();
  }, []);
  useEffect(() => { setMenu(false); setDrawer(false); }, [at.pathname, setDrawer]);
  const chat = at.pathname === "/" || at.pathname.startsWith("/c/");
  const group = at.pathname.startsWith("/group/");
  const tab = "relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[13px] font-semibold";
  const cartButton = (
    <button type="button" onClick={() => setDrawer(true)} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-ink px-3.5 text-[15px] font-semibold text-white tabular">
      <ShoppingBag size={18} aria-hidden /><span className="sr-only">Open cart, </span>{cart?.item_count ? <>{cart.item_count}<span className="sr-only"> items</span> · {rupees(cart.total)}</> : "Cart"}
    </button>
  );
  return (
    <div className={`flex h-dvh flex-col lg:grid lg:grid-cols-[256px_minmax(0,1fr)] ${group ? "" : "xl:grid-cols-[256px_minmax(0,1fr)_348px]"}`}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-xl focus:bg-ink focus:px-4 focus:py-3 focus:text-white">Skip to content</a>
      <aside className="hidden min-h-0 border-r border-line lg:block"><Sidebar onNavigate={() => {}} /></aside>
      <div className="flex shrink-0 items-center justify-between border-b border-line px-2.5 py-1.5 lg:hidden">
        <div className="flex items-center"><button type="button" onClick={() => setMenu(true)} aria-label="Open menu" className="grid size-11 place-items-center rounded-xl"><Menu size={21} aria-hidden /></button><Link to="/" className="rounded-lg"><Wordmark /></Link></div>{cartButton}
      </div>
      <main id="main" tabIndex={-1} className="relative min-h-0 min-w-0 flex-1 overflow-y-auto outline-none">
        {!chat && !group && <div className="absolute right-6 top-6 z-10 hidden lg:block xl:hidden">{cartButton}</div>}
        {chat && <div className="absolute right-5 top-4 z-10 hidden lg:block xl:hidden">{cartButton}</div>}
        <Outlet />
      </main>
      {/* A group page has its own cart, so the personal one steps aside. */}
      {!group && <aside aria-label="Your cart" className="hidden min-h-0 overflow-y-auto border-l border-line bg-sunk/60 xl:block"><h2 className="px-5 pb-0 pt-5 text-xl font-bold">Your cart</h2><CartPanel /></aside>}
      <nav aria-label="Quick links" className="flex shrink-0 border-t border-line bg-card pb-[env(safe-area-inset-bottom)] lg:hidden">
        {([["/", "Genie", MessageCircle], ["/discover", "Discover", Compass], ["/orders", "Orders", ReceiptText], ["/group", "Group", UsersRound]] as const).map(([to, label, Icon]) => {
          const on = to === "/" ? chat : at.pathname.startsWith(to);
          return <Link key={to} to={to} aria-current={on ? "page" : undefined} className={`${tab} ${on ? "text-coral" : "text-soft"}`}><Icon size={20} aria-hidden />{label}{to === "/orders" && active > 0 && <span aria-hidden className="absolute right-[calc(50%-18px)] top-2 size-2.5 rounded-full border-2 border-card bg-coral" />}</Link>;
        })}
      </nav>
      <Dialog open={menu} onClose={() => setMenu(false)} title="Menu" side="left"><Sidebar onNavigate={() => setMenu(false)} /></Dialog>
      <Dialog open={drawer} onClose={() => setDrawer(false)} title="Your cart" side="right"><CartPanel /></Dialog>
      <ConflictDialog />
    </div>
  );
}
