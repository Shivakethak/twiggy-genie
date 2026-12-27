import { Component, useEffect, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation, useSearchParams } from "react-router-dom";
import { Mark } from "./components/Logo.tsx";
import { Button, Toaster } from "./components/ui.tsx";
import { AppShell } from "./layouts/AppShell.tsx";
import { ChatPage } from "./pages/ChatPage.tsx";
import { DiscoverPage } from "./pages/DiscoverPage.tsx";
import { GroupListPage, GroupPage } from "./pages/GroupPages.tsx";
import { LoginPage, RegisterPage } from "./pages/AuthPages.tsx";
import { OrderPage, OrdersPage } from "./pages/OrderPages.tsx";
import { PreferencesPage } from "./pages/PreferencesPage.tsx";
import { ProfilePage } from "./pages/ProfilePage.tsx";
import { RestaurantPage } from "./pages/RestaurantPage.tsx";
import { setUnauthorizedHandler } from "./services/api.ts";
import { useAuth } from "./stores/auth.ts";
import { useCart } from "./stores/cart.ts";
import { useChat } from "./stores/chat.ts";
import { useLive } from "./stores/live.ts";
import { toast } from "./stores/toast.ts";

setUnauthorizedHandler(() => {
  if (useAuth.getState().status === "out") return;
  useAuth.getState().end();
  toast("Your session ended. Log in again.");
});
useAuth.subscribe((s, prev) => {
  if (s.status !== "out" || prev.status === "out") return;
  // Nothing from one account may be visible to the next.
  useCart.getState().reset(); useChat.getState().reset(); useLive.getState().reset();
});

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    return this.state.failed
      ? <main className="grid min-h-dvh place-items-center p-6 text-center"><div><h1 className="text-2xl font-bold">This page stopped working</h1><p className="mt-2 text-soft">Reloading usually fixes it. Your cart and orders are saved.</p><Button className="mt-5" onClick={() => location.assign("/")}>Reload Twiggy Genie</Button></div></main>
      : this.props.children;
  }
}
const safeNext = (n: string | null) => (n && /^\/(?![/\\])/.test(n) ? n : "/");
function Guest({ children }: { children: ReactNode }) {
  const [q] = useSearchParams();
  return useAuth((s) => s.status) === "in" ? <Navigate to={safeNext(q.get("next"))} replace /> : children;
}
function Private({ children }: { children: ReactNode }) {
  const { status, boot } = useAuth();
  const at = useLocation();
  if (status === "out") { const here = at.pathname + at.search; return <Navigate to={here === "/" ? "/login" : `/login?next=${encodeURIComponent(here)}`} replace />; }
  if (status === "in") return children;
  return (
    <main className="grid min-h-dvh place-items-center p-6 text-center">
      {status === "loading" ? <div role="status"><Mark size={56} working /><span className="sr-only">Loading</span></div>
        : <div><h1 className="text-2xl font-bold">Can't reach Twiggy</h1><p className="mt-2 text-soft">The server may be starting up. Give it a moment.</p><Button className="mt-5" onClick={boot}>Try again</Button></div>}
    </main>
  );
}
export function App() {
  useEffect(() => { void useAuth.getState().boot(); }, []);
  return (
    <Boundary>
      <Toaster />
      <Routes>
        <Route path="/login" element={<Guest><LoginPage /></Guest>} />
        <Route path="/register" element={<Guest><RegisterPage /></Guest>} />
        <Route element={<Private><AppShell /></Private>}>
          <Route path="/" element={<ChatPage />} />
          <Route path="/c/:id" element={<ChatPage />} />
          <Route path="/discover" element={<DiscoverPage />} />
          <Route path="/restaurants/:id" element={<RestaurantPage />} />
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/:id" element={<OrderPage />} />
          <Route path="/group" element={<GroupListPage />} />
          <Route path="/group/:code" element={<GroupPage />} />
          <Route path="/preferences" element={<PreferencesPage />} />
          <Route path="/profile" element={<ProfilePage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Boundary>
  );
}
