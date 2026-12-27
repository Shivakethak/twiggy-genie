/**
 * Moves orders PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED.
 * Due times live in PostgreSQL, so a restart resumes where it stopped.
 */
export function startSimulator(advance: () => Promise<number>, onError: (e: unknown) => void, intervalMs = 1000) {
  let timer: NodeJS.Timeout | undefined; let stopped = false;
  const tick = async () => {
    try { await advance(); } catch (e) { onError(e); }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  };
  timer = setTimeout(tick, intervalMs);
  return () => { stopped = true; clearTimeout(timer); };
}
