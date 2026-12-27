import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "../services/api.ts";

/** Loads data for a key; late responses for an older key are ignored. */
export function useLoad<T>(fn: () => Promise<T>, key: string) {
  const [s, set] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const run = useRef(0);
  const latest = useRef(fn);
  latest.current = fn;
  const reload = useCallback(async () => {
    const n = ++run.current;
    set((p) => ({ ...p, loading: true, error: null }));
    try { const data = await latest.current(); if (n === run.current) set({ data, error: null, loading: false }); }
    catch (e) { if (n === run.current) set((p) => ({ ...p, error: errorText(e), loading: false })); }
  }, []);
  useEffect(() => { void reload(); return () => { run.current++; }; }, [key, reload]);
  const setData = useCallback((data: T) => { run.current++; set({ data, error: null, loading: false }); }, []);
  return { ...s, reload, setData };
}

export function useSecondsLeft(iso: string) {
  const calc = () => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 1000));
  const [left, setLeft] = useState(calc);
  useEffect(() => { setLeft(calc()); const t = setInterval(() => setLeft(calc()), 1000); return () => clearInterval(t); }, [iso]);
  return left;
}
export function useDebounced<T>(value: T, ms = 300) {
  const [v, set] = useState(value);
  useEffect(() => { const t = setTimeout(() => set(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}
export function useTitle(title: string) { useEffect(() => { document.title = title ? `${title} · Twiggy Genie` : "Twiggy Genie"; }, [title]); }

// ---- voice -----------------------------------------------------------------
interface Recognition {
  lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void; abort(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null;
}
const Ctor = (): (new () => Recognition) | undefined => {
  const w = window as unknown as Record<string, new () => Recognition>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
export const canListen = () => !!Ctor();
export const canSpeak = () => "speechSynthesis" in window;

export function useSpeechInput(on: { interim: (t: string) => void; final: (t: string) => void; error: (m: string) => void }) {
  const [listening, setListening] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const cb = useRef(on);
  cb.current = on;
  useEffect(() => () => rec.current?.abort(), []);
  const toggle = () => {
    if (rec.current) return rec.current.stop();
    const C = Ctor();
    if (!C) return;
    const r = new C();
    rec.current = r;
    r.lang = "en-IN"; r.interimResults = true; r.continuous = false;
    let text = "", final = false;
    r.onresult = (e) => { const all = Array.from(e.results); text = all.map((x) => x[0]?.transcript ?? "").join(" ").trim(); final = all.every((x) => x.isFinal); cb.current.interim(text); };
    r.onerror = (e) => {
      if (e.error === "aborted" || e.error === "no-speech") return;
      cb.current.error(e.error === "not-allowed" ? "Microphone access is blocked. Allow it in your browser settings to use voice." : "Voice input stopped working. Type your request instead.");
    };
    r.onend = () => { rec.current = null; setListening(false); if (final && text) cb.current.final(text); };
    try { r.start(); setListening(true); } catch { rec.current = null; }
  };
  return { listening, toggle };
}
export function speak(text: string) {
  if (!canSpeak()) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.slice(0, 600));
  u.lang = "en-IN";
  speechSynthesis.speak(u);
}
