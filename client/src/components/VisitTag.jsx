import React, { useState } from 'react';
import { useApp } from '../context/AppContext';

// "May 5" for the current year, "May 5, 2025" otherwise.
export function formatVisitDate(dateStr) {
  if (!dateStr) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const opts = { month: 'short', day: 'numeric' };
  if (y !== new Date().getFullYear()) opts.year = 'numeric';
  return dt.toLocaleDateString('en-US', opts);
}

// Local date (NOT UTC — toISOString would shift the date after 4/5pm Pacific).
function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Visit tag pill/chip. Used on Home cards and the WO page.
// All interactions stopPropagation so taps never open the parent card's WO.
export default function VisitTag({ workOrderNumber, customer }) {
  const { visits, tagVisit, editVisitDate, removeVisitDate } = useApp();
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState('');
  const visit = visits[workOrderNumber];
  const dates = visit?.dates || [];

  const run = (promise) => {
    setError('');
    promise.catch(() => setError('Save failed — try again'));
  };
  const stop = (e) => e.stopPropagation();

  if (dates.length === 0) {
    return (
      <span className="inline-flex items-center" onClick={stop}>
        <button
          onClick={(e) => {
            e.stopPropagation();
            run(tagVisit(workOrderNumber, customer, localToday()));
          }}
          className="text-[10px] font-display font-semibold uppercase tracking-wider px-2 py-1 rounded-full border border-surface-600 text-text-secondary hover:border-accent/40 hover:text-accent transition-colors"
        >
          📍 I was here
        </button>
        {error && <span className="text-danger text-[10px] ml-2">{error}</span>}
      </span>
    );
  }

  return (
    <div className="flex flex-col gap-1.5" onClick={stop}>
      <button
        onClick={(e) => {
          e.stopPropagation();
          setExpanded((v) => !v);
        }}
        className="self-start text-[10px] font-display font-semibold uppercase tracking-wider px-2 py-1 rounded-full border bg-accent/10 border-accent/25 text-accent hover:bg-accent/20 transition-colors"
      >
        📍 Visited {formatVisitDate(dates[dates.length - 1])}
        {dates.length > 1 ? ` +${dates.length - 1}` : ''}
      </button>

      {expanded && (
        <div className="flex flex-col gap-1.5 pl-1">
          {dates.map((d) => (
            <div key={d} className="flex items-center gap-2">
              <input
                type="date"
                value={d}
                onClick={stop}
                onChange={(e) => {
                  const nd = e.target.value;
                  if (nd && nd !== d) run(editVisitDate(workOrderNumber, d, nd));
                }}
                className="bg-surface-800 border border-surface-600 rounded px-2 py-1 text-xs text-text-primary"
              />
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  run(removeVisitDate(workOrderNumber, d));
                }}
                className="text-danger text-xs px-1.5 py-0.5 rounded hover:bg-danger/10"
                aria-label={`Remove visit on ${d}`}
              >
                ✕
              </button>
            </div>
          ))}
          <div className="flex items-center gap-3">
            <button
              onClick={(e) => {
                e.stopPropagation();
                run(tagVisit(workOrderNumber, customer, localToday()));
              }}
              className="text-[10px] font-display font-semibold uppercase tracking-wider text-accent hover:bg-accent/10 rounded px-1.5 py-1"
            >
              + Add date
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setExpanded(false);
              }}
              className="text-[10px] font-display font-semibold uppercase tracking-wider text-emerald-400 hover:bg-emerald-500/10 rounded px-2 py-1 border border-emerald-500/25"
              aria-label="Done editing visit dates"
            >
              ✓ Done
            </button>
          </div>
        </div>
      )}
      {error && <span className="text-danger text-[10px]">{error}</span>}
    </div>
  );
}
