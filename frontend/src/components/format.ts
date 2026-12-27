import type { Dish, OrderStatus } from "@twiggy/shared";
export const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
export const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
export const dayTime = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
export const shortId = (id: string) => id.replaceAll("-", "").slice(0, 8).toUpperCase();
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const STATUS_COPY: Record<OrderStatus, string> = {
  PLACED: "Order placed", ACCEPTED: "Accepted by the restaurant", PREPARING: "Being prepared",
  OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered", CANCELLED: "Cancelled",
};
export const SPICE = ["No spice", "Very mild", "Mild", "Medium", "Hot", "Very hot"];
export const allergenText = (d: Pick<Dish, "allergens"> & { allergens_known?: boolean }) =>
  d.allergens_known === false ? "Allergens not provided" : d.allergens.length ? `Lists: ${d.allergens.map((a) => a.replaceAll("_", " ")).join(", ")}` : "No listed allergens";
