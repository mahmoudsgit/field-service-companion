# "I Was Here" Visit Tags Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tag a work order with "I was here on <date>" (multiple dates, no notes/timesheet required), shown on Home cards, the WO page, and merged into the History tab.

**Architecture:** New top-level `visits` map in `data/jobs.json` behind a small `routes/visits.js` (same duplicated readData/writeData pattern as `routes/jobs.js`/`routes/expenses.js` — do NOT extract a shared module). A `visits` slice in `AppContext` with optimistic helpers, one shared `VisitTag.jsx` component used by HomeScreen + WorkOrderView, and a merge of visits into HistoryScreen's list.

**Tech Stack:** Express, React 18 (Context + useReducer), Tailwind.

**Spec:** `docs/superpowers/specs/2026-06-05-visit-tag-design.md`

**Testing note:** This repo has NO test runner (do not add one). Per task: `node --check` for backend files, `npm run build` (repo root) for the client. Final verification = deploy-and-observe; commits are contiguous so one `git revert` range rolls the feature back.

---

### Task 1: Backend — `routes/visits.js` + mount

**Files:**
- Create: `routes/visits.js`
- Modify: `server.js` (route require block + the `app.use('/api/...')` block at lines ~209–218)

- [ ] **Step 1: Create `routes/visits.js`**

```js
const express = require('express');
const fs = require('fs');
const path = require('path');

const router = express.Router();
const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'jobs.json');
const BACKUP_FILE = path.join(DATA_DIR, 'jobs.backup.json');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Same read/write pattern as routes/jobs.js — each route file owns its copy.
function readData() {
  if (fs.existsSync(DATA_FILE)) {
    try {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const data = JSON.parse(raw);
      if (data && typeof data === 'object') {
        if (!data.visits) data.visits = {};
        return data;
      }
    } catch (e) {
      console.error('[visits] Primary data file corrupted, trying backup:', e.message);
    }
  }
  if (fs.existsSync(BACKUP_FILE)) {
    try {
      const raw = fs.readFileSync(BACKUP_FILE, 'utf8');
      const data = JSON.parse(raw);
      console.log('[visits] Restored from backup file');
      if (data && typeof data === 'object') {
        fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
        if (!data.visits) data.visits = {};
        return data;
      }
    } catch (e) {
      console.error('[visits] Backup file also corrupted:', e.message);
    }
  }
  return { drafts: {}, history: [], visits: {} };
}

function writeData(data) {
  const json = JSON.stringify(data, null, 2);
  const tmpFile = DATA_FILE + '.tmp';
  fs.writeFileSync(tmpFile, json, 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
  try {
    fs.writeFileSync(BACKUP_FILE, json, 'utf8');
  } catch (e) {
    console.error('[visits] Failed to write backup:', e.message);
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// GET /api/visits — the whole visits map
router.get('/', (req, res) => {
  const data = readData();
  res.json({ visits: data.visits });
});

// POST /api/visits
// Add a date:  { workOrderNumber, customer, date }   (idempotent per date)
// Edit a date: { workOrderNumber, oldDate, newDate }
router.post('/', (req, res) => {
  const { workOrderNumber, customer, date, oldDate, newDate } = req.body || {};
  if (!workOrderNumber) {
    return res.status(400).json({ error: 'workOrderNumber required' });
  }
  const data = readData();
  const existing = data.visits[workOrderNumber];

  if (oldDate || newDate) {
    // Edit mode
    if (!DATE_RE.test(oldDate || '') || !DATE_RE.test(newDate || '')) {
      return res.status(400).json({ error: 'oldDate and newDate must be YYYY-MM-DD' });
    }
    if (!existing || !existing.dates.includes(oldDate)) {
      return res.status(404).json({ error: 'No visit on oldDate for that work order' });
    }
    existing.dates = [...new Set(existing.dates.map((d) => (d === oldDate ? newDate : d)))].sort();
    existing.updatedAt = new Date().toISOString();
  } else {
    // Add mode
    if (!DATE_RE.test(date || '')) {
      return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    }
    const entry = existing || { workOrderNumber, customer: '', dates: [] };
    entry.dates = [...new Set([...entry.dates, date])].sort();
    if (typeof customer === 'string' && customer) entry.customer = customer;
    entry.updatedAt = new Date().toISOString();
    data.visits[workOrderNumber] = entry;
  }

  writeData(data);
  res.json({ ok: true, visit: data.visits[workOrderNumber] });
});

// DELETE /api/visits/:woNumber?date=YYYY-MM-DD — remove one date;
// removing the last date removes the whole entry.
router.delete('/:woNumber', (req, res) => {
  const { woNumber } = req.params;
  const date = req.query.date;
  if (!DATE_RE.test(date || '')) {
    return res.status(400).json({ error: 'date query param must be YYYY-MM-DD' });
  }
  const data = readData();
  const existing = data.visits[woNumber];
  if (!existing) {
    return res.status(404).json({ error: 'No visits for that work order' });
  }
  existing.dates = existing.dates.filter((d) => d !== date);
  existing.updatedAt = new Date().toISOString();
  if (existing.dates.length === 0) {
    delete data.visits[woNumber];
  }
  writeData(data);
  res.json({ ok: true });
});

module.exports = router;
```

