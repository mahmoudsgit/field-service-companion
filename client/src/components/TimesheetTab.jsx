import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { claude } from '../utils/api';
import VoiceModal from './VoiceModal';
import ConfirmModal from './ConfirmModal';
import { summarizeHours, formatHM, formatDateShort } from '../utils/hours';

const ENTRY_TYPES = ['Onsite Labor', 'Travel', 'Depot Labor', 'Admin'];

const TYPE_COLORS = {
  'Onsite Labor': 'bg-accent/15 text-accent border-accent/20',
  'Travel': 'bg-warn/15 text-warn border-warn/20',
  'Depot Labor': 'bg-purple-500/15 text-purple-400 border-purple-500/20',
  'Admin': 'bg-surface-700 text-text-secondary border-surface-600',
};

/** Convert HH:MM (24h) to "h:MM AM/PM" for display */
function fmt12(time24) {
  if (!time24) return '--';
  const [h, m] = time24.split(':').map(Number);
  if (isNaN(h) || isNaN(m)) return time24;
  const period = h >= 12 ? 'PM' : 'AM';
  const hour = h % 12 || 12;
  return `${hour}:${String(m).padStart(2, '0')} ${period}`;
}

/** Format YYYY-MM-DD as "Mon Mar 3" */
function fmtDate(dateStr) {
  if (!dateStr) return '';
  const [y, mo, d] = dateStr.split('-').map(Number);
  return new Date(y, mo - 1, d).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

/** Duration string from two HH:MM strings */
function calcDuration(timeFrom, timeTo) {
  if (!timeFrom || !timeTo) return null;
  const [fh, fm] = timeFrom.split(':').map(Number);
  const [th, tm] = timeTo.split(':').map(Number);
  const mins = (th * 60 + tm) - (fh * 60 + fm);
  if (mins <= 0) return null;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

export default function TimesheetTab() {
  const { activeDraft, addTimesheetEntry, addTimesheetEntries, updateTimesheetEntry, deleteTimesheetEntry } = useApp();
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [parsingVoice, setParsingVoice] = useState(false);
  const [voiceError, setVoiceError] = useState(null);
  const [lastAdded, setLastAdded] = useState(0);

  const entries = activeDraft?.timesheetEntries || [];

  const defaultDate = activeDraft?.createdAt
    ? activeDraft.createdAt.split('T')[0]
    : new Date().toISOString().split('T')[0];

  function handleAddBlank() {
    addTimesheetEntry({ date: defaultDate });
  }

  function handleQuickAdd(type) {
    const sameTypeCount = entries.filter((e) => e.type === type).length;
    let timeFrom = '';
    let timeTo = '';
    if (type === 'Travel') {
      // Alternate AM / PM slots: #1,#3,#5 → morning; #2,#4,#6 → afternoon
      if (sameTypeCount % 2 === 0) {
        timeFrom = '08:00';
        timeTo = '09:30';
      } else {
        timeFrom = '14:30';
        timeTo = '16:00';
      }
    } else if (type === 'Onsite Labor') {
      timeFrom = '09:30';
      timeTo = '14:30';
    }
    addTimesheetEntry({ date: defaultDate, type, timeFrom, timeTo });
  }

  async function handleVoiceSave(cleanedText) {
    setVoiceOpen(false);
    setParsingVoice(true);
    setVoiceError(null);
    setLastAdded(0);
    try {
      const { entries: parsed } = await claude.parseTimesheet(cleanedText, defaultDate);
      const newEntries = parsed.map((e) => ({
        date: e.date || defaultDate,
        timeFrom: e.timeFrom || '',
        timeTo: e.timeTo || '',
        type: e.type || 'Onsite Labor',
      }));
      addTimesheetEntries(newEntries);
      setLastAdded(newEntries.length);
    } catch (err) {
      setVoiceError(err.message);
      addTimesheetEntry({ date: defaultDate });
    }
    setParsingVoice(false);
  }

  function handleUpdateEntry(entryId, changes) {
    updateTimesheetEntry(entryId, changes);
  }

  function handleDeleteEntry(entryId) {
    deleteTimesheetEntry(entryId);
  }

  return (
    <div className="flex flex-col gap-4 pb-32">
      {/* Primary: Voice + blank */}
      <div className="flex gap-3">
        <button className="btn-primary flex-1 py-4" onClick={() => setVoiceOpen(true)}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <path d="M8 1a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 8 1z" />
            <path d="M3.5 6.5a.5.5 0 0 1 1 0v1a3.5 3.5 0 0 0 7 0v-1a.5.5 0 0 1 1 0v1a4.5 4.5 0 0 1-4 4.473V14h2a.5.5 0 0 1 0 1h-5a.5.5 0 0 1 0-1h2v-2.027A4.5 4.5 0 0 1 3.5 7.5v-1z" />
          </svg>
          Voice Entry
        </button>
        <button className="btn-secondary flex-1" onClick={handleAddBlank}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M7 1v12M1 7h12" />
          </svg>
          Add Blank
        </button>
      </div>

      {/* Quick add by type */}
      <div className="flex flex-col gap-1.5">
        <span className="text-text-muted text-[10px] font-display uppercase tracking-wider">Quick Add</span>
        <div className="grid grid-cols-2 gap-2">
          {ENTRY_TYPES.map((t) => (
            <button
              key={t}
              className={`text-[11px] font-display font-semibold px-3 py-2 rounded-lg border uppercase tracking-wider transition-colors ${TYPE_COLORS[t]} hover:brightness-125`}
              onClick={() => handleQuickAdd(t)}
            >
              + {t}
            </button>
          ))}
        </div>
      </div>

      {/* Parsing indicator */}
      {parsingVoice && (
        <div className="card p-4 flex items-center gap-3 text-text-secondary border-accent/20">
          <span className="w-5 h-5 border-2 border-accent border-t-transparent rounded-full animate-spin shrink-0" />
          <span className="font-display text-sm tracking-wide">Parsing timesheet from voice...</span>
        </div>
      )}

      {/* Success flash */}
      {!parsingVoice && lastAdded > 0 && (
        <div className="bg-ok/10 border border-ok/20 rounded-lg p-3 text-ok text-sm font-medium animate-fade-up">
          {lastAdded} entr{lastAdded === 1 ? 'y' : 'ies'} added - review below and correct any times.
        </div>
      )}

      {/* Error */}
      {voiceError && (
        <div className="bg-warn/10 border border-warn/20 rounded-lg p-3">
          <p className="text-warn text-sm">
            Could not parse times ({voiceError}). A blank entry was added - fill in the times manually.
          </p>
        </div>
      )}

      {/* Hours summary (total + per-day split when multi-day; splits Total vs Mine when other-user SF entries exist) */}
      {entries.length > 0 && (() => {
        const summaryAll = summarizeHours(entries);
        const myEntries = entries.filter((e) => e.source !== 'salesforce' || e.mine === true);
        const summaryMine = summarizeHours(myEntries);
        if (summaryAll.totalMinutes <= 0) return null;
        const showSplit = summaryAll.totalMinutes !== summaryMine.totalMinutes;
        const byDateAll = new Map(summaryAll.byDate.map(({ date, minutes }) => [date, minutes]));
        const byDateMine = new Map(summaryMine.byDate.map(({ date, minutes }) => [date, minutes]));
        const allDates = [...new Set([...byDateAll.keys(), ...byDateMine.keys()])].sort();
        return (
          <div className="card p-4 border-accent/20 bg-accent/5">
            <div className="flex items-center justify-between">
              <span className="text-text-secondary text-[10px] font-display uppercase tracking-[0.15em]">
                Total Hours{summaryAll.dateCount > 1 ? ` · ${summaryAll.dateCount} days` : ''}
              </span>
              <span className="text-2xl font-display font-bold text-accent tabular-nums tracking-wider">
                {formatHM(summaryAll.totalMinutes)}
              </span>
            </div>
            {showSplit && (
              <div className="mt-1.5 flex items-center justify-between">
                <span className="text-text-muted text-[10px] font-display uppercase tracking-[0.15em]">
                  Mine
                </span>
                <span className="text-base font-display font-semibold text-text-primary tabular-nums tracking-wider">
                  {formatHM(summaryMine.totalMinutes)}
                </span>
              </div>
            )}
            {allDates.length > 1 && (
              <div className="mt-3 pt-3 border-t border-accent/15 flex flex-col gap-1.5">
                {allDates.map((date) => {
                  const totalMin = byDateAll.get(date) || 0;
                  const mineMin = byDateMine.get(date) || 0;
                  return (
                    <div key={date} className="flex items-center justify-between text-sm">
                      <span className="text-text-secondary">{formatDateShort(date)}</span>
                      <span className="text-text-primary font-display font-semibold tabular-nums tracking-wider">
                        {formatHM(totalMin)}
                        {showSplit && (
                          <span className="text-text-muted font-normal ml-2">(mine {formatHM(mineMin)})</span>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* Entry list */}
      {entries.length > 0 ? (
        <div className="flex flex-col gap-4">
          <h3 className="section-heading">
            Timesheet Entries ({entries.length})
          </h3>

          {entries.map((entry) => {
            const duration = calcDuration(entry.timeFrom, entry.timeTo);
            return (
              <div key={entry.id} className="card p-4 flex flex-col gap-3 animate-fade-up">
                {/* Header row: type badge + date + remove */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`text-[10px] font-display font-bold px-2.5 py-1 rounded-full shrink-0 uppercase tracking-wider border ${
                        TYPE_COLORS[entry.type] || 'bg-surface-700 text-text-secondary border-surface-600'
                      }`}
                    >
                      {entry.type || 'No type'}
                    </span>
                    {entry.source === 'salesforce' && (
                      <span className="text-[9px] font-display font-bold px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-400 border border-blue-500/20 uppercase tracking-wider">SF</span>
                    )}
                    {entry.date && (
                      <span className="text-sm text-text-secondary font-medium truncate">
                        {fmtDate(entry.date)}
                      </span>
                    )}
                  </div>
                  {entry.source !== 'salesforce' && (
                  <button
                    className="text-danger text-xs font-display font-medium px-2 py-1 uppercase tracking-wider hover:bg-danger/10 rounded transition-colors"
                    onClick={() => setDeleteTarget(entry.id)}
                  >
                    Remove
                  </button>
                  )}
                </div>

                {/* Time display */}
                {(entry.timeFrom || entry.timeTo) && (
                  <div className="flex items-center justify-center gap-3 bg-surface-900 rounded-lg py-3 border border-surface-700/50">
                    <span className="text-2xl font-display font-bold text-text-primary tabular-nums tracking-wider">
                      {fmt12(entry.timeFrom)}
                    </span>
                    <span className="text-text-muted font-display text-xs uppercase tracking-wider">to</span>
                    <span className="text-2xl font-display font-bold text-text-primary tabular-nums tracking-wider">
                      {fmt12(entry.timeTo)}
                    </span>
                    {duration && (
                      <span className="text-xs text-accent font-display font-semibold tracking-wider">({duration})</span>
                    )}
                  </div>
                )}

                {/* Type selector */}
                <div>
                  <label className="field-label">Type</label>
                  <select
                    className="field-input"
                    value={entry.type || 'Onsite Labor'}
                    onChange={(e) => handleUpdateEntry(entry.id, { type: e.target.value })}
                  >
                    {ENTRY_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Date picker */}
                <div>
                  <label className="field-label">Date</label>
                  <input
                    type="date"
                    className="field-input"
                    value={entry.date || defaultDate}
                    onChange={(e) => handleUpdateEntry(entry.id, { date: e.target.value })}
                  />
                </div>

                {/* Time pickers */}
                <div className="flex gap-3">
                  <div className="flex-1">
                    <label className="field-label">From</label>
                    <input
                      type="time"
                      className="field-input"
                      value={entry.timeFrom || ''}
                      onChange={(e) => handleUpdateEntry(entry.id, { timeFrom: e.target.value })}
                      />
                  </div>
                  <div className="flex-1">
                    <label className="field-label">To</label>
                    <input
                      type="time"
                      className="field-input"
                      value={entry.timeTo || ''}
                      onChange={(e) => handleUpdateEntry(entry.id, { timeTo: e.target.value })}
                      />
                  </div>
                </div>

              </div>
            );
          })}
        </div>
      ) : (
        <div className="text-center py-12 text-text-muted">
          <div className="w-12 h-12 rounded-xl bg-surface-800 border border-surface-700 flex items-center justify-center mx-auto mb-4">
            <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-text-muted">
              <circle cx="8" cy="8" r="6" />
              <path d="M8 4.5V8l2.5 1.5" />
            </svg>
          </div>
          <p className="font-display font-medium text-sm tracking-wide">No timesheet entries yet</p>
          <p className="text-sm mt-1 text-text-muted">Add entries for Travel, Onsite Labor, Depot Labor, or Admin.</p>
          <p className="text-xs mt-3 text-text-muted leading-relaxed font-display tracking-wide">
            Voice tip: "travel 10:30 to 12, onsite labor 12 to 2"
          </p>
        </div>
      )}

      {voiceOpen && (
        <VoiceModal
          title="Add Timesheet Entries"
          context='timesheet entries - e.g. "travel 10:30 to 12, onsite labor 12 to 2, travel 2 to 3:30"'
          onSave={handleVoiceSave}
          onCancel={() => setVoiceOpen(false)}
        />
      )}

      {deleteTarget && (
        <ConfirmModal
          title="Remove Entry?"
          message="This timesheet entry will be permanently removed."
          confirmLabel="Remove"
          confirmClass="btn-danger"
          onConfirm={() => {
            handleDeleteEntry(deleteTarget);
            setDeleteTarget(null);
          }}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
