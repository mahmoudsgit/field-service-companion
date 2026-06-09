import React, { useState, useRef, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import { sf } from '../utils/api';
// (meal auto-generation removed for public release)
import { summarizeHours, formatHM, formatDateShort } from '../utils/hours';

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

function toLocalISODate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export default function ReviewSubmitTab() {
  const { activeDraft, updateDraft, setActiveTab, closeWorkOrder, removeDraft, addToHistory, setView, setExpenseImport, setExpensesFilter } = useApp();
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState(null);
  const [promptStep, setPromptStep] = useState(null); // null | 'mileage' | 'meals'
  const [showSchedule, setShowSchedule] = useState(false);
  const [scheduleDate, setScheduleDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [scheduleTime, setScheduleTime] = useState('');
  const [scheduleMeals, setScheduleMeals] = useState(true);
  const [scheduleMileage, setScheduleMileage] = useState(true);
  const [scheduling, setScheduling] = useState(false);
  const [scheduleResult, setScheduleResult] = useState(null);
  const [creatingMeals, setCreatingMeals] = useState(false);
  const [creatingMileage, setCreatingMileage] = useState(false);
  const [skipPreview, setSkipPreview] = useState({ mileage: null, meals: null });
  const importChoicesRef = useRef({ mileage: null, meals: null });
  const keepAsDraftRef = useRef(false);

  if (!activeDraft) return null;

  const { notes: allNotes, parts, timesheetEntries: allTimesheetEntries, salesforceData } = activeDraft;

  // Get SF entries for comparison
  const sfNotes = (allNotes || []).filter(n => n.source === 'salesforce');
  const sfTs = (allTimesheetEntries || []).filter(e => e.source === 'salesforce');

  // Filter local entries, then also remove any that duplicate SF data
  const localNotes = (allNotes || []).filter(n => n.source !== 'salesforce');
  const localTs = (allTimesheetEntries || []).filter(e => e.source !== 'salesforce');

  // Dedup local timesheet against SF: skip if same date + timeFrom + timeTo
  const timesheetEntries = localTs.filter(e => {
    return !sfTs.some(sf =>
      sf.date === e.date && sf.timeFrom === e.timeFrom && sf.timeTo === e.timeTo
    );
  });

  // Dedup local notes against SF: skip if first 100 chars of content match
  const notes = localNotes.filter(n => {
    const localText = (n.cleanedText || n.text || '').trim().substring(0, 100);
    if (!localText) return true; // keep empty notes (they won't submit anyway)
    return !sfNotes.some(sf => {
      const sfText = (sf.cleanedText || sf.text || '').trim().substring(0, 100);
      return sfText && localText === sfText;
    });
  });

  const sfNoteCount = sfNotes.length;
  const sfTsCount = sfTs.length;
  const dedupedNoteCount = localNotes.length - notes.length;
  const dedupedTsCount = localTs.length - timesheetEntries.length;

  const combinedNotes = notes.map((n) => n.cleanedText || n.text || '').join('\n\n');

  const validParts = parts.filter((p) => (p.name ?? p.description ?? '').trim());
  const partsBlock =
    validParts.length > 0
      ? '\n\n---\nParts/Products Used:\n' +
        validParts
          .map((p) => {
            const name = (p.name ?? p.description ?? '').trim();
            const pn = (p.partNumber ?? '').trim();
            const sn = (p.serialNumber ?? '').trim();
            return `- ${name}${pn ? ` | P/N: ${pn}` : ''}${sn ? ` | S/N: ${sn}` : ''}`;
          })
          .join('\n')
      : '';

  const notesWithParts = combinedNotes + partsBlock;

  const otherUserSfTsCount = sfTs.filter((e) => e.mine === false).length;

  const warnings = [];
  if (!combinedNotes) warnings.push('No work notes to submit');
  if (sfNoteCount > 0) warnings.push(`${sfNoteCount} entry(ies) from Salesforce — already in SF`);
  if (dedupedNoteCount > 0) warnings.push(`${dedupedNoteCount} local note(s) skipped — duplicate of SF data`);
  if (dedupedTsCount > 0) warnings.push(`${dedupedTsCount} local timesheet entry(ies) skipped — duplicate of SF data`);
  if (otherUserSfTsCount > 0) warnings.push(`${otherUserSfTsCount} SF timesheet entry(ies) belong to another user — won't trigger meal/mileage auto-create on their dates`);
  if (timesheetEntries.some((e) => !e.timeFrom || !e.timeTo)) {
    warnings.push('Some timesheet entries are missing start or end times');
  }

  async function handleSubmit() {
    setSubmitting(true);
    setResult(null);

    const errors = [];
    let woSuccess = false;
    let tsResults = null;

    if (notesWithParts) {
      try {
        await sf.updateWorkOrder(activeDraft.sfRecordId, {
          notes: notesWithParts,
        });
        woSuccess = true;
      } catch (err) {
        errors.push(`Work order update: ${err.message}`);
      }
    } else {
      woSuccess = true; // Nothing to submit is still a success
    }

    if (timesheetEntries.length > 0) {
      try {
        tsResults = await sf.submitTimesheet({
          entries: timesheetEntries,
          workOrderId: activeDraft.sfRecordId,
          workOrderNumber: activeDraft.workOrderNumber,
        });
        if (tsResults.errors?.length > 0) {
          tsResults.errors.forEach((e) => errors.push(`Timesheet entry: ${e.error}`));
        }
      } catch (err) {
        errors.push(`Timesheet submission: ${err.message}`);
      }
    }

    // Affected areas ride along with submit (also savable directly from the
    // panel). A draft only ever has affected-area values after the panel's
    // SF prefill succeeded, so sending both full groups can't blind-wipe SF.
    let aaSuccess = true;
    const affectedAreas = activeDraft.affectedAreas || [];
    const hasAffectedAreas = affectedAreas.some(
      (g) => g && (g.area || g.subIssue || g.detail || g.resolution)
    );
    if (hasAffectedAreas) {
      try {
        await sf.saveAffectedAreas(activeDraft.sfRecordId, affectedAreas);
      } catch (err) {
        aaSuccess = false;
        errors.push(`Affected areas: ${err.message}`);
      }
    }

    // Product Consumed ride-along: bin-linked parts not yet logged. Server
    // dedups against existing records and SKIPS out-of-stock items (never
    // attempts them — per Field Engineer); skips are surfaced as notes, not errors.
    let pcSkipped = [];
    let pcSuccess = true;
    const consumable = (activeDraft.parts || []).filter((p) => p.productItemId && !p.consumedId);
    if (consumable.length > 0) {
      try {
        const pcResults = await sf.createProductsConsumed(
          activeDraft.sfRecordId,
          consumable.map((p) => ({
            partId: p.id,
            productItemId: p.productItemId,
            quantity: p.consumeQty || 1,
            consumptionType: p.consumptionType || '',
            decontaminated: p.decontaminated || '',
            rmaReturnReason: p.rmaReturnReason || '',
            serial: p.serialNumber || '',
            failureObserved: p.failureObserved || '',
          }))
        );
        // Mark created parts so re-submits can't double-consume stock
        if (pcResults.created.length > 0) {
          const idByPart = Object.fromEntries(pcResults.created.map((c) => [c.partId, c.id]));
          updateDraft({
            parts: (activeDraft.parts || []).map((p) =>
              idByPart[p.id] ? { ...p, consumedId: idByPart[p.id] } : p
            ),
          });
        }
        const partName = (id) => {
          const p = (activeDraft.parts || []).find((x) => x.id === id);
          return (p?.name || p?.productItemPartNumber || 'part').trim();
        };
        pcSkipped = pcResults.skipped.map((s) => `${partName(s.partId)}: ${s.reason}`);
        if (pcResults.errors.length > 0) {
          pcSuccess = false;
          pcResults.errors.forEach((e) => errors.push(`Product consumed (${partName(e.partId)}): ${e.error}`));
        }
      } catch (err) {
        pcSuccess = false;
        errors.push(`Product consumed: ${err.message}`);
      }
    }

    const overallSuccess = woSuccess && aaSuccess && pcSuccess && (!tsResults || tsResults.success);

    if (overallSuccess) {
      updateDraft({ status: 'submitted', submittedAt: new Date().toISOString() });
    }

    setResult({
      success: overallSuccess,
      partialSuccess: woSuccess && errors.length > 0,
      errors,
      woSuccess,
      tsResults,
      pcSkipped,
    });

    setSubmitting(false);
  }

  // Work order data for expense import — bucket dates by ownership.
  // - myDates: dates with at least one entry of mine (local or SF mine===true)
  // - otherUserOnlyDates: dates where every entry is from another user on SF
  // We only auto-create on myDates; otherUserOnlyDates are surfaced in the
  // preview so the user can see why those dates aren't getting meals/mileage.
  const display = salesforceData?.displayFields || {};
  const allEntriesForWO = allTimesheetEntries || [];
  const myEntries = allEntriesForWO.filter((e) => e.source !== 'salesforce' || e.mine === true);
  const myDatesSet = new Set(myEntries.map((e) => e.date).filter(Boolean));
  const allDatesSet = new Set(allEntriesForWO.map((e) => e.date).filter(Boolean));
  const otherUserOnlyDates = [...allDatesSet].filter((d) => !myDatesSet.has(d)).sort();
  const distinctDates = [...myDatesSet].sort();
  const woDates = distinctDates.length > 0 ? distinctDates : [toLocalISODate()];
  const primaryDate = woDates[0];

  const woDatesKey = woDates.join(',');
  const otherDatesKey = otherUserOnlyDates.join(',');
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [milRes, mealRes] = await Promise.all([
          fetch('/api/expenses/mileage').then((r) => r.json()),
          fetch('/api/expenses/meals').then((r) => r.json()),
        ]);
        if (cancelled) return;
        const existingMileageDates = new Set((milRes.mileage || []).map((m) => m.date));
        const datesWithAnyMeal = new Set((mealRes.meals || []).map((m) => m.date));

        const mileageAlreadyHave = woDates.filter((d) => existingMileageDates.has(d));
        const mileageCreate = woDates.filter((d) => !existingMileageDates.has(d));
        const mealsAlreadyHave = woDates.filter((d) => datesWithAnyMeal.has(d));
        const mealsCreate = woDates.filter((d) => !datesWithAnyMeal.has(d));

        setSkipPreview({
          mileage: {
            createDates: mileageCreate,
            alreadyHaveDates: mileageAlreadyHave,
            otherUserOnlyDates,
          },
          meals: {
            createDates: mealsCreate,
            alreadyHaveDates: mealsAlreadyHave,
            otherUserOnlyDates,
          },
        });
      } catch (err) {
        console.error('Skip preview fetch failed:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [woDatesKey, otherDatesKey]);

  const woAddress = [display.Street, display.City].filter(Boolean).join(', ');
  const woImportData = {
    woNumber: activeDraft.workOrderNumber,
    date: primaryDate,
    dates: woDates,
    customer: display.Customer || '',
    address: woAddress,
    subject: display.Subject || '',
  };

  function handleStartPrompts({ keepAsDraft = false } = {}) {
    importChoicesRef.current = { mileage: null, meals: null };
    keepAsDraftRef.current = keepAsDraft;
    setPromptStep('mileage');
  }

  async function handleMileageYes() {
    if (creatingMileage) return;
    setCreatingMileage(true);
    console.log('MILEAGE YES TRIGGERED - creating mileage for dates:', woDates);

    try {
      const existingRes = await fetch('/api/expenses/mileage').then((r) => r.json());
      const existingByDate = new Set((existingRes.mileage || []).map((m) => m.date));
      const datesToCreate = woDates.filter((d) => !existingByDate.has(d));

      if (datesToCreate.length === 0) {
        console.log('All dates already have mileage:', woDates);
        importChoicesRef.current.mileage = { dates: woDates, autoCreated: true };
        setPromptStep('meals');
        return;
      }

      const startAddr = 'Home Base';
      const stopsForRoute = [startAddr, ...(woAddress ? [woAddress] : []), startAddr];
      const stopsField = woAddress ? [woAddress] : [''];

      let totalMiles = 0;
      let routeImageBase64 = null;
      try {
        const distResp = await fetch('/api/expenses/calculate-distance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stops: stopsForRoute }),
        });
        if (distResp.ok) {
          const distData = await distResp.json();
          totalMiles = distData.totalMiles || 0;

          if (distData.overviewPolyline) {
            const imgResp = await fetch('/api/expenses/route-image', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ stops: stopsForRoute, overviewPolyline: distData.overviewPolyline }),
            });
            if (imgResp.ok) {
              const imgData = await imgResp.json();
              routeImageBase64 = imgData.base64 || null;
            }
          }
        } else {
          console.warn('Distance calc failed; creating mileage without distance');
        }
      } catch (mapErr) {
        console.warn('Google Maps call failed:', mapErr.message);
      }

      const company = display.Customer || display.Subject || '';
      const description = `${activeDraft.workOrderNumber}${company ? ' - ' + company : ''}`;

      for (const date of datesToCreate) {
        const payload = {
          id: `mil-${Date.now()}-${date}`,
          date,
          description,
          startAddress: startAddr,
          stops: stopsField,
          endAddress: startAddr,
          totalMiles,
          routeImageBase64,
          exported: false,
          exportedDate: null,
        };
        console.log(`Creating mileage for ${date}:`, { miles: totalMiles });
        const resp = await fetch('/api/expenses/mileage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!resp.ok) {
          console.error(`Mileage create failed for ${date}:`, resp.status);
        }
      }
      console.log(`Created ${datesToCreate.length} mileage entries`);
    } catch (err) {
      console.error('Failed to auto-create mileage entries:', err);
    }
    importChoicesRef.current.mileage = { dates: woDates, autoCreated: true };
    setPromptStep('meals');
  }

  async function handleMealsYes() {
    if (creatingMeals) return;
    setCreatingMeals(true);
    // Meal auto-creation removed for public release.
    importChoicesRef.current.meals = { dates: woDates, autoCreated: false };
    handleFinishClose();
  }

  async function handleFinishClose() {
    const choices = importChoicesRef.current;
    const hasImport = choices.mileage || choices.meals;
    const keepAsDraft = keepAsDraftRef.current;
    if (hasImport) {
      setExpenseImport({ ...choices });
    }
    if (!keepAsDraft) {
      await addToHistory({ ...activeDraft, timesheetEntries, status: 'submitted', submittedAt: new Date().toISOString() });
      removeDraft(activeDraft.workOrderNumber);
    }
    if (hasImport) {
      setView('expenses');
    } else if (keepAsDraft) {
      closeWorkOrder();
    }
  }

  function handleKeepAsDraft() {
    closeWorkOrder();
  }

  if (result) {
    return (
      <div className="flex flex-col gap-5 pb-10 animate-fade-up">
        <div className={`card p-6 text-center ${result.success ? 'border-ok/30 shadow-glow' : 'border-danger/30 shadow-glow-danger'}`}>
          <div className={`w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4 ${
            result.success ? 'bg-ok/15' : result.partialSuccess ? 'bg-warn/15' : 'bg-danger/15'
          }`}>
            {result.success ? (
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="text-ok">
                <path d="M4 12l6 6L20 6" />
              </svg>
            ) : result.partialSuccess ? (
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" className="text-warn">
                <path d="M12 9v4M12 17h.01" />
                <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
              </svg>
            ) : (
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" className="text-danger">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            )}
          </div>
          <h2 className="text-xl font-display font-bold text-text-primary mb-2 tracking-wide">
            {result.success
              ? 'SUBMITTED'
              : result.partialSuccess
              ? 'PARTIAL SUBMIT'
              : 'FAILED'}
          </h2>
          <p className="text-text-secondary text-sm">
            {result.success
              ? `Work order ${activeDraft.workOrderNumber} has been updated in Salesforce.`
              : 'Some items could not be submitted. See details below.'}
          </p>
        </div>

        {/* Results breakdown */}
        <div className="card p-4 flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <span className={`w-5 h-5 rounded-full flex items-center justify-center ${result.woSuccess ? 'bg-ok/15 text-ok' : 'bg-danger/15 text-danger'}`}>
              {result.woSuccess ? (
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M2 6l3 3 5-5" /></svg>
              ) : (
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 3l6 6M9 3L3 9" /></svg>
              )}
            </span>
            <span className="font-medium text-text-primary text-sm">Work order record updated</span>
          </div>

          {result.tsResults && (
            <div className="flex items-center gap-3">
              <span className={`w-5 h-5 rounded-full flex items-center justify-center ${
                result.tsResults.errors?.length === 0 ? 'bg-ok/15 text-ok' : 'bg-warn/15 text-warn'
              }`}>
                {result.tsResults.errors?.length === 0 ? (
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M2 6l3 3 5-5" /></svg>
                ) : (
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 3v3M6 8h.01" /></svg>
                )}
              </span>
              <span className="font-medium text-text-primary text-sm">
                Timesheet: {result.tsResults.results?.length || 0} submitted,{' '}
                {result.tsResults.errors?.length || 0} failed
              </span>
            </div>
          )}

          {result.errors?.length > 0 && (
            <div className="mt-2 bg-danger/10 border border-danger/20 rounded-lg p-3">
              <p className="text-danger text-sm font-semibold mb-2">Errors:</p>
              {result.errors.map((e, i) => (
                <p key={i} className="text-danger/80 text-sm">
                  {e}
                </p>
              ))}
            </div>
          )}
          {result.pcSkipped?.length > 0 && (
            <div className="mt-2 bg-warn/10 border border-warn/20 rounded-lg p-3">
              <p className="text-warn text-sm font-semibold mb-1">Product consumed — skipped:</p>
              {result.pcSkipped.map((s, i) => (
                <p key={i} className="text-warn/80 text-xs">{s}</p>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-3">
          {result.success && (
            <>
              <button
                className="btn-primary"
                onClick={() => handleStartPrompts({ keepAsDraft: false })}
              >
                Close Job &amp; Log Expenses
              </button>
              <button
                className="btn-secondary"
                onClick={() => handleStartPrompts({ keepAsDraft: true })}
              >
                Log Expenses &amp; Keep as Draft
              </button>
              <button
                className="btn-ghost text-text-muted"
                onClick={handleKeepAsDraft}
              >
                Keep as Draft (skip expenses)
              </button>
              <p className="text-text-muted text-xs text-center font-display -mt-1">
                &quot;Keep as Draft&quot; leaves the work order open for multi-day jobs. Submitted data won&apos;t be duplicated.
              </p>
            </>
          )}
          {!result.success && (
            <button className="btn-secondary" onClick={() => setResult(null)}>
              Try Again
            </button>
          )}
          {!result.success && (
            <button className="btn-ghost text-text-muted" onClick={closeWorkOrder}>
              Back to Home
            </button>
          )}
        </div>

        {/* Post-close expense prompts */}
        {promptStep && (
          <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-6" onClick={(e) => e.stopPropagation()}>
            <div className="bg-surface-900 rounded-2xl w-full max-w-sm border border-surface-700 overflow-hidden animate-fade-up">
              <div className="p-6 flex flex-col gap-4">
                {promptStep === 'mileage' && (
                  <>
                    <div className="w-12 h-12 rounded-full bg-accent/15 flex items-center justify-center mx-auto">
                      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-accent">
                        <path d="M12 22s-8-4.5-8-11.8A8 8 0 0 1 12 2a8 8 0 0 1 8 8.2c0 7.3-8 11.8-8 11.8z" />
                        <circle cx="12" cy="10" r="3" />
                      </svg>
                    </div>
                    <h3 className="font-display font-bold text-text-primary text-center text-lg tracking-wide">Log Mileage?</h3>
                    <p className="text-text-secondary text-sm text-center">
                      {woDates.length > 1
                        ? `Create ${woDates.length} mileage entries (one per work-order date)?`
                        : 'Would you like to log mileage for this job?'}
                    </p>
                    {skipPreview.mileage?.alreadyHaveDates?.length > 0 && (
                      <p className="text-warn/80 text-xs text-center -mt-2">
                        {skipPreview.mileage.alreadyHaveDates.length} of {woDates.length} date(s) already logged — will skip
                      </p>
                    )}
                    {(() => {
                      const createCount = skipPreview.mileage?.createDates?.length ?? woDates.length;
                      const showCount = createCount !== woDates.length || woDates.length > 1;
                      return (
                        <button className="btn-primary py-3" disabled={creatingMileage} onClick={handleMileageYes}>
                          {creatingMileage ? (
                            <span className="flex items-center justify-center gap-2">
                              <span className="w-4 h-4 border-2 border-surface-950 border-t-transparent rounded-full animate-spin" />
                              Creating mileage...
                            </span>
                          ) : `Yes, Log Mileage${showCount ? ` (${createCount})` : ''}`}
                        </button>
                      );
                    })()}
                    <button className="btn-ghost text-text-muted" disabled={creatingMileage} onClick={() => setPromptStep('meals')}>
                      Skip
                    </button>
                  </>
                )}
                {promptStep === 'meals' && (
                  <>
                    <div className="w-12 h-12 rounded-full bg-ok/15 flex items-center justify-center mx-auto">
                      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-ok">
                        <path d="M18 8h1a4 4 0 0 1 0 8h-1" />
                        <path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z" />
                        <line x1="6" y1="1" x2="6" y2="4" />
                        <line x1="10" y1="1" x2="10" y2="4" />
                        <line x1="14" y1="1" x2="14" y2="4" />
                      </svg>
                    </div>
                    <h3 className="font-display font-bold text-text-primary text-center text-lg tracking-wide">Log Meals?</h3>
                    <p className="text-text-secondary text-sm text-center">
                      {woDates.length > 1
                        ? `Create breakfast/lunch/dinner for ${woDates.length} dates (${woDates.length * 3} meals)?`
                        : 'Would you like to log meals for this job?'}
                    </p>
                    {skipPreview.meals?.alreadyHaveDates?.length > 0 && (
                      <p className="text-warn/80 text-xs text-center -mt-2">
                        {skipPreview.meals.alreadyHaveDates.length} of {woDates.length} date(s) already logged — will skip
                      </p>
                    )}
                    {(() => {
                      const createDateCount = skipPreview.meals?.createDates?.length ?? woDates.length;
                      const createMealCount = createDateCount * 3;
                      const totalMealCount = woDates.length * 3;
                      const showCount = createMealCount !== totalMealCount || woDates.length > 1;
                      return (
                        <button className="btn-primary py-3" disabled={creatingMeals} onClick={() => { console.log('Yes Log Meals button clicked'); handleMealsYes(); }}>
                          {creatingMeals ? (
                            <span className="flex items-center justify-center gap-2">
                              <span className="w-4 h-4 border-2 border-surface-950 border-t-transparent rounded-full animate-spin" />
                              Creating meals...
                            </span>
                          ) : `Yes, Log Meals${showCount ? ` (${createMealCount})` : ''}`}
                        </button>
                      );
                    })()}
                    <button className="btn-ghost text-text-muted" onClick={handleFinishClose}>
                      Skip
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 pb-10 stagger-children">
      {/* Warnings */}
      {warnings.length > 0 && (
        <div className="bg-warn/10 border border-warn/20 rounded-xl p-4">
          <p className="font-display font-semibold text-warn mb-2 text-sm tracking-wide uppercase">Things to check:</p>
          {warnings.map((w, i) => (
            <p key={i} className="text-warn/80 text-sm">
              {w}
            </p>
          ))}
        </div>
      )}

      {/* Expense auto-create preview — bucketed by reason */}
      {(() => {
        const mil = skipPreview.mileage;
        const meal = skipPreview.meals;
        const hasAny =
          (mil?.createDates?.length || 0) +
          (mil?.alreadyHaveDates?.length || 0) +
          (mil?.otherUserOnlyDates?.length || 0) +
          (meal?.createDates?.length || 0) +
          (meal?.alreadyHaveDates?.length || 0) +
          (meal?.otherUserOnlyDates?.length || 0) > 0;
        if (!hasAny) return null;

        const fmtDates = (dates) =>
          dates
            .map((d) => {
              const [, m, day] = d.split('-');
              return `${parseInt(m, 10)}/${parseInt(day, 10)}`;
            })
            .join(', ');

        const goToFiltered = (tab, dates) => {
          if (!dates.length) return;
          const sorted = [...dates].sort();
          setExpensesFilter({
            tab,
            dateFrom: sorted[0],
            dateTo: sorted[sorted.length - 1],
            returnTo: { view: 'workorder', woNumber: activeDraft.workOrderNumber, activeTab: 'review' },
          });
          setView('expenses');
        };

        const renderBuckets = (label, data, tab) => {
          const lines = [];
          if (data?.createDates?.length > 0) {
            lines.push(
              <div key="create" className="flex items-start gap-2 py-1 text-text-primary text-sm">
                <span className="text-accent shrink-0">✓</span>
                <span className="flex-1">
                  {data.createDates.length} date{data.createDates.length !== 1 ? 's' : ''} will get {label.toLowerCase()}
                  <span className="text-text-muted"> ({fmtDates(data.createDates)})</span>
                </span>
              </div>
            );
          }
          if (data?.alreadyHaveDates?.length > 0) {
            lines.push(
              <button
                key="already"
                type="button"
                className="w-full text-left flex items-start gap-2 py-1 text-text-secondary text-sm hover:text-text-primary transition-colors"
                onClick={() => goToFiltered(tab, data.alreadyHaveDates)}
              >
                <span className="text-text-muted shrink-0">⊘</span>
                <span className="flex-1">
                  {data.alreadyHaveDates.length} date{data.alreadyHaveDates.length !== 1 ? 's' : ''} skipped — already have {label.toLowerCase()}
                  <span className="text-text-muted"> ({fmtDates(data.alreadyHaveDates)})</span>
                </span>
                <span className="text-accent text-xs shrink-0">View →</span>
              </button>
            );
          }
          if (data?.otherUserOnlyDates?.length > 0) {
            lines.push(
              <div key="other" className="flex items-start gap-2 py-1 text-text-secondary text-sm">
                <span className="text-text-muted shrink-0">⊘</span>
                <span className="flex-1">
                  {data.otherUserOnlyDates.length} date{data.otherUserOnlyDates.length !== 1 ? 's' : ''} skipped — hours by another user
                  <span className="text-text-muted"> ({fmtDates(data.otherUserOnlyDates)})</span>
                </span>
              </div>
            );
          }
          if (lines.length === 0) return null;
          return (
            <div className="mt-2">
              <p className="font-display font-semibold text-text-primary text-xs uppercase tracking-wider mb-1">{label}</p>
              {lines}
            </div>
          );
        };

        return (
          <div className="bg-accent/5 border border-accent/20 rounded-xl p-4">
            <p className="font-display font-semibold text-accent text-sm tracking-wide uppercase">
              Expense auto-create preview
            </p>
            {renderBuckets('Mileage', mil, 'mileage')}
            {renderBuckets('Meals', meal, 'meals')}
          </div>
        );
      })()}

      {/* Work Order Info */}
      <div className="card p-4">
        <h3 className="font-display font-bold text-text-secondary text-xs uppercase tracking-[0.15em] mb-3">Work Order</h3>
        <p className="text-xl font-display font-bold text-text-primary tracking-wider">{activeDraft.workOrderNumber}</p>
        {salesforceData?.displayFields?.Customer && (
          <p className="text-text-secondary text-sm mt-1">{salesforceData.displayFields.Customer}</p>
        )}
      </div>

      {/* Work Notes preview */}
      <div className="card p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-display font-bold text-text-secondary text-xs uppercase tracking-[0.15em]">Work Notes ({notes.length})</h3>
          <button
            className="text-accent text-xs font-display font-semibold uppercase tracking-wider hover:text-accent-300 transition-colors"
            onClick={() => setActiveTab('notes')}
          >
            Edit
          </button>
        </div>
        {combinedNotes ? (
          <p className="text-text-primary text-sm leading-relaxed whitespace-pre-wrap">
            {combinedNotes}
          </p>
        ) : (
          <p className="text-text-muted italic text-sm">No notes - tap Edit to add</p>
        )}
      </div>

      {/* Parts preview */}
      <div className="card p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-display font-bold text-text-secondary text-xs uppercase tracking-[0.15em]">Parts & Materials ({validParts.length})</h3>
          <button
            className="text-accent text-xs font-display font-semibold uppercase tracking-wider hover:text-accent-300 transition-colors"
            onClick={() => setActiveTab('parts')}
          >
            Edit
          </button>
        </div>
        {validParts.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            {validParts.map((p) => {
              const name = (p.name ?? p.description ?? '').trim();
              const pn = (p.partNumber ?? '').trim();
              const sn = (p.serialNumber ?? '').trim();
              return (
                <p key={p.id} className="text-text-primary text-sm flex items-center gap-2">
                  <span className="w-1 h-1 rounded-full bg-accent shrink-0" />
                  {name}
                  {pn ? <span className="text-text-muted"> | P/N: {pn}</span> : null}
                  {sn ? <span className="text-text-muted"> | S/N: {sn}</span> : null}
                </p>
              );
            })}
          </div>
        ) : (
          <p className="text-text-muted italic text-sm">No parts logged</p>
        )}
      </div>

      {/* Timesheet preview */}
      <div className="card p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-display font-bold text-text-secondary text-xs uppercase tracking-[0.15em]">Timesheet ({timesheetEntries.length})</h3>
          <button
            className="text-accent text-xs font-display font-semibold uppercase tracking-wider hover:text-accent-300 transition-colors"
            onClick={() => setActiveTab('timesheet')}
          >
            Edit
          </button>
        </div>

        {/* Hours summary — Total (everyone) + Mine when SF entries from other users are present */}
        {(() => {
          const summaryAll = summarizeHours(allTimesheetEntries || []);
          const summaryMine = summarizeHours(myEntries);
          if (summaryAll.totalMinutes <= 0) return null;
          const showSplit = summaryAll.totalMinutes !== summaryMine.totalMinutes;
          const byDateAll = new Map(summaryAll.byDate.map(({ date, minutes }) => [date, minutes]));
          const byDateMine = new Map(summaryMine.byDate.map(({ date, minutes }) => [date, minutes]));
          const allDates = [...new Set([...byDateAll.keys(), ...byDateMine.keys()])].sort();
          return (
            <div className="mb-3 rounded-lg border border-accent/20 bg-accent/5 p-3">
              <div className="flex items-center justify-between">
                <span className="text-text-secondary text-[10px] font-display uppercase tracking-[0.15em]">
                  Total Hours{summaryAll.dateCount > 1 ? ` · ${summaryAll.dateCount} days` : ''}
                </span>
                <span className="text-xl font-display font-bold text-accent tabular-nums tracking-wider">
                  {formatHM(summaryAll.totalMinutes)}
                </span>
              </div>
              {showSplit && (
                <div className="mt-1 flex items-center justify-between">
                  <span className="text-text-muted text-[10px] font-display uppercase tracking-[0.15em]">
                    Mine
                  </span>
                  <span className="text-sm font-display font-semibold text-text-primary tabular-nums tracking-wider">
                    {formatHM(summaryMine.totalMinutes)}
                  </span>
                </div>
              )}
              {allDates.length > 1 && (
                <div className="mt-2 pt-2 border-t border-accent/15 flex flex-col gap-1">
                  {allDates.map((date) => {
                    const totalMin = byDateAll.get(date) || 0;
                    const mineMin = byDateMine.get(date) || 0;
                    return (
                      <div key={date} className="flex items-center justify-between text-xs">
                        <span className="text-text-secondary">{formatDateShort(date)}</span>
                        <span className="text-text-primary font-display font-semibold tabular-nums tracking-wider">
                          {formatHM(totalMin)}
                          {showSplit && (
                            <span className="text-text-muted font-normal ml-1.5">(mine {formatHM(mineMin)})</span>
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

        {timesheetEntries.length > 0 ? (
          <div className="flex flex-col gap-2">
            {timesheetEntries.map((e) => (
              <div
                key={e.id}
                className="flex items-center justify-between text-sm border-b border-surface-700/50 pb-2 last:border-0 last:pb-0"
              >
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-text-primary">{e.type}</span>
                  <span className="text-text-muted">{fmtDate(e.date)}</span>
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

      {/* Submit + Schedule */}
      <div className="flex gap-2 mt-2">
        <button
          className="btn-primary text-base py-4 flex-1 shadow-glow-strong"
          onClick={handleSubmit}
          disabled={submitting || scheduling}
        >
          {submitting ? (
            <span className="flex items-center justify-center gap-3">
              <span className="w-5 h-5 border-2 border-surface-950 border-t-transparent rounded-full animate-spin" />
              Submitting...
            </span>
          ) : activeDraft.status === 'submitted' ? 'Re-Submit' : 'Submit Now'}
        </button>
        <button
          className="btn-ghost text-sm py-4 px-4 border-accent/30"
          onClick={() => setShowSchedule(!showSchedule)}
          disabled={submitting || scheduling}
        >
          Schedule
        </button>
      </div>

      {/* Schedule Panel */}
      {showSchedule && (
        <div className="card p-4 bg-surface-800/80 border border-accent/20 flex flex-col gap-3">
          <h3 className="font-display font-bold text-sm text-text-primary">Schedule Submission</h3>
          <div className="flex gap-2">
            <div className="flex-1">
              <span className="text-text-muted text-[10px] font-display uppercase tracking-wider block mb-0.5">Date</span>
              <input type="date" value={scheduleDate} onChange={(e) => setScheduleDate(e.target.value)} className="field-input text-xs" />
            </div>
            <div className="flex-1">
              <span className="text-text-muted text-[10px] font-display uppercase tracking-wider block mb-0.5">Time</span>
              <input type="time" value={scheduleTime} onChange={(e) => setScheduleTime(e.target.value)} className="field-input text-xs" />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-text-primary text-xs font-display font-medium">Create meals for the day</span>
              <button className={`w-10 h-5 rounded-full transition-colors ${scheduleMeals ? 'bg-accent' : 'bg-surface-600'}`} onClick={() => setScheduleMeals(!scheduleMeals)}>
                <div className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${scheduleMeals ? 'translate-x-5' : 'translate-x-0.5'}`} />
              </button>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-text-primary text-xs font-display font-medium">Create mileage for the day</span>
              <button className={`w-10 h-5 rounded-full transition-colors ${scheduleMileage ? 'bg-accent' : 'bg-surface-600'}`} onClick={() => setScheduleMileage(!scheduleMileage)}>
                <div className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${scheduleMileage ? 'translate-x-5' : 'translate-x-0.5'}`} />
              </button>
            </div>
          </div>

          <button
            className="btn-primary py-3 w-full"
            disabled={!scheduleDate || !scheduleTime || scheduling}
            onClick={async () => {
              setScheduling(true);
              setScheduleResult(null);
              try {
                const scheduledAt = new Date(`${scheduleDate}T${scheduleTime}:00`).toISOString();
                const res = await fetch('/api/scheduler/jobs', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  credentials: 'same-origin',
                  body: JSON.stringify({
                    scheduledAt,
                    draft: activeDraft,
                    createMeals: scheduleMeals,
                    createMileage: scheduleMileage,
                  }),
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error);
                setScheduleResult({ success: true, scheduledAt });
              } catch (err) {
                setScheduleResult({ success: false, error: err.message });
              }
              setScheduling(false);
            }}
          >
            {scheduling ? (
              <span className="flex items-center justify-center gap-2">
                <span className="w-4 h-4 border-2 border-surface-950 border-t-transparent rounded-full animate-spin" />
                Scheduling...
              </span>
            ) : 'Schedule Submission'}
          </button>

          {scheduleResult && (
            <div className={`text-xs font-display text-center py-2 rounded-lg ${scheduleResult.success ? 'bg-ok/10 text-ok border border-ok/20' : 'bg-danger/10 text-danger border border-danger/20'}`}>
              {scheduleResult.success
                ? `Scheduled for ${new Date(scheduleResult.scheduledAt).toLocaleString()}`
                : `Error: ${scheduleResult.error}`}
            </div>
          )}
        </div>
      )}

      <p className="text-center text-xs text-text-muted pb-4 font-display tracking-wide">
        {activeDraft.status === 'submitted'
          ? 'Creates a new notes record and new timesheet entries in Salesforce.'
          : 'Updates work order record and creates timesheet entries.'}
      </p>
    </div>
  );
}
