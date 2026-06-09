import React, { useState, useEffect, useRef } from 'react';
import { useApp } from '../context/AppContext';
import { sf } from '../utils/api';
import { fetchWorkOrderSf, buildWorkOrderSyncPatch } from '../utils/syncWorkOrder';
import NotesTab from './NotesTab';
import PartsTab from './PartsTab';
import TimesheetTab from './TimesheetTab';
import ReviewSubmitTab from './ReviewSubmitTab';
import CopyableWoNumber from './CopyableWoNumber';
import VisitTag from './VisitTag';
import AffectedAreasPanel from './AffectedAreasPanel';

const TABS = [
  { id: 'notes', label: 'Notes', icon: (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <rect x="3" y="2" width="10" height="12" rx="1.5" />
      <path d="M6 5h4M6 8h4M6 11h2" />
    </svg>
  )},
  { id: 'parts', label: 'Parts', icon: (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M8 2L2 5v6l6 3 6-3V5L8 2z" />
      <path d="M2 5l6 3M8 8v6M14 5l-6 3" />
    </svg>
  )},
  { id: 'timesheet', label: 'Time', icon: (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.5V8l2.5 1.5" />
    </svg>
  )},
  { id: 'review', label: 'Submit', icon: (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 8.5l4 4 8-8" />
    </svg>
  )},
];

function SavedAgo({ iso }) {
  if (!iso) return null;
  const secs = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (secs < 5) return 'Just saved';
  if (secs < 60) return `Saved ${secs}s ago`;
  const mins = Math.floor(secs / 60);
  return `Saved ${mins}m ago`;
}

