import React from 'react';

// Single source of truth for Salesforce WorkOrder status badge colors.
// Red = terminal/closed, green = New/Open, orange = everything in between.
const RED = 'bg-danger/15 text-danger border-danger/20';
const GREEN = 'bg-emerald-500/15 text-emerald-400 border-emerald-500/20';
const ORANGE = 'bg-warn/15 text-warn border-warn/20';

export const STATUS_COLORS = {
  'New': GREEN,
  'Open': GREEN,
  'In Progress': ORANGE,
  'On Hold': ORANGE,
  'Escalated': ORANGE,
  'Completed': RED,
  'Closed': RED,
  'Cannot Complete': RED,
  'Canceled': RED,
  'Closed with Sync Errors': RED,
};

export default function StatusBadge({ status, className = '' }) {
  if (!status) return null;
  return (
    <span
      className={`text-[10px] font-display font-bold px-2.5 py-1 rounded-full shrink-0 uppercase tracking-wider border ${
        STATUS_COLORS[status] || ORANGE
      } ${className}`}
    >
      {status}
    </span>
  );
}
