import { create } from "zustand";
export interface Toast { id: number; text: string; tone: "info" | "error" }
let next = 1;
export const useToasts = create<{ items: Toast[]; push: (text: string, tone?: Toast["tone"]) => void; drop: (id: number) => void }>((set, get) => ({
  items: [],
  push: (text, tone = "info") => {
    const id = next++;
    set({ items: [...get().items.filter((t) => t.text !== text), { id, text, tone }].slice(-3) });
    setTimeout(() => get().drop(id), tone === "error" ? 7000 : 4000);
  },
  drop: (id) => set({ items: get().items.filter((t) => t.id !== id) }),
}));
export const toast = (text: string, tone?: Toast["tone"]) => useToasts.getState().push(text, tone);
