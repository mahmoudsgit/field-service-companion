// Utilities for summing timesheet hours per work order, with optional per-day split.

function entryMinutes(timeFrom, timeTo) {
  if (!timeFrom || !timeTo) return 0;
  const [fh, fm] = timeFrom.split(':').map(Number);
  const [th, tm] = timeTo.split(':').map(Number);
  if ([fh, fm, th, tm].some((n) => Number.isNaN(n))) return 0;
  const mins = (th * 60 + tm) - (fh * 60 + fm);
  return mins > 0 ? mins : 0;
}

export function formatHM(totalMinutes) {
  if (!totalMinutes || totalMinutes <= 0) return '0h';
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

/**
 * Summarize entries into total minutes and a per-date map.
 * Returns { totalMinutes, byDate: [{ date, minutes }], dateCount }
 */
export function summarizeHours(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const byDateMap = new Map();
  let totalMinutes = 0;
  for (const e of list) {
    const mins = entryMinutes(e.timeFrom, e.timeTo);
    if (mins <= 0) continue;
    totalMinutes += mins;
    if (e.date) {
      byDateMap.set(e.date, (byDateMap.get(e.date) || 0) + mins);
    }
  }
  const byDate = [...byDateMap.entries()]
    .map(([date, minutes]) => ({ date, minutes }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return { totalMinutes, byDate, dateCount: byDate.length };
}

export function formatDateShort(dateStr) {
  if (!dateStr) return '';
  const [y, mo, d] = dateStr.split('-').map(Number);
  return new Date(y, mo - 1, d).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}
