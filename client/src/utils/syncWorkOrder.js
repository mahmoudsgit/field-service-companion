// Shared Salesforce → local merge for a single work order.
//
// Used by BOTH the work-order view (sync on open) and the ADP "Sync from
// Salesforce" button, so the data-loss guard and the mine/other-tech tagging
// live in exactly one place.
//
// Key rules baked in here:
//   - Local-only entries (source !== 'salesforce') are always kept.
//   - Local entries that match an SF record are tagged mine:true so they won't
//     be resubmitted.
//   - SF entries carry their server-computed `mine` flag. Other techs' entries
//     (mine:false) are kept for display/dedup but ADP excludes them from totals.
//   - GUARD: an array is only rebuilt from SF when ITS fetch succeeded. A failed
//     fetch (ok:false — request() threw on a non-2xx/network error) leaves that
//     array untouched, so a transient SF hiccup can never wipe saved hours off
//     the ADP payroll timecard. A successful response (even empty) is the truth
//     and is mirrored, including edits/deletions made in Salesforce.

const TYPE_MAP = { Travel: 'Travel', Onsite_Labor: 'Onsite Labor', Depot_Labor: 'Depot Labor', Admin: 'Admin' };

function fmtTime(dt) {
  if (!dt) return '';
  const h = String(dt.getHours()).padStart(2, '0');
  const m = String(dt.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

function fmtDate(dt) {
  if (!dt) return '';
  const y = dt.getFullYear();
  const mo = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

export function mapSfTimesheetEntry(e) {
  const startDt = e.startTime ? new Date(e.startTime) : null;
  const endDt = e.endTime ? new Date(e.endTime) : null;
  return {
    id: `sf-${e.sfId}`,
    sfId: e.sfId,
    date: fmtDate(startDt),
    timeFrom: fmtTime(startDt),
    timeTo: fmtTime(endDt),
    type: TYPE_MAP[e.type] || e.type || '',
    ownerId: e.ownerId || '',
    createdById: e.createdById || '',
    timeSheetId: e.timeSheetId || '',
    mine: !!e.mine,
    source: 'salesforce',
  };
}

export function mapSfNote(n) {
  return {
    id: `sf-${n.sfId}`,
    sfId: n.sfId,
    text: n.content || '',
    createdAt: n.createdDate,
    source: 'salesforce',
  };
}

// Fetch wrappers: a thrown request() (non-2xx/network error) becomes { ok:false }
// rather than being mistaken for "no data" — that distinction drives the guard.
export function fetchTimesheetResult(sf, woId) {
  return sf.getTimesheetEntries(woId).then(
    (r) => ({ ok: true, entries: Array.isArray(r?.entries) ? r.entries : [] }),
    () => ({ ok: false, entries: [] })
  );
}

export function fetchNotesResult(sf, woId) {
  return sf.getNotes(woId).then(
    (r) => ({ ok: true, notes: Array.isArray(r?.notes) ? r.notes : [] }),
    () => ({ ok: false, notes: [] })
  );
}

// Fetch a work order's timesheet + notes together (used by the work-order view).
export async function fetchWorkOrderSf(sf, woId) {
  const [tsResult, notesResult] = await Promise.all([
    fetchTimesheetResult(sf, woId),
    fetchNotesResult(sf, woId),
  ]);
  return { tsResult, notesResult };
}

// Pure merge. Returns { patch, stats }:
//   patch  — { timesheetEntries?, notes? }, each key present ONLY when that
//            fetch succeeded (so callers apply just what they can trust).
//   stats  — counts for logging / user feedback, incl. otherTechExcluded.
export function buildWorkOrderSyncPatch({ existingTimesheet = [], existingNotes = [], tsResult, notesResult }) {
  const sfTimesheet = (tsResult.ok ? tsResult.entries : []).map(mapSfTimesheetEntry);
  const sfNotes = (notesResult.ok ? notesResult.notes : []).map(mapSfNote);

  // Keep local-only records; SF-sourced ones get rebuilt from the fetch.
  const localTs = (existingTimesheet || []).filter((e) => e.source !== 'salesforce');
  const localNotes = (existingNotes || []).filter((n) => n.source !== 'salesforce');

  // Tag local entries that now match an SF record so they aren't resubmitted.
  for (const sfEntry of sfTimesheet) {
    const matchIdx = localTs.findIndex((e) =>
      !e.sfId && e.date === sfEntry.date && e.timeFrom === sfEntry.timeFrom && e.timeTo === sfEntry.timeTo
    );
    if (matchIdx >= 0) {
      localTs[matchIdx] = { ...localTs[matchIdx], sfId: sfEntry.sfId, source: 'salesforce', mine: true };
    }
  }
  for (const sfNote of sfNotes) {
    const sfText = (sfNote.text || '').trim().substring(0, 100);
    const matchIdx = localNotes.findIndex((n) => {
      if (n.sfId) return false;
      const localText = (n.cleanedText || n.text || '').trim().substring(0, 100);
      return localText && sfText && localText === sfText;
    });
    if (matchIdx >= 0) {
      localNotes[matchIdx] = { ...localNotes[matchIdx], sfId: sfNote.sfId, source: 'salesforce' };
    }
  }

  const matchedSfTsIds = new Set(localTs.filter((e) => e.sfId).map((e) => e.sfId));
  const matchedSfNoteIds = new Set(localNotes.filter((n) => n.sfId).map((n) => n.sfId));
  const unmatchedSfTs = sfTimesheet.filter((e) => !matchedSfTsIds.has(e.sfId));
  const unmatchedSfNotes = sfNotes.filter((n) => !matchedSfNoteIds.has(n.sfId));

  const patch = {};
  if (tsResult.ok) patch.timesheetEntries = [...unmatchedSfTs, ...localTs];
  if (notesResult.ok) patch.notes = [...unmatchedSfNotes, ...localNotes];

  return {
    patch,
    stats: {
      tsOk: tsResult.ok,
      notesOk: notesResult.ok,
      tsSynced: unmatchedSfTs.length,
      notesSynced: unmatchedSfNotes.length,
      otherTechExcluded: sfTimesheet.filter((e) => e.mine === false).length,
    },
  };
}
