import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import ConfirmModal from './ConfirmModal';
import CopyableWoNumber from './CopyableWoNumber';
import { sf } from '../utils/api';
import StatusBadge from './StatusBadge';
import { formatVisitDate } from './VisitTag';

function fmt12(time24) {
  if (!time24) return '--';
  const [h, m] = time24.split(':').map(Number);
  if (isNaN(h) || isNaN(m)) return time24;
  const period = h >= 12 ? 'PM' : 'AM';
  const hour = h % 12 || 12;
  return `${hour}:${String(m).padStart(2, '0')} ${period}`;
}

function fmtDate(dateStr) {
  if (!dateStr) return '';
  const [y, mo, d] = dateStr.split('-').map(Number);
  return new Date(y, mo - 1, d).toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric',
  });
}

function fmtDateTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit',
  });
}

function DetailView({ entry, sfStatus, onBack, onReopen }) {
  const combinedNotes = entry.notes.map((n) => n.cleanedText).join('\n\n');
  const validParts = entry.parts.filter((p) => p.name?.trim());

  return (
    <div className="flex flex-col gap-5 px-4 py-5 pb-10 stagger-children">
      <div>
        <button
          className="text-accent text-xs font-display font-semibold mb-4 flex items-center gap-1.5 uppercase tracking-wider hover:text-accent-300 transition-colors"
          onClick={onBack}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M9 3L4 7l5 4" />
          </svg>
          Back to History
        </button>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <CopyableWoNumber number={entry.workOrderNumber} className="text-2xl" />
            {entry.customer && <p className="text-text-secondary text-sm mt-0.5">{entry.customer}</p>}
          </div>
          <div className="flex flex-col items-end gap-1 shrink-0">
            <span className="status-ok">Submitted</span>
            <StatusBadge status={sfStatus} />
          </div>
        </div>
        <p className="text-xs text-text-muted mt-1 font-display tracking-wider">{fmtDateTime(entry.submittedAt)}</p>
      </div>

      {/* Reopen button */}
      <button
        className="btn-primary py-4"
        onClick={onReopen}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M10 1.5l2.5 2.5M1 13l.8-3.2L10.3 1.3a1.4 1.4 0 0 1 2 0l.4.4a1.4 1.4 0 0 1 0 2L4.2 12.2 1 13z" />
        </svg>
        Open & Edit This Job
      </button>

      {/* Work Notes */}
      <div className="card p-4">
        <h3 className="font-display font-bold text-text-secondary text-xs uppercase tracking-[0.15em] mb-3">Work Notes ({entry.notes.length})</h3>
        {combinedNotes ? (
          <p className="text-text-primary text-sm leading-relaxed whitespace-pre-wrap">{combinedNotes}</p>
        ) : (
          <p className="text-text-muted italic text-sm">No notes</p>
        )}
      </div>

      {/* Parts */}
      <div className="card p-4">
        <h3 className="font-display font-bold text-text-secondary text-xs uppercase tracking-[0.15em] mb-3">Parts & Materials ({validParts.length})</h3>
        {validParts.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            {validParts.map((p, i) => (
              <p key={i} className="text-text-primary text-sm flex items-center gap-2">
                <span className="w-1 h-1 rounded-full bg-accent shrink-0" />
                {p.name}
                {p.partNumber ? (
                  <span className="text-text-muted"> | P/N: {p.partNumber}</span>
                ) : null}
                {p.serialNumber ? (
                  <span className="text-text-muted"> | S/N: {p.serialNumber}</span>
                ) : null}
              </p>
            ))}
          </div>
        ) : (
          <p className="text-text-muted italic text-sm">No parts logged</p>
        )}
      </div>

      {/* Timesheet */}
      <div className="card p-4">
        <h3 className="font-display font-bold text-text-secondary text-xs uppercase tracking-[0.15em] mb-3">
          Timesheet ({entry.timesheetEntries.length})
        </h3>
        {entry.timesheetEntries.length > 0 ? (
          <div className="flex flex-col gap-2">
            {entry.timesheetEntries.map((e, i) => (
              <div
                key={i}
                className="flex items-center justify-between text-sm border-b border-surface-700/50 pb-2 last:border-0 last:pb-0"
              >
                <div>
                  <span className="font-semibold text-text-primary">{e.type}</span>
                  <span className="text-text-muted ml-2">{fmtDate(e.date)}</span>
                </div>
                <div className="text-text-secondary font-display text-xs tracking-wider">
                  {fmt12(e.timeFrom)} - {fmt12(e.timeTo)}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-text-muted italic text-sm">No timesheet entries</p>
        )}
      </div>
    </div>
  );
}

export default function HistoryScreen() {
  const { history, clearHistory, reopenFromHistory, visits, drafts, openWorkOrder, createDraft } = useApp();

  // Merge submitted history with visit-tagged WOs.
  // One card per WO: submitted entries absorb their visit dates; visit-only
  // WOs get their own "Visited" card. Sorted by most-recent activity.
  const merged = useMemo(() => {
    const submittedWos = new Set(history.map((e) => e.workOrderNumber));
    const items = history.map((e) => ({
      type: 'submitted',
      entry: e,
      visit: visits[e.workOrderNumber] || null,
    }));
    for (const v of Object.values(visits)) {
      if (!submittedWos.has(v.workOrderNumber)) {
        items.push({ type: 'visit', entry: null, visit: v });
      }
    }
    // 'YYYY-MM-DD' and ISO timestamps compare correctly lexicographically.
    const activityKey = (it) => {
      const sub = it.entry?.submittedAt || '';
      const lastVisit = it.visit ? it.visit.dates[it.visit.dates.length - 1] || '' : '';
      return sub > lastVisit ? sub : lastVisit;
    };
    return items.sort((a, b) => activityKey(b).localeCompare(activityKey(a)));
  }, [history, visits]);

  const [selectedWo, setSelectedWo] = useState(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [sfStatuses, setSfStatuses] = useState({});
  const [openingWo, setOpeningWo] = useState(null);
  const [openError, setOpenError] = useState('');

  // Visit-only cards have nothing to reopen — open the WO fresh (same flow as Home).
  async function handleOpenVisit(v) {
    if (drafts[v.workOrderNumber]) {
      openWorkOrder(v.workOrderNumber);
      return;
    }
    setOpeningWo(v.workOrderNumber);
    setOpenError('');
    try {
      const fullData = await sf.lookupWorkOrder(v.workOrderNumber);
      createDraft(fullData);
      openWorkOrder(v.workOrderNumber);
    } catch (err) {
      setOpenError(`Failed to open ${v.workOrderNumber}: ${err.message}`);
    }
    setOpeningWo(null);
  }

  useEffect(() => {
    const numbers = [...new Set(
      history.map((e) => e.workOrderNumber).filter(Boolean)
    )];
    if (numbers.length === 0) return;
    let cancelled = false;
    sf.workOrderStatuses(numbers)
      .then((data) => {
        if (!cancelled) setSfStatuses(data.statuses || {});
      })
      .catch(() => {}); // graceful degradation: no badges on failure
    return () => { cancelled = true; };
  }, [history]);

  function handleReopen(entry) {
    reopenFromHistory(entry);
  }

  if (selectedWo) {
    const entry = history.find((e) => e.workOrderNumber === selectedWo);
    if (entry) {
      return (
        <DetailView
          entry={entry}
          sfStatus={sfStatuses[selectedWo]}
          onBack={() => setSelectedWo(null)}
          onReopen={() => handleReopen(entry)}
        />
      );
    }
  }

  return (
    <div className="flex flex-col gap-5 px-4 py-5">
      <div className="flex items-center justify-between">
        <h2 className="section-heading">
          History ({merged.length})
        </h2>
        {history.length > 0 && (
          <button
            className="text-danger text-xs font-display font-medium uppercase tracking-wider hover:bg-danger/10 rounded px-2 py-1 transition-colors"
            onClick={() => setShowClearConfirm(true)}
          >
            Clear All
          </button>
        )}
      </div>

      {openError && (
        <p className="text-danger text-xs font-display tracking-wide">{openError}</p>
      )}

      {merged.length === 0 ? (
        <div className="text-center py-16 text-text-muted">
          <div className="w-12 h-12 rounded-xl bg-surface-800 border border-surface-700 flex items-center justify-center mx-auto mb-4">
            <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-text-muted">
              <rect x="2" y="2" width="12" height="12" rx="2" />
              <path d="M5 5h6M5 8h6M5 11h3" />
            </svg>
          </div>
          <p className="font-display font-medium text-sm tracking-wide">No job history yet</p>
          <p className="text-sm mt-1">Submitted jobs will appear here.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3 stagger-children">
          {merged.map((item) => {
            if (item.type === 'visit') {
              const v = item.visit;
              const isOpening = openingWo === v.workOrderNumber;
              return (
                <div
                  key={`visit-${v.workOrderNumber}`}
                  className="card p-4 hover:border-accent/20 transition-colors"
                >
                  <button
                    className="text-left w-full"
                    onClick={() => handleOpenVisit(v)}
                    disabled={isOpening}
                  >
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div className="min-w-0">
                        <CopyableWoNumber number={v.workOrderNumber} className="text-lg" />
                        {v.customer && (
                          <p className="text-text-secondary text-sm truncate mt-0.5">{v.customer}</p>
                        )}
                      </div>
                      <span className="status-warn shrink-0">Visited</span>
                    </div>
                    <p className="text-xs text-accent/80 font-display tracking-wide">
                      📍 {v.dates.map(formatVisitDate).join(', ')}
                    </p>
                    {isOpening && (
                      <div className="flex items-center gap-2 mt-3 pt-3 border-t border-surface-700/50 text-accent">
                        <span className="w-4 h-4 border-[1.5px] border-accent border-t-transparent rounded-full animate-spin" />
                        <span className="font-display text-xs tracking-wider">Opening...</span>
                      </div>
                    )}
                  </button>
                </div>
              );
            }

            const entry = item.entry;
            return (
              <div
                key={entry.workOrderNumber}
                className="card p-4 hover:border-accent/20 transition-colors"
              >
                <button
                  className="text-left w-full"
                  onClick={() => setSelectedWo(entry.workOrderNumber)}
                >
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="min-w-0">
                      <CopyableWoNumber number={entry.workOrderNumber} className="text-lg" />
                      {entry.customer && (
                        <p className="text-text-secondary text-sm truncate mt-0.5">{entry.customer}</p>
                      )}
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className="status-ok">Submitted</span>
                      <StatusBadge status={sfStatuses[entry.workOrderNumber]} />
                    </div>
                  </div>
                  <div className="flex gap-3 text-[11px] font-display text-text-muted tracking-wider uppercase">
                    <span>{entry.notes.length} note{entry.notes.length !== 1 ? 's' : ''}</span>
                    <span>{entry.parts.length} part{entry.parts.length !== 1 ? 's' : ''}</span>
                    <span>{entry.timesheetEntries.length} time</span>
                    <span className="ml-auto normal-case tracking-normal">{fmtDateTime(entry.submittedAt)}</span>
                  </div>
                  {item.visit && (
                    <p className="text-xs text-accent/80 font-display tracking-wide mt-1.5">
                      📍 Visited {item.visit.dates.map(formatVisitDate).join(', ')}
                    </p>
                  )}
                </button>
                <div className="mt-3 pt-3 border-t border-surface-700/50">
                  <button
                    className="flex items-center justify-center gap-2 w-full text-accent text-xs font-display font-semibold uppercase tracking-wider hover:bg-accent/10 rounded-lg py-2.5 transition-colors"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleReopen(entry);
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                      <path d="M1 8a7 7 0 0 1 13.2-3.2" />
                      <path d="M15 8a7 7 0 0 1-13.2 3.2" />
                      <path d="M14.2 1v3.8H10.4" />
                      <path d="M1.8 15v-3.8h3.8" />
                    </svg>
                    Reopen as Draft
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showClearConfirm && (
        <ConfirmModal
          title="Clear History?"
          message="All submitted job records will be permanently removed from this device. This cannot be undone."
          confirmLabel="Clear History"
          confirmClass="btn-danger"
          onConfirm={() => {
            clearHistory();
            setShowClearConfirm(false);
          }}
          onCancel={() => setShowClearConfirm(false)}
        />
      )}
    </div>
  );
}
