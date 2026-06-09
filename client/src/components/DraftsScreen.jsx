import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import ConfirmModal from './ConfirmModal';
import CopyableWoNumber from './CopyableWoNumber';

const STALE_DAYS = 7;

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString('en-GB', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function daysSince(iso) {
  if (!iso) return 0;
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return 0;
  return Math.floor(ms / 86400000);
}

export default function DraftsScreen() {
  const { drafts, openWorkOrder, removeDraft } = useApp();
  const [deleteTarget, setDeleteTarget] = useState(null);

  const draftList = Object.values(drafts).sort(
    (a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)
  );

  const staleCount = draftList.filter((d) => daysSince(d.updatedAt) >= STALE_DAYS).length;

  return (
    <div className="flex flex-col gap-5 px-4 py-5">
      <h2 className="section-heading">
        Drafts ({draftList.length})
      </h2>

      {staleCount > 0 && (
        <div className="bg-warn/10 border border-warn/20 rounded-xl p-3 flex items-center gap-2">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-warn shrink-0">
            <circle cx="12" cy="12" r="10" />
            <path d="M12 8v4M12 16h.01" />
          </svg>
          <span className="text-warn text-xs font-display tracking-wide">
            {staleCount} draft{staleCount !== 1 ? 's' : ''} not touched in {STALE_DAYS}+ days
          </span>
        </div>
      )}

      {draftList.length === 0 ? (
        <div className="text-center py-16 text-text-muted">
          <div className="w-12 h-12 rounded-xl bg-surface-800 border border-surface-700 flex items-center justify-center mx-auto mb-4">
            <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-text-muted">
              <path d="M10 1.5l2.5 2.5M1 13l.8-3.2L10.3 1.3a1.4 1.4 0 0 1 2 0l.4.4a1.4 1.4 0 0 1 0 2L4.2 12.2 1 13z" />
            </svg>
          </div>
          <p className="font-display font-medium text-sm tracking-wide">No drafts yet</p>
          <p className="text-sm mt-1">Start a new job from the home screen to create a draft.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3 stagger-children">
          {draftList.map((draft) => {
            const sfData = draft.salesforceData?.displayFields || {};
            const noteCount = draft.notes?.length || 0;
            const partCount = draft.parts?.length || 0;
            const tsCount = draft.timesheetEntries?.length || 0;
            const idleDays = daysSince(draft.updatedAt);
            const isStale = idleDays >= STALE_DAYS;

            return (
              <div key={draft.workOrderNumber} className={`card p-4 transition-colors ${isStale ? 'border-warn/30 hover:border-warn/40' : 'hover:border-accent/20'}`}>
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div className="min-w-0">
                    <CopyableWoNumber number={draft.workOrderNumber} className="text-lg" />
                    {sfData.Customer && (
                      <p className="text-text-secondary text-sm truncate mt-0.5">{sfData.Customer}</p>
                    )}
                    {sfData.Subject && (
                      <p className="text-text-muted text-xs mt-0.5 truncate">{sfData.Subject}</p>
                    )}
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <span className={draft.status === 'submitted' ? 'status-ok' : 'status-warn'}>
                      {draft.status === 'submitted' ? 'Submitted' : 'Draft'}
                    </span>
                    {isStale && (
                      <span className="text-[9px] font-display font-bold px-1.5 py-0.5 rounded-full bg-warn/15 text-warn border border-warn/20 uppercase tracking-wider">
                        {idleDays}d idle
                      </span>
                    )}
                  </div>
                </div>

                {/* Summary counts */}
                <div className="flex gap-3 text-[11px] font-display text-text-muted tracking-wider uppercase mb-4">
                  <span>{noteCount} note{noteCount !== 1 ? 's' : ''}</span>
                  <span>{partCount} part{partCount !== 1 ? 's' : ''}</span>
                  <span>{tsCount} time</span>
                  <span className={`ml-auto normal-case tracking-normal ${isStale ? 'text-warn' : 'text-text-muted'}`}>{formatTime(draft.updatedAt)}</span>
                </div>

                <div className="flex gap-2">
                  <button
                    className="btn-primary flex-1"
                    onClick={() => openWorkOrder(draft.workOrderNumber)}
                  >
                    Continue
                  </button>
                  <button
                    className="btn-ghost text-danger px-4"
                    onClick={() => setDeleteTarget(draft.workOrderNumber)}
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {deleteTarget && (
        <ConfirmModal
          title="Delete Draft?"
          message={`This will permanently delete all captured data for ${deleteTarget}. This cannot be undone.`}
          confirmLabel="Delete Draft"
          confirmClass="btn-danger"
          onConfirm={() => {
            removeDraft(deleteTarget);
            setDeleteTarget(null);
          }}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
