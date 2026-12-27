export interface Schedule { dayOfWeek: number; openMinute: number; closeMinute: number }

const IST_OFFSET_MIN = 330;
export function istParts(now: Date): { day: number; minute: number; hour: number } {
  const t = new Date(now.getTime() + IST_OFFSET_MIN * 60_000);
  return { day: t.getUTCDay(), minute: t.getUTCHours() * 60 + t.getUTCMinutes(), hour: t.getUTCHours() };
}

/** Handles windows that cross midnight, such as 18:00-02:00. */
export function withinHours(schedules: readonly Schedule[], now: Date): boolean {
  if (schedules.length === 0) return false; // Unknown hours: we cannot show it is open.
  const { day, minute } = istParts(now);
  return schedules.some((s) => {
    const overnight = s.closeMinute <= s.openMinute;
    if (s.dayOfWeek === day) return minute >= s.openMinute && (overnight || minute < s.closeMinute);
    return overnight && s.dayOfWeek === (day + 6) % 7 && minute < s.closeMinute;
  });
}
