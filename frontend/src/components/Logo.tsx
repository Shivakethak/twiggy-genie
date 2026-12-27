/** A cooking pot that doubles as a lamp. The steam moves while Genie is working. */
export function Mark({ size = 36, working = false }: { size?: number; working?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden className="shrink-0">
      <rect width="40" height="40" rx="11" fill="#CB4220" />
      <path d="M8 20h19c0 7-4 11-9.500 11S8 27 8 20Z" fill="#FFF8EE" />
      <path d="M26 22c3.500.5 5-1 6.500-4" fill="none" stroke="#FFF8EE" strokeWidth="2.600" strokeLinecap="round" />
      <path className={working ? "steam" : ""} d="M17.500 16c-3-2.500 3-4 0-7.500" fill="none" stroke="#F6C453" strokeWidth="2.600" strokeLinecap="round" />
    </svg>
  );
}
export const Wordmark = () => (
  <span className="flex items-center gap-2.5"><Mark /><span className="font-display text-[19px] font-bold leading-none tracking-tight">Twiggy <span className="text-coral">Genie</span></span></span>
);
