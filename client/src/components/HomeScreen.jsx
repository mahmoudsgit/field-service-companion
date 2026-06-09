import React, { useState, useEffect, useCallback } from 'react';
import { useApp } from '../context/AppContext';
import { sf } from '../utils/api';
import CopyableWoNumber from './CopyableWoNumber';
import StatusBadge from './StatusBadge';
import VisitTag from './VisitTag';

function fmtDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export default function HomeScreen() {
  const { drafts, history, openWorkOrder, createDraft, setView, sfStatus } = useApp();
  const [workOrders, setWorkOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [openingWo, setOpeningWo] = useState(null);
  const [search, setSearch] = useState('');
  const [showManualEntry, setShowManualEntry] = useState(false);
  const [woInput, setWoInput] = useState('');
  const [lookupState, setLookupState] = useState('idle');
  const [lookupResult, setLookupResult] = useState(null);
  const [lookupError, setLookupError] = useState('');

  const draftCount = Object.keys(drafts).length;
  const STALE_DAYS = 7;
  const hasStaleDrafts = Object.values(drafts).some((d) => {
    if (!d?.updatedAt) return false;
    const days = Math.floor((Date.now() - Date.parse(d.updatedAt)) / 86400000);
    return Number.isFinite(days) && days >= STALE_DAYS;
  });

  // Fetch work orders from Salesforce
  const fetchWorkOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await sf.myWorkOrders();
      setWorkOrders(data.workOrders || []);
    } catch (err) {
      setError(err.message);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchWorkOrders();
  }, [fetchWorkOrders]);

  // Select a work order from the list
  async function handleSelectWo(wo) {
    if (drafts[wo.workOrderNumber]) {
      openWorkOrder(wo.workOrderNumber);
      return;
    }
    setOpeningWo(wo.workOrderNumber);
    try {
      const fullData = await sf.lookupWorkOrder(wo.workOrderNumber);
      const draft = createDraft(fullData);
      openWorkOrder(draft.workOrderNumber);
    } catch (err) {
      setError(`Failed to open ${wo.workOrderNumber}: ${err.message}`);
    }
    setOpeningWo(null);
  }

  // Manual WO lookup
  async function handleLookup(e) {
    e.preventDefault();
    const num = woInput.trim();
    if (!num) return;
    setLookupState('loading');
    setLookupError('');
    setLookupResult(null);
    try {
      const data = await sf.lookupWorkOrder(num);
      setLookupResult(data);
      setLookupState('confirm');
    } catch (err) {
      setLookupError(err.message);
      setLookupState('error');
    }
  }

  function handleConfirm() {
    const draft = createDraft(lookupResult);
    openWorkOrder(draft.workOrderNumber);
    setWoInput('');
    setLookupState('idle');
    setLookupResult(null);
    setShowManualEntry(false);
  }

  function handleRetry() {
    setLookupState('idle');
    setLookupError('');
    setLookupResult(null);
  }

  const [activeType, setActiveType] = useState('All');

  // Collect unique work types for filter tabs
  const workTypes = ['All', ...new Set(workOrders.map(wo => wo.workType).filter(Boolean)).values()];

  const filtered = workOrders.filter((wo) => {
    // Filter by work type
    if (activeType !== 'All' && wo.workType !== activeType) return false;
    // Filter by search
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return [
      wo.workOrderNumber,
      wo.customer,
      wo.subject,
      wo.street,
      wo.city,
      wo.description,
      wo.status,
      wo.workType,
    ].some((field) => field && field.toLowerCase().includes(q));
  });

  return (
    <div className="flex flex-col gap-5 px-4 py-5">
      {/* Navigation grid: Drafts, History, Hours, RMAs */}
      <div className="grid grid-cols-2 gap-2">
        <button
          className="card px-3 py-3 text-left hover:border-warn/20 transition-colors"
          onClick={() => setView('drafts')}
        >
          <div className="flex items-center gap-2">
            <span className="w-7 h-7 rounded-lg bg-warn/10 border border-warn/20 flex items-center justify-center shrink-0">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-warn">
                <path d="M10 1.5l2.5 2.5M1 13l.8-3.2L10.3 1.3a1.4 1.4 0 0 1 2 0l.4.4a1.4 1.4 0 0 1 0 2L4.2 12.2 1 13z" />
              </svg>
            </span>
            <span className="font-display font-medium text-xs text-text-primary tracking-wide">DRAFTS</span>
            {draftCount > 0 && (
              <span className="flex items-center gap-1 ml-auto">
                {hasStaleDrafts && (
                  <span className="w-1.5 h-1.5 rounded-full bg-warn animate-pulse" title={`One or more drafts not touched in ${STALE_DAYS}+ days`} />
                )}
                <span className="text-[10px] font-display bg-warn/15 text-warn font-semibold px-1.5 py-0.5 rounded-full border border-warn/20">
                  {draftCount}
                </span>
              </span>
            )}
          </div>
        </button>

        <button
          className="card px-3 py-3 text-left hover:border-surface-600 transition-colors"
          onClick={() => setView('history')}
        >
          <div className="flex items-center gap-2">
            <span className="w-7 h-7 rounded-lg bg-surface-700 flex items-center justify-center text-text-secondary shrink-0">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                <rect x="2" y="2" width="12" height="12" rx="2" />
                <path d="M5 5h6M5 8h6M5 11h3" />
              </svg>
            </span>
            <span className="font-display font-medium text-xs text-text-primary tracking-wide">HISTORY</span>
            {history.length > 0 && (
              <span className="text-[10px] font-display bg-surface-700 text-text-secondary font-semibold px-1.5 py-0.5 rounded-full ml-auto">
                {history.length}
              </span>
            )}
          </div>
        </button>

        <button
          className="card px-3 py-3 text-left hover:border-signal/20 transition-colors"
          onClick={() => setView('rma')}
        >
          <div className="flex items-center gap-2">
            <span className="w-7 h-7 rounded-lg bg-signal/10 border border-signal/20 flex items-center justify-center shrink-0">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-signal">
                <path d="M4 2h8l2 4v8a1 1 0 01-1 1H3a1 1 0 01-1-1V6l2-4z" />
                <path d="M2 6h12" />
                <path d="M6 9h4" />
              </svg>
            </span>
            <span className="font-display font-medium text-xs text-text-primary tracking-wide">RMAs</span>
          </div>
        </button>

        <button
          className="card px-3 py-3 text-left hover:border-ok/20 transition-colors"
          onClick={() => setView('expenses')}
        >
          <div className="flex items-center gap-2">
            <span className="w-7 h-7 rounded-lg bg-ok/10 border border-ok/20 flex items-center justify-center shrink-0">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-ok">
                <circle cx="8" cy="8" r="6" />
                <path d="M8 5v6M6 7h4M6 9h4" />
              </svg>
            </span>
            <span className="font-display font-medium text-xs text-text-primary tracking-wide">EXPENSES</span>
          </div>
        </button>

        <button
          className="card px-3 py-3 text-left hover:border-purple-500/20 transition-colors"
          onClick={() => setView('partsorders')}
        >
          <div className="flex items-center gap-2">
            <span className="w-7 h-7 rounded-lg bg-purple-500/10 border border-purple-500/20 flex items-center justify-center shrink-0">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-purple-400">
                <path d="M2 4l6-2 6 2v8l-6 2-6-2V4z" />
                <path d="M2 4l6 2 6-2" />
                <path d="M8 6v8" />
              </svg>
            </span>
            <span className="font-display font-medium text-xs text-text-primary tracking-wide">PARTS ORDERS</span>
          </div>
        </button>

        <button
          className="card px-3 py-3 text-left hover:border-accent/20 transition-colors"
          onClick={() => setView('inventory')}
        >
          <div className="flex items-center gap-2">
            <span className="w-7 h-7 rounded-lg bg-accent/10 border border-accent/20 flex items-center justify-center shrink-0">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-accent">
                <path d="M2 4l6-2 6 2v8l-6 2-6-2V4z" />
                <path d="M2 4l6 2 6-2M8 6v8" />
                <path d="M11 3L5 5" />
              </svg>
            </span>
            <span className="font-display font-medium text-xs text-text-primary tracking-wide">INVENTORY</span>
          </div>
        </button>
      </div>

      {/* Manual WO entry toggle */}
      <button
        className="card px-4 py-3 text-left hover:border-accent/20 transition-colors flex items-center justify-between"
        onClick={() => setShowManualEntry(!showManualEntry)}
      >
        <div className="flex items-center gap-3">
          <span className="w-8 h-8 rounded-lg bg-surface-700 flex items-center justify-center text-text-secondary">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <circle cx="7" cy="7" r="5" />
              <path d="M11 11l3.5 3.5" />
            </svg>
          </span>
          <span className="font-display font-medium text-sm text-text-primary tracking-wide">ENTER WO # MANUALLY</span>
        </div>
        <svg
          width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
          className={`text-text-muted transition-transform ${showManualEntry ? 'rotate-90' : ''}`}
        >
          <path d="M6 4l4 4-4 4" />
        </svg>
      </button>

      {/* Manual entry form */}
      {showManualEntry && (
        <div className="animate-fade-up">
          {lookupState === 'idle' || lookupState === 'loading' || lookupState === 'error' ? (
            <div className="card p-4">
              <form onSubmit={handleLookup} className="flex flex-col gap-3">
                <div>
                  <label className="field-label" htmlFor="wo-input">
                    Work Order Number
                  </label>
                  <input
                    id="wo-input"
                    className="field-input text-xl font-display tracking-widest"
                    type="text"
                    placeholder="WO-00001234"
                    value={woInput}
                    onChange={(e) => setWoInput(e.target.value)}
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    autoFocus
                  />
                </div>

                {lookupState === 'error' && (
                  <div className="bg-danger/10 border border-danger/20 rounded-lg p-3">
                    <p className="text-danger text-sm font-semibold">Lookup failed</p>
                    <p className="text-danger/80 text-sm mt-1">{lookupError}</p>
                    {!sfStatus?.connected && (
                      <p className="text-warn text-xs mt-2">
                        Salesforce is not connected. Check{' '}
                        <button
                          type="button"
                          className="underline text-accent"
                          onClick={() => setView('setup')}
                        >
                          Setup
                        </button>
                        .
                      </p>
                    )}
                  </div>
                )}

                <button
                  type="submit"
                  className="btn-primary text-base py-4"
                  disabled={!woInput.trim() || lookupState === 'loading'}
                >
                  {lookupState === 'loading' ? (
                    <span className="flex items-center gap-2">
                      <span className="w-5 h-5 border-2 border-surface-950 border-t-transparent rounded-full animate-spin" />
                      Looking up...
                    </span>
                  ) : (
                    'Look Up Work Order'
                  )}
                </button>
              </form>
            </div>
          ) : (
            <div className="card p-4 flex flex-col gap-4 border-accent/20 shadow-glow animate-fade-up">
              <div>
                <p className="text-[11px] font-display text-ok font-semibold uppercase tracking-[0.15em] mb-2">
                  Work order found
                </p>
                <CopyableWoNumber number={lookupResult?.workOrderNumber} className="text-2xl" />
              </div>

              <div className="bg-surface-900 rounded-lg p-4 flex flex-col gap-2 border border-surface-700/50">
                {Object.entries(lookupResult?.displayFields || {}).map(([label, value]) => (
                  <div key={label} className="flex gap-3">
                    <span className="text-text-muted text-sm font-display font-medium w-24 shrink-0 uppercase text-[11px] tracking-wider pt-0.5">{label}</span>
                    <span className="text-text-primary text-sm">{value}</span>
                  </div>
                ))}
                {Object.keys(lookupResult?.displayFields || {}).length === 0 && (
                  <p className="text-text-muted text-sm italic">No display fields configured</p>
                )}
              </div>

              <button className="btn-primary text-base py-4" onClick={handleConfirm}>
                Start This Job
              </button>
              <button className="btn-ghost text-text-muted" onClick={handleRetry}>
                Wrong order - search again
              </button>
            </div>
          )}
        </div>
      )}

      {/* Work orders header with refresh */}
      <div className="flex items-center justify-between">
        <h2 className="section-heading">
          My Work Orders ({filtered.length})
        </h2>
        <button
          className="text-accent text-xs font-display font-semibold uppercase tracking-wider hover:text-accent-300 transition-colors flex items-center gap-1.5 px-2 py-1"
          onClick={fetchWorkOrders}
          disabled={loading}
        >
          {loading ? (
            <span className="w-3.5 h-3.5 border-[1.5px] border-accent border-t-transparent rounded-full animate-spin" />
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <path d="M1 8a7 7 0 0 1 13.2-3.2" />
              <path d="M15 8a7 7 0 0 1-13.2 3.2" />
              <path d="M14.2 1v3.8H10.4" />
              <path d="M1.8 15v-3.8h3.8" />
            </svg>
          )}
          Refresh
        </button>
      </div>

      {/* Work type filter pills */}
      {workTypes.length > 1 && (
        <div className="flex gap-2 overflow-x-auto pb-1 -mx-4 px-4 scrollbar-none">
          {workTypes.map((type) => (
            <button
              key={type}
              className={`shrink-0 text-xs font-display font-semibold px-3.5 py-1.5 rounded-full border uppercase tracking-wider transition-colors ${
                activeType === type
                  ? 'bg-accent/15 text-accent border-accent/30'
                  : 'bg-surface-800 text-text-muted border-surface-700 hover:border-surface-600'
              }`}
              onClick={() => setActiveType(type)}
            >
              {type}
            </button>
          ))}
        </div>
      )}

      {/* Search */}
      {workOrders.length > 0 && (
        <div className="sticky top-0 z-10 bg-bg/95 backdrop-blur-sm pb-1 -mt-3">
          <div className="relative">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none">
              <circle cx="7" cy="7" r="5" />
              <path d="M11 11l3.5 3.5" />
            </svg>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search work orders..."
              className="w-full bg-surface-800 border border-surface-700 rounded-lg pl-9 pr-9 py-2.5 text-sm text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent/40 transition-colors"
            />
            {search && (
              <button
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-secondary transition-colors p-0.5"
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Connection warning */}
      {!sfStatus?.connected && !loading && (
        <div className="bg-warn/10 border border-warn/20 rounded-lg p-3">
          <p className="text-warn text-sm">
            Salesforce is not connected. Check your connection in Setup.
          </p>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="bg-danger/10 border border-danger/20 rounded-lg p-3">
          <p className="text-danger text-sm font-semibold">Error loading work orders</p>
          <p className="text-danger/80 text-sm mt-1">{error}</p>
        </div>
      )}

      {/* Work orders list */}
      {loading && workOrders.length === 0 ? (
        <div className="text-center py-16">
          <div className="inline-block w-8 h-8 border-[2.5px] border-accent border-t-transparent rounded-full animate-spin mb-4" />
          <p className="text-text-secondary font-display text-sm tracking-wide">Loading work orders...</p>
        </div>
      ) : !loading && workOrders.length === 0 && !error ? (
        <div className="text-center py-16 text-text-muted">
          <div className="w-12 h-12 rounded-xl bg-surface-800 border border-surface-700 flex items-center justify-center mx-auto mb-4">
            <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-text-muted">
              <path d="M8 1L2 4v4c0 3.3 2.6 6.4 6 7 3.4-.6 6-3.7 6-7V4L8 1z" />
            </svg>
          </div>
          <p className="font-display font-medium text-sm tracking-wide">No open work orders</p>
          <p className="text-sm mt-1">All your assigned work orders are closed or completed.</p>
        </div>
      ) : filtered.length === 0 && search.trim() ? (
        <div className="text-center py-16 text-text-muted">
          <div className="w-12 h-12 rounded-xl bg-surface-800 border border-surface-700 flex items-center justify-center mx-auto mb-4">
            <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-text-muted">
              <circle cx="7" cy="7" r="5" />
              <path d="M11 11l3.5 3.5" />
            </svg>
          </div>
          <p className="font-display font-medium text-sm tracking-wide">No work orders found</p>
          <p className="text-sm mt-1">Try a different search term.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3 stagger-children">
          {filtered.map((wo) => {
            const hasDraft = !!drafts[wo.workOrderNumber];
            const isOpening = openingWo === wo.workOrderNumber;
            return (
              <div
                key={wo.id}
                className={`card p-4 transition-colors ${
                  isOpening ? 'border-accent/30' : 'hover:border-accent/20'
                }`}
              >
                <button
                  className="text-left w-full"
                  onClick={() => handleSelectWo(wo)}
                  disabled={isOpening}
                >
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <CopyableWoNumber number={wo.workOrderNumber} className="text-lg" />
                        {hasDraft && (
                          <span className="status-warn text-[9px] py-0.5 px-1.5">Draft</span>
                        )}
                      </div>
                      {wo.customer && (
                        <p className="text-text-secondary text-sm truncate mt-0.5">{wo.customer}</p>
                      )}
                      {wo.subject && (
                        <p className="text-text-muted text-xs mt-0.5 truncate">{wo.subject}</p>
                      )}
                    </div>
                    <StatusBadge status={wo.status} />
                  </div>

                  {wo.description && (
                    <p className="text-text-muted text-xs mt-1 mb-2 line-clamp-3 leading-relaxed">{wo.description}</p>
                  )}

                  <div className="flex items-center gap-3 text-[11px] font-display text-text-muted tracking-wider">
                    {(wo.city || wo.street) && (
                      <span className="flex items-center gap-1 truncate">
                        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="shrink-0">
                          <path d="M6 1C4.07 1 2.5 2.57 2.5 4.5 2.5 7.75 6 11 6 11s3.5-3.25 3.5-6.5C9.5 2.57 7.93 1 6 1z" />
                          <circle cx="6" cy="4.5" r="1.25" />
                        </svg>
                        {[wo.street, wo.city].filter(Boolean).join(', ')}
                      </span>
                    )}
                    <span className="ml-auto shrink-0">{fmtDate(wo.createdDate)}</span>
                  </div>

                  {isOpening && (
                    <div className="flex items-center gap-2 mt-3 pt-3 border-t border-surface-700/50 text-accent">
                      <span className="w-4 h-4 border-[1.5px] border-accent border-t-transparent rounded-full animate-spin" />
                      <span className="font-display text-xs tracking-wider">Opening...</span>
                    </div>
                  )}
                </button>
                <div className="mt-2.5 pt-2.5 border-t border-surface-700/50">
                  <VisitTag workOrderNumber={wo.workOrderNumber} customer={wo.customer || ''} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