- [ ] **Step 2: Mount in `server.js`**

Find the route-require block (search for `const jobsRoutes = require('./routes/jobs')`) and add alongside it:

```js
const visitsRoutes = require('./routes/visits');
```

Find the mount block (lines ~209–218, search for `app.use('/api/jobs', jobsRoutes);`) and add directly after that line:

```js
app.use('/api/visits', visitsRoutes);
```

- [ ] **Step 3: Syntax-check**

Run: `node --check routes/visits.js && node --check server.js`
Expected: no output (exit 0).

- [ ] **Step 4: Commit**

```bash
git add routes/visits.js server.js
git commit -m "feat: visits store + /api/visits routes"
```

---

### Task 2: API wrapper + AppContext visits slice

**Files:**
- Modify: `client/src/utils/api.js` (add a new export after the `jobs` export)
- Modify: `client/src/context/AppContext.jsx`

- [ ] **Step 1: Add the API wrapper**

In `client/src/utils/api.js`, after the `export const jobs = {...}` block, add:

```js
// ---- Visits ("I was here" tags) ----

export const visits = {
  getAll: () => request('GET', '/api/visits'),

  tag: (workOrderNumber, customer, date) =>
    request('POST', '/api/visits', { workOrderNumber, customer, date }),

  editDate: (workOrderNumber, oldDate, newDate) =>
    request('POST', '/api/visits', { workOrderNumber, oldDate, newDate }),

  removeDate: (workOrderNumber, date) =>
    request('DELETE', `/api/visits/${encodeURIComponent(workOrderNumber)}?date=${encodeURIComponent(date)}`),
};
```

- [ ] **Step 2: Add the `visits` slice to `client/src/context/AppContext.jsx`**

Add the import at the top (after the existing `../utils/storage` import):

```js
import { visits as visitsApi } from '../utils/api';
```

In `initialState`, add after the `history` line:

```js
  visits: {}, // { [woNumber]: { workOrderNumber, customer, dates: ['YYYY-MM-DD'], updatedAt } }
```

In the reducer, add a case (next to `SET_HISTORY`):

```js
    case 'SET_VISITS':
      return { ...state, visits: action.visits };
```

In `AppProvider`, add a load effect after the existing fetchAll effect (the one ending `}, []);`):

```js
  // Load visit tags from server on mount
  useEffect(() => {
    visitsApi.getAll()
      .then((data) => dispatch({ type: 'SET_VISITS', visits: data.visits || {} }))
      .catch(() => {}); // offline: visits just stay empty
  }, []);
```

