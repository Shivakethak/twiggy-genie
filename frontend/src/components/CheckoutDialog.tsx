import type { OrderPreview } from "@twiggy/shared";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, errorText } from "../services/api.ts";
import { useCart } from "../stores/cart.ts";
import { useLive } from "../stores/live.ts";
import { ConfirmCard } from "./ConfirmCard.tsx";
import { Button, Dialog, Field, Loading, Notice } from "./ui.tsx";
import { useAuth } from "../stores/auth.ts";

/** Checkout without the chat: the same preview and confirm steps, for personal and group carts. */
export function CheckoutDialog({ open, onClose, group }: { open: boolean; onClose: () => void; group?: string }) {
  const nav = useNavigate();
  const home = useAuth((s) => s.user?.address ?? "");
  const [step, setStep] = useState<"details" | "confirm">("details");
  const [address, setAddress] = useState(home);
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    setStep("confirm"); setBusy(true); setError(null); setPreview(null);
    try {
      const custom = address.trim() && address.trim() !== home ? { delivery_address: address.trim() } : {};
      setPreview(group ? await api.previewGroup(group) : await api.preview({ ...custom, ...(note.trim() ? { special_instructions: note.trim() } : {}) }));
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  useEffect(() => { if (!open) return; setAddress(home); setNote(""); setError(null); setPreview(null); if (group) void load(); else setStep("details"); }, [open]);
  const confirm = async () => {
    if (!preview || busy) return;
    setBusy(true); setError(null);
    try {
      const r = await api.placeOrder(preview.confirmation_id);
      if (r.status === "additional_confirmation_required" && r.next_confirmation) return setPreview(r.next_confirmation);
      if (r.order) {
        useLive.getState().put(r.order);
        void useCart.getState().load();
        useCart.getState().setDrawer(false);
        onClose();
        nav(`/orders/${r.order.id}`);
      } else setError(r.message);
    } catch (e) { setError(errorText(e)); setPreview(null); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={() => !busy && onClose()} title={group ? "Group checkout" : "Checkout"}>
      <div className="space-y-4 p-5">
        {step === "details" ? (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void load(); }}>
            <Field label="Delivery address" required minLength={5} maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="street-address" />
            <Field label="Note for the restaurant (optional)" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} hint="For example: ring the bell, no cutlery." />
            <Button type="submit" className="w-full">Review order</Button>
          </form>
        ) : (
          <>
            {error && <Notice tone="error" action={!preview && <Button small variant="outline" onClick={load}>Try again</Button>}>{error}</Notice>}
            {!preview && busy && <Loading label="Checking prices, diet and allergies" />}
            {preview && <ConfirmCard preview={preview} busy={busy} onConfirm={confirm} onDecline={onClose} onRefresh={load} />}
          </>
        )}
      </div>
    </Dialog>
  );
}