export default function WorkOrderView() {
  const { activeDraft, activeTab, setActiveTab, lastSavedAt, saving, forceSave, updateDraft } = useApp();
  const [showSaved, setShowSaved] = useState(false);
  const [descExpanded, setDescExpanded] = useState(false);
  const [sfSyncing, setSfSyncing] = useState(false);
  const [sfSynced, setSfSynced] = useState(false);

  // Sync Salesforce data every time WO view mounts
  useEffect(() => {
    if (!activeDraft?.sfRecordId) return;

    async function syncFromSF() {
      setSfSyncing(true);
      try {
        const woId = activeDraft.sfRecordId;
        const { tsResult, notesResult } = await fetchWorkOrderSf(sf, woId);
        const { patch, stats } = buildWorkOrderSyncPatch({
          existingTimesheet: activeDraft.timesheetEntries,
          existingNotes: activeDraft.notes,
          tsResult,
          notesResult,
        });
        if (Object.keys(patch).length > 0) updateDraft(patch);

        console.log(`[SF Sync] timesheet ${stats.tsOk ? `${stats.tsSynced} synced` : 'PRESERVED (fetch failed)'}, notes ${stats.notesOk ? `${stats.notesSynced} synced` : 'PRESERVED (fetch failed)'}${stats.otherTechExcluded ? `, ${stats.otherTechExcluded} other-tech excluded` : ''}`);
        setSfSynced(true);
      } catch (err) {
        console.error('[SF Sync] Error:', err.message);
      }
      setSfSyncing(false);
    }

    syncFromSF();
  }, [activeDraft?.sfRecordId, activeDraft?.workOrderNumber]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleManualSave() {
    await forceSave();
    setShowSaved(true);
    setTimeout(() => setShowSaved(false), 2000);
  }

  if (!activeDraft) return null;

  const sfData = activeDraft.salesforceData?.displayFields || {};
  const noteCount = activeDraft.notes?.length || 0;
  const sfNoteCount = (activeDraft.notes || []).filter(n => n.source === 'salesforce').length;
  const partCount = activeDraft.parts?.length || 0;
  const tsCount = activeDraft.timesheetEntries?.length || 0;
  const sfTsCount = (activeDraft.timesheetEntries || []).filter(e => e.source === 'salesforce').length;

  const counts = { notes: noteCount, parts: partCount, timesheet: tsCount, review: 0 };

  return (
    <div className="flex flex-col h-full">
      {/* WO Header */}
      <div className="px-4 py-3 shrink-0 border-b border-surface-700/50 bg-surface-800/50">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[10px] font-display text-text-muted uppercase tracking-[0.2em]">Active Job</p>
            <CopyableWoNumber number={activeDraft.workOrderNumber} className="text-xl" />
            {sfData.Customer && (
              <p className="text-text-secondary text-sm truncate mt-0.5">{sfData.Customer}</p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0 mt-1">
            <button
              onClick={handleManualSave}
              disabled={saving}
              className="text-[10px] font-display font-semibold uppercase tracking-wider px-2 py-1 rounded transition-colors flex items-center gap-1.5 hover:bg-surface-700 text-text-secondary"
            >
              {saving ? (
                <span className="w-3 h-3 border-[1.5px] border-accent border-t-transparent rounded-full animate-spin" />
              ) : showSaved ? (
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-ok"><path d="M2 6l3 3 5-5" /></svg>
              ) : (
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                  <path d="M12.5 2H3.5a1.5 1.5 0 0 0-1.5 1.5v9a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V5L10 2z" />
                  <path d="M10 2v3.5H5.5" />
                  <path d="M5.5 9h5" />
                </svg>
              )}
              {showSaved ? 'Saved!' : 'Save'}
            </button>
            <span
              className={activeDraft.status === 'submitted' ? 'status-ok' : 'status-warn'}
            >
              {activeDraft.status === 'submitted' ? 'Submitted' : 'Draft'}
            </span>
          </div>
        </div>

        {/* Quick stats */}
        <div className="flex gap-4 mt-2 text-[11px] font-display text-text-muted tracking-wider uppercase">
          {sfData.City && <span className="text-accent/70">{sfData.City}</span>}
          <span>{noteCount} note{noteCount !== 1 ? 's' : ''}</span>
          <span>{partCount} part{partCount !== 1 ? 's' : ''}</span>
          <span>{tsCount} time</span>
          {lastSavedAt && (
            <span className="ml-auto normal-case tracking-normal text-text-muted/60 flex items-center gap-1">
              {saving ? (
                <>
                  <span className="w-1.5 h-1.5 rounded-full bg-warn animate-pulse" />
                  Saving...
                </>
              ) : (
                <>
                  <span className="w-1.5 h-1.5 rounded-full bg-ok" />
                  <SavedAgo iso={lastSavedAt} />
                </>
              )}
            </span>
          )}
        </div>
      </div>

      {/* Job Description */}
      {sfData.Description && (
        <div className="shrink-0 border-b border-surface-700/50 bg-surface-900/50">
          <button
            onClick={() => setDescExpanded(v => !v)}
            className="w-full flex items-center justify-between px-4 py-2.5 text-left"
          >
            <span className="text-[10px] font-display font-bold text-text-secondary uppercase tracking-[0.15em]">
              Job Description
            </span>
            <svg
              width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
              className={`text-text-muted transition-transform ${descExpanded ? 'rotate-180' : ''}`}
            >
              <path d="M3 4.5l3 3 3-3" />
            </svg>
          </button>
          {descExpanded ? (
            <div className="px-4 pb-3">
              <p className="text-text-primary text-sm leading-relaxed whitespace-pre-wrap">{sfData.Description}</p>
            </div>
          ) : (
            <div className="px-4 pb-2.5">
              <p className="text-text-muted text-xs truncate">{sfData.Description}</p>
            </div>
          )}
        </div>
      )}

      {/* Visit tag */}
      <div className="px-4 py-2 border-b border-surface-700/50 bg-surface-900/30 shrink-0">
        <VisitTag
          workOrderNumber={activeDraft.workOrderNumber}
          customer={sfData.Customer || ''}
        />
      </div>

      {/* Affected areas */}
      <AffectedAreasPanel />

      {/* Tab bar */}
      <div className="flex bg-surface-900 border-b border-surface-700/50 shrink-0">
        {TABS.map((tab) => {
          const count = counts[tab.id];
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex-1 flex flex-col items-center justify-center py-2.5 text-[10px] font-display font-semibold tracking-wider uppercase transition-all relative ${
                active
                  ? 'text-accent'
                  : 'text-text-muted hover:text-text-secondary'
              }`}
            >
              <span className={`mb-1 transition-colors ${active ? 'text-accent' : 'text-text-muted'}`}>
                {tab.icon}
              </span>
              {tab.label}
              {/* Active indicator line */}
              {active && (
                <span className="absolute bottom-0 left-2 right-2 h-0.5 bg-accent rounded-full shadow-[0_0_8px_rgba(0,212,170,0.5)]" />
              )}
              {count > 0 && (
                <span
                  className={`absolute top-1 right-2 text-[9px] font-bold w-3.5 h-3.5 rounded-full flex items-center justify-center ${
                    active ? 'bg-accent text-surface-950' : 'bg-surface-700 text-text-secondary'
                  }`}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab content */}
      <div className="flex-1 overflow-y-auto px-4 pt-4">
        {activeTab === 'notes' && <NotesTab />}
        {activeTab === 'parts' && <PartsTab />}
        {activeTab === 'timesheet' && <TimesheetTab />}
        {activeTab === 'review' && <ReviewSubmitTab />}
      </div>
    </div>
  );
}
