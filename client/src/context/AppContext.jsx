import React, { createContext, useContext, useReducer, useEffect, useCallback, useState } from 'react';
import {
  loadDrafts, saveDrafts, deleteDraft, generateId,
  loadHistory, addHistoryEntry, deleteHistoryEntry, clearHistory, fetchAll,
} from '../utils/storage';
import { visits as visitsApi } from '../utils/api';

// ---- State shape ----
const initialState = {
  view: 'home', // 'setup' | 'home' | 'drafts' | 'history' | 'dailyhours' | 'rma' | 'expenses' | 'workorder'
  sfStatus: null, // null | { connected, error }
  claudeStatus: null,
  drafts: loadDrafts(), // { [woNumber]: WorkOrderDraft }
  activeWoNumber: null,
  activeTab: 'notes', // 'notes' | 'parts' | 'timesheet' | 'review'
  history: loadHistory(), // [HistoryEntry]
  visits: {}, // { [woNumber]: { workOrderNumber, customer, dates: ['YYYY-MM-DD'], updatedAt } }
  expenseImport: null, // { mileage?: {...}, meals?: {...} } — set after WO close to auto-open expense forms
  expensesFilter: null, // { tab: 'mileage'|'meals', dateFrom, dateTo, returnTo: { view, woNumber, activeTab } } — set by deep-link into Expenses from elsewhere
  sfTimesheet: null, // { byDate: { [date]: [{ type, timeFrom, timeTo, wo }] }, fetchedAt, from, to } — refreshed on demand from Salesforce
};

// ---- Actions ----
function reducer(state, action) {
  switch (action.type) {
    case 'SET_VIEW':
      return { ...state, view: action.view, activeTab: 'notes' };

    case 'SET_SF_STATUS':
      return { ...state, sfStatus: action.status };

    case 'SET_CLAUDE_STATUS':
      return { ...state, claudeStatus: action.status };

    case 'SET_ACTIVE_WO':
      return { ...state, activeWoNumber: action.woNumber, view: 'workorder', activeTab: 'notes' };

    case 'CLOSE_WORK_ORDER':
      return { ...state, activeWoNumber: null, view: 'home', activeTab: 'notes' };

    case 'SET_ACTIVE_TAB':
      return { ...state, activeTab: action.tab };

    case 'UPSERT_DRAFT': {
      const updated = { ...state.drafts, [action.draft.workOrderNumber]: action.draft };
      return { ...state, drafts: updated };
    }

    case 'DELETE_DRAFT': {
      const updated = { ...state.drafts };
      delete updated[action.woNumber];
      return { ...state, drafts: updated };
    }

    case 'SET_HISTORY':
      return { ...state, history: action.history };

    case 'SET_VISITS':
      return { ...state, visits: action.visits };

    case 'ADD_HISTORY_ENTRY': {
      const filtered = state.history.filter(
        (e) => e.workOrderNumber !== action.entry.workOrderNumber
      );
      return { ...state, history: [action.entry, ...filtered] };
    }

    case 'DELETE_HISTORY_ENTRY': {
      const filtered = state.history.filter(
        (e) => e.workOrderNumber !== action.woNumber
      );
      return { ...state, history: filtered };
    }

    case 'CLEAR_HISTORY':
      return { ...state, history: [] };

    case 'SET_EXPENSE_IMPORT':
      return { ...state, expenseImport: action.data };

    case 'SET_EXPENSES_FILTER':
      return { ...state, expensesFilter: action.data };

    case 'SET_SF_TIMESHEET':
      return { ...state, sfTimesheet: action.data };

    case 'UPDATE_ACTIVE_DRAFT': {
      if (!state.activeWoNumber) return state;
      const current = state.drafts[state.activeWoNumber] || {};
      const updated = {
        ...state.drafts,
        [state.activeWoNumber]: {
          ...current,
          ...action.changes,
          updatedAt: new Date().toISOString(),
        },
      };
      return { ...state, drafts: updated };
    }

    default:
      return state;
  }
}

// ---- Context ----
const AppContext = createContext(null);

