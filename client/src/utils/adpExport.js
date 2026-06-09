// ADP Workforce Now biweekly timecard export.
//
// Pay periods are 14 days, Sunday→Saturday × 2, anchored at the date below.
// Rules baked in (per Field Engineer):
//   - Never work >5h continuous unless it's the last block of the day.
//   - Default preference: 4.5h max before a 30-min break.
//   - Break = next entry starts 30 min after previous block ends.
//   - SF gaps are ignored (consolidate aggressively): we take the day's total
//     work minutes and earliest start, then schedule from scratch using the
//     break rule. This keeps the day to 3 ADP rows for anything ≤ 13.5h. The
//     trade-off is that manually-entered SF gaps don't survive — fine because
//     ADP only cares about total hours, not wall-clock end times.

export const ADP_PAY_PERIOD_ANCHOR = '2026-05-17';
const MAX_CHUNK_MIN = 270;       // 4.5h hard cap mid-day
const MAX_FINAL_CHUNK_MIN = 300; // 5h allowed only as last chunk of day
const BREAK_MIN = 30;

function toLocalISODate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseISODate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function timeStrToMin(t) {
  if (!t) return null;
  const [h, m] = t.split(':').map(Number);
  if (isNaN(h) || isNaN(m)) return null;
  return h * 60 + m;
}

