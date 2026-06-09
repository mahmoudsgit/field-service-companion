# Salesforce Status Badges on History Cards — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the live Salesforce status as a color-coded badge on every History card (and detail view), so jobs closed in-app but still open in Salesforce are visible at a glance.

**Architecture:** One new batched backend endpoint (`GET /api/salesforce/workorders/status?numbers=...`) runs a single SOQL query with no status exclusions and returns a `{number → status}` map. `HistoryScreen.jsx` fetches it once on mount and renders a shared `<StatusBadge>` component (extracted from `HomeScreen.jsx`'s existing badge markup) next to the "Submitted" badge. Fetch failure degrades to today's behavior (no badge).

**Tech Stack:** Express route (existing `sf-helpers.js` auth), React 18, Tailwind classes already in use.

**Spec:** `docs/superpowers/specs/2026-06-05-wo-status-indicator-design.md`

**Testing note:** This repo has NO test runner (no jest/vitest configured — do not add one). Verification per task = `node --check` for backend, `npm run build` for frontend. Final verification is deploy-and-observe per spec; the three commits are contiguous so `git revert --no-edit HEAD~3..HEAD` cleanly removes the feature if it misbehaves in production.

---

### Task 1: Shared `StatusBadge` component + HomeScreen refactor

**Files:**
- Create: `client/src/components/StatusBadge.jsx`
- Modify: `client/src/components/HomeScreen.jsx` (lines ~15–21 `STATUS_COLORS` const; lines ~489–495 badge `<span>`)

- [ ] **Step 1: Create `client/src/components/StatusBadge.jsx`**

```jsx
import React from 'react';

// Single source of truth for Salesforce WorkOrder status badge colors.
// Open-style statuses keep the warm/accent colors so "still open in SF" stands out;
// terminal statuses render muted.
export const STATUS_COLORS = {
  'New': 'bg-accent/15 text-accent border-accent/20',
  'Open': 'bg-accent/15 text-accent border-accent/20',
  'In Progress': 'bg-warn/15 text-warn border-warn/20',
  'On Hold': 'bg-purple-500/15 text-purple-400 border-purple-500/20',
  'Escalated': 'bg-signal/15 text-signal border-signal/20',
  'Completed': 'bg-emerald-500/10 text-emerald-400/80 border-emerald-500/20',
  'Closed': 'bg-emerald-500/10 text-emerald-400/80 border-emerald-500/20',
  'Cannot Complete': 'bg-surface-700 text-text-muted border-surface-600',
  'Canceled': 'bg-surface-700 text-text-muted border-surface-600',
  'Closed with Sync Errors': 'bg-surface-700 text-text-muted border-surface-600',
};

export default function StatusBadge({ status, className = '' }) {
  if (!status) return null;
  return (
    <span
      className={`text-[10px] font-display font-bold px-2.5 py-1 rounded-full shrink-0 uppercase tracking-wider border ${
        STATUS_COLORS[status] || 'bg-surface-700 text-text-secondary border-surface-600'
      } ${className}`}
    >
      {status}
    </span>
  );
}
```

- [ ] **Step 2: Refactor `HomeScreen.jsx` to use it**

Delete the local `STATUS_COLORS` const (lines ~15–21):

```jsx
const STATUS_COLORS = {
  'New': 'bg-accent/15 text-accent border-accent/20',
  'Open': 'bg-accent/15 text-accent border-accent/20',
  'In Progress': 'bg-warn/15 text-warn border-warn/20',
  'On Hold': 'bg-purple-500/15 text-purple-400 border-purple-500/20',
  'Escalated': 'bg-signal/15 text-signal border-signal/20',
};
```

Add to the imports at the top of the file:

```jsx
import StatusBadge from './StatusBadge';
```

Replace the badge `<span>` (lines ~489–495):

```jsx
                  <span
                    className={`text-[10px] font-display font-bold px-2.5 py-1 rounded-full shrink-0 uppercase tracking-wider border ${
                      STATUS_COLORS[wo.status] || 'bg-surface-700 text-text-secondary border-surface-600'
                    }`}
                  >
                    {wo.status}
                  </span>
```

with:

```jsx
                  <StatusBadge status={wo.status} />
```

Search the file for any other `STATUS_COLORS` references before committing — if any remain, switch them to the import (`import StatusBadge, { STATUS_COLORS } from './StatusBadge';`).

- [ ] **Step 3: Verify the client builds**

Run from repo root: `npm run build`
Expected: Vite build completes with no errors (warnings OK).

- [ ] **Step 4: Commit**

```bash
git add client/src/components/StatusBadge.jsx client/src/components/HomeScreen.jsx
git commit -m "refactor: extract shared StatusBadge from HomeScreen"
```

---

### Task 2: Batched status endpoint

**Files:**
- Modify: `routes/salesforce.js` (insert after the `/my-workorders` route, before `/workorder/:number` at line ~128)

- [ ] **Step 1: Add the route**

Insert after the closing of the `/my-workorders` handler (line ~126):

```js
// GET /api/salesforce/workorders/status?numbers=00012345,00012346
// Batched WO status lookup for the History screen. Deliberately has NO status
// exclusion (unlike /my-workorders) — closed/completed WOs must be returned.
router.get('/workorders/status', async (req, res) => {
  try {
    await getAuth();

    const raw = String(req.query.numbers || '');
    // Digits-only sanitization keeps the SOQL injection-safe.
    const numbers = [...new Set(
      raw.split(',').map((n) => n.trim().replace(/[^0-9]/g, '')).filter(Boolean)
    )].slice(0, 200);
    if (numbers.length === 0) return res.json({ statuses: {} });

    const obj = sfFields.workOrder.objectName;
    const numField = sfFields.workOrder.numberField;
    const inList = numbers.map((n) => `'${n}'`).join(', ');
    const query = `SELECT ${numField}, Status FROM ${obj} WHERE ${numField} IN (${inList})`;
    const result = await sfRequest('GET', `/query?q=${encodeURIComponent(query)}`);

    const statuses = {};
    for (const r of result.records || []) {
      statuses[r[numField]] = r.Status || '';
    }
    res.json({ statuses });
  } catch (err) {
    console.error('[WOStatus] Error:', err.response?.status, err.message);
    const msg =
      err.response?.data?.[0]?.message ||
      err.response?.data?.message ||
      err.message;
    res.status(err.response?.status || 500).json({ error: msg });
  }
});
```

Note: the path segment is `workorders` (plural) — it cannot collide with the existing `/workorder/:number` route, but placing it before `/workorder/:number` keeps the file ordered general→specific like the rest.

- [ ] **Step 2: Syntax-check the backend**

Run: `node --check routes/salesforce.js`
Expected: no output (exit 0).

- [ ] **Step 3: Commit**

```bash
git add routes/salesforce.js
git commit -m "feat: batched WO status endpoint (no status exclusion)"
```

---

### Task 3: API wrapper + HistoryScreen badges

**Files:**
- Modify: `client/src/utils/api.js` (the `export const sf = {...}` object, lines ~21–41)
- Modify: `client/src/components/HistoryScreen.jsx`

- [ ] **Step 1: Add the API wrapper**

In `client/src/utils/api.js`, add to the `sf` object (after `getNotes`):

```js
  workOrderStatuses: (numbers) =>
    request('GET', `/api/salesforce/workorders/status?numbers=${encodeURIComponent(numbers.join(','))}`),
```

- [ ] **Step 2: Wire up HistoryScreen**

In `client/src/components/HistoryScreen.jsx`:

Change the React import (line 1):

```jsx
import React, { useEffect, useMemo, useState } from 'react';
```

Add imports after the existing ones (lines 2–5):

```jsx
import { sf } from '../utils/api';
import StatusBadge from './StatusBadge';
```

In the `HistoryScreen` component body (after the `useState` declarations, line ~133), add state + fetch-on-mount:

```jsx
  const [sfStatuses, setSfStatuses] = useState({});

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
```

- [ ] **Step 3: Render the badge on each card**

In the card markup, replace (line ~197):

```jsx
                  <span className="status-ok shrink-0">Submitted</span>
```

with:

```jsx
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <span className="status-ok">Submitted</span>
                    <StatusBadge status={sfStatuses[entry.workOrderNumber]} />
                  </div>
```

- [ ] **Step 4: Render the badge in the detail view**

Pass the status down where `DetailView` is rendered (line ~142):

```jsx
        <DetailView
          entry={entry}
          sfStatus={sfStatuses[selectedWo]}
          onBack={() => setSelectedWo(null)}
          onReopen={() => handleReopen(entry)}
        />
```

Update the `DetailView` signature (line 32):

```jsx
function DetailView({ entry, sfStatus, onBack, onReopen }) {
```

and replace its badge (line ~53):

```jsx
          <span className="status-ok shrink-0">Submitted</span>
```

with:

```jsx
          <div className="flex flex-col items-end gap-1 shrink-0">
            <span className="status-ok">Submitted</span>
            <StatusBadge status={sfStatus} />
          </div>
```

- [ ] **Step 5: Verify the client builds**

Run from repo root: `npm run build`
Expected: Vite build completes with no errors.

- [ ] **Step 6: Commit**

```bash
git add client/src/utils/api.js client/src/components/HistoryScreen.jsx
git commit -m "feat: live Salesforce status badges on History cards"
```

---

### Task 4: Deploy verification (per spec — no local testing)

- [ ] **Step 1: Push (user-approved deploy)**

Confirm with Field Engineer before pushing — push = production deploy.

```bash
git push
```

- [ ] **Step 2: Observe**

After Railway deploys (~2 min), check `https://your-app.example.com/api/health` returns 200, then have Field Engineer open History on the phone:
- Badges appear next to "Submitted" on each card.
- A WO known to still be open in Salesforce shows its open status (accent/amber tones).
- A closed WO shows muted Completed/Closed.

**Rollback if broken:** `git revert --no-edit HEAD~3..HEAD && git push` (the three feature commits are contiguous).
