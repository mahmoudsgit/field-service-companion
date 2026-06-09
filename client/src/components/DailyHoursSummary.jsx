import React, { useState, useMemo } from 'react';
import { useApp } from '../context/AppContext';

const TYPES = ['Travel', 'Onsite Labor', 'Depot Labor', 'Admin'];

const TYPE_COLORS = {
  'Travel': 'text-purple-400',
  'Onsite Labor': 'text-accent',
  'Depot Labor': 'text-signal',
  'Admin': 'text-warn',
};

const TYPE_DOT_COLORS = {
  'Travel': 'bg-purple-400',
  'Onsite Labor': 'bg-accent',
  'Depot Labor': 'bg-signal',
  'Admin': 'bg-warn',
};

function todayISO() {
  return new Date().toISOString().split('T')[0];
}

function fmtDuration(totalMinutes) {
  if (totalMinutes <= 0) return '0m';
  const h = Math.floor(totalMinutes / 60);
  const m = Math.round(totalMinutes % 60);
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function timeToMinutes(timeStr) {
  if (!timeStr) return null;
  const [h, m] = timeStr.split(':').map(Number);
  return h * 60 + m;
}

function fmtTime12(timeStr) {
  if (!timeStr) return '';
  const [h, m] = timeStr.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

function fmtDateLabel(dateStr) {
  const today = todayISO();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayISO = yesterday.toISOString().split('T')[0];

  if (dateStr === today) return 'Today';
  if (dateStr === yesterdayISO) return 'Yesterday';

  return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

export default function DailyHoursSummary() {
  const { drafts, history } = useApp();
  const [selectedDate, setSelectedDate] = useState(todayISO);

  // Collect all timesheet entries across all drafts and history for the selected date
  const { byType, byWo, totalMinutes, earliestStart, latestEnd } = useMemo(() => {
    const entries = [];

    // From drafts
    for (const draft of Object.values(drafts)) {
      for (const entry of draft.timesheetEntries || []) {
        if (entry.date === selectedDate && entry.timeFrom && entry.timeTo) {
          entries.push({ ...entry, woNumber: draft.workOrderNumber, customer: draft.salesforceData?.displayFields?.Customer || '' });
        }
      }
    }

    // From history
    for (const hist of history) {
      for (const entry of hist.timesheetEntries || []) {
        if (entry.date === selectedDate && entry.timeFrom && entry.timeTo) {
          // Avoid double-counting: skip if the same WO exists as a draft
          if (!drafts[hist.workOrderNumber]) {
            entries.push({ ...entry, woNumber: hist.workOrderNumber, customer: hist.customer || '' });
          }
        }
      }
    }

    // By type
    const byType = {};
    for (const t of TYPES) {
      byType[t] = { minutes: 0, ranges: [] };
    }

    let totalMinutes = 0;
    let earliestStart = null;
    let latestEnd = null;

    // By WO
    const woMap = {};

    for (const e of entries) {
      const from = timeToMinutes(e.timeFrom);
      const to = timeToMinutes(e.timeTo);
      if (from === null || to === null || to <= from) continue;

      const mins = to - from;
      const type = e.type || 'Onsite Labor';

      if (!byType[type]) byType[type] = { minutes: 0, ranges: [] };
      byType[type].minutes += mins;
      byType[type].ranges.push({ from: e.timeFrom, to: e.timeTo });

      totalMinutes += mins;

      if (earliestStart === null || from < earliestStart) earliestStart = from;
      if (latestEnd === null || to > latestEnd) latestEnd = to;

      // WO breakdown
      if (!woMap[e.woNumber]) {
        woMap[e.woNumber] = { customer: e.customer, minutes: 0, entries: [] };
      }
      woMap[e.woNumber].minutes += mins;
      woMap[e.woNumber].entries.push({ type, from: e.timeFrom, to: e.timeTo, mins });
    }

    // Sort ranges by start time
    for (const t of Object.values(byType)) {
      t.ranges.sort((a, b) => a.from.localeCompare(b.from));
    }

    // Convert earliestStart/latestEnd back to time strings
    const toTimeStr = (mins) => {
      if (mins === null) return null;
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    };

    return {
      byType,
      byWo: woMap,
      totalMinutes,
      earliestStart: toTimeStr(earliestStart),
      latestEnd: toTimeStr(latestEnd),
    };
  }, [drafts, history, selectedDate]);

  const hasEntries = totalMinutes > 0;
  const woEntries = Object.entries(byWo).sort((a, b) => b[1].minutes - a[1].minutes);

  return (
    <section>
      <div className="flex items-center justify-between mb-3">
        <h2 className="section-heading">Daily Hours</h2>
      </div>

      <div className="card p-4 flex flex-col gap-4">
        {/* Date selector */}
        <div className="flex items-center gap-3">
          <button
            onClick={() => {
              const d = new Date(selectedDate + 'T12:00:00');
              d.setDate(d.getDate() - 1);
              setSelectedDate(d.toISOString().split('T')[0]);
            }}
            className="w-8 h-8 rounded-lg bg-surface-800 border border-surface-700 flex items-center justify-center text-text-muted hover:text-text-primary hover:border-surface-600 transition-colors"
            aria-label="Previous day"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M10 4l-4 4 4 4" />
            </svg>
          </button>

          <div className="flex-1 relative">
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              max={todayISO()}
              className="w-full bg-surface-800 border border-surface-700 rounded-lg px-3 py-2 text-sm text-text-primary font-display tracking-wide focus:outline-none focus:border-accent/40 transition-colors text-center [color-scheme:dark]"
            />
          </div>

          <button
            onClick={() => {
              const d = new Date(selectedDate + 'T12:00:00');
              d.setDate(d.getDate() + 1);
              const next = d.toISOString().split('T')[0];
              if (next <= todayISO()) setSelectedDate(next);
            }}
            className="w-8 h-8 rounded-lg bg-surface-800 border border-surface-700 flex items-center justify-center text-text-muted hover:text-text-primary hover:border-surface-600 transition-colors disabled:opacity-30"
            disabled={selectedDate >= todayISO()}
            aria-label="Next day"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M6 4l4 4-4 4" />
            </svg>
          </button>
        </div>

        {/* Day label + total span */}
        <div className="text-center">
          <p className="font-display font-bold text-text-primary text-sm tracking-wider uppercase">
            {fmtDateLabel(selectedDate)}
          </p>
          {hasEntries ? (
            <p className="text-accent font-display font-bold text-lg mt-1">
              {fmtTime12(earliestStart)} – {fmtTime12(latestEnd)}{' '}
              <span className="text-sm text-text-secondary">({fmtDuration(totalMinutes)})</span>
            </p>
          ) : (
            <p className="text-text-muted text-sm mt-1">No hours logged</p>
          )}
        </div>

        {/* Type breakdown */}
        {hasEntries && (
          <div className="flex flex-col gap-2">
            {TYPES.map((type) => {
              const data = byType[type];
              if (!data || data.minutes === 0) return (
                <div key={type} className="flex items-center gap-2 text-sm">
                  <span className={`w-2 h-2 rounded-full ${TYPE_DOT_COLORS[type]} opacity-30`} />
                  <span className="text-text-muted font-display text-xs tracking-wider uppercase flex-1">{type}</span>
                  <span className="text-text-muted text-xs">—</span>
                </div>
              );
              return (
                <div key={type} className="flex items-start gap-2 text-sm">
                  <span className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${TYPE_DOT_COLORS[type]}`} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className={`font-display text-xs tracking-wider uppercase ${TYPE_COLORS[type]}`}>{type}</span>
                      <span className="text-text-primary font-display font-bold text-xs">{fmtDuration(data.minutes)}</span>
                    </div>
                    <div className="text-text-muted text-xs mt-0.5">
                      {data.ranges.map((r, i) => (
                        <span key={i}>
                          {i > 0 && ', '}
                          {fmtTime12(r.from)} – {fmtTime12(r.to)}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Per-WO breakdown */}
        {woEntries.length > 1 && (
          <div className="border-t border-surface-700 pt-3 mt-1">
            <p className="text-[11px] font-display text-text-muted uppercase tracking-[0.15em] mb-2">By Work Order</p>
            <div className="flex flex-col gap-2">
              {woEntries.map(([woNum, data]) => (
                <div key={woNum} className="bg-surface-800 rounded-lg p-3 border border-surface-700/50">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-display font-bold text-text-primary text-xs tracking-wider">{woNum}</span>
                      {data.customer && (
                        <span className="text-text-muted text-xs ml-2 truncate">{data.customer}</span>
                      )}
                    </div>
                    <span className="font-display font-bold text-accent text-sm shrink-0">{fmtDuration(data.minutes)}</span>
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1">
                    {data.entries.map((e, i) => (
                      <span key={i} className="text-[11px] text-text-muted">
                        <span className={TYPE_COLORS[e.type]}>{e.type}</span>{' '}
                        {fmtTime12(e.from)} – {fmtTime12(e.to)}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Total bar */}
        {hasEntries && (
          <div className="bg-accent/10 border border-accent/20 rounded-lg px-4 py-3 flex items-center justify-between">
            <span className="font-display font-bold text-accent text-xs uppercase tracking-[0.15em]">Total Hours</span>
            <span className="font-display font-bold text-accent text-xl">{fmtDuration(totalMinutes)}</span>
          </div>
        )}
      </div>
    </section>
  );
}