export function AppProvider({ children }) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [loaded, setLoaded] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState(null);
  const [saving, setSaving] = useState(false);

  // Load data from server on mount
  useEffect(() => {
    fetchAll().then(({ drafts, history }) => {
      // Hydrate state with server data
      if (Object.keys(drafts).length > 0 || history.length > 0) {
        for (const [, draft] of Object.entries(drafts)) {
          dispatch({ type: 'UPSERT_DRAFT', draft });
        }
        dispatch({ type: 'SET_HISTORY', history });
      }
      setLoaded(true);
    });
  }, []);

  // Load visit tags from server on mount
  useEffect(() => {
    visitsApi.getAll()
      .then((data) => dispatch({ type: 'SET_VISITS', visits: data.visits || {} }))
      .catch(() => {}); // offline: visits just stay empty
  }, []);

  // Persist drafts to server whenever they change (after initial load)
  useEffect(() => {
    if (!loaded) return;
    setSaving(true);
    saveDrafts(state.drafts).then(() => {
      setLastSavedAt(new Date().toISOString());
      setSaving(false);
    }).catch(() => {
      setSaving(false);
    });
  }, [state.drafts, loaded]);

  // ---- Convenience actions ----

  const setView = (view) => dispatch({ type: 'SET_VIEW', view });
  const setActiveTab = (tab) => dispatch({ type: 'SET_ACTIVE_TAB', tab });
  const setExpenseImport = (data) => dispatch({ type: 'SET_EXPENSE_IMPORT', data });
  const setExpensesFilter = (data) => dispatch({ type: 'SET_EXPENSES_FILTER', data });
  const setSfTimesheet = (data) => dispatch({ type: 'SET_SF_TIMESHEET', data });
  const setSfStatus = (status) => dispatch({ type: 'SET_SF_STATUS', status });
  const setClaudeStatus = (status) => dispatch({ type: 'SET_CLAUDE_STATUS', status });

  const openWorkOrder = (woNumber) => dispatch({ type: 'SET_ACTIVE_WO', woNumber });

  const closeWorkOrder = () => {
    // Auto-remove empty drafts (no notes, parts, or timesheet entries)
    const woNum = state.activeWoNumber;
    if (woNum && state.drafts[woNum]) {
      const d = state.drafts[woNum];
      const hasAffectedAreas = (d.affectedAreas || []).some(
        (g) => g && (g.area || g.subIssue || g.detail || g.resolution)
      );
      const isEmpty = (!d.notes || d.notes.length === 0)
        && (!d.parts || d.parts.length === 0)
        && (!d.timesheetEntries || d.timesheetEntries.length === 0)
        && (!d.affectedArea)
        && !hasAffectedAreas;
      if (isEmpty) {
        deleteDraft(woNum);
        dispatch({ type: 'DELETE_DRAFT', woNumber: woNum });
      }
    }
    dispatch({ type: 'CLOSE_WORK_ORDER' });
  };

  // Create a new draft when a work order is first looked up
  const createDraft = (woData) => {
    const draft = {
      workOrderNumber: woData.workOrderNumber,
      sfRecordId: woData.id,
      salesforceData: woData,
      status: 'draft',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      notes: [],
      affectedArea: '',
      affectedAreas: [
        { area: '', subIssue: '', detail: '', resolution: '' },
        { area: '', subIssue: '', detail: '', resolution: '' },
      ],
      parts: [],
      timesheetEntries: [],
    };
    dispatch({ type: 'UPSERT_DRAFT', draft });
    return draft;
  };

  const updateDraft = useCallback(
    (changes) => dispatch({ type: 'UPDATE_ACTIVE_DRAFT', changes }),
    []
  );

  const removeDraft = (woNumber) => {
    deleteDraft(woNumber);
    dispatch({ type: 'DELETE_DRAFT', woNumber });
    if (state.activeWoNumber === woNumber) {
      closeWorkOrder();
    }
  };

  // ---- Note helpers ----

  const addNote = (rawText, cleanedText) => {
    const note = {
      id: generateId(),
      rawText,
      cleanedText: cleanedText || rawText,
      createdAt: new Date().toISOString(),
    };
    const current = state.drafts[state.activeWoNumber];
    updateDraft({ notes: [...(current?.notes || []), note] });
    return note;
  };

  const updateNote = (noteId, changes) => {
    const current = state.drafts[state.activeWoNumber];
    const notes = (current?.notes || []).map((n) => (n.id === noteId ? { ...n, ...changes } : n));
    updateDraft({ notes });
  };

  const deleteNote = (noteId) => {
    const current = state.drafts[state.activeWoNumber];
    const notes = (current?.notes || []).filter((n) => n.id !== noteId);
    updateDraft({ notes });
  };

  // ---- Parts helpers ----

  const addPart = (partData) => {
    const part = { id: generateId(), name: '', partNumber: '', serialNumber: '', ...partData };
    const current = state.drafts[state.activeWoNumber];
    updateDraft({ parts: [...(current?.parts || []), part] });
    return part;
  };

  const updatePart = (partId, changes) => {
    const current = state.drafts[state.activeWoNumber];
    const parts = (current?.parts || []).map((p) => (p.id === partId ? { ...p, ...changes } : p));
    updateDraft({ parts });
  };

  const deletePart = (partId) => {
    const current = state.drafts[state.activeWoNumber];
    const parts = (current?.parts || []).filter((p) => p.id !== partId);
    updateDraft({ parts });
  };

  // ---- Timesheet helpers ----

  const addTimesheetEntry = (entryData) => {
    const entry = {
      id: generateId(),
      date: new Date().toISOString().split('T')[0],
      timeFrom: '',
      timeTo: '',
      type: 'Onsite Labor',
      ...entryData,
    };
    const current = state.drafts[state.activeWoNumber];
    updateDraft({ timesheetEntries: [...(current?.timesheetEntries || []), entry] });
    return entry;
  };

  // Appends multiple entries in a single dispatch to avoid stale-state overwrites
  const addTimesheetEntries = (entriesData) => {
    const newEntries = entriesData.map((entryData) => ({
      id: generateId(),
      date: new Date().toISOString().split('T')[0],
      timeFrom: '',
      timeTo: '',
      type: 'Onsite Labor',
      ...entryData,
    }));
    const current = state.drafts[state.activeWoNumber];
    updateDraft({ timesheetEntries: [...(current?.timesheetEntries || []), ...newEntries] });
    return newEntries;
  };

  const updateTimesheetEntry = (entryId, changes) => {
    const current = state.drafts[state.activeWoNumber];
    const entries = (current?.timesheetEntries || []).map((e) =>
      e.id === entryId ? { ...e, ...changes } : e
    );
    updateDraft({ timesheetEntries: entries });
  };

  const deleteTimesheetEntry = (entryId) => {
    const current = state.drafts[state.activeWoNumber];
    const entries = (current?.timesheetEntries || []).filter((e) => e.id !== entryId);
    updateDraft({ timesheetEntries: entries });
  };

  // ---- History helpers ----

  const reopenFromHistory = (historyEntry) => {
    const draft = {
      workOrderNumber: historyEntry.workOrderNumber,
      sfRecordId: historyEntry.sfRecordId,
      salesforceData: historyEntry.salesforceData || {
        displayFields: { Customer: historyEntry.customer, Subject: historyEntry.subject },
      },
      status: 'submitted',
      createdAt: historyEntry.submittedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      notes: (historyEntry.notes || []).map((n) => ({
        id: generateId(),
        rawText: n.cleanedText,
        cleanedText: n.cleanedText,
        createdAt: historyEntry.submittedAt || new Date().toISOString(),
      })),
      parts: (historyEntry.parts || []).map((p) => ({
        id: generateId(),
        name: p.name || '',
        partNumber: p.partNumber || '',
        serialNumber: p.serialNumber || '',
      })),
      timesheetEntries: (historyEntry.timesheetEntries || []).map((e) => ({
        id: generateId(),
        date: e.date,
        timeFrom: e.timeFrom,
        timeTo: e.timeTo,
        type: e.type,
      })),
    };
    dispatch({ type: 'UPSERT_DRAFT', draft });
    // Remove from history (move to drafts)
    deleteHistoryEntry(historyEntry.workOrderNumber);
    dispatch({ type: 'DELETE_HISTORY_ENTRY', woNumber: historyEntry.workOrderNumber });
    dispatch({ type: 'SET_ACTIVE_WO', woNumber: draft.workOrderNumber });
    return draft;
  };

  const addToHistory = async (draft) => {
    const entry = await addHistoryEntry(draft);
    dispatch({ type: 'ADD_HISTORY_ENTRY', entry });
  };

  const clearHistoryData = () => {
    clearHistory();
    dispatch({ type: 'CLEAR_HISTORY' });
  };

  // ---- Visit tag helpers ("I was here") ----
  // Optimistic: state updates immediately; on API failure state reverts and
  // the returned promise rejects so the UI can show an error.

  const tagVisit = async (workOrderNumber, customer, date) => {
    const prev = state.visits;
    const existing = prev[workOrderNumber];
    const entry = {
      workOrderNumber,
      customer: customer || existing?.customer || '',
      dates: [...new Set([...(existing?.dates || []), date])].sort(),
      updatedAt: new Date().toISOString(),
    };
    dispatch({ type: 'SET_VISITS', visits: { ...prev, [workOrderNumber]: entry } });
    try {
      await visitsApi.tag(workOrderNumber, entry.customer, date);
    } catch (e) {
      dispatch({ type: 'SET_VISITS', visits: prev });
      throw e;
    }
  };

  const editVisitDate = async (workOrderNumber, oldDate, newDate) => {
    const prev = state.visits;
    const existing = prev[workOrderNumber];
    if (!existing) return;
    const entry = {
      ...existing,
      dates: [...new Set(existing.dates.map((d) => (d === oldDate ? newDate : d)))].sort(),
      updatedAt: new Date().toISOString(),
    };
    dispatch({ type: 'SET_VISITS', visits: { ...prev, [workOrderNumber]: entry } });
    try {
      await visitsApi.editDate(workOrderNumber, oldDate, newDate);
    } catch (e) {
      dispatch({ type: 'SET_VISITS', visits: prev });
      throw e;
    }
  };

  const removeVisitDate = async (workOrderNumber, date) => {
    const prev = state.visits;
    const existing = prev[workOrderNumber];
    if (!existing) return;
    const dates = existing.dates.filter((d) => d !== date);
    const next = { ...prev };
    if (dates.length === 0) {
      delete next[workOrderNumber];
    } else {
      next[workOrderNumber] = { ...existing, dates, updatedAt: new Date().toISOString() };
    }
    dispatch({ type: 'SET_VISITS', visits: next });
    try {
      await visitsApi.removeDate(workOrderNumber, date);
    } catch (e) {
      dispatch({ type: 'SET_VISITS', visits: prev });
      throw e;
    }
  };

  const forceSave = useCallback(async () => {
    setSaving(true);
    try {
      await saveDrafts(state.drafts);
      setLastSavedAt(new Date().toISOString());
    } finally {
      setSaving(false);
    }
  }, [state.drafts]);

  const activeDraft = state.activeWoNumber ? state.drafts[state.activeWoNumber] : null;

  const value = {
    ...state,
    activeDraft,
    lastSavedAt,
    saving,
    setView,
    setActiveTab,
    setSfStatus,
    setClaudeStatus,
    openWorkOrder,
    closeWorkOrder,
    setExpenseImport,
    setExpensesFilter,
    setSfTimesheet,
    createDraft,
    updateDraft,
    removeDraft,
    addNote,
    updateNote,
    deleteNote,
    addPart,
    updatePart,
    deletePart,
    addTimesheetEntry,
    addTimesheetEntries,
    updateTimesheetEntry,
    deleteTimesheetEntry,
    reopenFromHistory,
    addToHistory,
    clearHistory: clearHistoryData,
    tagVisit,
    editVisitDate,
    removeVisitDate,
    forceSave,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
