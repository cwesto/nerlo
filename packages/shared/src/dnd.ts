import type { Prefs } from './types.ts';

/** Is this person's notifications paused right now (a manual pause, or quiet hours in their time zone)? */
export function inDnd(dndUntil: number | null | undefined, prefs: Pick<Prefs, 'dndSchedule' | 'timezone'>, at = Date.now()): boolean {
  if (dndUntil && dndUntil > at) return true;
  const q = prefs.dndSchedule;
  if (!q?.enabled) return false;
  let parts: Intl.DateTimeFormatPart[];
  try { parts = new Intl.DateTimeFormat('en-US', { timeZone: prefs.timezone || undefined, hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' }).formatToParts(at); }
  catch { return false; }
  const hm = `${parts.find((p) => p.type === 'hour')?.value}:${parts.find((p) => p.type === 'minute')?.value}`;
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.find((p) => p.type === 'weekday')?.value ?? '');
  const overnight = q.start > q.end;
  const inside = overnight ? hm >= q.start || hm < q.end : hm >= q.start && hm < q.end;
  // An overnight window belongs to the day it started on.
  const startDay = overnight && hm < q.end ? (day + 6) % 7 : day;
  return inside && q.days.includes(startDay);
}