- [ ] **Step 3: Add the optimistic helpers**

In `AppProvider`, after the `// ---- History helpers ----` section's functions (after `clearHistoryData`), add:

```js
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
```

Expose them in the `value` object (after `clearHistory: clearHistoryData,`):

```js
    tagVisit,
    editVisitDate,
    removeVisitDate,
```

(`visits` itself is already exposed via `...state`.)

- [ ] **Step 4: Verify the client builds**

Run from repo root: `npm run build`
Expected: Vite build completes with no errors.

- [ ] **Step 5: Commit**

```bash
git add client/src/utils/api.js client/src/context/AppContext.jsx
git commit -m "feat: visits state slice with optimistic tag/edit/remove helpers"
```

---

### Task 3: Shared `VisitTag` component

**Files:**
- Create: `client/src/components/VisitTag.jsx`

- [ ] **Step 1: Create `client/src/components/VisitTag.jsx`**

```jsx
import React, { useState } from 'react';
import { useApp } from '../context/AppContext';

// "May 5" for the current year, "May 5, 2025" otherwise.
export function formatVisitDate(dateStr) {
  if (!dateStr) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const opts = { month: 'short', day: 'numeric' };
  if (y !== new Date().getFullYear()) opts.year = 'numeric';
  return dt.toLocaleDateString('en-US', opts);
}

// Local date (NOT UTC — toISOString would shift the date after 4/5pm Pacific).
function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Visit tag pill/chip. Used on Home cards and the WO page.
// All interactions stopPropagation so taps never open the parent card's WO.
export default function VisitTag({ workOrderNumber, customer }) {
  const { visits, tagVisit, editVisitDate, removeVisitDate } = useApp();
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState('');
  const visit = visits[workOrderNumber];
  const dates = visit?.dates || [];

  const run = (promise) => {
    setError('');
    promise.catch(() => setError('Save failed — try again'));
  };
  const stop = (e) => e.stopPropagation();

  if (dates.length === 0) {
    return (
      <span className="inline-flex items-center" onClick={stop}>
        <button
          onClick={(e) => {
            e.stopPropagation();
            run(tagVisit(workOrderNumber, customer, localToday()));
          }}
          className="text-[10px] font-display font-semibold uppercase tracking-wider px-2 py-1 rounded-full border border-surface-600 text-text-secondary hover:border-accent/40 hover:text-accent transition-colors"
        >
          📍 I was here
        </button>
        {error && <span className="text-danger text-[10px] ml-2">{error}</span>}
      </span>
    );
  }

  return (
    <div className="flex flex-col gap-1.5" onClick={stop}>
      <button
        onClick={(e) => {
          e.stopPropagation();
          setExpanded((v) => !v);
        }}
        className="self-start text-[10px] font-display font-semibold uppercase tracking-wider px-2 py-1 rounded-full border bg-accent/10 border-accent/25 text-accent hover:bg-accent/20 transition-colors"
      >
        📍 Visited {formatVisitDate(dates[dates.length - 1])}
        {dates.length > 1 ? ` +${dates.length - 1}` : ''}
      </button>

      {expanded && (
        <div className="flex flex-col gap-1.5 pl-1">
          {dates.map((d) => (
            <div key={d} className="flex items-center gap-2">
              <input
                type="date"
                value={d}
                onClick={stop}
                onChange={(e) => {
                  const nd = e.target.value;
                  if (nd && nd !== d) run(editVisitDate(workOrderNumber, d, nd));
                }}
                className="bg-surface-800 border border-surface-600 rounded px-2 py-1 text-xs text-text-primary"
              />
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  run(removeVisitDate(workOrderNumber, d));
                }}
                className="text-danger text-xs px-1.5 py-0.5 rounded hover:bg-danger/10"
                aria-label={`Remove visit on ${d}`}
              >
                ✕
              </button>
            </div>
          ))}
          <button
            onClick={(e) => {
              e.stopPropagation();
              run(tagVisit(workOrderNumber, customer, localToday()));
            }}
            className="self-start text-[10px] font-display font-semibold uppercase tracking-wider text-accent hover:bg-accent/10 rounded px-1.5 py-1"
          >
            + Add date
          </button>
        </div>
      )}
      {error && <span className="text-danger text-[10px]">{error}</span>}
    </div>
  );
}
```

