import { jobs } from './api';

// ---- Server-synced storage ----
// All reads/writes go through the Express backend (/api/jobs)
// so data is shared across all devices.

// Cache for synchronous initial load (populated by fetchAll)
let _cachedDrafts = {};
let _cachedHistory = [];
let _loaded = false;

// Migrate any remaining localStorage data to the server (runs once per device)
async function migrateLocalStorage() {
  const MIGRATED_KEY = 'fsc_migrated_to_server';
  if (localStorage.getItem(MIGRATED_KEY)) return;

  try {
    const rawDrafts = localStorage.getItem('fsc_drafts');
    const rawHistory = localStorage.getItem('fsc_history');
    const localDrafts = rawDrafts ? JSON.parse(rawDrafts) : {};
    const localHistory = rawHistory ? JSON.parse(rawHistory) : [];

    const hasDrafts = Object.keys(localDrafts).length > 0;
    const hasHistory = localHistory.length > 0;

    if (hasDrafts || hasHistory) {
      console.log(`Migrating localStorage to server: ${Object.keys(localDrafts).length} drafts, ${localHistory.length} history entries`);
      await jobs.migrate(localDrafts, localHistory);
    }

    // Mark as migrated so we don't re-run, but keep the localStorage data
    // as a backup — never delete it
    localStorage.setItem(MIGRATED_KEY, new Date().toISOString());
  } catch (e) {
    console.error('localStorage migration failed (will retry next load):', e);
  }
}

// Fetch all data from the server — call once on app start
export async function fetchAll() {
  try {
    // Migrate any old localStorage data to the server first
    await migrateLocalStorage();

    const data = await jobs.getAll();
    _cachedDrafts = data.drafts || {};
    _cachedHistory = sortHistoryNewestFirst(data.history || []);
    _loaded = true;
    return { drafts: _cachedDrafts, history: _cachedHistory };
  } catch (e) {
    console.error('Failed to fetch jobs from server:', e);
    // Fallback: try to read from localStorage if server is unreachable
    try {
      const rawDrafts = localStorage.getItem('fsc_drafts');
      const rawHistory = localStorage.getItem('fsc_history');
      if (rawDrafts) _cachedDrafts = JSON.parse(rawDrafts);
      if (rawHistory) _cachedHistory = sortHistoryNewestFirst(JSON.parse(rawHistory));
    } catch { /* ignore */ }
    return { drafts: _cachedDrafts, history: _cachedHistory };
  }
}

// ---- Draft CRUD ----

export function loadDrafts() {
  return _cachedDrafts;
}

export async function saveDraft(draft) {
  const key = draft.workOrderNumber;
  _cachedDrafts[key] = draft;
  try {
    await jobs.saveDraft(key, draft);
  } catch (e) {
    console.error('Failed to save draft to server:', e);
  }
}

// Persist the entire drafts object (called from the useEffect sync)
export async function saveDrafts(drafts) {
  // Diff against cache and save only changed drafts
  const promises = [];
  for (const [key, draft] of Object.entries(drafts)) {
    if (JSON.stringify(_cachedDrafts[key]) !== JSON.stringify(draft)) {
      promises.push(jobs.saveDraft(key, draft).catch(e =>
        console.error(`Failed to save draft ${key}:`, e)
      ));
    }
  }
  // Handle deletions
  for (const key of Object.keys(_cachedDrafts)) {
    if (!(key in drafts)) {
      promises.push(jobs.deleteDraft(key).catch(e =>
        console.error(`Failed to delete draft ${key}:`, e)
      ));
    }
  }
  _cachedDrafts = { ...drafts };
  if (promises.length > 0) {
    await Promise.all(promises);
  }
}

export async function upsertDraft(draft) {
  await saveDraft(draft);
  return _cachedDrafts;
}

export async function deleteDraft(workOrderNumber) {
  delete _cachedDrafts[workOrderNumber];
  try {
    await jobs.deleteDraft(workOrderNumber);
  } catch (e) {
    console.error('Failed to delete draft from server:', e);
  }
  return _cachedDrafts;
}

// ---- Settings (still localStorage — not synced) ----

export function loadSettings() {
  try {
    const raw = localStorage.getItem('fsc_settings');
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem('fsc_settings', JSON.stringify(settings));
  } catch (e) {
    console.error('localStorage write failed:', e);
  }
}

// ---- History ----

export function sortHistoryNewestFirst(entries) {
  return [...entries].sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));
}

export function loadHistory() {
  return sortHistoryNewestFirst(_cachedHistory);
}

export function saveHistory(entries) {
  _cachedHistory = entries;
}

export async function addHistoryEntry(draft) {
  const entry = {
    workOrderNumber: draft.workOrderNumber,
    sfRecordId: draft.sfRecordId,
    salesforceData: draft.salesforceData,
    customer: draft.salesforceData?.displayFields?.Customer || '',
    subject: draft.salesforceData?.displayFields?.Subject || '',
    submittedAt: new Date().toISOString(),
    notes: (draft.notes || []).map((n) => ({ cleanedText: n.cleanedText })),
    parts: (draft.parts || []).map((p) => ({
      name: (p.name ?? p.description ?? '').trim(),
      partNumber: (p.partNumber ?? '').trim(),
      serialNumber: (p.serialNumber ?? '').trim(),
    })),
    timesheetEntries: (draft.timesheetEntries || []).map((e) => ({
      date: e.date,
      timeFrom: e.timeFrom,
      timeTo: e.timeTo,
      type: e.type,
    })),
  };
  // Update cache
  _cachedHistory = [entry, ..._cachedHistory.filter(e => e.workOrderNumber !== entry.workOrderNumber)];
  // Persist to server
  try {
    await jobs.saveHistory(entry.workOrderNumber, entry);
  } catch (e) {
    console.error('Failed to save history to server:', e);
  }
  return entry;
}

export async function deleteHistoryEntry(workOrderNumber) {
  _cachedHistory = _cachedHistory.filter(e => e.workOrderNumber !== workOrderNumber);
  try {
    await jobs.deleteHistory(workOrderNumber);
  } catch (e) {
    console.error('Failed to delete history entry from server:', e);
  }
}

export async function clearHistory() {
  _cachedHistory = [];
  try {
    await jobs.clearHistory();
  } catch (e) {
    console.error('Failed to clear history on server:', e);
  }
}

// ---- Helpers ----

export function generateId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function todayISO() {
  return new Date().toISOString().split('T')[0];
}
