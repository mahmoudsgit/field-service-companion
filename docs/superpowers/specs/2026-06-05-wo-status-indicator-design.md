# Salesforce Status Badges on History Cards — Design

**Date:** 2026-06-05
**Problem:** Field Engineer sometimes closes a job in the app (moves it to History) but leaves the Work Order open in Salesforce. Nothing in the app surfaces this. History cards show only a hardcoded "Submitted" badge.

## Decisions (from brainstorming)

- **Location:** History cards only (Home cards already show live SF status; the home list excludes closed WOs by design).
- **Indicator:** Always show the live SF status badge on every history card, color-coded — open-style statuses (New, Open, In Progress, Escalated, On Hold) use the existing warm/accent colors so "still open in SF" stands out; Completed/Closed render muted.
- **Refresh:** One batched Salesforce query each time the History screen opens. No cache, no manual refresh button.
- **Approach chosen:** A — new batched backend endpoint (over B: N per-WO lookups; C: stored status + background sync — both rejected, B for API noise, C for complexity).

## 1. Backend — `routes/salesforce.js`

New route: `GET /api/salesforce/workorders/status?numbers=00012345,00012346,...`

- Parse the comma-separated `numbers` param; sanitize each to digits-only (SOQL injection safety), dedupe, cap at 200.
- Single SOQL query via shared `sfRequest()`:
  `SELECT WorkOrderNumber, Status FROM WorkOrder WHERE WorkOrderNumber IN ('...', ...)`
  **No status exclusion** — unlike `/my-workorders`, closed/completed WOs must be returned; that is the point.
- Response: `{ statuses: { "00012345": "Completed", ... } }`. Numbers Salesforce doesn't recognize are simply absent from the map.
- Errors: standard JSON error response like sibling routes.

## 2. Frontend

- **Shared badge component** (new file `client/src/components/StatusBadge.jsx`): move `STATUS_COLORS` out of `HomeScreen.jsx` into this file; export both the map and a small `<StatusBadge status={...}/>` component. HomeScreen switches to the shared definition — one source of truth.
- **`client/src/utils/api.js`**: add `fetchWorkOrderStatuses(numbers)` wrapper.
- **`HistoryScreen.jsx`**:
  - On mount, collect distinct `workOrderNumber`s from history entries and call the new endpoint once; store the `{number → status}` map in state.
  - Each history card shows the SF status badge next to the existing "Submitted" badge. The detail view header shows it too.
  - While the fetch is in flight: no badge (no spinner clutter).

## 3. Error handling

- Fetch failure (offline, SF auth hiccup): show no SF badges; History stays fully usable. Same graceful-degradation pattern as `sfStatus?.connected` on Home.
- Status string not in `STATUS_COLORS`: neutral fallback color (existing pattern).

## 4. Verification

Field Engineer will not test locally. Verification is deploy-and-observe:
- Ship as a single, self-contained commit so `git revert` cleanly removes it if broken.
- After Railway deploys, open History on the phone: badges should appear; a WO known to be open in SF should show its open status.
- Backend route is additive-only; HistoryScreen changes degrade to current behavior on any fetch failure, so the realistic worst case is "no badges," not a broken screen.

## Out of scope

- Drafts page, WO job page header, Home changes (beyond importing the shared STATUS_COLORS).
- Any write-back to Salesforce (e.g. closing the WO from the app) — display only.
- Caching or background refresh of statuses.