Note: tapping "+ Add date" when today is already tagged is a no-op (dates are a set) — the user then edits the new/duplicate date via the picker. That's the spec's "one tap = today, trivially editable" behavior.

- [ ] **Step 2: Verify the client builds**

Run from repo root: `npm run build`
Expected: Vite build completes with no errors (component not yet imported anywhere — that's fine).

- [ ] **Step 3: Commit**

```bash
git add client/src/components/VisitTag.jsx
git commit -m "feat: shared VisitTag component"
```

---

### Task 4: Home card integration

**Files:**
- Modify: `client/src/components/HomeScreen.jsx` (the card render at lines ~455–510)

The WO card is currently ONE `<button>` element. `VisitTag` contains its own buttons/inputs, and nested interactive elements are invalid HTML — so restructure the card to the div-wrapper pattern HistoryScreen already uses (outer div, inner button for the clickable area, VisitTag after the button).

- [ ] **Step 1: Add the import**

At the top of `HomeScreen.jsx`, after `import StatusBadge from './StatusBadge';`:

```jsx
import VisitTag from './VisitTag';
```

- [ ] **Step 2: Restructure the card**

Current structure (lines ~458–509):

```jsx
            return (
              <button
                key={wo.id}
                className={`card p-4 text-left w-full transition-colors ${
                  isOpening ? 'border-accent/30' : 'hover:border-accent/20'
                }`}
                onClick={() => handleSelectWo(wo)}
                disabled={isOpening}
              >
                {/* ...card content... */}
              </button>
            );
```

Replace the wrapper so the card becomes a div, the existing content stays inside an inner button, and `VisitTag` renders after the button:

```jsx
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
                  {/* ...card content UNCHANGED — everything that was inside the old button... */}
                </button>
                <div className="mt-2.5 pt-2.5 border-t border-surface-700/50">
                  <VisitTag workOrderNumber={wo.workOrderNumber} customer={wo.customer || ''} />
                </div>
              </div>
            );
```

Do not change anything inside the card content (WO number, Draft badge, StatusBadge, description, location row, "Opening..." spinner) — only the wrapper element and the appended VisitTag footer.

- [ ] **Step 3: Verify the client builds**

Run from repo root: `npm run build`
Expected: Vite build completes with no errors.

- [ ] **Step 4: Commit**

```bash
git add client/src/components/HomeScreen.jsx
git commit -m "feat: I-was-here tag on Home work order cards"
```

---

### Task 5: WO page integration

**Files:**
- Modify: `client/src/components/WorkOrderView.jsx` (after the Job Description block, ~line 188)

- [ ] **Step 1: Add the import**

At the top of `WorkOrderView.jsx`, with the other component imports:

```jsx
import VisitTag from './VisitTag';
```

- [ ] **Step 2: Render under the description block**

The Job Description block is `{sfData.Description && ( <div className="shrink-0 border-b ...">...</div> )}` ending around line 188, immediately before the `{/* Tab bar */}` comment. Insert between them (renders whether or not a description exists):

```jsx
      {/* Visit tag */}
      <div className="px-4 py-2 border-b border-surface-700/50 bg-surface-900/30 shrink-0">
        <VisitTag
          workOrderNumber={activeDraft.workOrderNumber}
          customer={sfData.Customer || ''}
        />
      </div>
```

- [ ] **Step 3: Verify the client builds**

Run from repo root: `npm run build`
Expected: Vite build completes with no errors.

- [ ] **Step 4: Commit**

```bash
git add client/src/components/WorkOrderView.jsx
git commit -m "feat: I-was-here tag on the work order page"
```

---

### Task 6: History tab merge

**Files:**
- Modify: `client/src/components/HistoryScreen.jsx`

- [ ] **Step 1: Update imports and context destructure**

Imports — add `formatVisitDate` (HistoryScreen already imports `sf` and `StatusBadge` from the SF-badges feature):

```jsx
import { formatVisitDate } from './VisitTag';
```

Context destructure (currently `const { history, clearHistory, reopenFromHistory } = useApp();`) becomes:

```jsx
  const { history, clearHistory, reopenFromHistory, visits, drafts, openWorkOrder, createDraft } = useApp();
```

- [ ] **Step 2: Build the merged list**

Replace the existing `const sortedHistory = useMemo(...)` line with:

```jsx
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
```

The `sortHistoryNewestFirst` import from `../utils/storage` becomes unused — remove it from the import line.

- [ ] **Step 3: Add the open-visit handler**

In the `HistoryScreen` component body (after the `useState` declarations), add:

```jsx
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
```

- [ ] **Step 4: Update header, empty state, and list rendering**

Header (currently `Submitted Jobs ({history.length})`):

```jsx
        <h2 className="section-heading">
          History ({merged.length})
        </h2>
```

Empty-state condition: change `{history.length === 0 ? (` to `{merged.length === 0 ? (`. (Keep the Clear All button conditional on `history.length > 0` — it only clears submitted entries.)

Add the error line directly above the list (inside the component return, after the header row):

```jsx
      {openError && (
        <p className="text-danger text-xs font-display tracking-wide">{openError}</p>
      )}
```

Replace the `{sortedHistory.map((entry) => ( ...card... ))}` loop with a loop over `merged` that renders submitted cards exactly as before (plus a visited line) and a new visit-only card:

```jsx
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
                {/* ...existing submitted-card content UNCHANGED (main button with
                    badges/counts, then the Reopen as Draft footer button)... */}
              </div>
            );
          })}
```

Inside the existing submitted-card content, add the visited line directly after the counts row (`<div className="flex gap-3 text-[11px] ...">...</div>`):

```jsx
                {item.visit && (
                  <p className="text-xs text-accent/80 font-display tracking-wide mt-1.5">
                    📍 Visited {item.visit.dates.map(formatVisitDate).join(', ')}
                  </p>
                )}
```

- [ ] **Step 5: Extend the SF-status fetch (one-line change)**

The existing `useEffect` that fetches SF statuses maps over `history` only. Visit-only cards don't show an SF badge (out of scope), but the effect must not crash when history is empty and visits exist — it already early-returns on empty `numbers`, so just confirm the effect is untouched and still keyed on `[history]`. No change required; this step is verification only.

- [ ] **Step 6: Verify the client builds**

Run from repo root: `npm run build`
Expected: Vite build completes with no errors.

- [ ] **Step 7: Commit**

```bash
git add client/src/components/HistoryScreen.jsx
git commit -m "feat: merge visit-tagged WOs into History list"
```

---

### Task 7: Deploy verification (per spec — no local testing)

- [ ] **Step 1: Push (user-approved deploy)**

Confirm with Field Engineer before pushing — push = production deploy.

```bash
git push
```

- [ ] **Step 2: Observe on the phone**

After Railway deploys (~2 min):
- Home card shows "📍 I was here"; tapping it tags today and the chip shows "📍 Visited <date>"; tapping the chip expands date editing; tapping elsewhere on the card still opens the WO.
- The same control appears on the WO page under the description.
- History shows the tagged WO with a "Visited" badge without submitting anything; closing the WO without notes still removes the empty draft but the tag remains.
- "Clear All" leaves visit cards in place.

**Rollback if broken:** the feature commits are contiguous; revert with `git revert --no-edit <first-feature-commit>~1..HEAD && git push` (get the first commit from `git log --oneline`).
