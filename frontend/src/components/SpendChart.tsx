import type { Order } from "@twiggy/shared";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { rupees } from "./format.ts";
export default function SpendChart({ orders }: { orders: Order[] }) {
  const rows = orders.slice(0, 10).reverse().map((o, i) => ({ key: i, day: new Date(o.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" }), total: o.total, name: o.restaurant.name }));
  return (
    <figure>
      <div aria-hidden className="h-52"><ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} accessibilityLayer={false}>
          <CartesianGrid vertical={false} stroke="#E6DBCA" />
          <XAxis dataKey="key" tickFormatter={(k: number) => rows[k]?.day ?? ""} tickLine={false} axisLine={{ stroke: "#A39583" }} tick={{ fontSize: 13, fill: "#5E5248" }} />
          <YAxis width={56} tickLine={false} axisLine={false} tick={{ fontSize: 13, fill: "#5E5248" }} tickFormatter={(v: number) => rupees(v)} />
          <Tooltip cursor={{ fill: "#F3EBDF" }} content={({ payload }) => { const r = payload?.[0]?.payload as (typeof rows)[number] | undefined; return r ? <div className="rounded-lg bg-ink px-3 py-2 text-sm text-white"><strong>{rupees(r.total)}</strong><br />{r.name}, {r.day}</div> : null; }} />
          <Bar dataKey="total" fill="#CB4220" radius={[4, 4, 0, 0]} maxBarSize={26} isAnimationActive={false} />
        </BarChart></ResponsiveContainer></div>
      <figcaption className="sr-only">Your last {rows.length} orders: {rows.map((r) => `${r.day}, ${r.name}, ${rupees(r.total)}`).join("; ")}</figcaption>
    </figure>
  );
}