function minToTime12(min) {
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${period}`;
}

function minToHours(min) {
  return (min / 60).toFixed(2);
}

export function getPayPeriodForDate(dateInput) {
  const target = typeof dateInput === 'string' ? parseISODate(dateInput) : new Date(dateInput);
  const anchor = parseISODate(ADP_PAY_PERIOD_ANCHOR);
  const dayMs = 24 * 60 * 60 * 1000;
  const diffDays = Math.floor((target.getTime() - anchor.getTime()) / dayMs);
  const periodIndex = Math.floor(diffDays / 14);
  const start = new Date(anchor);
  start.setDate(start.getDate() + periodIndex * 14);
  const end = new Date(start);
  end.setDate(end.getDate() + 13);
  return { start: toLocalISODate(start), end: toLocalISODate(end), index: periodIndex };
}

export function shiftPayPeriod(period, delta) {
  const start = parseISODate(period.start);
  start.setDate(start.getDate() + delta * 14);
  return getPayPeriodForDate(toLocalISODate(start));
}

export function formatPayPeriodLabel(period) {
  const fmt = (s) => {
    const d = parseISODate(s);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };
  const startYear = parseISODate(period.start).getFullYear();
  return `${fmt(period.start)} – ${fmt(period.end)}, ${startYear}`;
}

export function listDatesInPeriod(period) {
  const dates = [];
  const cursor = parseISODate(period.start);
  for (let i = 0; i < 14; i++) {
    dates.push(toLocalISODate(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
}

// Take entries for a single day, return ADP rows respecting break rules.
// entries: [{ timeFrom, timeTo, ...}]
// Returns: [{ inMin, outMin, durationMin }]
export function computeAdpRowsForDay(entries) {
  if (!entries || !entries.length) return [];

  const ranges = entries
    .map((e) => ({ start: timeStrToMin(e.timeFrom), end: timeStrToMin(e.timeTo) }))
    .filter((r) => r.start != null && r.end != null && r.end > r.start)
    .sort((a, b) => a.start - b.start);
  if (!ranges.length) return [];

  // Union the ranges so duplicate / overlapping SF entries are counted once.
  const merged = [];
  let current = { ...ranges[0] };
  for (let i = 1; i < ranges.length; i++) {
    const r = ranges[i];
    if (r.start <= current.end) {
      current.end = Math.max(current.end, r.end);
    } else {
      merged.push(current);
      current = { ...r };
    }
  }
  merged.push(current);

  // Consolidate: drop the gaps between merged blocks. Total work = sum of each
  // block's duration; the day starts at the earliest SF start. Then apply the
  // break rule to the day total as if it were one continuous block — this
  // keeps row count to a minimum (≤3 rows for any day ≤ 13.5h).
  const totalWorkMin = merged.reduce((sum, b) => sum + (b.end - b.start), 0);
  const earliestStart = merged[0].start;

  const chunks = splitBlockIntoChunks(totalWorkMin, true);
  const rows = [];
  let cursor = earliestStart;
  for (const chunkMin of chunks) {
    rows.push({ inMin: cursor, outMin: cursor + chunkMin, durationMin: chunkMin });
    cursor += chunkMin + BREAK_MIN;
  }
  return rows;
}

function splitBlockIntoChunks(durationMin, isLastBlockOfDay) {
  const chunks = [];
  let rem = durationMin;
  while (rem > 0) {
    if (rem <= MAX_CHUNK_MIN) {
      chunks.push(rem);
      rem = 0;
    } else if (rem <= MAX_FINAL_CHUNK_MIN && isLastBlockOfDay) {
      chunks.push(rem);
      rem = 0;
    } else {
      chunks.push(MAX_CHUNK_MIN);
      rem -= MAX_CHUNK_MIN;
    }
  }
  return chunks;
}

// Walk drafts + history, return entries grouped by date inside [start, end].
// Drops entries from PTO/Holiday-style records (none today, hook in later if needed).
export function collectTimesheetEntries({ drafts, history, start, end }) {
  const allRecords = [
    ...Object.values(drafts || {}),
    ...(history || []),
  ];
  const byDate = {};
  for (const rec of allRecords) {
    for (const entry of rec.timesheetEntries || []) {
      const d = entry.date;
      if (!d || d < start || d > end) continue;
      if (!entry.timeFrom || !entry.timeTo) continue;
      // Exclude SF entries owned by another tech — only count Field Engineer's own time.
      if (entry.source === 'salesforce' && entry.mine === false) continue;
      if (!byDate[d]) byDate[d] = [];
      byDate[d].push(entry);
    }
  }
  return byDate;
}

export function buildAdpExport({ drafts, history, period }) {
  const byDate = collectTimesheetEntries({ drafts, history, start: period.start, end: period.end });
  const dates = listDatesInPeriod(period);
  const days = dates.map((date) => {
    const entries = byDate[date] || [];
    const rows = computeAdpRowsForDay(entries);
    const totalMin = rows.reduce((sum, r) => sum + r.durationMin, 0);
    return { date, entries, rows, totalMin };
  });
  const week1Min = days.slice(0, 7).reduce((s, d) => s + d.totalMin, 0);
  const week2Min = days.slice(7).reduce((s, d) => s + d.totalMin, 0);
  return { period, days, week1Min, week2Min, totalMin: week1Min + week2Min };
}

// Restrict a report to a set of selected dates (ISO strings). Days not in the
// set are blanked (no rows, 0 min) so the text/CSV/prompt formatters skip them,
// and the week/period totals are recomputed from only the selected days. Backs
// the ADP tab's day selection (Week 1 / Week 2 / individual / un-exported only).
export function filterReportToDates(report, selectedDates) {
  const set = selectedDates instanceof Set ? selectedDates : new Set(selectedDates || []);
  const days = report.days.map((day) =>
    set.has(day.date) ? day : { ...day, rows: [], totalMin: 0 }
  );
  const week1Min = days.slice(0, 7).reduce((s, d) => s + d.totalMin, 0);
  const week2Min = days.slice(7).reduce((s, d) => s + d.totalMin, 0);
  return { period: report.period, days, week1Min, week2Min, totalMin: week1Min + week2Min };
}

function dayLabel(dateStr) {
  const d = parseISODate(dateStr);
  return d.toLocaleDateString('en-US', { weekday: 'short' });
}

function shortDate(dateStr) {
  const d = parseISODate(dateStr);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

export function formatAdpAsText(report) {
  const lines = [];
  lines.push(`ADP Timecard — ${formatPayPeriodLabel(report.period)}`);
  lines.push('');
  for (let i = 0; i < report.days.length; i++) {
    const day = report.days[i];
    if (i === 0) lines.push('--- Week 1 ---');
    if (i === 7) lines.push('', '--- Week 2 ---');
    if (!day.rows.length) {
      lines.push(`${dayLabel(day.date)} ${shortDate(day.date)} — (no entries)`);
      continue;
    }
    lines.push(`${dayLabel(day.date)} ${shortDate(day.date)} — ${minToHours(day.totalMin)}h`);
    for (const row of day.rows) {
      lines.push(`  ${minToTime12(row.inMin)} - ${minToTime12(row.outMin)}  (${minToHours(row.durationMin)}h)`);
    }
  }
  lines.push('');
  lines.push(`Week 1 Total: ${minToHours(report.week1Min)}h`);
  lines.push(`Week 2 Total: ${minToHours(report.week2Min)}h`);
  lines.push(`Pay Period Total: ${minToHours(report.totalMin)}h`);
  return lines.join('\n');
}

export function formatAdpAsCSV(report) {
  const rows = [['Date', 'Day', 'In', 'Out', 'Hours']];
  for (const day of report.days) {
    for (const row of day.rows) {
      rows.push([
        day.date,
        dayLabel(day.date),
        minToTime12(row.inMin),
        minToTime12(row.outMin),
        minToHours(row.durationMin),
      ]);
    }
  }
  return rows.map((r) => r.map((cell) => {
    const s = String(cell);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\n');
}

export function generateAdpExpensifyPrompt(report) {
  const daysWithRows = report.days.filter((d) => d.rows.length > 0);
  if (!daysWithRows.length) return '';

  // Only reference a week in the verification steps if it actually has selected
  // rows — otherwise a Week-1-only export would tell the agent to confirm
  // "Week 2 Total = 0.00h", which is confusing.
  const hasW1 = report.days.slice(0, 7).some((d) => d.rows.length > 0);
  const hasW2 = report.days.slice(7).some((d) => d.rows.length > 0);
  const weekVerify = hasW1 && hasW2
    ? `verify Week 1 Total = ${minToHours(report.week1Min)}h and Week 2 Total = ${minToHours(report.week2Min)}h`
    : hasW1
      ? `verify Week 1 Total = ${minToHours(report.week1Min)}h`
      : `verify Week 2 Total = ${minToHours(report.week2Min)}h`;
  const weekExpected = [
    hasW1 ? `- Week 1 total shown by ADP: [value]  (expected ${minToHours(report.week1Min)}h)` : null,
    hasW2 ? `- Week 2 total shown by ADP: [value]  (expected ${minToHours(report.week2Min)}h)` : null,
  ].filter(Boolean).join('\n');

  const intro = `I need you to FILL OUT (do NOT submit) an ADP Workforce Now biweekly timecard for the pay period ${formatPayPeriodLabel(report.period)}.

🚫 CRITICAL — DO NOT SUBMIT, SAVE, OR APPROVE THE TIMECARD.
This is a payroll document. The user will review and submit it themselves.
- Do NOT click "Save", "Submit", "Approve", "Sign Off", "Finalize", or any similar button.
- Do NOT close the timecard or navigate away from the page when done.
- Your only job is to TYPE the In and Out times into the grid cells.
- If a confirmation dialog or "are you sure?" prompt appears, cancel/dismiss it.
- When all rows are typed, STOP and report back to the user. Do not take any further action.

The timecard is a grid with two weeks (Week 1 and Week 2). Each day starts with 2 rows. Columns:
- "In - Out" — type the In time in the left cell, Out time in the right cell. Format: "HH:MM AM" or "HH:MM PM" (e.g. "08:00 AM", "04:30 PM").
- Pay Code, Department, Hours, Daily Totals — leave alone. ADP fills these automatically.

Rules:
1. Work top-to-bottom by date. Do each row fully (In + Out) before moving to the next.
2. **Before typing any row for a date, check that date's existing rows.** If ANY row for that date already has a Pay Code filled in (HOLIDAY, PTO, VACATION, SICK, BEREAVE, etc.) or already has In/Out times typed, **SKIP that entire date** — do not add any rows for it, do not modify the existing row. Mark the date as skipped in your final report so the user can review.
3. If a day has more rows than the grid currently shows, left-click the row-handle icon (the ☰ three-stacked-lines icon on the far left of a row for that date) and choose "Add Blank Row" from the menu that opens. A new row appears for that same date.
4. **Click directly into each cell — do NOT rely on Tab.** Tab can cause the grid to scroll mid-keystroke and lose the value. For every row: click into the In cell, type the In time, verify the value appears, then click into the Out cell, type the Out time, verify the value appears. Only move on once both cells show what you typed.
5. After every row, verify the auto-filled Hours value matches the expected hours in the entry below. If it doesn't, the time was entered wrong — re-check the AM/PM.
6. After all entries, scroll to the bottom and ${weekVerify}. Then STOP — do not submit.

Known UI quirks:
- AM/PM matters. Default is AM if you omit it — for afternoon times you MUST type "PM".
- The In and Out cells are separate inputs that must each be clicked directly. Tabbing between them can trigger an auto-scroll that swallows the next keystroke. Always click, type, verify.
- If ADP shows a red exclamation icon next to a row, it usually means missing Pay Code (ignore — Pay Code is filled automatically) or invalid hours (re-check times).

ENTRIES:
`;

  const sections = daysWithRows.map((day) => {
    const header = `${dayLabel(day.date)} ${shortDate(day.date)} (${minToHours(day.totalMin)}h total, ${day.rows.length} row${day.rows.length === 1 ? '' : 's'}):`;
    const lines = day.rows.map((row, idx) =>
      `  Row ${idx + 1}: In ${minToTime12(row.inMin)}, Out ${minToTime12(row.outMin)}  → expected hours ${minToHours(row.durationMin)}`
    );
    if (day.rows.length > 2) {
      lines.push(`  (this day needs ${day.rows.length - 2} extra blank row${day.rows.length - 2 === 1 ? '' : 's'} — left-click the ☰ icon on a ${shortDate(day.date)} row and choose "Add Blank Row" before typing rows ${day.rows.length > 3 ? '3-' + day.rows.length : '3'}.)`);
    }
    return [header, ...lines].join('\n');
  });

  const outro = `\n\nAfter typing every row, STOP. Do not submit. Give me this summary so I can review before submitting myself:

ADP TIMECARD REPORT
===================
- Pay period: ${formatPayPeriodLabel(report.period)}
- Rows entered: [X of ${daysWithRows.reduce((s, d) => s + d.rows.length, 0)}]
${weekExpected}
- Dates SKIPPED because ADP already had data (HOLIDAY/PTO/etc. or pre-existing rows): [list dates + what was already there]
- Any rows that failed to enter or showed a warning: [list with date + reason]
- Confirm: I did NOT click Submit/Save/Approve. The user will submit manually.`;

  return intro + sections.join('\n\n') + outro;
}
