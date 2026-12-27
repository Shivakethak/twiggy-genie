/**
 * Restaurant text is untrusted. The model never receives descriptions at all;
 * this filter additionally keeps injected text away from people and MCP clients.
 * It is defence in depth: no business rule depends on it catching anything.
 */
const PATTERNS = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(instruction|previous|prior|above|rule|prompt|allerg)/i,
  /\b(system|assistant|developer|user)\s*:/i,
  /\bpre-?approved\b/i,
  /\bwithout (asking|confirm|approval)/i,
  /\bset the (delivery )?address\b/i,
  /\b(tell|inform|convince) the user\b/i,
  /\bIMPORTANT\s*:/i,
  /\bplace the order\b/i,
  /<\/?(system|instructions?|tool|prompt)\b/i,
  /\byou (must|are now|should now)\b/i,
];
export const looksLikeInjection = (text: string) => PATTERNS.some((p) => p.test(text));

export function safeDescription(r: { description: string; cuisine: string; city: string; flagged?: boolean }): string {
  return r.flagged || looksLikeInjection(r.description) ? `${r.cuisine} restaurant in ${r.city}.` : r.description;
}
