import type { Profile, ProfilePatch } from "@twiggy/shared";
import { create } from "zustand";
import { api, getToken, setToken, type Meta, type Session } from "../services/api.ts";

interface AuthState {
  status: "loading" | "in" | "out" | "offline"; user: Profile | null; meta: Meta | null;
  boot: () => Promise<void>; start: (s: Session) => void; end: () => void; logout: () => Promise<void>;
  save: (p: ProfilePatch) => Promise<void>;
}
export const useAuth = create<AuthState>((set) => ({
  status: getToken() ? "loading" : "out", user: null, meta: null,
  boot: async () => {
    api.meta().then((meta) => set({ meta }), () => {});
    if (!getToken()) return set({ status: "out" });
    set({ status: "loading" });
    try { set({ user: await api.profile(), status: "in" }); }
    catch { set({ status: getToken() ? "offline" : "out" }); }
  },
  start: ({ token, user }) => { setToken(token); set({ user, status: "in" }); },
  end: () => { setToken(null); set({ user: null, status: "out" }); },
  logout: async () => { await api.logout().catch(() => {}); setToken(null); set({ user: null, status: "out" }); },
  save: async (p) => set({ user: await api.updateProfile(p) }),
}));
