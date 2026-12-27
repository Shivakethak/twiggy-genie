import type { ReactNode } from "react";
/** Bold, lists, headings and line breaks only. Builds React nodes, so markup in the text stays text. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.length > 4 && p.startsWith("**") && p.endsWith("**") ? <strong key={i} className="font-bold">{p.slice(2, -2)}</strong> : p));
}
export function RichText({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (para.length) out.push(<p key={out.length}>{para.flatMap((l, i) => (i ? [<br key={`b${i}`} />, ...inline(l)] : inline(l)))}</p>);
    if (list) { const L = list.ordered ? "ol" : "ul"; out.push(<L key={out.length} className={`${list.ordered ? "list-decimal" : "list-disc"} space-y-1 pl-5 marker:text-faint`}>{list.items.map((t, i) => <li key={i}>{inline(t)}</li>)}</L>); }
    para = []; list = null;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const m = /^(?:([-*•])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (m) { const ordered = !!m[2]; if (para.length || (list && list.ordered !== ordered)) flush(); (list ??= { ordered, items: [] }).items.push(m[3]!); continue; }
    if (!line) { if (!list) flush(); continue; }
    if (list) flush();
    para.push(line.replace(/^#{1,4}\s+(.*)$/, "**$1**"));
  }
  flush();
  return <div className="space-y-2.5 leading-relaxed [overflow-wrap:anywhere]">{out}</div>;
}
export const plainText = (t: string) => t.replaceAll(/[*#_`]/g, "").replaceAll("₹", "rupees ");
