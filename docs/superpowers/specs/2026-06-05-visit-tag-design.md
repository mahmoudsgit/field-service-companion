# "I Was Here" Visit Tags — Design

**Date:** 2026-06-05
**Problem:** Field Engineer wants to record "I was at this work order on date X" without creating notes or timesheet entries — visible on the Home work-order card and on the History tab, even when the WO is never edited, submitted, or closed in the app.

## Decisions (from brainstorming)

- **Multiple dates per WO** (multi-day visits).
- **Tag from both** the Home card and the WO job page (shared component).
- **One tap tags today**; the date must be trivially editable afterward (tap the chip → native date input — no menus, no modals).
- **History tab:** visit-tagged WOs appear mixed into the one list with a "Visited" badge, sorted by most-recent activity.
- **App-backend storage only** (`data/jobs.json` on the Railway persistent volume — syncs across Field Engineer's devices). Never written to or read from Salesforce.
- **Approach chosen:** separate top-level `visits` store, fully decoupled from the draft/history lifecycle (rejected: dates-on-draft — pollutes Drafts page and fights empty-draft cleanup; visit-type history entries — collide with real submissions on the WO-number key).

## 1. Data model + backend

New top-level `visits` key in `data/jobs.json` (existing atomic-write + backup machinery):

```json
"visits": {
  "00012345": {
    "workOrderNumber": "00012345",
    "customer": "UCLA Medical Center",
    "dates": ["2026-05-05", "2026-05-07"],
    "updatedAt": "2026-06-05T18:00:00.000Z"
  }
}
```

- `customer` is snapshotted at tag time from the WO data already on the card/page — History renders without a Salesforce fetch. May be empty string if unknown.
- `dates` are `YYYY-MM-DD` strings, kept sorted ascending, deduplicated.

New route file `routes/visits.js`, mounted at `/api/visits` in `server.js`:

| Method | Path | Behavior |
|---|---|---|
| `GET` | `/api/visits` | Return the whole visits map |
| `POST` | `/api/visits` | Body `{ workOrderNumber, customer, date }` → add date (idempotent; updates `customer` snapshot and `updatedAt`). Body `{ workOrderNumber, oldDate, newDate }` → edit a date in place. |
| `DELETE` | `/api/visits/:woNumber?date=YYYY-MM-DD` | Remove one date; removing the last date deletes the WO's entry entirely |

Validation: `workOrderNumber` required; `date`/`oldDate`/`newDate` must match `^\d{4}-\d{2}-\d{2}$`; unknown WO on delete/edit → 404 JSON error. Storage helpers follow the patterns in `routes/jobs.js` / `routes/expenses.js`.

## 2. App state (`AppContext.jsx`)

- New `visits` map in context state, loaded at startup with the existing initial data fetch.
- Helpers exposed by context: `tagVisit(workOrderNumber, customer, date)`, `editVisitDate(workOrderNumber, oldDate, newDate)`, `removeVisitDate(workOrderNumber, date)`.
- Optimistic updates: state changes immediately, then persists via the API; on API failure the state reverts and a toast/error shows (match the app's existing save-failure pattern). Tags are never silently lost.

## 3. Shared UI component — `client/src/components/VisitTag.jsx`

One component used on both Home cards and the WO page:

- **Untagged state:** small "📍 I was here" pill. Tap → instantly tags **today** (local date, not UTC) and switches to tagged state. On Home cards, tap must `stopPropagation` so it doesn't open the WO (same pattern as History's "Reopen as Draft" button).
- **Tagged state:** chip showing most recent date, e.g. **"📍 Visited May 5"**, with `+N` suffix when more dates exist. Tap chip → expands inline (no modal):
  - each date as a native `<input type="date">` — changing it calls `editVisitDate`
  - an ✕ next to each date — calls `removeVisitDate`
  - "+ Add date" — adds a new date input defaulting to today
- Date display format: `May 5` (current year) / `May 5, 2025` (other years).

## 4. Placement

- **Home card (`HomeScreen.jsx`):** pill/chip in the card footer area.
- **WO job page (`WorkOrderView.jsx`):** same component under the Salesforce description block.

## 5. History tab (`HistoryScreen.jsx`)

Merge two sources into the existing single list:

- Submitted entries: render as today.
- Visit-tagged WOs **not** in submitted history: render a card with WO number (copyable), customer, **"Visited"** badge (amber/accent style, replacing "Submitted"), and the visit date(s). No notes/parts/time counts, no "Reopen as Draft" — tapping opens the WO fresh (same flow as opening from Home).
- WO both submitted **and** tagged: ONE card — the existing submitted card gains a "Visited <dates>" line. No duplicate cards; the list stays keyed by WO number.
- Sort: most-recent activity = `max(submittedAt, latest visit date)` descending.
- The header count includes visit-only cards (e.g. "Submitted Jobs" → "History (N)").
- **"Clear History" does NOT touch visit tags** — it clears submitted entries only. Visit-only cards remain.

## 6. Interactions with existing behavior

- Tagging never creates a draft; `closeWorkOrder()` empty-draft cleanup is untouched.
- Tags are independent of the WO's Salesforce status and of the SF status badges feature.
- Drafts page: unchanged (visit tags do not appear there).
- WO disappearing from Home (closed in SF) does not affect its tags; History still shows them.

## 7. Verification

No local testing (Field Engineer's preference). Self-contained contiguous commits; `node --check` for backend files and `npm run build` for the client per task; deploy to Railway and observe on the phone; rollback = `git revert` of the feature commit range.

## Out of scope

- Any Salesforce read/write for tags.
- Showing tags on the Drafts page or Expenses screens.
- Using visit dates for meal/mileage auto-creation.
- Bulk tagging, notes-on-visit, or anything beyond date(s) + customer snapshot.
