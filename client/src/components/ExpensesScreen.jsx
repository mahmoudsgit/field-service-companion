import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useApp } from '../context/AppContext';
import { sf, jobs as jobsApi } from '../utils/api';
import { fetchTimesheetResult, buildWorkOrderSyncPatch } from '../utils/syncWorkOrder';
import JSZip from 'jszip';
import {
  getPayPeriodForDate,
  shiftPayPeriod,
  formatPayPeriodLabel,
  buildAdpExport,
  filterReportToDates,
  formatAdpAsText,
  formatAdpAsCSV,
  generateAdpExpensifyPrompt,
} from '../utils/adpExport';

// ============ In-App Modal System ============

function useModal() {
  const [modal, setModal] = useState(null);
  const resolveRef = useRef(null);

  function showConfirm(message, { title = 'Confirm', confirmLabel = 'Yes', cancelLabel = 'Cancel', confirmClass = 'btn-primary' } = {}) {
    return new Promise((resolve) => {
      resolveRef.current = resolve;
      setModal({ type: 'confirm', title, message, confirmLabel, cancelLabel, confirmClass });
    });
  }

  function showAlert(message, { title = 'Notice', buttonLabel = 'OK' } = {}) {
    return new Promise((resolve) => {
      resolveRef.current = resolve;
      setModal({ type: 'alert', title, message, buttonLabel });
    });
  }

  function handleConfirm() {
    setModal(null);
    if (resolveRef.current) resolveRef.current(true);
  }

  function handleCancel() {
    setModal(null);
    if (resolveRef.current) resolveRef.current(false);
  }

  function ModalRenderer() {
    if (!modal) return null;
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4" onClick={(e) => e.stopPropagation()}>
        <div className="bg-surface-800 border border-surface-700 rounded-2xl w-full max-w-sm p-6 shadow-2xl animate-fade-up">
          <h3 className="text-lg font-display font-bold text-text-primary mb-2 tracking-wide">{modal.title}</h3>
          <p className="text-text-secondary mb-6 text-sm leading-relaxed whitespace-pre-wrap">{modal.message}</p>
          <div className="flex flex-col gap-3">
            {modal.type === 'confirm' ? (
              <>
                <button className={modal.confirmClass || 'btn-primary'} onClick={handleConfirm}>{modal.confirmLabel}</button>
                <button className="btn-ghost text-text-muted" onClick={handleCancel}>{modal.cancelLabel}</button>
              </>
            ) : (
              <button className="btn-primary" onClick={handleConfirm}>{modal.buttonLabel || 'OK'}</button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return { showConfirm, showAlert, ModalRenderer };
}

const DEPARTMENT = 'D5000 - Operations \u2014 D5020 - Field Service';
const EXPENSIFY_DEPARTMENT = 'D5000 - Operations — D5020 - Field Service';

function parseExpensifyExport(text) {
  const existing = [];
  const lines = text.split('\n');
  // Match various date formats: yyyy-mm-dd, mm/dd/yyyy, mm-dd-yyyy
  const datePatterns = [
    /(\d{4}-\d{2}-\d{2})/,
    /(\d{1,2}\/\d{1,2}\/\d{4})/,
    /(\d{1,2}-\d{1,2}-\d{4})/,
  ];
  const categories = ['breakfast', 'lunch', 'dinner'];

  for (const line of lines) {
    const lower = line.toLowerCase();
    let date = null;
    for (const pattern of datePatterns) {
      const match = line.match(pattern);
      if (match) {
        const raw = match[1];
        if (raw.includes('/')) {
          const [m, d, y] = raw.split('/');
          date = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
        } else if (raw.match(/^\d{1,2}-\d{1,2}-\d{4}$/)) {
          const [m, d, y] = raw.split('-');
          date = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
        } else {
          date = raw;
        }
        break;
      }
    }
    if (date) {
      for (const cat of categories) {
        if (lower.includes(cat)) {
          existing.push({ date, category: cat.charAt(0).toUpperCase() + cat.slice(1) });
        }
      }
    }
  }
  return existing;
}

function deduplicateMeals(meals, existingText) {
  const existing = (existingText && existingText.trim()) ? parseExpensifyExport(existingText) : [];
  const existingSet = new Set(existing.map(e => `${e.date}|${e.category}`));
  const seenInSelection = new Set();
  const toCreate = [];
  const skipped = [];
  for (const meal of meals) {
    const key = `${meal.date}|${meal.category}`;
    if (seenInSelection.has(key)) {
      skipped.push({ ...meal, reason: `Duplicate in selection — already picked ${meal.category} for ${meal.date}` });
      continue;
    }
    if (existingSet.has(key)) {
      skipped.push({ ...meal, reason: `${meal.category} already exists for ${meal.date}` });
      continue;
    }
    seenInSelection.add(key);
    toCreate.push({ ...meal }); // shallow copy so we can modify
  }
  // Ensure variance across meals being created
  const varianceChanges = ensureVariance(toCreate);
  return { toCreate, skipped, varianceChanges };
}

// When a multi-line Salesforce address is pasted/typed as a flat string, the
// line breaks are gone but the boundaries are still visible: a closing paren
// before a digit, a lowercase letter before a capitalized word, or a single
// capital letter (street direction like "E") jammed against the next segment.
// Re-insert the breaks so the line-based filtering below can do its job.
function reinsertAddressLineBreaks(addr) {
  if (!addr || addr.includes('\n')) return addr;
  return addr
    .replace(/\)(\d)/g, ')\n$1')
    .replace(/([a-z])([A-Z][a-z])/g, '$1\n$2')
    .replace(/\s([A-Z])([A-Z][a-z])/g, ' $1\n$2');
}

function cleanAddress(addr) {
  if (!addr) return addr;
  const prepped = reinsertAddressLineBreaks(addr);
  const lines = prepped.split('\n').map(line => line.trim()).filter(Boolean);
  // Clean inline room/building/floor/suite info from each line
  const cleaned = lines.map(line =>
    line
      .replace(/[,;]?\s*(south|north|east|west)?\s*(tower|building|wing)\s*\d*\s*(th|st|nd|rd)?\s*(floor)?\s*(room|rm|ste|suite)?\s*#?\s*\w*/gi, '')
      .replace(/[,;]?\s*(room|rm|suite|ste|floor|flr)\s*[:.]?\s*#?\s*\w+/gi, '')
      .replace(/[,;]?\s*\d+(th|st|nd|rd)\s+floor/gi, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/,\s*$/, '')
      .trim()
  ).filter(Boolean);
  const kept = [];
  for (const line of cleaned) {
    const lower = line.toLowerCase();
    // Skip ATTN lines
    if (/^attn:/i.test(line)) continue;
    // Skip PO# lines
    if (/^po#/i.test(line)) continue;
    // Skip country
    if (/^(united states|usa|us)$/i.test(line)) continue;
    // Skip room/building/tower/suite/floor lines that don't start with a street number
    if (/\b(room|tower|building|suite|floor|wing)\b/i.test(line) && !/^\d/.test(line)) continue;
    // Skip lines with semicolons that contain room info (e.g. "NRT Harlyne...; Room: NRT 5509")
    if (/;\s*room/i.test(line)) continue;
    // Skip lines that are just a company/org name (no numbers, no state abbreviation)
    // Keep lines with numbers (street addresses), state names, or zip codes
    if (!/\d/.test(line) && !/^(alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming)$/i.test(line)) {
      // Check if it's a city name (keep it if it looks like just a city)
      if (kept.length > 0 && /^[a-zA-Z\s]+$/.test(line) && line.length < 30) {
        // Likely a city name — keep
      } else if (kept.length === 0) {
        continue; // Skip org names before the street address
      }
    }
    kept.push(line);
  }
  return kept.join(', ').replace(/,\s*,/g, ',').replace(/,\s*$/, '').trim();
}

function downloadTextFile(content, filename) {
  const blob = new Blob([content], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function extractCompanyName(description) {
  if (!description) return 'Client Site';
  // Strip WO number prefixes: "WO-00123 - ", "00696052 - ", "WO00123456 - "
  return description.replace(/^(WO-?)?\d+\s*[-–—]\s*/i, '').trim() || 'Client Site';
}

function generateMileageExpensifyPrompt(mileageEntries) {
  const list = Array.isArray(mileageEntries) ? mileageEntries : [mileageEntries];
  const steps = list.map((entry, i) => {
    // Build the stop addresses: saved start → client stops → saved end. Fall back to raw
    // value if cleaning strips it to empty, then to Home Base if there's nothing at all.
    const clientStops = (entry.stops || [])
      .filter(Boolean)
      .map(s => cleanAddress(s) || s)
      .filter(Boolean);
    const start = cleanAddress(entry.startAddress) || entry.startAddress || 'Home Base';
    const end = cleanAddress(entry.endAddress) || entry.endAddress || 'Home Base';
    const allStops = [start, ...clientStops, end];

    // Get company name for description — strip WO number prefix
    const companyName = extractCompanyName(entry.description) || clientStops[0] || 'Client Site';

    const prefix = list.length > 1 ? `\n--- Mileage ${i + 1} of ${list.length} ---\n` : '';

    let stopInstructions = '';
    for (let s = 0; s < allStops.length; s++) {
      if (s === 0) {
        stopInstructions += `   a. In the "Start" field, type: ${allStops[s]}\n`;
      } else if (s === 1) {
        stopInstructions += `   b. In the "Stop" field, type: ${allStops[s]}\n`;
      } else {
        stopInstructions += `   ${String.fromCharCode(97 + s)}. Click "Add stop", then in the new field type: ${allStops[s]}\n`;
      }
    }

    return `${prefix}Mileage: ${companyName} | ${entry.date}

1. Click the "+" button at the bottom of the screen
2. Click "Track distance"
3. Make sure the "Map" tab is selected, then enter the stops in order:
${stopInstructions}4. Wait for the route to appear on the map (Expensify auto-calculates the distance from the route — do NOT type a miles number anywhere). Then click "Next"
5. Fill in these fields:
   - Click "Description" and type: ${companyName}
   - Click "Date": the input is NOT typable. Open the calendar popover, then click directly on the day cell for ${entry.date}. The day cells aren't standard buttons — if a normal click doesn't register, click via JavaScript using elementFromPoint at the cell's center. To change months use the "Previous month" / "Next month" buttons (find them by aria-label).
   - Click "Departments" and select: D5000 - Operations - D5020 - Field Service
6. Make sure Category is "Miles Driven" (the rate and miles total are auto-filled by Expensify from the route)
7. Click the green "Create" button at the bottom`;
  });

  const intro = (list.length > 1
    ? `I need you to create ${list.length} mileage entries in Expensify on this page. Do them one at a time, completing each fully before starting the next. Wait for the page to update between each step.\n`
    : `I need you to create a mileage entry in Expensify on this page. Do each step one at a time, waiting for the page to update between steps.\n`)
    + `\nKnown UI quirks (observed on the Expensify web app):
- The Date input does not accept typed input. You must open the calendar and click the target day cell. The day cells are not standard <button> elements, so a regular synthetic click may not register — use elementFromPoint at the cell's center and dispatch the click on that element. Use the "Previous month" / "Next month" controls (selectable by aria-label) to navigate months.
- Verify the date saved on each entry exactly matches the YYYY-MM-DD value given before moving on.\n`;

  return intro + steps.join('\n') + `

After completing all entries, provide a summary report:

EXPENSIFY MILEAGE REPORT
========================
` + list.map((entry) => {
    const companyName = extractCompanyName(entry.description) || (entry.stops || []).filter(Boolean)[0] || 'Client Site';
    return `- ${entry.date} | ${companyName} | mi-from-route: [Expensify auto-value] | STATUS: [CREATED / FAILED - reason]`;
  }).join('\n') + `

Total created: [X]
Total failed: [X]`;
}

function generateExpensifyPrompt(meals) {
  const list = Array.isArray(meals) ? meals : [meals];
  const steps = list.map((meal, i) => {
    const prefix = list.length > 1 ? `\n--- Expense ${i + 1} of ${list.length} ---\n` : '';
    return `${prefix}1. Click the "+" button at the bottom of the screen
2. Click "Create expense"
3. On the Manual tab, type the full amount as a single string: "${meal.amount.toFixed(2)}" (the period keypress is NOT recognized — type the whole value including the dot as one string so the field reads $${meal.amount.toFixed(2)}). Then click "Next"
4. Fill in these fields by clicking on each one:
   - Click "Merchant" and type: ${meal.merchant}
   - Click "Category" and select: ${meal.category}
   - Click "Date": the input is NOT typable. Open the calendar popover and click directly on the day cell for ${meal.date}. The day cells are not standard buttons — if a normal click doesn't register, click via JavaScript using elementFromPoint at the cell's center. Navigate months with the "Previous month" / "Next month" buttons (select them by aria-label).
   - Click "Departments" and select: ${EXPENSIFY_DEPARTMENT}
5. Make sure Reimbursable is toggled ON
6. Click the green "Create" button at the bottom`;
  });

  const intro = (list.length > 1
    ? `I need you to create ${list.length} expenses in Expensify on this page. Do them one at a time, completing each fully before starting the next. Wait for the page to update between each step.\n`
    : `I need you to create an expense in Expensify on this page. Do each step one at a time, waiting for the page to update between steps.\n`)
    + `\nKnown UI quirks (observed on the Expensify web app):
- Amount field: the period/dot keypress is not recognized. Type the full amount as one string (e.g. "40.27") rather than pressing keys individually.
- Date field: not directly typable. Open the calendar and click the target day cell. Day cells are not real <button> elements, so a regular synthetic click may not register — use elementFromPoint at the cell's center and dispatch the click on that element. Use the "Previous month" / "Next month" controls (selectable by aria-label) to navigate months.
- Verify the saved value (date and amount) exactly matches what was specified before moving on to the next entry.\n`;

  return intro + steps.join('\n') + `

After completing all expenses, provide a summary report:

EXPENSIFY IMPORT REPORT
=======================
` + list.map((meal) =>
    `- ${meal.date} | ${meal.category} | $${meal.amount.toFixed(2)} | ${meal.merchant} | STATUS: [CREATED / FAILED - reason]`
  ).join('\n') + `

Total created: [X]
Total failed: [X]`;
}

function generateExpensifyReport(toCreate, skipped, varianceChanges) {
  let report = 'EXPENSIFY EXPORT REPORT\n=======================\n\n';
  if (toCreate.length > 0) {
    report += `TO CREATE (${toCreate.length}):\n`;
    toCreate.forEach(m => { report += `  + ${m.date} | ${m.category} | $${m.amount.toFixed(2)} | ${m.merchant}\n`; });
  }
  if (skipped.length > 0) {
    report += `\nSKIPPED (${skipped.length}):\n`;
    skipped.forEach(m => { report += `  - ${m.date} | ${m.category} | $${m.amount.toFixed(2)} | ${m.merchant} | ${m.reason}\n`; });
  }
  if (varianceChanges && varianceChanges.length > 0) {
    report += `\nADJUSTED FOR VARIANCE (${varianceChanges.length}):\n`;
    varianceChanges.forEach(c => {
      report += `  ~ ${c.date} | ${c.category} | $${c.amount.toFixed(2)} | ${c.merchant}\n`;
      c.reasons.forEach(r => { report += `      ${r}\n`; });
    });
  }
  report += `\nTotal to create: ${toCreate.length}\nTotal skipped: ${skipped.length}\nTotal adjusted: ${(varianceChanges || []).length}`;
  return report;
}

function generateCombinedExpensifyPrompt(mileageEntries, meals) {
  const milList = Array.isArray(mileageEntries) ? mileageEntries : (mileageEntries ? [mileageEntries] : []);
  const mealList = Array.isArray(meals) ? meals : (meals ? [meals] : []);
  const total = milList.length + mealList.length;

  // Sort each by date for predictable order
  const milSorted = [...milList].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const mealSorted = [...mealList].sort((a, b) => (a.date || '').localeCompare(b.date || ''));

  let stepNum = 0;
  const milSteps = milSorted.map((entry) => {
    stepNum += 1;
    const clientStops = (entry.stops || [])
      .filter(Boolean)
      .map(s => cleanAddress(s) || s)
      .filter(Boolean);
    const start = cleanAddress(entry.startAddress) || entry.startAddress || 'Home Base';
    const end = cleanAddress(entry.endAddress) || entry.endAddress || 'Home Base';
    const allStops = [start, ...clientStops, end];
    const companyName = extractCompanyName(entry.description) || clientStops[0] || 'Client Site';

    let stopInstructions = '';
    for (let s = 0; s < allStops.length; s++) {
      if (s === 0) {
        stopInstructions += `   a. In the "Start" field, type: ${allStops[s]}\n`;
      } else if (s === 1) {
        stopInstructions += `   b. In the "Stop" field, type: ${allStops[s]}\n`;
      } else {
        stopInstructions += `   ${String.fromCharCode(97 + s)}. Click "Add stop", then in the new field type: ${allStops[s]}\n`;
      }
    }

    return `\n--- Entry ${stepNum} of ${total} (MILEAGE) ---
Mileage: ${companyName} | ${entry.date}

1. Click the "+" button at the bottom of the screen
2. Click "Track distance"
3. Make sure the "Map" tab is selected, then enter the stops in order:
${stopInstructions}4. Wait for the route to appear on the map (Expensify auto-calculates the distance from the route — do NOT type a miles number anywhere). Then click "Next"
5. Fill in these fields:
   - Click "Description" and type: ${companyName}
   - Click "Date": the input is NOT typable. Open the calendar popover, then click directly on the day cell for ${entry.date}. The day cells aren't standard buttons — if a normal click doesn't register, click via JavaScript using elementFromPoint at the cell's center. To change months use the "Previous month" / "Next month" buttons (find them by aria-label).
   - Click "Departments" and select: D5000 - Operations - D5020 - Field Service
6. Make sure Category is "Miles Driven" (the rate and miles total are auto-filled by Expensify from the route)
7. Click the green "Create" button at the bottom`;
  });

  const mealSteps = mealSorted.map((meal) => {
    stepNum += 1;
    return `\n--- Entry ${stepNum} of ${total} (MEAL: ${meal.category}) ---
Meal: $${meal.amount.toFixed(2)} | ${meal.merchant} | ${meal.category} | ${meal.date}

1. Click the "+" button at the bottom of the screen
2. Click "Create expense"
3. On the Manual tab, type the full amount as a single string: "${meal.amount.toFixed(2)}" (the period keypress is NOT recognized — type the whole value including the dot as one string so the field reads $${meal.amount.toFixed(2)}). Then click "Next"
4. Fill in these fields by clicking on each one:
   - Click "Merchant" and type: ${meal.merchant}
   - Click "Category" and select: ${meal.category}
   - Click "Date": the input is NOT typable. Open the calendar popover and click directly on the day cell for ${meal.date}. The day cells are not standard buttons — if a normal click doesn't register, click via JavaScript using elementFromPoint at the cell's center. Navigate months with the "Previous month" / "Next month" buttons (select them by aria-label).
   - Click "Departments" and select: ${EXPENSIFY_DEPARTMENT}
5. Make sure Reimbursable is toggled ON
6. Click the green "Create" button at the bottom`;
  });

  const intro = `I need you to create ${total} entries in Expensify on this page (${milSorted.length} mileage + ${mealSorted.length} meals). Do them one at a time, completing each fully before starting the next. Wait for the page to update between each step.

Known UI quirks (observed on the Expensify web app):
- Amount field (meals): the period/dot keypress is not recognized. Type the full amount as one string (e.g. "40.27") rather than pressing keys individually.
- Date field (both): not directly typable. Open the calendar and click the target day cell. Day cells are not real <button> elements, so a regular synthetic click may not register — use elementFromPoint at the cell's center and dispatch the click on that element. Use the "Previous month" / "Next month" controls (selectable by aria-label) to navigate months.
- For mileage, use "Track distance" (NOT "Create expense"). Expensify auto-calculates the distance from the stops on the map — do NOT type a miles number anywhere. For meals, use "Create expense" on the Manual tab.
- Verify the saved value (date, amount, merchant/description) exactly matches what was specified before moving on to the next entry. For mileage, verify the date and the stops match — the miles number is whatever Expensify computed.
`;

  const summary = `

After completing all entries, provide a summary report:

EXPENSIFY COMBINED REPORT
=========================
` + milSorted.map((entry) => {
    const companyName = extractCompanyName(entry.description) || (entry.stops || []).filter(Boolean)[0] || 'Client Site';
    return `- MILEAGE | ${entry.date} | ${companyName} | mi-from-route: [Expensify auto-value] | STATUS: [CREATED / FAILED - reason]`;
  }).join('\n') + (milSorted.length && mealSorted.length ? '\n' : '') + mealSorted.map((meal) =>
    `- MEAL    | ${meal.date} | ${meal.category} | $${meal.amount.toFixed(2)} | ${meal.merchant} | STATUS: [CREATED / FAILED - reason]`
  ).join('\n') + `

Total created: [X]
Total failed: [X]`;

  return intro + milSteps.join('\n') + (milSteps.length && mealSteps.length ? '\n' : '') + mealSteps.join('\n') + summary;
}

const ATTENDEES = 'Field Engineer';
const MILEAGE_RATE = 0.725;
const BASE_HOURLY_RATE = 49.14;
const OT_HOURLY_RATE = 73.71; // 1.5x base, hours 8–12 per day
const DT_HOURLY_RATE = 98.28; // 2x base, hours over 12 per day
const OT_THRESHOLD_HOURS = 8;
const DT_THRESHOLD_HOURS = 12;

function splitPayHours(hours) {
  if (!hours || hours <= 0) return { base: 0, ot: 0, dt: 0 };
  const base = Math.min(hours, OT_THRESHOLD_HOURS);
  const ot = Math.max(0, Math.min(hours, DT_THRESHOLD_HOURS) - OT_THRESHOLD_HOURS);
  const dt = Math.max(0, hours - DT_THRESHOLD_HOURS);
  return { base, ot, dt };
}

function calcGrossPay(hours) {
  const { base, ot, dt } = splitPayHours(hours);
  return base * BASE_HOURLY_RATE + ot * OT_HOURLY_RATE + dt * DT_HOURLY_RATE;
}
const DEFAULT_ADDRESS = '123 Main St, Anytown, CA 00000';

function todayISO() {
  return new Date().toISOString().split('T')[0];
}
function fmtDate(iso) {
  if (!iso) return '';
  return new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
function genId() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

// ============ Hours-for-date breakdown ============

function shortTypeLabel(t) {
  const s = (t || '').toLowerCase();
  if (s.includes('onsite')) return 'Onsite';
  if (s.includes('travel')) return 'Travel';
  if (s.includes('depot')) return 'Depot';
  if (s.includes('admin')) return 'Admin';
  return t || 'Entry';
}

function typeColorClasses(t) {
  const s = (t || '').toLowerCase();
  if (s.includes('travel')) return 'text-purple-400 border-purple-500/30 bg-purple-500/10';
  if (s.includes('onsite')) return 'text-accent border-accent/30 bg-accent/10';
  if (s.includes('depot')) return 'text-ok border-ok/30 bg-ok/10';
  if (s.includes('admin')) return 'text-warn border-warn/30 bg-warn/10';
  return 'text-text-muted border-surface-700 bg-surface-800';
}

function minsBetween(timeFrom, timeTo) {
  if (!timeFrom || !timeTo) return 0;
  const [sh, sm] = timeFrom.split(':').map(Number);
  const [eh, em] = timeTo.split(':').map(Number);
  if ([sh, sm, eh, em].some((n) => isNaN(n))) return 0;
  const diff = (eh * 60 + em) - (sh * 60 + sm);
  return diff > 0 ? diff : 0;
}

function fmtMins(m) {
  if (!m) return '0m';
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h && mm) return `${h}h ${mm}m`;
  if (h) return `${h}h`;
  return `${mm}m`;
}

function fmtTimeShort(time24) {
  if (!time24) return '--';
  const [h, m] = time24.split(':').map(Number);
  if (isNaN(h) || isNaN(m)) return time24;
  const period = h >= 12 ? 'p' : 'a';
  const hr = h % 12 || 12;
  return `${hr}:${String(m).padStart(2, '0')}${period}`;
}

function HoursForDate({ date }) {
  const { drafts, history, sfTimesheet } = useApp();
  if (!date) return null;

  const all = [];
  const collect = (d) => {
    if (!d || !Array.isArray(d.timesheetEntries)) return;
    for (const e of d.timesheetEntries) {
      if (!e.timeFrom || !e.timeTo || e.date !== date) continue;
      all.push({
        type: e.type || 'Entry',
        timeFrom: e.timeFrom,
        timeTo: e.timeTo,
        wo: d.workOrderNumber || '',
        source: e.source === 'salesforce' ? 'salesforce' : 'local',
      });
    }
  };
  Object.values(drafts || {}).forEach(collect);
  (history || []).forEach(collect);

  const sfForDate = sfTimesheet?.byDate?.[date] || [];
  for (const e of sfForDate) {
    all.push({ ...e, source: 'salesforce' });
  }

  // Dedup: same WO + same time range + same type = one block. Prefer salesforce source when both exist.
  const bestByKey = new Map();
  for (const e of all) {
    const key = `${e.wo}|${e.timeFrom}|${e.timeTo}|${e.type}`;
    const existing = bestByKey.get(key);
    if (!existing || (existing.source !== 'salesforce' && e.source === 'salesforce')) {
      bestByKey.set(key, e);
    }
  }
  const entries = [...bestByKey.values()].sort((a, b) => (a.timeFrom || '').localeCompare(b.timeFrom || ''));

  if (entries.length === 0) return null;

  const total = entries.reduce((s, e) => s + minsBetween(e.timeFrom, e.timeTo), 0);

  return (
    <div className="flex flex-wrap gap-1 mt-1.5 items-center">
      {entries.map((e, i) => {
        const mins = minsBetween(e.timeFrom, e.timeTo);
        const title = `${e.type} ${fmt12Time(e.timeFrom)}–${fmt12Time(e.timeTo)}${e.wo ? ' · ' + e.wo : ''}${e.source === 'salesforce' ? ' · SF' : ''}`;
        return (
          <span
            key={i}
            title={title}
            className={`text-[10px] font-display px-1.5 py-0.5 rounded border ${typeColorClasses(e.type)}`}
          >
            {shortTypeLabel(e.type)} {fmtTimeShort(e.timeFrom)}–{fmtTimeShort(e.timeTo)} · {fmtMins(mins)}
          </span>
        );
      })}
      <span className="text-[10px] font-display text-text-muted ml-0.5">· Total {fmtMins(total)}</span>
    </div>
  );
}

// ============ Inline Merchant Input ============

function InlineMerchantInput({ entryId, value, onSave }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  const inputRef = useRef(null);

  useEffect(() => { setText(value); }, [value]);
  useEffect(() => { if (editing && inputRef.current) inputRef.current.focus(); }, [editing]);

  function commit() {
    setEditing(false);
    const trimmed = text.trim();
    if (trimmed !== value) onSave(trimmed);
  }

  if (!editing) {
    return (
      <span
        role="button"
        tabIndex={0}
        className={`text-xs mt-0.5 block truncate cursor-pointer ${value ? 'text-text-secondary' : 'text-text-muted italic'}`}
        onClick={() => setEditing(true)}
        onKeyDown={(e) => { if (e.key === 'Enter') setEditing(true); }}
      >
        {value || 'Tap to add merchant...'}
      </span>
    );
  }

  return (
    <input
      ref={inputRef}
      type="text"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }}
      placeholder="Merchant name..."
      className="mt-0.5 w-full bg-surface-700/50 border border-surface-600 rounded px-2 py-1 text-xs text-text-primary placeholder-text-muted focus:outline-none focus:border-accent/50"
    />
  );
}

// ============ Address Picker ============

function AddressPicker({ value, onChange, addressBook, label, usedAddresses }) {
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState(value || '');
  const wrapperRef = useRef(null);

  useEffect(() => { setText(value || ''); }, [value]);

  // Build suggestions: address book entries + previously used addresses, deduped
  const allSuggestions = [];
  const seen = new Set();
  for (const a of (addressBook || [])) {
    if (!seen.has(a.address)) {
      allSuggestions.push({ label: a.label, address: a.address, source: 'book' });
      seen.add(a.address);
    }
  }
  for (const addr of (usedAddresses || [])) {
    if (addr && !seen.has(addr)) {
      allSuggestions.push({ label: null, address: addr, source: 'history' });
      seen.add(addr);
    }
  }

  const query = text.toLowerCase();
  const filtered = query.length > 0
    ? allSuggestions.filter(s => s.address.toLowerCase().includes(query) || (s.label && s.label.toLowerCase().includes(query)))
    : allSuggestions;

  function handleSelect(addr) {
    setText(addr);
    onChange(addr);
    setFocused(false);
  }

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClick(e) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target)) setFocused(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  return (
    <div ref={wrapperRef} className="relative">
      <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">{label}</span>
      <input
        type="text"
        value={text}
        onChange={(e) => { setText(e.target.value); onChange(e.target.value); setFocused(true); }}
        onFocus={() => setFocused(true)}
        placeholder="Type or select address..."
        className="field-input text-sm"
      />
      {focused && filtered.length > 0 && (
        <div className="absolute z-20 left-0 right-0 top-full mt-1 bg-surface-800 border border-surface-600 rounded-lg shadow-xl max-h-48 overflow-y-auto">
          {filtered.map((s, i) => (
            <button
              key={i}
              className="w-full text-left px-3 py-2 text-xs hover:bg-surface-700 transition-colors border-b border-surface-700/50 last:border-0"
              onMouseDown={(e) => { e.preventDefault(); handleSelect(s.address); }}
            >
              {s.label && <span className="text-accent font-display font-bold text-[10px] mr-1.5">{s.label}</span>}
              <span className="text-text-secondary">{s.address}</span>
              {s.source === 'history' && <span className="text-text-muted text-[9px] ml-1">(recent)</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ============ Address Book Manager ============

function AddressBookManager({ addressBook, onSave, onDelete, onClose }) {
  const [editId, setEditId] = useState(null);
  const [label, setLabel] = useState('');
  const [address, setAddress] = useState('');

  function handleAdd() {
    setEditId(null);
    setLabel('');
    setAddress('');
  }

  function handleEdit(entry) {
    setEditId(entry.id);
    setLabel(entry.label);
    setAddress(entry.address);
  }

  function handleSave() {
    if (!label.trim() || !address.trim()) return;
    onSave({ id: editId || `addr-${Date.now()}`, label: label.trim(), address: address.trim() });
    setEditId(null);
    setLabel('');
    setAddress('');
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h3 className="font-display font-bold text-sm text-text-primary">Address Book</h3>
        <button className="text-accent text-xs font-display uppercase tracking-wider" onClick={onClose}>Done</button>
      </div>

      {addressBook.map((a) => (
        <div key={a.id} className="card p-3 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-text-primary text-sm font-display font-medium">{a.label}</p>
            <p className="text-text-muted text-xs truncate">{a.address}</p>
          </div>
          <div className="flex gap-2 shrink-0">
            <button className="text-accent text-xs font-display" onClick={() => handleEdit(a)}>Edit</button>
            <button className="text-danger text-xs font-display" onClick={() => onDelete(a.id)}>Delete</button>
          </div>
        </div>
      ))}

      <div className="card p-3 flex flex-col gap-2">
        <p className="text-text-secondary text-xs font-display font-medium uppercase tracking-wider">{editId ? 'Edit Address' : 'Add New Address'}</p>
        <input type="text" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label (e.g. Home, Office)" className="field-input text-sm" />
        <input type="text" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Full address" className="field-input text-sm" />
        <div className="flex gap-2">
          <button className="btn-primary text-xs py-2 px-4" onClick={handleSave} disabled={!label.trim() || !address.trim()}>
            {editId ? 'Update' : 'Add'}
          </button>
          {editId && <button className="btn-ghost text-xs py-2 px-4" onClick={handleAdd}>Cancel</button>}
        </div>
      </div>
    </div>
  );
}

// ============ Import from Work Order Modal ============

function WOImportModal({ onSelect, onClose, type }) {
  const { drafts, history } = useApp();

  // Gather WOs from drafts and history
  const woList = [];
  const seen = new Set();
  for (const [, draft] of Object.entries(drafts)) {
    if (!seen.has(draft.workOrderNumber)) {
      seen.add(draft.workOrderNumber);
      const sf = draft.salesforceData || {};
      const display = sf.displayFields || {};
      woList.push({
        woNumber: draft.workOrderNumber,
        date: draft.createdAt?.split('T')[0] || todayISO(),
        customer: display.Customer || '',
        address: [display.Street, display.City, sf.state, sf.postalCode].filter(Boolean).join(', '),
        subject: display.Subject || '',
      });
    }
  }
  for (const entry of history) {
    if (!seen.has(entry.workOrderNumber)) {
      seen.add(entry.workOrderNumber);
      woList.push({
        woNumber: entry.workOrderNumber,
        date: entry.submittedAt?.split('T')[0] || '',
        customer: entry.customer || '',
        address: entry.address || '',
        subject: entry.subject || '',
      });
    }
  }

  return (
    <div className="fixed inset-0 bg-black/80 z-50 flex items-end justify-center" onClick={onClose}>
      <div className="bg-surface-900 w-full max-w-lg rounded-t-2xl max-h-[70vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-surface-700 flex items-center justify-between">
          <h3 className="font-display font-bold text-sm text-text-primary">Import from Work Order</h3>
          <button className="text-text-muted text-xs font-display uppercase" onClick={onClose}>Cancel</button>
        </div>
        <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-2">
          {woList.length === 0 && <p className="text-text-muted text-sm text-center py-8">No work orders found</p>}
          {woList.map((wo) => (
            <button key={wo.woNumber} className="card p-3 text-left w-full hover:border-accent/20 transition-colors" onClick={() => onSelect(wo)}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-display font-bold text-sm text-text-primary">{wo.woNumber}</span>
                <span className="text-text-muted text-xs">{fmtDate(wo.date)}</span>
              </div>
              {wo.customer && <p className="text-text-secondary text-xs mt-0.5">{wo.customer}</p>}
              {wo.address && <p className="text-text-muted text-xs truncate">{wo.address}</p>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// ============ Mileage Tab ============

function MileageTab({ selected, setSelected, refreshTrigger, initialImport, onImportConsumed, prefillDate, onPrefillConsumed, onDataChange, initialFilter, onFilterConsumed }) {
  const { showConfirm, showAlert, ModalRenderer: MileageModal } = useModal();
  const [entries, setEntries] = useState([]);
  const [addressBook, setAddressBook] = useState([]);
  const [loading, setLoading] = useState(true);
  const importConsumedRef = useRef(false);
  const [showForm, setShowForm] = useState(false);
  const [showAddressBook, setShowAddressBook] = useState(false);
  const [showMileageExport, setShowMileageExport] = useState(false);
  const [mileageExportFile, setMileageExportFile] = useState(null);
  const [mileageExportFileName, setMileageExportFileName] = useState('');
  const [mileageExportResult, setMileageExportResult] = useState(null);
  const mileageFileRef = useRef(null);

  function handleMileageExportFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    setMileageExportFileName(file.name);
    const reader = new FileReader();
    reader.onload = (ev) => { setMileageExportFile(ev.target.result); setMileageExportResult(null); };
    reader.readAsText(file);
  }

  function parseMileageDates(text) {
    if (!text) return new Set();
    const dates = new Set();
    const lines = text.split('\n');
    const datePatterns = [/(\d{4}-\d{2}-\d{2})/, /(\d{1,2}\/\d{1,2}\/\d{4})/];
    for (const line of lines) {
      const lower = line.toLowerCase();
      if (!lower.includes('miles') && !lower.includes('mileage') && !lower.includes('distance')) continue;
      for (const pattern of datePatterns) {
        const match = line.match(pattern);
        if (match) {
          let date = match[1];
          if (date.includes('/')) {
            const [m, d, y] = date.split('/');
            date = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
          }
          dates.add(date);
          break;
        }
      }
    }
    return dates;
  }

  function deduplicateMileage(mileageEntries, csvText) {
    const existingDates = parseMileageDates(csvText || '');
    const seenInSelection = new Set();
    const toCreate = [];
    const skipped = [];
    for (const entry of mileageEntries) {
      if (seenInSelection.has(entry.date)) {
        skipped.push({ ...entry, reason: `Duplicate in selection — already picked mileage for ${entry.date}` });
        continue;
      }
      if (existingDates.has(entry.date)) {
        skipped.push({ ...entry, reason: `Mileage already exists for ${entry.date}` });
        continue;
      }
      seenInSelection.add(entry.date);
      toCreate.push(entry);
    }
    return { toCreate, skipped };
  }
  const [showImport, setShowImport] = useState(false);
  const [filter, setFilter] = useState('All');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [calculating, setCalculating] = useState(false);

  useEffect(() => {
    if (!initialFilter) return;
    if (initialFilter.dateFrom !== undefined) setDateFrom(initialFilter.dateFrom);
    if (initialFilter.dateTo !== undefined) setDateTo(initialFilter.dateTo);
    if (onFilterConsumed) onFilterConsumed();
  }, [initialFilter, onFilterConsumed]);

  // Form state
  const [formId, setFormId] = useState(null);
  const [date, setDate] = useState(todayISO());
  const [endDate, setEndDate] = useState('');
  const [multiDay, setMultiDay] = useState(false);
  const [description, setDescription] = useState('');
  const [startAddr, setStartAddr] = useState(DEFAULT_ADDRESS);
  const [stops, setStops] = useState(['']);
  const [endAddr, setEndAddr] = useState(DEFAULT_ADDRESS);
  const editExportRef = useRef({ exported: false, exportedDate: null });

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const [milRes, abRes] = await Promise.all([
        fetch('/api/expenses/mileage').then((r) => r.json()),
        fetch('/api/expenses/address-book').then((r) => r.json()),
      ]);
      const mileage = milRes.mileage || [];
      mileage.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      setEntries(mileage);
      setAddressBook(abRes.addressBook || []);
    } catch (err) {
      console.error('Failed to load mileage:', err);
    }
    setLoading(false);
  }, []);

  useEffect(() => { fetchData(); }, [fetchData, refreshTrigger]);

  // Auto-import from WO close prompt
  useEffect(() => {
    if (initialImport && !loading && !importConsumedRef.current) {
      importConsumedRef.current = true;
      if (!initialImport.autoCreated) {
        handleWOImport(initialImport);
      }
      if (onImportConsumed) onImportConsumed();
    }
  }, [initialImport, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  // Prefill mileage form from Missing Entries
  useEffect(() => {
    if (prefillDate && !loading) {
      setFormId(null);
      setDate(prefillDate);
      setDescription('');
      setStartAddr('Home Base');
      setStops(['']);
      setEndAddr('Home Base');
      setMultiDay(false);
      editExportRef.current = { exported: false, exportedDate: null };
      setShowForm(true);
      if (onPrefillConsumed) onPrefillConsumed();
    }
  }, [prefillDate, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  function resetForm() {
    setFormId(null);
    setDate(todayISO());
    setEndDate('');
    setMultiDay(false);
    setDescription('');
    setStartAddr(DEFAULT_ADDRESS);
    setStops(['']);
    setEndAddr(DEFAULT_ADDRESS);
    editExportRef.current = { exported: false, exportedDate: null };
    setShowForm(false);
  }

  function handleEdit(entry) {
    setFormId(entry.id);
    setDate(entry.date || todayISO());
    setEndDate(entry.endDate || '');
    setMultiDay(entry.multiDay || false);
    setDescription(entry.description || '');
    setStartAddr(entry.startAddress || DEFAULT_ADDRESS);
    setStops(entry.stops && entry.stops.length > 0 ? [...entry.stops] : ['']);
    setEndAddr(entry.endAddress || DEFAULT_ADDRESS);
    editExportRef.current = { exported: entry.exported || false, exportedDate: entry.exportedDate || null };
    setShowForm(true);
  }

  async function handleSubmit() {
    if (!description.trim()) { await showAlert('Description is required.'); return; }
    const allStops = [startAddr, ...stops.filter(Boolean), endAddr].filter(Boolean);
    if (allStops.length < 2) { await showAlert('Need at least start and end address.'); return; }

    setCalculating(true);
    let totalMiles = 0;
    let routeImageBase64 = '';
    let overviewPolyline = '';

    try {
      // Calculate distance
      const distRes = await fetch('/api/expenses/calculate-distance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stops: allStops }),
      });
      const distData = await distRes.json();
      if (!distRes.ok) throw new Error(distData.error || 'Distance calculation failed');
      totalMiles = distData.totalMiles;
      overviewPolyline = distData.overviewPolyline || '';

      // Get route image
      try {
        const imgRes = await fetch('/api/expenses/route-image', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stops: allStops, overviewPolyline }),
        });
        const imgData = await imgRes.json();
        if (imgRes.ok) routeImageBase64 = imgData.base64 || '';
      } catch {
        // Non-critical — continue without image
      }
    } catch (err) {
      // If Google Maps fails, allow saving without distance
      const saveAnyway = await showConfirm(`Could not calculate distance: ${err.message}\n\nSave entry without mileage?`, { title: 'Distance Error', confirmLabel: 'Save Without Mileage', cancelLabel: 'Cancel' });
      if (!saveAnyway) {
        setCalculating(false);
        return;
      }
    }

    const entry = {
      id: formId || `mil-${Date.now()}`,
      date,
      endDate: multiDay ? endDate : null,
      multiDay,
      description: description.trim(),
      startAddress: startAddr,
      stops: stops.filter(Boolean),
      endAddress: endAddr,
      totalMiles,
      routeImageBase64,
      exported: formId ? editExportRef.current.exported : false,
      exportedDate: formId ? editExportRef.current.exportedDate : null,
    };

    try {
      await fetch('/api/expenses/mileage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(entry),
      });
      resetForm();
      fetchData();
      if (onDataChange) onDataChange();
    } catch (err) {
      await showAlert('Save failed: ' + err.message, { title: 'Error' });
    }
    setCalculating(false);
  }

  async function handleDelete(id) {
    const yes = await showConfirm('Delete this mileage entry?', { title: 'Delete Entry', confirmLabel: 'Delete', confirmClass: 'btn-danger' });
    if (!yes) return;
    await fetch(`/api/expenses/mileage/${id}`, { method: 'DELETE' });
    fetchData();
  }

  async function handleBulkDelete() {
    const count = selected.size;
    if (count === 0) return;
    const yes = await showConfirm(`Delete ${count} selected mileage ${count === 1 ? 'entry' : 'entries'}?`, { title: 'Delete Selected', confirmLabel: 'Delete', confirmClass: 'btn-danger' });
    if (!yes) return;
    await Promise.all([...selected].map((id) => fetch(`/api/expenses/mileage/${id}`, { method: 'DELETE' })));
    setSelected(new Set());
    fetchData();
  }

  async function handleToggleExported(id, nextExported) {
    await fetch('/api/expenses/mileage/bulk', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [id], changes: { exported: nextExported, exportedDate: nextExported ? new Date().toISOString() : null } }),
    });
    fetchData();
    if (onDataChange) onDataChange();
  }

  async function handleBulkMarkExported(nextExported) {
    const count = selected.size;
    if (count === 0) return;
    const label = nextExported ? 'Mark' : 'Unmark';
    const yes = await showConfirm(`${label} ${count} mileage ${count === 1 ? 'entry' : 'entries'} as ${nextExported ? 'exported' : 'not exported'}?`, { title: `${label} as Exported`, confirmLabel: label });
    if (!yes) return;
    await fetch('/api/expenses/mileage/bulk', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [...selected], changes: { exported: nextExported, exportedDate: nextExported ? new Date().toISOString() : null } }),
    });
    setSelected(new Set());
    fetchData();
    if (onDataChange) onDataChange();
  }

  async function handleAddressBookSave(entry) {
    await fetch('/api/expenses/address-book', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
    });
    const res = await fetch('/api/expenses/address-book').then((r) => r.json());
    setAddressBook(res.addressBook || []);
  }

  async function handleAddressBookDelete(id) {
    await fetch(`/api/expenses/address-book/${id}`, { method: 'DELETE' });
    const res = await fetch('/api/expenses/address-book').then((r) => r.json());
    setAddressBook(res.addressBook || []);
  }

  async function handleWOImport(wo) {
    // Check for existing entry on same date
    const existing = entries.find((e) => e.date === wo.date && !e.exported);
    if (existing) {
      const merge = await showConfirm(`Mileage entry already exists for ${fmtDate(wo.date)}. Add ${wo.customer || wo.woNumber} as an additional stop?`, { title: 'Entry Exists', confirmLabel: 'Add Stop', cancelLabel: 'Cancel' });
      if (merge) {
        // Add stop to existing entry — re-open form with existing data
        setFormId(existing.id);
        setDate(existing.date);
        setMultiDay(existing.multiDay || false);
        setEndDate(existing.endDate || '');
        setDescription(existing.description);
        setStartAddr(existing.startAddress);
        const newStops = [...(existing.stops || [])];
        if (wo.address) newStops.push(wo.address);
        setStops(newStops.length > 0 ? newStops : ['']);
        setEndAddr(existing.endAddress);
        setShowForm(true);
      }
    } else {
      // New entry
      setFormId(null);
      setDate(wo.date || todayISO());
      setMultiDay(false);
      setEndDate('');
      setDescription(`${wo.woNumber}${wo.customer ? ' - ' + wo.customer : ''}`);
      setStartAddr(DEFAULT_ADDRESS);
      setStops(wo.address ? [wo.address] : ['']);
      setEndAddr(DEFAULT_ADDRESS);
      setShowForm(true);
    }
    setShowImport(false);
  }

  function toggleSelect(id) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  // Collect all previously used addresses for autocomplete
  const usedAddresses = React.useMemo(() => {
    const addrs = new Set();
    entries.forEach(e => {
      if (e.startAddress) addrs.add(e.startAddress);
      if (e.endAddress) addrs.add(e.endAddress);
      (e.stops || []).forEach(s => { if (s) addrs.add(s); });
    });
    return [...addrs];
  }, [entries]);

  const filtered = entries.filter((e) => {
    if (filter === 'Not Exported' && e.exported) return false;
    if (filter === 'Exported' && !e.exported) return false;
    if (dateFrom && (e.date || '') < dateFrom) return false;
    if (dateTo && (e.date || '') > dateTo) return false;
    return true;
  });

  const activeEntries = filtered.filter((e) => !e.exported);
  const archivedEntries = filtered.filter((e) => e.exported);

  if (showAddressBook) {
    return <><AddressBookManager addressBook={addressBook} onSave={handleAddressBookSave} onDelete={handleAddressBookDelete} onClose={() => setShowAddressBook(false)} /><MileageModal /></>;
  }

  if (showForm) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h3 className="font-display font-bold text-sm text-text-primary">{formId ? 'Edit Mileage' : 'New Mileage Entry'}</h3>
          <button className="text-text-muted text-xs font-display uppercase tracking-wider" onClick={resetForm}>Cancel</button>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex-1">
            <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">{multiDay ? 'Start Date' : 'Date'}</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="field-input text-sm" />
          </div>
          <label className="flex items-center gap-2 pt-4 shrink-0">
            <input type="checkbox" checked={multiDay} onChange={(e) => setMultiDay(e.target.checked)} className="w-4 h-4 rounded border-surface-600 accent-accent" />
            <span className="text-text-secondary text-xs font-display">Multi-day</span>
          </label>
          {multiDay && (
            <div className="flex-1">
              <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">End Date</span>
              <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="field-input text-sm" />
            </div>
          )}
        </div>

        <div>
          <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">Description (required)</span>
          <input type="text" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. WO 00689450 - Scripps Research" className="field-input text-sm" />
        </div>

        <AddressPicker label="Start Address" value={startAddr} onChange={setStartAddr} addressBook={addressBook} usedAddresses={usedAddresses} />

        {stops.map((stop, i) => (
          <div key={i} className="flex gap-2 items-end">
            <div className="flex-1">
              <AddressPicker label={`Stop ${i + 1}`} value={stop} onChange={(v) => { const next = [...stops]; next[i] = v; setStops(next); }} addressBook={addressBook} usedAddresses={usedAddresses} />
            </div>
            <button className="text-danger text-xs font-display pb-2 shrink-0" onClick={() => setStops(stops.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
        <button className="btn-ghost text-xs py-2" onClick={() => setStops([...stops, ''])}>+ Add Stop</button>

        <AddressPicker label="End Address" value={endAddr} onChange={setEndAddr} addressBook={addressBook} usedAddresses={usedAddresses} />

        <button className="btn-primary py-3 w-full" onClick={handleSubmit} disabled={calculating}>
          {calculating ? (
            <span className="flex items-center justify-center gap-2">
              <span className="w-4 h-4 border-2 border-surface-950 border-t-transparent rounded-full animate-spin" />
              Calculating route...
            </span>
          ) : formId ? 'Update Entry' : 'Calculate & Save'}
        </button>
        <MileageModal />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-2">
        <button className="btn-primary text-xs py-2 px-3 flex-1" onClick={() => { resetForm(); setShowForm(true); }}>+ New Entry</button>
        <button className="btn-ghost text-xs py-2 px-3" onClick={() => setShowImport(true)}>Import from WO</button>
        <button className="btn-ghost text-xs py-2 px-3" onClick={() => setShowAddressBook(true)}>Addresses</button>
        <button className="text-xs py-2 px-3 font-display font-semibold rounded-lg border border-purple-500/30 text-purple-400 bg-purple-500/10 hover:bg-purple-500/20 transition-colors" onClick={() => { setShowMileageExport(!showMileageExport); setMileageExportResult(null); }}>Expensify</button>
      </div>

      {/* Mileage Expensify Export Panel */}
      {showMileageExport && (
        <div className="card p-4 bg-surface-800/80 border border-purple-500/30 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display font-bold text-sm text-purple-400">Export Mileage to Expensify</h3>
            <button className="text-text-muted text-xs font-display uppercase tracking-wider" onClick={() => { setShowMileageExport(false); setMileageExportResult(null); setMileageExportFile(null); setMileageExportFileName(''); }}>Close</button>
          </div>

          <div>
            <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">1. Upload Expensify CSV (optional — for dedup)</span>
            <input ref={mileageFileRef} type="file" accept=".csv,.txt,.tsv" onChange={handleMileageExportFile} className="hidden" />
            <button className="btn-ghost w-full py-2 text-xs flex items-center justify-center gap-2" onClick={() => mileageFileRef.current?.click()}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M8 10V2M4 6l4-4 4 4M2 13h12"/></svg>
              {mileageExportFileName || 'Upload CSV from Expensify'}
            </button>
            {mileageExportFile && (
              <p className="text-ok text-[10px] font-display mt-1">Loaded — found {parseMileageDates(mileageExportFile).size} existing mileage dates</p>
            )}
          </div>

          <div>
            <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">2. Check & generate prompt</span>
            <button className="btn-primary py-2 w-full text-sm bg-purple-600 hover:bg-purple-500" onClick={() => {
              const selectedEntries = selected.size > 0
                ? entries.filter(en => selected.has(en.id))
                : entries;
              if (selectedEntries.length === 0) {
                setMileageExportResult({ toCreate: [], skipped: [], empty: true });
                return;
              }
              const { toCreate, skipped } = deduplicateMileage(selectedEntries, mileageExportFile);
              setMileageExportResult({ toCreate, skipped, empty: false });
            }}>
              Check {selected.size > 0 ? `${selected.size} Selected` : 'All'} Entries
            </button>
          </div>

          {mileageExportResult && mileageExportResult.empty && (
            <div className="bg-surface-700/50 border border-surface-600 rounded-lg p-3 text-center">
              <span className="text-text-muted text-xs font-display">No mileage entries to export.</span>
            </div>
          )}
          {mileageExportResult && !mileageExportResult.empty && (
            <div className="flex flex-col gap-2 mt-1">
              <div className="flex gap-2 text-xs font-display font-bold flex-wrap">
                <span className="bg-ok/15 text-ok border border-ok/20 px-2 py-1 rounded-lg">{mileageExportResult.toCreate.length} to create</span>
                {mileageExportResult.skipped.length > 0 && (
                  <span className="bg-warn/15 text-warn border border-warn/20 px-2 py-1 rounded-lg">{mileageExportResult.skipped.length} skipped</span>
                )}
              </div>

              {mileageExportResult.toCreate.length > 0 && (
                <div className="bg-ok/5 border border-ok/15 rounded-lg p-2 max-h-40 overflow-y-auto">
                  <span className="text-ok text-[10px] font-display font-bold block mb-1">WILL CREATE:</span>
                  {mileageExportResult.toCreate.map((m, i) => (
                    <div key={i} className="flex items-center gap-2 text-[10px] font-display py-0.5">
                      <span className="text-ok">+</span>
                      <span className="text-text-secondary">{fmtDate(m.date)}</span>
                      <span className="text-text-primary">{m.totalMiles} mi</span>
                      <span className="text-text-muted truncate">{m.description}</span>
                    </div>
                  ))}
                </div>
              )}

              {mileageExportResult.skipped.length > 0 && (
                <div className="bg-warn/5 border border-warn/15 rounded-lg p-2 max-h-32 overflow-y-auto">
                  <span className="text-warn text-[10px] font-display font-bold block mb-1">SKIPPED (already in Expensify):</span>
                  {mileageExportResult.skipped.map((m, i) => (
                    <div key={i} className="flex items-center gap-2 text-[10px] font-display py-0.5">
                      <span className="text-warn">-</span>
                      <span className="text-text-muted">{fmtDate(m.date)}</span>
                      <span className="text-text-muted">{m.totalMiles} mi</span>
                    </div>
                  ))}
                </div>
              )}

              {mileageExportResult.toCreate.length > 0 && (() => {
                const BATCH_SIZE = 15;
                const total = mileageExportResult.toCreate.length;
                const batches = Math.ceil(total / BATCH_SIZE);
                return (
                  <div className="flex flex-col gap-2">
                    {batches <= 1 ? (
                      <div className="flex gap-2">
                        <button className="btn-primary py-2 flex-1 text-sm bg-purple-600 hover:bg-purple-500" onClick={(ev) => {
                          ev.preventDefault();
                          navigator.clipboard.writeText(generateMileageExpensifyPrompt(mileageExportResult.toCreate));
                          setMileageExportResult(prev => ({ ...prev, copied: 'all' }));
                          setTimeout(() => setMileageExportResult(prev => prev ? { ...prev, copied: false } : null), 2000);
                        }}>
                          {mileageExportResult.copied === 'all' ? 'Copied!' : `Copy (${total})`}
                        </button>
                        <button className="btn-ghost py-2 text-xs border-purple-500/30 text-purple-400" onClick={(ev) => {
                          ev.preventDefault();
                          downloadTextFile(generateMileageExpensifyPrompt(mileageExportResult.toCreate), `expensify_mileage_${todayISO()}.txt`);
                        }}>Download .txt</button>
                      </div>
                    ) : (
                      <>
                        <p className="text-text-muted text-[10px] font-display">{total} entries split into {batches} batches of {BATCH_SIZE}. Download each and attach to Claude extension.</p>
                        <div className="grid grid-cols-3 gap-1.5">
                          {Array.from({ length: batches }, (_, b) => {
                            const start = b * BATCH_SIZE;
                            const end = Math.min(start + BATCH_SIZE, total);
                            const batch = mileageExportResult.toCreate.slice(start, end);
                            return (
                              <button key={b} className="btn-ghost py-2 text-[10px] border-purple-500/30 text-purple-400" onClick={(ev) => {
                                ev.preventDefault();
                                downloadTextFile(generateMileageExpensifyPrompt(batch), `expensify_mileage_batch${b + 1}_${todayISO()}.txt`);
                              }}>
                                Batch {b + 1} ({end - start})
                              </button>
                            );
                          })}
                        </div>
                        <button className="btn-ghost py-1.5 text-[10px] text-text-muted" onClick={(ev) => {
                          ev.preventDefault();
                          Array.from({ length: batches }, (_, b) => {
                            const start = b * BATCH_SIZE;
                            const batch = mileageExportResult.toCreate.slice(start, Math.min(start + BATCH_SIZE, total));
                            downloadTextFile(generateMileageExpensifyPrompt(batch), `expensify_mileage_batch${b + 1}_${todayISO()}.txt`);
                          });
                        }}>Download All Batches</button>
                      </>
                    )}
                  </div>
                );
              })()}

              {mileageExportResult.toCreate.length === 0 && (
                <div className="bg-ok/10 border border-ok/20 rounded-lg p-3 text-center">
                  <span className="text-ok text-xs font-display font-bold">All mileage entries already exist in Expensify!</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Filters */}
      <div className="flex gap-2">
        {['All', 'Not Exported', 'Exported'].map((f) => (
          <button key={f} className={`text-xs font-display font-semibold px-3 py-1.5 rounded-full border uppercase tracking-wider transition-colors ${filter === f ? 'bg-accent/15 text-accent border-accent/30' : 'bg-surface-800 text-text-muted border-surface-700'}`} onClick={() => setFilter(f)}>{f}</button>
        ))}
      </div>

      {/* Date range */}
      <div className="flex gap-2 items-center">
        <span className="text-text-muted text-[10px] font-display uppercase tracking-wider">Range</span>
        <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="field-input text-xs py-1.5 flex-1 min-w-0" />
        <span className="text-text-muted text-[10px] font-display">to</span>
        <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="field-input text-xs py-1.5 flex-1 min-w-0" />
        {(dateFrom || dateTo) && (
          <button className="text-text-muted text-[10px] font-display uppercase tracking-wider shrink-0" onClick={() => { setDateFrom(''); setDateTo(''); }}>Clear</button>
        )}
      </div>

      {/* Select controls */}
      {filtered.length > 0 && (
        <div className="flex gap-2 items-center">
          <button className="text-accent text-[10px] font-display uppercase tracking-wider" onClick={() => setSelected(new Set(filtered.map((e) => e.id)))}>
            {(dateFrom || dateTo) ? `Select All in Range (${filtered.length})` : 'Select All'}
          </button>
          {(() => {
            const notExportedIds = filtered.filter((e) => !e.exported).map((e) => e.id);
            if (notExportedIds.length === 0) return null;
            return (
              <button
                className="text-accent text-[10px] font-display uppercase tracking-wider"
                onClick={() => setSelected(new Set(notExportedIds))}
              >
                Not Exported ({notExportedIds.length})
              </button>
            );
          })()}
          <button className="text-text-muted text-[10px] font-display uppercase tracking-wider" onClick={() => setSelected(new Set())}>Deselect All</button>
          {selected.size > 0 && (() => {
            const selectedEntries = entries.filter(en => selected.has(en.id));
            const allExported = selectedEntries.every((e) => e.exported);
            return (
              <div className="flex gap-3 ml-auto flex-wrap">
                <button className="text-ok text-[10px] font-display uppercase tracking-wider" onClick={() => handleBulkMarkExported(!allExported)}>
                  {allExported ? 'Unmark' : 'Mark Exported'} ({selected.size})
                </button>
                <button className="text-purple-400 text-[10px] font-display uppercase tracking-wider" onClick={(ev) => {
                  ev.preventDefault();
                  navigator.clipboard.writeText(generateMileageExpensifyPrompt(selectedEntries));
                  const t = ev.currentTarget;
                  t.textContent = 'COPIED!';
                  setTimeout(() => { t.textContent = `EXPENSIFY (${selected.size})`; }, 1500);
                }}>Expensify ({selected.size})</button>
                <button className="text-danger text-[10px] font-display uppercase tracking-wider" onClick={handleBulkDelete}>Delete ({selected.size})</button>
              </div>
            );
          })()}
        </div>
      )}

      {loading ? (
        <div className="text-center py-12"><div className="inline-block w-6 h-6 border-2 border-accent border-t-transparent rounded-full animate-spin" /></div>
      ) : filtered.length === 0 ? (
        <p className="text-text-muted text-sm text-center py-12 italic">No mileage entries</p>
      ) : (
        <>
          {activeEntries.length > 0 && activeEntries.map((e) => (
            <MileageCard key={e.id} entry={e} selected={selected.has(e.id)} onToggle={() => toggleSelect(e.id)} onEdit={() => handleEdit(e)} onDelete={() => handleDelete(e.id)} onToggleExported={() => handleToggleExported(e.id, !e.exported)} />
          ))}
          {archivedEntries.length > 0 && (
            <>
              <h4 className="font-display font-bold text-xs text-text-muted uppercase tracking-wider mt-2">Archived (Exported)</h4>
              {archivedEntries.map((e) => (
                <MileageCard key={e.id} entry={e} selected={selected.has(e.id)} onToggle={() => toggleSelect(e.id)} onEdit={() => handleEdit(e)} onDelete={() => handleDelete(e.id)} onToggleExported={() => handleToggleExported(e.id, !e.exported)} />
              ))}
            </>
          )}
        </>
      )}

      {showImport && <WOImportModal type="mileage" onSelect={handleWOImport} onClose={() => setShowImport(false)} />}
      <MileageModal />
    </div>
  );
}

function MileageCard({ entry: e, selected, onToggle, onEdit, onDelete, onToggleExported }) {
  return (
    <div className={`card p-3 transition-colors ${selected ? 'border-accent/40' : ''}`}>
      <div className="flex items-start gap-2">
        <input type="checkbox" checked={selected} onChange={onToggle} className="mt-1 w-4 h-4 rounded border-surface-600 accent-accent shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="font-display font-bold text-sm text-text-primary">{fmtDate(e.date)}{e.multiDay && e.endDate ? ` — ${fmtDate(e.endDate)}` : ''}</span>
            <div className="flex items-center gap-2 shrink-0">
              {e.multiDay && <span className="text-[9px] font-display font-bold px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-400 border border-purple-500/20 uppercase tracking-wider">Multi-day</span>}
              <span className={`text-[9px] font-display font-bold px-2 py-0.5 rounded-full uppercase tracking-wider border ${e.exported ? 'bg-ok/15 text-ok border-ok/20' : 'bg-warn/15 text-warn border-warn/20'}`}>
                {e.exported ? 'Exported' : 'Not Exported'}
              </span>
            </div>
          </div>
          <p className="text-text-secondary text-xs mb-1">{e.description}</p>
          <HoursForDate date={e.date} />
          <div className="flex items-center gap-3 text-[11px] text-text-muted font-display flex-wrap mt-1.5">
            {e.totalMiles > 0 && <span className="text-text-primary font-semibold">{e.totalMiles} mi</span>}
            {e.totalMiles > 0 && <span className="text-ok">${(e.totalMiles * MILEAGE_RATE).toFixed(2)}</span>}
            <span>{e.stops?.length || 0} stop{(e.stops?.length || 0) !== 1 ? 's' : ''}</span>
            <div className="flex gap-3 ml-auto flex-wrap">
              <button className="text-accent" onClick={onEdit}>Edit</button>
              <button className="text-danger" onClick={onDelete}>Delete</button>
              <button className="text-ok" onClick={onToggleExported}>{e.exported ? 'Unmark' : 'Mark Exported'}</button>
              <button className="text-purple-400" onClick={(ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                navigator.clipboard.writeText(generateMileageExpensifyPrompt(e));
                ev.currentTarget.textContent = 'Copied!';
                const t = ev.currentTarget;
                setTimeout(() => { t.textContent = 'Expensify'; }, 1500);
              }}>Expensify</button>
            </div>
          </div>
          {e.routeImageBase64 && (
            <img src={`data:image/png;base64,${e.routeImageBase64}`} alt="Route map" className="mt-2 rounded-lg w-full h-24 object-cover border border-surface-700" />
          )}
        </div>
      </div>
    </div>
  );
}

// ============ Meals Tab ============

function MealsTab({ selected, setSelected, refreshTrigger, initialImport, onImportConsumed, onDataChange, initialFilter, onFilterConsumed }) {
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [filter, setFilter] = useState('All');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const mealImportConsumedRef = useRef(false);
  const { showConfirm, showAlert, ModalRenderer: MealsModal } = useModal();

  useEffect(() => {
    if (!initialFilter) return;
    if (initialFilter.dateFrom !== undefined) setDateFrom(initialFilter.dateFrom);
    if (initialFilter.dateTo !== undefined) setDateTo(initialFilter.dateTo);
    if (onFilterConsumed) onFilterConsumed();
  }, [initialFilter, onFilterConsumed]);

  // Form state
  const [formId, setFormId] = useState(null);
  const [date, setDate] = useState(todayISO());
  const [amount, setAmount] = useState('');
  const [mDescription, setMDescription] = useState('');
  const [merchant, setMerchant] = useState('');
  const [category, setCategory] = useState('Lunch');
  const editExportRef = useRef({ exported: false, exportedDate: null });

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/expenses/meals').then((r) => r.json());
      const meals = res.meals || [];
      meals.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      console.log('[MealsTab] fetchData returned', meals.length, 'meals');
      setEntries(meals);
    } catch (err) {
      console.error('Failed to load meals:', err);
    }
    setLoading(false);
  }, []);

  useEffect(() => { console.log('[MealsTab] mount/refreshTrigger changed:', refreshTrigger); fetchData(); }, [fetchData, refreshTrigger]);

  // Auto-import from WO close prompt
  useEffect(() => {
    if (initialImport && !loading && !mealImportConsumedRef.current) {
      mealImportConsumedRef.current = true;
      if (initialImport.autoCreated) {
        // Meals were already created by ReviewSubmitTab — just refresh list
        fetchData();
      } else {
        setDate(initialImport.date || todayISO());
        setAmount(String(MEAL_DEFAULTS.Lunch));
        setShowForm(true);
      }
      if (onImportConsumed) onImportConsumed();
    }
  }, [initialImport, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  function resetForm() {
    setFormId(null);
    setDate(todayISO());
    setAmount('');
    setMDescription('');
    setMerchant('');
    setCategory('Lunch');
    editExportRef.current = { exported: false, exportedDate: null };
    setShowForm(false);
  }

  function handleEdit(entry) {
    setFormId(entry.id);
    setDate(entry.date || todayISO());
    setAmount(String(entry.amount || ''));
    setMDescription(entry.description || '');
    setMerchant(entry.merchant || '');
    setCategory(entry.category || 'Lunch');
    editExportRef.current = { exported: entry.exported || false, exportedDate: entry.exportedDate || null };
    setShowForm(true);
  }

  function handleCategoryChange(cat) {
    setCategory(cat);
    // Auto-fill amount if empty or still at a default
    const defaults = Object.values(MEAL_DEFAULTS);
    if (!amount || defaults.includes(Number(amount))) {
      setAmount(String(randomMealAmount(MEAL_DEFAULTS[cat] || 30)));
    }
    // Auto-pick a new merchant for the category (only if not editing an existing entry)
    if (!formId) {
      setMerchant(getRandomMerchant(cat));
    }
  }

  const [newDayStart, setNewDayStart] = useState(todayISO());
  const [newDayEnd, setNewDayEnd] = useState(todayISO());
  const [showNewDay, setShowNewDay] = useState(false);
  const [bulkCreating, setBulkCreating] = useState(false);
  const [showExpensifyExport, setShowExpensifyExport] = useState(false);
  const [expensifyFileData, setExpensifyFileData] = useState(null);
  const [expensifyFileName, setExpensifyFileName] = useState('');
  const [expensifyResult, setExpensifyResult] = useState(null);
  const expensifyFileRef = useRef(null);
  const [showRestaurants, setShowRestaurants] = useState(false);

  function handleExpensifyFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    setExpensifyFileName(file.name);
    const reader = new FileReader();
    reader.onload = (ev) => {
      setExpensifyFileData(ev.target.result);
      setExpensifyResult(null);
    };
    reader.readAsText(file);
  }

  function getWeekdays(startISO, endISO) {
    const dates = [];
    const cur = new Date(startISO + 'T00:00:00');
    const end = new Date(endISO + 'T00:00:00');
    while (cur <= end) {
      const day = cur.getDay();
      if (day !== 0 && day !== 6) { // skip weekends
        dates.push(cur.toISOString().split('T')[0]);
      }
      cur.setDate(cur.getDate() + 1);
    }
    return dates;
  }

  async function handleBulkCreateMeals() {
    const weekdays = getWeekdays(newDayStart, newDayEnd);
    if (weekdays.length === 0) {
      await showAlert('No weekdays in selected range.', { title: 'No Days' });
      return;
    }

    setBulkCreating(true);
    try {
      // Get existing meal dates to skip
      const existingDates = new Set(entries.map(e => e.date));
      const datesToCreate = weekdays.filter(d => !existingDates.has(d));

      if (datesToCreate.length === 0) {
        await showAlert('All weekdays in this range already have meals.', { title: 'Nothing to Create' });
        setBulkCreating(false);
        return;
      }

      // Meal auto-generation removed for public release.
      const batch = [];
      let skippedMeals = 0;
      const varianceChanges = [];

      const skipped = weekdays.length - datesToCreate.length;
      setShowNewDay(false);
      fetchData();
      if (skipped > 0 || skippedMeals > 0 || varianceChanges.length > 0) {
        const skipMealNote = skippedMeals > 0 ? ` ${skippedMeals} day(s) had a meal skipped by design.` : '';
        const varianceNote = varianceChanges.length > 0 ? ` ${varianceChanges.length} adjusted for variance.` : '';
        await showAlert(`Created ${datesToCreate.length} days (${batch.length} meals). Skipped ${skipped} days that already had meals.${skipMealNote}${varianceNote}`, { title: 'Done' });
      }
    } catch (err) {
      await showAlert('Failed to create meals: ' + err.message, { title: 'Error' });
    } finally {
      setBulkCreating(false);
    }
  }

  async function handleSubmit() {
    if (!merchant.trim()) { await showAlert('Merchant is required', { title: 'Missing Field' }); return; }
    if (!amount) { await showAlert('Amount is required', { title: 'Missing Field' }); return; }

    const entry = {
      id: formId || `meal-${Date.now()}`,
      date,
      amount: Number(amount),
      description: mDescription.trim(),
      merchant: merchant.trim(),
      category,
      department: DEPARTMENT,
      attendees: ATTENDEES,
      reimbursable: true,
      exported: formId ? editExportRef.current.exported : false,
      exportedDate: formId ? editExportRef.current.exportedDate : null,
    };

    try {
      await fetch('/api/expenses/meals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(entry),
      });
      resetForm();
      fetchData();
      if (onDataChange) onDataChange();
    } catch (err) {
      await showAlert('Save failed: ' + err.message, { title: 'Error' });
    }
  }

  async function handleDelete(id) {
    const yes = await showConfirm('Delete this meal entry?', { title: 'Delete Entry', confirmLabel: 'Delete', confirmClass: 'btn-danger' });
    if (!yes) return;
    await fetch(`/api/expenses/meals/${id}`, { method: 'DELETE' });
    fetchData();
  }

  async function handleBulkDelete() {
    const count = selected.size;
    if (count === 0) return;
    const yes = await showConfirm(`Delete ${count} selected meal ${count === 1 ? 'entry' : 'entries'}?`, { title: 'Delete Selected', confirmLabel: 'Delete', confirmClass: 'btn-danger' });
    if (!yes) return;
    await Promise.all([...selected].map((id) => fetch(`/api/expenses/meals/${id}`, { method: 'DELETE' })));
    setSelected(new Set());
    fetchData();
  }

  async function handleToggleExported(id, nextExported) {
    await fetch('/api/expenses/meals/bulk', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [id], changes: { exported: nextExported, exportedDate: nextExported ? new Date().toISOString() : null } }),
    });
    fetchData();
    if (onDataChange) onDataChange();
  }

  async function handleBulkMarkExported(nextExported) {
    const count = selected.size;
    if (count === 0) return;
    const label = nextExported ? 'Mark' : 'Unmark';
    const yes = await showConfirm(`${label} ${count} meal ${count === 1 ? 'entry' : 'entries'} as ${nextExported ? 'exported' : 'not exported'}?`, { title: `${label} as Exported`, confirmLabel: label });
    if (!yes) return;
    await fetch('/api/expenses/meals/bulk', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [...selected], changes: { exported: nextExported, exportedDate: nextExported ? new Date().toISOString() : null } }),
    });
    setSelected(new Set());
    fetchData();
    if (onDataChange) onDataChange();
  }

  async function handleWOImport(wo) {
    const existingOnDate = entries.find((e) => e.date === wo.date && !e.exported);
    if (existingOnDate) {
      const yes = await showConfirm(`Meal entry already exists for ${fmtDate(wo.date)}. Create another?`, { title: 'Entry Exists', confirmLabel: 'Create Another', cancelLabel: 'Cancel' });
      if (!yes) {
        setShowImport(false);
        return;
      }
    }
    setFormId(null);
    setDate(wo.date || todayISO());
    setAmount('');
    setMDescription('');
    setCategory('Lunch');
    setMerchant(getRandomMerchant('Lunch'));
    setShowForm(true);
    setShowImport(false);
  }

  async function handleInlineMerchantSave(entryId, merchant) {
    const entry = entries.find((e) => e.id === entryId);
    if (!entry) return;
    await fetch('/api/expenses/meals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...entry, merchant }),
    });
    fetchData();
  }

  function toggleSelect(id) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  const filtered = entries.filter((e) => {
    if (filter === 'Not Exported' && e.exported) return false;
    if (filter === 'Exported' && !e.exported) return false;
    if (dateFrom && (e.date || '') < dateFrom) return false;
    if (dateTo && (e.date || '') > dateTo) return false;
    return true;
  });

  if (showForm) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h3 className="font-display font-bold text-sm text-text-primary">{formId ? 'Edit Meal' : 'New Meal Entry'}</h3>
          <button className="text-text-muted text-xs font-display uppercase tracking-wider" onClick={resetForm}>Cancel</button>
        </div>

        <div>
          <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">Date</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="field-input text-sm" />
        </div>

        <div>
          <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">Category</span>
          <div className="flex gap-2">
            {['Breakfast', 'Lunch', 'Dinner'].map((cat) => (
              <button key={cat} className={`flex-1 text-xs font-display font-semibold py-2 rounded-lg border uppercase tracking-wider transition-colors ${category === cat ? 'bg-accent/15 text-accent border-accent/30' : 'bg-surface-800 text-text-muted border-surface-700'}`} onClick={() => handleCategoryChange(cat)}>{cat}</button>
            ))}
          </div>
        </div>

        <div>
          <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">Merchant (required)</span>
          <input type="text" value={merchant} onChange={(e) => setMerchant(e.target.value)} placeholder="Restaurant name" className="field-input text-sm" />
        </div>

        <div>
          <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">Amount ($)</span>
          <input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={String(MEAL_DEFAULTS[category] || 30)} className="field-input text-sm" />
        </div>

        <div>
          <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">Description (optional)</span>
          <input type="text" value={mDescription} onChange={(e) => setMDescription(e.target.value)} placeholder="Optional note" className="field-input text-sm" />
        </div>

        <div className="card p-3 bg-surface-800/50">
          <div className="flex justify-between text-xs text-text-muted font-display">
            <span>Department</span><span className="text-text-secondary">{DEPARTMENT}</span>
          </div>
          <div className="flex justify-between text-xs text-text-muted font-display mt-1">
            <span>Attendees</span><span className="text-text-secondary">{ATTENDEES}</span>
          </div>
          <div className="flex justify-between text-xs text-text-muted font-display mt-1">
            <span>Reimbursable</span><span className="text-ok">Yes</span>
          </div>
        </div>

        <button className="btn-primary py-3 w-full" onClick={handleSubmit}>
          {formId ? 'Update Entry' : 'Save Meal'}
        </button>
        <MealsModal />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-2">
        <button className="btn-primary text-xs py-2 px-3 flex-1" onClick={() => setShowNewDay(true)}>+ New Day</button>
        <button className="btn-ghost text-xs py-2 px-3" onClick={() => setShowImport(true)}>Import from WO</button>
        <button className="text-xs py-2 px-3 font-display font-semibold rounded-lg border border-purple-500/30 text-purple-400 bg-purple-500/10 hover:bg-purple-500/20 transition-colors" onClick={() => { setShowExpensifyExport(!showExpensifyExport); setExpensifyResult(null); }}>Expensify</button>
        <button className="text-xs py-2 px-3 font-display font-semibold rounded-lg border border-surface-600 text-text-secondary bg-surface-800 hover:border-accent/30 transition-colors" onClick={() => setShowRestaurants(!showRestaurants)}>Settings</button>
      </div>

      {/* Restaurant Manager & Settings */}
      {showRestaurants && (
        <div className="card p-4 bg-surface-800/80 border border-accent/20">
          <RestaurantManager onClose={() => setShowRestaurants(false)} />
        </div>
      )}

      {showNewDay && (
        <div className="card p-4 bg-surface-800/80 border border-surface-700 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display font-bold text-sm text-text-primary">Create Meals</h3>
            <button className="text-text-muted text-xs font-display uppercase tracking-wider" onClick={() => setShowNewDay(false)}>Cancel</button>
          </div>
          <div className="flex gap-2">
            <div className="flex-1">
              <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">Start Date</span>
              <input type="date" value={newDayStart} onChange={(e) => { setNewDayStart(e.target.value); if (e.target.value > newDayEnd) setNewDayEnd(e.target.value); }} className="field-input text-sm" />
            </div>
            <div className="flex-1">
              <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">End Date</span>
              <input type="date" value={newDayEnd} onChange={(e) => setNewDayEnd(e.target.value)} min={newDayStart} className="field-input text-sm" />
            </div>
          </div>
          <p className="text-text-muted text-[11px] font-display">Weekdays only. Days with existing meals will be skipped.</p>
          <button className="btn-primary py-2 w-full text-sm" onClick={handleBulkCreateMeals} disabled={bulkCreating}>
            {bulkCreating ? 'Creating...' : `Create Meals (${getWeekdays(newDayStart, newDayEnd).length} weekdays)`}
          </button>
        </div>
      )}

      {/* Expensify Export Panel */}
      {showExpensifyExport && (
        <div className="card p-4 bg-surface-800/80 border border-purple-500/30 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display font-bold text-sm text-purple-400">Export to Expensify</h3>
            <button className="text-text-muted text-xs font-display uppercase tracking-wider" onClick={() => { setShowExpensifyExport(false); setExpensifyResult(null); setExpensifyFileData(null); setExpensifyFileName(''); }}>Close</button>
          </div>

          {/* Step 1: Upload CSV */}
          <div>
            <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">1. Upload Expensify CSV (optional — for dedup)</span>
            <input ref={expensifyFileRef} type="file" accept=".csv,.txt,.tsv" onChange={handleExpensifyFile} className="hidden" />
            <button className="btn-ghost w-full py-2 text-xs flex items-center justify-center gap-2" onClick={() => expensifyFileRef.current?.click()}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M8 10V2M4 6l4-4 4 4M2 13h12"/></svg>
              {expensifyFileName || 'Upload CSV from Expensify'}
            </button>
            {expensifyFileData && (
              <p className="text-ok text-[10px] font-display mt-1">Loaded {parseExpensifyExport(expensifyFileData).length} existing meal entries from file</p>
            )}
          </div>

          {/* Step 2: Check & Generate */}
          <div>
            <span className="text-text-muted text-[11px] font-display uppercase tracking-wider block mb-1">2. Check & generate prompt</span>
            <button className="btn-primary py-2 w-full text-sm bg-purple-600 hover:bg-purple-500" onClick={() => {
              const selectedMeals = selected.size > 0
                ? entries.filter(en => selected.has(en.id))
                : entries;
              if (selectedMeals.length === 0) {
                setExpensifyResult({ toCreate: [], skipped: [], empty: true });
                return;
              }
              const { toCreate, skipped, varianceChanges } = deduplicateMeals(selectedMeals, expensifyFileData || '');
              setExpensifyResult({ toCreate, skipped, varianceChanges, empty: false });
            }}>
              Check {selected.size > 0 ? `${selected.size} Selected` : 'All'} Meals
            </button>
          </div>

          {/* Results */}
          {expensifyResult && expensifyResult.empty && (
            <div className="bg-surface-700/50 border border-surface-600 rounded-lg p-3 text-center">
              <span className="text-text-muted text-xs font-display">No meals to export. Select meals using the checkboxes below, or create some first.</span>
            </div>
          )}
          {expensifyResult && !expensifyResult.empty && (
            <div className="flex flex-col gap-2 mt-1">
              {/* Summary bar */}
              <div className="flex gap-2 text-xs font-display font-bold flex-wrap">
                <span className="bg-ok/15 text-ok border border-ok/20 px-2 py-1 rounded-lg">{expensifyResult.toCreate.length} to create</span>
                {expensifyResult.skipped.length > 0 && (
                  <span className="bg-warn/15 text-warn border border-warn/20 px-2 py-1 rounded-lg">{expensifyResult.skipped.length} skipped</span>
                )}
                {expensifyResult.varianceChanges && expensifyResult.varianceChanges.length > 0 && (
                  <span className="bg-accent/15 text-accent border border-accent/20 px-2 py-1 rounded-lg">{expensifyResult.varianceChanges.length} adjusted</span>
                )}
              </div>

              {/* To create list */}
              {expensifyResult.toCreate.length > 0 && (
                <div className="bg-ok/5 border border-ok/15 rounded-lg p-2 max-h-40 overflow-y-auto">
                  <span className="text-ok text-[10px] font-display font-bold block mb-1">WILL CREATE:</span>
                  {expensifyResult.toCreate.map((m, i) => (
                    <div key={i} className="flex items-center gap-2 text-[10px] font-display py-0.5">
                      <span className="text-ok">+</span>
                      <span className="text-text-secondary">{fmtDate(m.date)}</span>
                      <span className={`px-1.5 py-0 rounded text-[8px] font-bold ${m.category === 'Breakfast' ? 'bg-warn/15 text-warn' : m.category === 'Dinner' ? 'bg-purple-500/15 text-purple-400' : 'bg-accent/15 text-accent'}`}>{m.category}</span>
                      <span className="text-text-primary">${m.amount.toFixed(2)}</span>
                      <span className="text-text-muted truncate">{m.merchant}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Skipped list */}
              {expensifyResult.skipped.length > 0 && (
                <div className="bg-warn/5 border border-warn/15 rounded-lg p-2 max-h-32 overflow-y-auto">
                  <span className="text-warn text-[10px] font-display font-bold block mb-1">SKIPPED (already in Expensify):</span>
                  {expensifyResult.skipped.map((m, i) => (
                    <div key={i} className="flex items-center gap-2 text-[10px] font-display py-0.5">
                      <span className="text-warn">-</span>
                      <span className="text-text-muted">{fmtDate(m.date)}</span>
                      <span className="text-text-muted">{m.category}</span>
                      <span className="text-text-muted">${m.amount.toFixed(2)}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Variance changes */}
              {expensifyResult.varianceChanges && expensifyResult.varianceChanges.length > 0 && (
                <div className="bg-accent/5 border border-accent/15 rounded-lg p-2 max-h-32 overflow-y-auto">
                  <span className="text-accent text-[10px] font-display font-bold block mb-1">ADJUSTED FOR VARIANCE ({expensifyResult.varianceChanges.length}):</span>
                  {expensifyResult.varianceChanges.map((c, i) => (
                    <div key={i} className="text-[10px] font-display py-0.5">
                      <div className="flex items-center gap-2">
                        <span className="text-accent">~</span>
                        <span className="text-text-secondary">{fmtDate(c.date)}</span>
                        <span className={`px-1.5 py-0 rounded text-[8px] font-bold ${c.category === 'Breakfast' ? 'bg-warn/15 text-warn' : c.category === 'Dinner' ? 'bg-purple-500/15 text-purple-400' : 'bg-accent/15 text-accent'}`}>{c.category}</span>
                        <span className="text-text-primary">${c.amount.toFixed(2)}</span>
                        <span className="text-text-muted truncate">{c.merchant}</span>
                      </div>
                      {c.reasons.map((r, j) => (
                        <p key={j} className="text-text-muted text-[9px] ml-4">{r}</p>
                      ))}
                    </div>
                  ))}
                </div>
              )}

              {/* Action buttons */}
              {expensifyResult.toCreate.length > 0 ? (() => {
                const BATCH_SIZE = 40;
                const total = expensifyResult.toCreate.length;
                const batches = Math.ceil(total / BATCH_SIZE);
                return (
                  <div className="flex flex-col gap-2">
                    {batches <= 1 ? (
                      <div className="flex gap-2">
                        <button className="btn-primary py-2 flex-1 text-sm bg-purple-600 hover:bg-purple-500" onClick={(ev) => {
                          ev.preventDefault();
                          navigator.clipboard.writeText(generateExpensifyPrompt(expensifyResult.toCreate));
                          setExpensifyResult(prev => ({ ...prev, copied: 'all' }));
                          setTimeout(() => setExpensifyResult(prev => prev ? { ...prev, copied: false } : null), 2000);
                        }}>
                          {expensifyResult.copied === 'all' ? 'Copied!' : `Copy (${total})`}
                        </button>
                        <button className="btn-ghost py-2 text-xs border-purple-500/30 text-purple-400" onClick={(ev) => {
                          ev.preventDefault();
                          downloadTextFile(generateExpensifyPrompt(expensifyResult.toCreate), `expensify_meals_${todayISO()}.txt`);
                        }}>Download .txt</button>
                      </div>
                    ) : (
                      <>
                        <p className="text-text-muted text-[10px] font-display">{total} meals split into {batches} batches of {BATCH_SIZE}. Download each and attach to Claude extension.</p>
                        <div className="grid grid-cols-3 gap-1.5">
                          {Array.from({ length: batches }, (_, b) => {
                            const start = b * BATCH_SIZE;
                            const end = Math.min(start + BATCH_SIZE, total);
                            const batch = expensifyResult.toCreate.slice(start, end);
                            return (
                              <button key={b} className="btn-ghost py-2 text-[10px] border-purple-500/30 text-purple-400" onClick={(ev) => {
                                ev.preventDefault();
                                downloadTextFile(generateExpensifyPrompt(batch), `expensify_meals_batch${b + 1}_${todayISO()}.txt`);
                              }}>
                                Batch {b + 1} ({end - start})
                              </button>
                            );
                          })}
                        </div>
                        <button className="btn-ghost py-1.5 text-[10px] text-text-muted" onClick={(ev) => {
                          ev.preventDefault();
                          Array.from({ length: batches }, (_, b) => {
                            const start = b * BATCH_SIZE;
                            const batch = expensifyResult.toCreate.slice(start, Math.min(start + BATCH_SIZE, total));
                            downloadTextFile(generateExpensifyPrompt(batch), `expensify_meals_batch${b + 1}_${todayISO()}.txt`);
                          });
                        }}>Download All Batches</button>
                      </>
                    )}
                    <button className="btn-ghost py-1.5 text-xs" onClick={(ev) => {
                      ev.preventDefault();
                      navigator.clipboard.writeText(generateExpensifyReport(expensifyResult.toCreate, expensifyResult.skipped, expensifyResult.varianceChanges));
                      const t = ev.currentTarget;
                      t.textContent = 'Copied!';
                      setTimeout(() => { t.textContent = 'Report'; }, 1500);
                    }}>Report</button>
                  </div>
                );
              })() : (
                <div className="bg-ok/10 border border-ok/20 rounded-lg p-3 text-center">
                  <span className="text-ok text-xs font-display font-bold">All meals already exist in Expensify!</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Filters */}
      <div className="flex gap-2">
        {['All', 'Not Exported', 'Exported'].map((f) => (
          <button key={f} className={`text-xs font-display font-semibold px-3 py-1.5 rounded-full border uppercase tracking-wider transition-colors ${filter === f ? 'bg-accent/15 text-accent border-accent/30' : 'bg-surface-800 text-text-muted border-surface-700'}`} onClick={() => setFilter(f)}>{f}</button>
        ))}
      </div>

      {/* Date range */}
      <div className="flex gap-2 items-center">
        <span className="text-text-muted text-[10px] font-display uppercase tracking-wider">Range</span>
        <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="field-input text-xs py-1.5 flex-1 min-w-0" />
        <span className="text-text-muted text-[10px] font-display">to</span>
        <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="field-input text-xs py-1.5 flex-1 min-w-0" />
        {(dateFrom || dateTo) && (
          <button className="text-text-muted text-[10px] font-display uppercase tracking-wider shrink-0" onClick={() => { setDateFrom(''); setDateTo(''); }}>Clear</button>
        )}
      </div>

      {filtered.length > 0 && (
        <div className="flex gap-2 items-center">
          <button className="text-accent text-[10px] font-display uppercase tracking-wider" onClick={() => setSelected(new Set(filtered.map((e) => e.id)))}>
            {(dateFrom || dateTo) ? `Select All in Range (${filtered.length})` : 'Select All'}
          </button>
          {(() => {
            const notExportedIds = filtered.filter((e) => !e.exported).map((e) => e.id);
            if (notExportedIds.length === 0) return null;
            return (
              <button
                className="text-accent text-[10px] font-display uppercase tracking-wider"
                onClick={() => setSelected(new Set(notExportedIds))}
              >
                Not Exported ({notExportedIds.length})
              </button>
            );
          })()}
          <button className="text-text-muted text-[10px] font-display uppercase tracking-wider" onClick={() => setSelected(new Set())}>Deselect All</button>
          {selected.size > 0 && (() => {
            const selectedMeals = entries.filter(en => selected.has(en.id));
            const allExported = selectedMeals.every((e) => e.exported);
            return (
              <div className="flex gap-3 ml-auto flex-wrap">
                <button className="text-ok text-[10px] font-display uppercase tracking-wider" onClick={() => handleBulkMarkExported(!allExported)}>
                  {allExported ? 'Unmark' : 'Mark Exported'} ({selected.size})
                </button>
                <button className="text-purple-400 text-[10px] font-display uppercase tracking-wider" onClick={(ev) => {
                  ev.preventDefault();
                  navigator.clipboard.writeText(generateExpensifyPrompt(selectedMeals));
                  const t = ev.currentTarget;
                  t.textContent = 'COPIED!';
                  setTimeout(() => { t.textContent = `EXPENSIFY (${selected.size})`; }, 1500);
                }}>Expensify ({selected.size})</button>
                <button className="text-danger text-[10px] font-display uppercase tracking-wider" onClick={handleBulkDelete}>Delete ({selected.size})</button>
              </div>
            );
          })()}
        </div>
      )}

      {loading ? (
        <div className="text-center py-12"><div className="inline-block w-6 h-6 border-2 border-accent border-t-transparent rounded-full animate-spin" /></div>
      ) : filtered.length === 0 ? (
        <p className="text-text-muted text-sm text-center py-12 italic">No meal entries</p>
      ) : (
        filtered.map((e) => (
          <div key={e.id} className={`card p-3 transition-colors ${selected.has(e.id) ? 'border-accent/40' : ''}`}>
            <div className="flex items-start gap-2">
              <input type="checkbox" checked={selected.has(e.id)} onChange={() => toggleSelect(e.id)} className="mt-1 w-4 h-4 rounded border-surface-600 accent-accent shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display font-bold text-sm text-text-primary">${e.amount?.toFixed(2)}</span>
                  <span className={`text-[9px] font-display font-bold px-2 py-0.5 rounded-full uppercase tracking-wider border ${e.exported ? 'bg-ok/15 text-ok border-ok/20' : 'bg-warn/15 text-warn border-warn/20'}`}>
                    {e.exported ? 'Exported' : 'Not Exported'}
                  </span>
                </div>
                <div className="flex items-center gap-2 mt-0.5 text-xs text-text-secondary">
                  <span>{fmtDate(e.date)}</span>
                  <span className={`text-[9px] font-display font-bold px-2 py-0.5 rounded-full border ${e.category === 'Breakfast' ? 'bg-warn/15 text-warn border-warn/20' : e.category === 'Dinner' ? 'bg-purple-500/15 text-purple-400 border-purple-500/20' : 'bg-accent/15 text-accent border-accent/20'}`}>
                    {e.category}
                  </span>
                </div>
                <InlineMerchantInput entryId={e.id} value={e.merchant || ''} onSave={(val) => handleInlineMerchantSave(e.id, val)} />
                {e.description && <p className="text-text-muted text-xs mt-1">{e.description}</p>}
                <HoursForDate date={e.date} />
                <div className="flex gap-3 mt-1 flex-wrap">
                  <button className="text-accent text-[11px] font-display" onClick={() => handleEdit(e)}>Edit</button>
                  <button className="text-danger text-[11px] font-display" onClick={() => handleDelete(e.id)}>Delete</button>
                  <button className="text-ok text-[11px] font-display" onClick={() => handleToggleExported(e.id, !e.exported)}>{e.exported ? 'Unmark' : 'Mark Exported'}</button>
                  <button className="text-purple-400 text-[11px] font-display ml-auto" onClick={(ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    navigator.clipboard.writeText(generateExpensifyPrompt(e));
                    ev.currentTarget.textContent = 'Copied!';
                    const t = ev.currentTarget;
                    setTimeout(() => { t.textContent = 'Expensify'; }, 1500);
                  }}>Expensify</button>
                </div>
              </div>
            </div>
          </div>
        ))
      )}

      {showImport && <WOImportModal type="meals" onSelect={handleWOImport} onClose={() => setShowImport(false)} />}
      <MealsModal />
    </div>
  );
}

// ============ Daily Summary Tab ============

// ============ Restaurant Manager ============


// ============ Missing Entries Checker ============

function MissingEntries({ onCreateMeals, onCreateMileage, refreshTrigger }) {
  const [mileage, setMileage] = useState([]);
  const [meals, setMeals] = useState([]);
  const [dismissed, setDismissed] = useState({ mileage: [], meals: [] });
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [creating, setCreating] = useState(null);

  useEffect(() => {
    async function load() {
      setLoading(true);
      const [milRes, mealRes, dismissedRes] = await Promise.all([
        fetch('/api/expenses/mileage').then(r => r.json()),
        fetch('/api/expenses/meals').then(r => r.json()),
        fetch('/api/expenses/dismissed-dates').then(r => r.json()),
      ]);
      setMileage(milRes.mileage || []);
      setMeals(mealRes.meals || []);
      setDismissed(dismissedRes || { mileage: [], meals: [] });
      setLoading(false);
    }
    load();
  }, [refreshTrigger]);

  async function handleDismiss(type, date) {
    await fetch('/api/expenses/dismissed-dates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, date }),
    });
    setDismissed(prev => ({
      ...prev,
      [type]: [...(prev[type] || []), date],
    }));
  }

  if (loading) return null;

  const mileageDates = new Set(mileage.map(m => m.date));
  const mealDates = new Set(meals.map(m => m.date));
  const dismissedMileage = new Set(dismissed.mileage || []);
  const dismissedMeals = new Set(dismissed.meals || []);

  // Days with meals but no mileage (exclude dismissed)
  const mealsNoMiles = [...mealDates].filter(d => !mileageDates.has(d) && !dismissedMileage.has(d)).sort();
  // Days with mileage but no meals (exclude dismissed)
  const milesNoMeals = [...mileageDates].filter(d => !mealDates.has(d) && !dismissedMeals.has(d)).sort();

  const totalMissing = mealsNoMiles.length + milesNoMeals.length;
  if (totalMissing === 0) return null;

  async function handleCreateMeals(date) {
    setCreating(date + '-meals');
    // Meal auto-generation removed for public release.
    setMeals(prev => [...prev, { date }]); // Quick update to remove from list
    setCreating(null);
    if (onCreateMeals) onCreateMeals();
  }

  async function handleCreateMileage(date) {
    // Pre-fill start and end as Home Base, leave stop empty for user
    if (onCreateMileage) onCreateMileage(date);
  }

  return (
    <div className="card p-3 bg-surface-800/60 border border-warn/20">
      <button className="w-full flex items-center justify-between" onClick={() => setExpanded(!expanded)}>
        <div className="flex items-center gap-2">
          <span className="text-warn text-xs">&#9888;</span>
          <span className="font-display font-bold text-xs text-warn">{totalMissing} Missing {totalMissing === 1 ? 'Entry' : 'Entries'}</span>
        </div>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className={`text-text-muted transition-transform ${expanded ? 'rotate-180' : ''}`}><path d="M3 4.5l3 3 3-3"/></svg>
      </button>

      {expanded && (
        <div className="mt-3 flex flex-col gap-3">
          {/* Days with meals but no mileage */}
          {mealsNoMiles.length > 0 && (
            <div>
              <span className="text-text-muted text-[10px] font-display uppercase tracking-wider block mb-1.5">Have meals, missing mileage ({mealsNoMiles.length})</span>
              <div className="flex flex-col gap-1 max-h-40 overflow-y-auto">
                {mealsNoMiles.map(date => (
                  <div key={date} className="flex items-center justify-between bg-surface-800/80 rounded-lg px-3 py-1.5">
                    <span className="text-text-secondary text-xs">{fmtDate(date)}</span>
                    <div className="flex gap-2">
                      <button className="text-text-muted text-[10px] font-display" onClick={() => handleDismiss('mileage', date)}>Dismiss</button>
                      <button className="text-accent text-[10px] font-display font-bold" onClick={() => handleCreateMileage(date)}>+ Add Mileage</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Days with mileage but no meals */}
          {milesNoMeals.length > 0 && (
            <div>
              <span className="text-text-muted text-[10px] font-display uppercase tracking-wider block mb-1.5">Have mileage, missing meals ({milesNoMeals.length})</span>
              <div className="flex flex-col gap-1 max-h-40 overflow-y-auto">
                {milesNoMeals.map(date => (
                  <div key={date} className="flex items-center justify-between bg-surface-800/80 rounded-lg px-3 py-1.5">
                    <span className="text-text-secondary text-xs">{fmtDate(date)}</span>
                    <div className="flex gap-2">
                      <button className="text-text-muted text-[10px] font-display" onClick={() => handleDismiss('meals', date)}>Dismiss</button>
                      <button className="text-accent text-[10px] font-display font-bold" disabled={creating === date + '-meals'} onClick={() => handleCreateMeals(date)}>{creating === date + '-meals' ? 'Creating...' : '+ Add 3 Meals'}</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ============ Exclude Date Picker (Calendar) ============

function ExcludeDatePicker({ excludeDates, setExcludeDates }) {
  const [expanded, setExpanded] = useState(false);
  const [viewMonth, setViewMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  function toggleDate(iso) {
    setExcludeDates(prev => prev.includes(iso) ? prev.filter(d => d !== iso) : [...prev, iso].sort());
  }

  function prevMonth() {
    setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1));
  }
  function nextMonth() {
    setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1));
  }

  const year = viewMonth.getFullYear();
  const month = viewMonth.getMonth();
  const monthName = viewMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const days = [];
  for (let i = 0; i < firstDay; i++) days.push(null);
  for (let d = 1; d <= daysInMonth; d++) days.push(d);

  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <span className="text-text-muted text-[11px] font-display uppercase tracking-wider">Exclude dates ({excludeDates.length})</span>
        <button className="text-accent text-[10px] font-display uppercase tracking-wider" onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Close' : 'Select Dates'}
        </button>
      </div>

      {excludeDates.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-2">
          {excludeDates.map(d => (
            <span key={d} className="bg-warn/15 text-warn text-[9px] font-display font-bold px-2 py-0.5 rounded-full border border-warn/20 flex items-center gap-1">
              {d}
              <button className="text-warn/60 hover:text-warn" onClick={() => toggleDate(d)}>x</button>
            </span>
          ))}
        </div>
      )}

      {expanded && (
        <div className="bg-surface-800 border border-surface-700 rounded-lg p-3">
          {/* Month nav */}
          <div className="flex items-center justify-between mb-2">
            <button className="text-text-muted hover:text-accent text-sm px-2" onClick={prevMonth}>&lt;</button>
            <span className="text-text-primary text-xs font-display font-bold">{monthName}</span>
            <button className="text-text-muted hover:text-accent text-sm px-2" onClick={nextMonth}>&gt;</button>
          </div>

          {/* Day headers */}
          <div className="grid grid-cols-7 gap-0.5 mb-1">
            {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(d => (
              <div key={d} className="text-center text-[9px] text-text-muted font-display font-bold">{d}</div>
            ))}
          </div>

          {/* Days grid */}
          <div className="grid grid-cols-7 gap-0.5">
            {days.map((day, i) => {
              if (day === null) return <div key={`e${i}`} />;
              const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
              const selected = excludeDates.includes(iso);
              const isWkend = new Date(year, month, day).getDay() === 0 || new Date(year, month, day).getDay() === 6;
              return (
                <button
                  key={iso}
                  className={`text-center text-[10px] py-1.5 rounded transition-colors ${
                    selected
                      ? 'bg-warn text-surface-900 font-bold'
                      : isWkend
                      ? 'text-text-muted/50 hover:bg-surface-700'
                      : 'text-text-secondary hover:bg-surface-700'
                  }`}
                  onClick={() => toggleDate(iso)}
                >
                  {day}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ============ Tolls Tab ============

function InternetBillsCard() {
  const [bills, setBills] = useState([]);
  const [fileName, setFileName] = useState('');
  const [fileBase64, setFileBase64] = useState(null);
  const [fileKind, setFileKind] = useState(null); // 'image' | 'pdf'
  const [fileMediaType, setFileMediaType] = useState(null);
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState(null);
  const [draft, setDraft] = useState(null); // { merchant, date, amount, dueDate? }
  const [saving, setSaving] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const fileRef = useRef(null);

  async function fetchBills() {
    try {
      const res = await fetch('/api/expenses/internet-bills', { credentials: 'same-origin' });
      const data = await res.json();
      setBills(data.bills || []);
    } catch (err) {
      console.error('Failed to load internet bills:', err);
    }
  }
  useEffect(() => { fetchBills(); }, []);

  function resetUpload() {
    setFileName('');
    setFileBase64(null);
    setFileKind(null);
    setFileMediaType(null);
    setDraft(null);
    setExtractError(null);
    if (fileRef.current) fileRef.current.value = '';
  }

  function handleFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    setFileName(file.name);
    setExtractError(null);
    setDraft(null);
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    setFileKind(isPdf ? 'pdf' : 'image');
    setFileMediaType(file.type || (isPdf ? 'application/pdf' : 'image/jpeg'));
    const reader = new FileReader();
    reader.onload = (ev) => setFileBase64(ev.target.result.split(',')[1]);
    reader.readAsDataURL(file);
  }

  async function handleExtract() {
    if (!fileBase64) return;
    setExtracting(true);
    setExtractError(null);
    try {
      const res = await fetch('/api/claude/extract-bill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ kind: fileKind, base64: fileBase64, mediaType: fileMediaType }),
      });
      const data = await res.json();
      if (!data.success) {
        setExtractError(data.message || data.error || 'Could not extract bill details.');
        return;
      }
      const ex = data.extracted;
      setDraft({
        merchant: ex.merchant || '',
        date: ex.date || todayISO(),
        amount: typeof ex.amount === 'number' ? ex.amount : 0,
        dueDate: !!ex.dueDate,
      });
    } catch (err) {
      setExtractError(err.message);
    } finally {
      setExtracting(false);
    }
  }

  async function handleSave() {
    if (!draft || !draft.date) return;
    setSaving(true);
    try {
      await fetch('/api/expenses/internet-bills', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          merchant: draft.merchant,
          date: draft.date,
          amount: Number(draft.amount) || 0,
        }),
      });
      await fetchBills();
      resetUpload();
    } catch (err) {
      alert('Save failed: ' + err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id) {
    if (!window.confirm('Delete this bill from history?')) return;
    try {
      await fetch(`/api/expenses/internet-bills/${id}`, { method: 'DELETE', credentials: 'same-origin' });
      fetchBills();
    } catch (err) {
      alert('Delete failed: ' + err.message);
    }
  }

  function daysSince(isoDate) {
    if (!isoDate) return null;
    const d = new Date(isoDate + 'T00:00:00');
    return Math.floor((Date.now() - d.getTime()) / 86400000);
  }

  const latest = bills[0];
  const days = latest ? daysSince(latest.date) : null;
  const overdue = days != null && days > 30;

  return (
    <div className="card p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-display font-bold text-sm text-text-primary">Internet Bill</h3>
        {bills.length > 0 && (
          <button
            className="text-text-muted text-[10px] font-display uppercase tracking-wider hover:text-text-primary"
            onClick={() => setShowHistory((v) => !v)}
          >
            {showHistory ? 'Hide' : `History (${bills.length})`}
          </button>
        )}
      </div>

      {/* Last submitted */}
      {latest ? (
        <div className="mb-3">
          <div className="text-text-muted text-[10px] font-display uppercase tracking-wider">Last submitted</div>
          <div className="text-text-primary text-sm mt-1">
            {fmtDate(latest.date)}
            {latest.merchant ? ` · ${latest.merchant}` : ''}
            {latest.amount ? ` · $${latest.amount.toFixed(2)}` : ''}
          </div>
          <div className={`text-xs mt-1 ${overdue ? 'text-warn font-semibold' : 'text-text-muted'}`}>
            {days === 0 ? 'Today' : days === 1 ? '1 day ago' : `${days} days ago`}
            {overdue ? ' — overdue' : ''}
          </div>
        </div>
      ) : (
        <p className="text-text-muted text-xs italic mb-3">No bills logged yet.</p>
      )}

      {/* Upload + extract + edit */}
      {!draft ? (
        <>
          <input
            ref={fileRef}
            type="file"
            accept=".pdf,image/*"
            onChange={handleFile}
            className="hidden"
          />
          {!fileBase64 ? (
            <button
              className="btn-ghost w-full py-3 flex items-center justify-center gap-2"
              onClick={() => fileRef.current?.click()}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M8 10V2M4 6l4-4 4 4M2 13h12"/></svg>
              Upload Bill (PDF or Image)
            </button>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="text-text-secondary text-xs truncate">{fileName}</div>
              <div className="flex gap-2">
                <button
                  className="btn-primary flex-1 py-2 text-sm"
                  onClick={handleExtract}
                  disabled={extracting}
                >
                  {extracting ? 'Extracting...' : 'Extract Bill Details'}
                </button>
                <button className="btn-ghost py-2 px-3 text-sm" onClick={resetUpload}>
                  Cancel
                </button>
              </div>
              {extractError && <p className="text-warn text-xs">{extractError}</p>}
            </div>
          )}
        </>
      ) : (
        <div className="flex flex-col gap-2 border border-accent/20 rounded-lg p-3 bg-accent/5">
          <p className="text-accent text-[10px] font-display uppercase tracking-wider">Review & save</p>
          <label className="text-text-muted text-[10px] font-display uppercase tracking-wider">Merchant</label>
          <input
            className="field-input"
            value={draft.merchant}
            onChange={(e) => setDraft({ ...draft, merchant: e.target.value })}
            placeholder="e.g. Spectrum"
          />
          <label className="text-text-muted text-[10px] font-display uppercase tracking-wider">
            Date {draft.dueDate ? '(extracted as due date)' : ''}
          </label>
          <input
            type="date"
            className="field-input"
            value={draft.date}
            onChange={(e) => setDraft({ ...draft, date: e.target.value })}
          />
          <label className="text-text-muted text-[10px] font-display uppercase tracking-wider">Amount</label>
          <input
            type="number"
            step="0.01"
            className="field-input"
            value={draft.amount}
            onChange={(e) => setDraft({ ...draft, amount: e.target.value })}
          />
          <div className="flex gap-2 mt-2">
            <button className="btn-primary flex-1 py-2 text-sm" onClick={handleSave} disabled={saving}>
              {saving ? 'Saving...' : 'Save to History'}
            </button>
            <button className="btn-ghost py-2 px-3 text-sm" onClick={resetUpload}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* History */}
      {showHistory && bills.length > 0 && (
        <div className="mt-3 border-t border-surface-700/50 pt-3 flex flex-col gap-1">
          {bills.map((b) => (
            <div
              key={b.id}
              className="flex items-center justify-between py-1.5 text-sm"
            >
              <div className="flex-1 min-w-0">
                <div className="text-text-primary truncate">
                  {b.merchant || '—'}
                  {b.amount ? <span className="text-text-secondary"> · ${b.amount.toFixed(2)}</span> : null}
                </div>
                <div className="text-text-muted text-xs">{fmtDate(b.date)}</div>
              </div>
              <button
                className="text-warn text-[10px] font-display uppercase tracking-wider hover:text-warn/80"
                onClick={() => handleDelete(b.id)}
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TollsTab() {
  const [processing, setProcessing] = useState(false);
  const [result, setResult] = useState(null);
  const [removePlate, setRemovePlate] = useState(true);
  const [plateNumber, setPlateNumber] = useState('XXXXXXX');
  const [removeWeekends, setRemoveWeekends] = useState(true);
  const [excludeDates, setExcludeDates] = useState([]);
  const fileRef = useRef(null);
  const [fileName, setFileName] = useState('');
  const [fileBase64, setFileBase64] = useState(null);
  const [history, setHistory] = useState([]);
  const [expandedId, setExpandedId] = useState(null);

  async function fetchHistory() {
    try {
      const res = await fetch('/api/tolls/history', { credentials: 'same-origin' });
      const data = await res.json();
      setHistory(data.history || []);
    } catch (err) {
      console.error('Failed to load toll history:', err);
    }
  }

  useEffect(() => { fetchHistory(); }, []);

  async function handleDeleteHistory(id) {
    if (!window.confirm('Delete this report from history?')) return;
    try {
      await fetch(`/api/tolls/history/${id}`, { method: 'DELETE', credentials: 'same-origin' });
      fetchHistory();
    } catch (err) {
      alert('Error: ' + err.message);
    }
  }

  function handleFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    setFileName(file.name);
    setResult(null);
    const reader = new FileReader();
    reader.onload = (ev) => {
      const base64 = ev.target.result.split(',')[1];
      setFileBase64(base64);
    };
    reader.readAsDataURL(file);
  }

  async function handleProcess() {
    if (!fileBase64) return;
    setProcessing(true);
    try {
      const res = await fetch('/api/tolls/filter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          pdfBase64: fileBase64,
          fileName,
          removePlate: removePlate ? plateNumber : null,
          removeWeekends,
          excludeDates,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setResult(data);
      fetchHistory();
    } catch (err) {
      alert('Error: ' + err.message);
    }
    setProcessing(false);
  }

  function handleDownload() {
    if (!result?.pdfBase64) return;
    const bytes = Uint8Array.from(atob(result.pdfBase64), c => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Tolls_Filtered_${todayISO()}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-col gap-4">
      <InternetBillsCard />

      {/* Upload */}
      <div className="card p-4">
        <h3 className="font-display font-bold text-sm text-text-primary mb-3">Upload Toll Statement</h3>
        <input ref={fileRef} type="file" accept=".pdf" onChange={handleFile} className="hidden" />
        <button className="btn-ghost w-full py-3 flex items-center justify-center gap-2" onClick={() => fileRef.current?.click()}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M8 10V2M4 6l4-4 4 4M2 13h12"/></svg>
          {fileName || 'Upload Toll Roads PDF'}
        </button>
      </div>

      {/* Filters */}
      <div className="card p-4">
        <h3 className="font-display font-bold text-sm text-text-primary mb-3">Filters</h3>
        <div className="flex flex-col gap-3">
          {/* Remove plate */}
          <div className="flex items-center justify-between">
            <div>
              <span className="text-text-primary text-xs font-display font-medium">Remove license plate</span>
              {removePlate && (
                <input type="text" value={plateNumber} onChange={(e) => setPlateNumber(e.target.value.toUpperCase())} className="ml-2 bg-surface-700 border border-surface-600 rounded px-2 py-0.5 text-xs text-text-primary w-24 inline-block" />
              )}
            </div>
            <button className={`w-10 h-5 rounded-full transition-colors ${removePlate ? 'bg-accent' : 'bg-surface-600'}`} onClick={() => setRemovePlate(!removePlate)}>
              <div className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${removePlate ? 'translate-x-5' : 'translate-x-0.5'}`} />
            </button>
          </div>

          {/* Remove weekends */}
          <div className="flex items-center justify-between">
            <span className="text-text-primary text-xs font-display font-medium">Remove weekends</span>
            <button className={`w-10 h-5 rounded-full transition-colors ${removeWeekends ? 'bg-accent' : 'bg-surface-600'}`} onClick={() => setRemoveWeekends(!removeWeekends)}>
              <div className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${removeWeekends ? 'translate-x-5' : 'translate-x-0.5'}`} />
            </button>
          </div>

          {/* Exclude dates */}
          <ExcludeDatePicker excludeDates={excludeDates} setExcludeDates={setExcludeDates} />
        </div>
      </div>

      {/* Process button */}
      <button className="btn-primary py-3 w-full" onClick={handleProcess} disabled={!fileBase64 || processing}>
        {processing ? (
          <span className="flex items-center justify-center gap-2">
            <span className="w-4 h-4 border-2 border-surface-950 border-t-transparent rounded-full animate-spin" />
            Processing...
          </span>
        ) : 'Process & Filter'}
      </button>

      {/* Results */}
      {result && (
        <div className="flex flex-col gap-3">
          {/* Summary */}
          <div className="card p-4">
            <h3 className="font-display font-bold text-sm text-text-primary mb-2">Results</h3>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="bg-surface-800 rounded-lg p-2">
                <div className="text-text-muted text-[9px] font-display uppercase">Original</div>
                <div className="text-text-primary text-sm font-bold">{result.summary.originalEntries}</div>
                <div className="text-text-muted text-[10px]">${result.summary.originalTotal}</div>
              </div>
              <div className="bg-warn/10 border border-warn/20 rounded-lg p-2">
                <div className="text-warn text-[9px] font-display uppercase">Removed</div>
                <div className="text-warn text-sm font-bold">{result.summary.removedEntries}</div>
                <div className="text-warn/80 text-[10px]">${result.summary.removedTotal}</div>
              </div>
              <div className="bg-ok/10 border border-ok/20 rounded-lg p-2">
                <div className="text-ok text-[9px] font-display uppercase">Remaining</div>
                <div className="text-ok text-sm font-bold">{result.summary.keptEntries}</div>
                <div className="text-ok/80 text-[10px]">${result.summary.filteredTotal}</div>
              </div>
            </div>
          </div>

          {/* Removed entries */}
          {result.removed.length > 0 && (
            <div className="card p-4">
              <h3 className="font-display font-bold text-xs text-warn mb-2">Removed Entries ({result.removed.length})</h3>
              <div className="max-h-40 overflow-y-auto flex flex-col gap-1">
                {result.removed.map((r, i) => (
                  <div key={i} className="flex items-center justify-between text-[10px] font-display bg-warn/5 rounded px-2 py-1">
                    <span className="text-text-secondary">{r.date} {r.time}</span>
                    <span className="text-text-muted truncate mx-2 flex-1">{r.location}</span>
                    <span className="text-warn shrink-0">${r.amount.toFixed(2)}</span>
                    <span className="text-warn/70 text-[9px] ml-2 shrink-0">{r.reason}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Download */}
          <button className="btn-primary py-3 w-full bg-ok hover:bg-ok/90 flex items-center justify-center gap-2" onClick={handleDownload}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M8 2v9M4 8l4 4 4-4M2 13h12"/></svg>
            Download Filtered PDF
          </button>
        </div>
      )}

      {/* Previous Reports */}
      {history.length > 0 && (
        <div className="card p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-display font-bold text-sm text-text-primary">Previous Reports ({history.length})</h3>
          </div>
          <div className="flex flex-col gap-2">
            {history.map((h, idx) => {
              const label = idx === 0 ? 'Most recent' : idx === 1 ? 'Previous report' : idx === 2 ? 'Report before that' : `${idx + 1} reports ago`;
              const processedAt = new Date(h.createdAt);
              const dateStr = processedAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
              const timeStr = processedAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
              const isOpen = expandedId === h.id;
              return (
                <div key={h.id} className="bg-surface-800 rounded-lg border border-surface-700 overflow-hidden">
                  <button
                    className="w-full p-3 text-left hover:bg-surface-700/50 transition-colors"
                    onClick={() => setExpandedId(isOpen ? null : h.id)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-[9px] font-display font-bold uppercase tracking-wider text-accent">{label}</span>
                          <span className="text-text-muted text-[10px]">{dateStr} {timeStr}</span>
                        </div>
                        <div className="text-text-primary text-xs font-display font-medium truncate">{h.fileName}</div>
                        {h.period && (
                          <div className="text-text-muted text-[10px] mt-0.5">Statement: {h.period}</div>
                        )}
                        {h.lastKeptDate && (
                          <div className="mt-1.5 flex items-center gap-1.5">
                            <span className="text-[9px] font-display uppercase tracking-wider text-text-muted">Last kept date</span>
                            <span className="bg-accent/15 border border-accent/30 text-accent text-[11px] font-display font-bold rounded px-2 py-0.5">
                              {new Date(h.lastKeptDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                            </span>
                          </div>
                        )}
                        <div className="flex items-center gap-3 mt-1.5 text-[10px]">
                          <span className="text-warn">{h.summary.removedEntries} removed (${h.summary.removedTotal})</span>
                          <span className="text-ok">{h.summary.keptEntries} kept (${h.summary.filteredTotal})</span>
                        </div>
                      </div>
                      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className={`text-text-muted shrink-0 mt-1 transition-transform ${isOpen ? 'rotate-180' : ''}`}><path d="M4 6l4 4 4-4"/></svg>
                    </div>
                  </button>
                  {isOpen && (
                    <div className="px-3 pb-3 border-t border-surface-700 pt-2 flex flex-col gap-2">
                      {/* Kept date range */}
                      {(h.firstKeptDate || h.lastKeptDate) && (
                        <div>
                          <div className="text-text-muted text-[9px] font-display uppercase tracking-wider mb-1">Kept Date Range</div>
                          <div className="text-text-secondary text-[11px] font-display">
                            {h.firstKeptDate && new Date(h.firstKeptDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                            {' → '}
                            {h.lastKeptDate && new Date(h.lastKeptDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                          </div>
                        </div>
                      )}
                      {/* Filters applied */}
                      <div>
                        <div className="text-text-muted text-[9px] font-display uppercase tracking-wider mb-1">Filters Applied</div>
                        <div className="flex flex-wrap gap-1">
                          {h.filters.removePlate && (
                            <span className="bg-surface-700 text-text-secondary text-[10px] rounded px-2 py-0.5">Plate: {h.filters.removePlate}</span>
                          )}
                          {h.filters.removeWeekends && (
                            <span className="bg-surface-700 text-text-secondary text-[10px] rounded px-2 py-0.5">Weekends</span>
                          )}
                          {(h.filters.excludeDates || []).length > 0 && (
                            <span className="bg-surface-700 text-text-secondary text-[10px] rounded px-2 py-0.5">{h.filters.excludeDates.length} manual date(s)</span>
                          )}
                          {!h.filters.removePlate && !h.filters.removeWeekends && (h.filters.excludeDates || []).length === 0 && (
                            <span className="text-text-muted text-[10px]">None</span>
                          )}
                        </div>
                      </div>

                      {/* Removed dates */}
                      {h.removedDates && h.removedDates.length > 0 && (
                        <div>
                          <div className="text-text-muted text-[9px] font-display uppercase tracking-wider mb-1">Dates Removed ({h.removedDates.length})</div>
                          <div className="flex flex-wrap gap-1">
                            {h.removedDates.map((d) => (
                              <span key={d} className="bg-warn/10 border border-warn/20 text-warn text-[10px] rounded px-2 py-0.5">{d}</span>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Manual exclude dates */}
                      {(h.filters.excludeDates || []).length > 0 && (
                        <div>
                          <div className="text-text-muted text-[9px] font-display uppercase tracking-wider mb-1">Manually Excluded Dates</div>
                          <div className="flex flex-wrap gap-1">
                            {h.filters.excludeDates.map((d) => (
                              <span key={d} className="bg-surface-700 text-text-secondary text-[10px] rounded px-2 py-0.5">{d}</span>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-3 gap-1.5 text-center mt-1">
                        <div className="bg-surface-900 rounded p-1.5">
                          <div className="text-text-muted text-[8px] font-display uppercase">Original</div>
                          <div className="text-text-primary text-xs font-bold">{h.summary.originalEntries}</div>
                          <div className="text-text-muted text-[9px]">${h.summary.originalTotal}</div>
                        </div>
                        <div className="bg-warn/10 rounded p-1.5">
                          <div className="text-warn text-[8px] font-display uppercase">Removed</div>
                          <div className="text-warn text-xs font-bold">{h.summary.removedEntries}</div>
                          <div className="text-warn/80 text-[9px]">${h.summary.removedTotal}</div>
                        </div>
                        <div className="bg-ok/10 rounded p-1.5">
                          <div className="text-ok text-[8px] font-display uppercase">Kept</div>
                          <div className="text-ok text-xs font-bold">{h.summary.keptEntries}</div>
                          <div className="text-ok/80 text-[9px]">${h.summary.filteredTotal}</div>
                        </div>
                      </div>

                      <button
                        className="text-warn text-[10px] font-display uppercase tracking-wider hover:text-warn/80 self-end mt-1"
                        onClick={() => handleDeleteHistory(h.id)}
                      >
                        Delete from history
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function hoursFromHHMM(timeFrom, timeTo) {
  if (!timeFrom || !timeTo) return 0;
  const [sh, sm] = timeFrom.split(':').map(Number);
  const [eh, em] = timeTo.split(':').map(Number);
  if ([sh, sm, eh, em].some((n) => isNaN(n))) return 0;
  const diff = (eh * 60 + em) - (sh * 60 + sm);
  return diff > 0 ? diff / 60 : 0;
}

function isoToLocalDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isoToLocalHHMM(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function hoursBetweenISO(startIso, endIso) {
  if (!startIso || !endIso) return 0;
  const s = new Date(startIso).getTime();
  const e = new Date(endIso).getTime();
  if (isNaN(s) || isNaN(e) || e <= s) return 0;
  return (e - s) / (1000 * 60 * 60);
}

function fmt12Time(time24) {
  if (!time24) return '--';
  const [h, m] = time24.split(':').map(Number);
  if (isNaN(h) || isNaN(m)) return time24;
  const period = h >= 12 ? 'PM' : 'AM';
  const hr = h % 12 || 12;
  return `${hr}:${String(m).padStart(2, '0')} ${period}`;
}

// ============ ADP Timecard Export ============

function ADPTab() {
  const todayISO = new Date().toISOString().split('T')[0];
  const [period, setPeriod] = useState(() => getPayPeriodForDate(todayISO));
  const [jobs, setJobs] = useState({ drafts: {}, history: [] });
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(null); // 'text' | 'prompt' | null
  const [exportedDates, setExportedDates] = useState([]); // ISO dates already exported (server-persisted)
  const [selectedDates, setSelectedDates] = useState(() => new Set()); // ISO dates included in export
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch('/api/jobs')
      .then((r) => r.json())
      .then((res) => {
        if (cancelled) return;
        setJobs({ drafts: res.drafts || {}, history: res.history || [] });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  // Load the set of days already marked as exported (persisted server-side).
  useEffect(() => {
    let cancelled = false;
    fetch('/api/expenses/adp-exported')
      .then((r) => r.json())
      .then((res) => { if (!cancelled) setExportedDates(res.dates || []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const report = buildAdpExport({ drafts: jobs.drafts, history: jobs.history, period });
  const daysWithRows = report.days.filter((d) => d.rows.length > 0);
  const dayWithRowsKey = daysWithRows.map((d) => d.date).join(',');

  // Default to "all days with hours" whenever the period (or its data) changes.
  // Manual checkbox toggles and Mark-exported don't change dayWithRowsKey, so a
  // user's hand-picked selection survives until they switch periods.
  useEffect(() => {
    setSelectedDates(new Set(daysWithRows.map((d) => d.date)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period.start, dayWithRowsKey]);

  const exportedSet = new Set(exportedDates);
  const filteredReport = filterReportToDates(report, selectedDates);
  const selectedCount = daysWithRows.filter((d) => selectedDates.has(d.date)).length;
  const hasSelection = selectedCount > 0;

  function selectAll() { setSelectedDates(new Set(daysWithRows.map((d) => d.date))); }
  function selectWeek(part) {
    const slice = part === 1 ? report.days.slice(0, 7) : report.days.slice(7);
    setSelectedDates(new Set(slice.filter((d) => d.rows.length > 0).map((d) => d.date)));
  }
  function selectUnexported() {
    setSelectedDates(new Set(daysWithRows.filter((d) => !exportedSet.has(d.date)).map((d) => d.date)));
  }
  function clearSelection() { setSelectedDates(new Set()); }
  function toggleDay(date) {
    setSelectedDates((prev) => {
      const next = new Set(prev);
      if (next.has(date)) next.delete(date); else next.add(date);
      return next;
    });
  }

  async function toggleExported(date) {
    const isExported = exportedSet.has(date);
    setExportedDates((prev) => isExported ? prev.filter((d) => d !== date) : [...prev, date]); // optimistic
    try {
      await fetch('/api/expenses/adp-exported', {
        method: isExported ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date }),
      });
    } catch {
      setExportedDates((prev) => isExported ? [...prev, date] : prev.filter((d) => d !== date)); // revert
    }
  }

  // Re-pull every work order that has hours in this pay period straight from
  // Salesforce, without opening each one. Uses the same merge/guard as the WO
  // view, so a failed fetch never wipes hours and other-tech entries (mine:false)
  // are kept tagged — ADP still excludes them from totals.
  async function syncFromSalesforce() {
    if (syncing) return;
    setSyncing(true);
    setSyncMsg(null);

    const inPeriod = (rec) =>
      (rec?.timesheetEntries || []).some((e) => e.date && e.date >= period.start && e.date <= period.end);
    const targets = [];
    for (const [woNum, d] of Object.entries(jobs.drafts || {})) {
      if (d?.sfRecordId && inPeriod(d)) targets.push({ kind: 'draft', key: woNum, rec: d });
    }
    for (const h of (jobs.history || [])) {
      if (h?.sfRecordId && inPeriod(h)) targets.push({ kind: 'history', key: h.workOrderNumber, rec: h });
    }

    let reached = 0, unreachable = 0, otherTech = 0;
    for (const t of targets) {
      try {
        const tsResult = await fetchTimesheetResult(sf, t.rec.sfRecordId);
        const { patch, stats } = buildWorkOrderSyncPatch({
          existingTimesheet: t.rec.timesheetEntries,
          existingNotes: [],
          tsResult,
          notesResult: { ok: false, notes: [] }, // ADP sync touches timesheet only
        });
        if (tsResult.ok) { reached++; otherTech += stats.otherTechExcluded; } else { unreachable++; }
        if (patch.timesheetEntries) {
          const updated = { ...t.rec, timesheetEntries: patch.timesheetEntries };
          if (t.kind === 'draft') await jobsApi.saveDraft(t.key, updated);
          else await jobsApi.saveHistory(t.key, updated);
        }
      } catch {
        unreachable++;
      }
    }

    // Refresh the timecard from the now-updated store.
    try {
      const res = await fetch('/api/jobs').then((r) => r.json());
      setJobs({ drafts: res.drafts || {}, history: res.history || [] });
    } catch { /* keep current view */ }

    setSyncing(false);
    if (targets.length === 0) {
      setSyncMsg('No work orders with hours in this period to sync.');
    } else {
      const parts = [`Synced ${reached} WO${reached === 1 ? '' : 's'} from Salesforce`];
      if (otherTech > 0) parts.push(`skipped ${otherTech} other-tech entr${otherTech === 1 ? 'y' : 'ies'}`);
      if (unreachable > 0) parts.push(`${unreachable} couldn't be reached (kept as-is)`);
      setSyncMsg(parts.join(' · '));
    }
  }

  function copyText() {
    navigator.clipboard.writeText(formatAdpAsText(filteredReport));
    setCopied('text');
    setTimeout(() => setCopied(null), 1500);
  }

  function copyPrompt() {
    navigator.clipboard.writeText(generateAdpExpensifyPrompt(filteredReport));
    setCopied('prompt');
    setTimeout(() => setCopied(null), 1500);
  }

  function downloadCSV() {
    const csv = formatAdpAsCSV(filteredReport);
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `adp_timecard_${period.start}_to_${period.end}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function fmt12(min) {
    const h = Math.floor(min / 60) % 24;
    const m = min % 60;
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 || 12;
    return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${ampm}`;
  }
  function hrs(min) { return (min / 60).toFixed(2); }
  function dayLabel(dateStr) {
    const [y, mo, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, mo - 1, d);
    const wk = dt.toLocaleDateString('en-US', { weekday: 'short' });
    return `${wk} ${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Pay period selector */}
      <div className="flex items-center justify-between bg-surface-800 rounded-lg p-2 gap-2">
        <button
          className="btn-ghost text-xs px-3 py-1.5"
          onClick={() => setPeriod((p) => shiftPayPeriod(p, -1))}
        >
          ← Previous
        </button>
        <div className="flex flex-col items-center">
          <span className="text-text-muted text-[9px] font-display uppercase tracking-wider">Pay Period</span>
          <span className="text-text-primary text-sm font-display font-bold">{formatPayPeriodLabel(period)}</span>
        </div>
        <button
          className="btn-ghost text-xs px-3 py-1.5"
          onClick={() => setPeriod((p) => shiftPayPeriod(p, 1))}
        >
          Next →
        </button>
      </div>
      {period.start !== getPayPeriodForDate(todayISO).start && (
        <button
          className="btn-ghost text-[10px] py-1 -mt-2 text-accent"
          onClick={() => setPeriod(getPayPeriodForDate(todayISO))}
        >
          Jump to current period
        </button>
      )}

      {/* Sync from Salesforce — refresh this period's hours without opening each WO */}
      <div className="flex flex-col gap-1">
        <button
          className="btn-ghost py-2 text-xs flex items-center justify-center gap-2 border border-surface-700"
          onClick={syncFromSalesforce}
          disabled={loading || syncing}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={syncing ? 'animate-spin' : ''}>
            <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" />
            <path d="M13.5 2v3h-3" />
          </svg>
          {syncing ? 'Syncing from Salesforce…' : 'Sync from Salesforce'}
        </button>
        {syncMsg && <span className="text-text-muted text-[10px] font-display text-center">{syncMsg}</span>}
      </div>

      {/* Day selection controls */}
      {!loading && daysWithRows.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { label: 'All', fn: selectAll },
              { label: 'Week 1', fn: () => selectWeek(1) },
              { label: 'Week 2', fn: () => selectWeek(2) },
              { label: 'Unexported', fn: selectUnexported },
              { label: 'Clear', fn: clearSelection },
            ].map((p) => (
              <button
                key={p.label}
                onClick={p.fn}
                className="text-[10px] font-display px-2.5 py-1 rounded-full border border-surface-700 text-text-secondary hover:border-accent/60 hover:text-text-primary transition-colors"
              >
                {p.label}
              </button>
            ))}
          </div>
          <span className="text-text-muted text-[10px] font-display">
            Exporting <span className="text-text-primary font-semibold">{selectedCount}</span> of {daysWithRows.length} day{daysWithRows.length === 1 ? '' : 's'} · {hrs(filteredReport.totalMin)}h
          </span>
        </div>
      )}

      {/* Action buttons */}
      <div className="flex gap-2">
        <button
          className="btn-primary py-2.5 flex-1 text-xs"
          onClick={copyPrompt}
          disabled={loading || !hasSelection}
        >
          {copied === 'prompt' ? 'Copied!' : 'Copy Claude Prompt'}
        </button>
        <button
          className="btn-secondary py-2.5 px-4 text-xs"
          onClick={copyText}
          disabled={loading || !hasSelection}
        >
          {copied === 'text' ? 'Copied!' : 'Copy Text'}
        </button>
        <button
          className="btn-ghost py-2.5 px-3 text-xs"
          onClick={downloadCSV}
          disabled={loading || !hasSelection}
          title="Download CSV"
        >
          CSV
        </button>
      </div>

      {/* Totals */}
      <div className="grid grid-cols-3 gap-2">
        <div className="card p-3 text-center">
          <div className="text-text-muted text-[9px] font-display uppercase tracking-wider">Week 1</div>
          <div className="text-text-primary text-xl font-display font-bold tabular-nums">{hrs(report.week1Min)}h</div>
        </div>
        <div className="card p-3 text-center">
          <div className="text-text-muted text-[9px] font-display uppercase tracking-wider">Week 2</div>
          <div className="text-text-primary text-xl font-display font-bold tabular-nums">{hrs(report.week2Min)}h</div>
        </div>
        <div className="card p-3 text-center bg-accent/5 border-accent/20">
          <div className="text-accent text-[9px] font-display uppercase tracking-wider">Pay Period</div>
          <div className="text-accent text-xl font-display font-bold tabular-nums">{hrs(report.totalMin)}h</div>
        </div>
      </div>

      {/* Per-day breakdown */}
      {loading ? (
        <p className="text-text-muted text-sm text-center py-8">Loading…</p>
      ) : daysWithRows.length === 0 ? (
        <div className="text-center py-12 text-text-muted">
          <p className="font-display font-medium text-sm tracking-wide">No timesheet entries in this pay period</p>
          <p className="text-xs mt-2">Add timesheet entries to a work order, then check back here.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {report.days.map((day, i) => {
            const isWeek2Start = i === 7;
            return (
              <React.Fragment key={day.date}>
                {isWeek2Start && <div className="text-text-muted text-[9px] font-display uppercase tracking-[0.15em] mt-3 mb-1">Week 2</div>}
                {i === 0 && <div className="text-text-muted text-[9px] font-display uppercase tracking-[0.15em] mb-1">Week 1</div>}
                <div className={`card p-3 ${day.rows.length === 0 ? 'opacity-50' : (selectedDates.has(day.date) ? '' : 'opacity-60')}`}>
                  <div className="flex items-center justify-between gap-2">
                    {day.rows.length > 0 ? (
                      <label className="flex items-center gap-2 cursor-pointer min-w-0">
                        <input
                          type="checkbox"
                          checked={selectedDates.has(day.date)}
                          onChange={() => toggleDay(day.date)}
                          className="w-4 h-4 shrink-0 accent-accent"
                        />
                        <span className="text-text-primary text-sm font-display font-bold truncate">{dayLabel(day.date)}</span>
                      </label>
                    ) : (
                      <span className="text-text-primary text-sm font-display font-bold">{dayLabel(day.date)}</span>
                    )}
                    {day.rows.length > 0 ? (
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-accent text-sm font-display font-semibold tabular-nums">{hrs(day.totalMin)}h</span>
                        <button
                          onClick={() => toggleExported(day.date)}
                          className={`text-[9px] font-display px-2 py-1 rounded-full border transition-colors ${
                            exportedSet.has(day.date)
                              ? 'border-ok/50 text-ok bg-ok/10'
                              : 'border-surface-700 text-text-muted hover:border-accent/60 hover:text-text-secondary'
                          }`}
                        >
                          {exportedSet.has(day.date) ? 'Exported ✓' : 'Mark exported'}
                        </button>
                      </div>
                    ) : (
                      <span className="text-text-muted text-xs">—</span>
                    )}
                  </div>
                  {day.rows.length > 0 && (
                    <div className="mt-2 flex flex-col gap-1">
                      {day.rows.map((row, ri) => (
                        <div key={ri} className="flex items-center justify-between text-xs bg-surface-900 rounded px-2.5 py-1.5 border border-surface-700/50">
                          <span className="text-text-secondary font-display tabular-nums">
                            {fmt12(row.inMin)} – {fmt12(row.outMin)}
                          </span>
                          <span className="text-text-muted text-[11px] tabular-nums">{hrs(row.durationMin)}h</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </React.Fragment>
            );
          })}
        </div>
      )}

      {/* Help footer */}
      <div className="card p-3 bg-surface-800/50 border-surface-700">
        <p className="text-text-muted text-[10px] font-display leading-relaxed">
          Each day uses total work hours from SF, scheduled from the earliest start: 4.5h max before a 30-min break, with up to 5h allowed only as the last block. Manual SF gaps are not preserved (rows minimized — any day ≤ 13.5h fits in 3 rows). PTO / holidays are entered manually in ADP.
        </p>
        <p className="text-warn/80 text-[10px] font-display leading-relaxed mt-1.5">
          The Claude prompt only fills the timecard — it will NOT submit. You review and submit yourself.
        </p>
      </div>
    </div>
  );
}

function DailySummaryTab({ refreshTrigger }) {
  const [mileage, setMileage] = useState([]);
  const [meals, setMeals] = useState([]);
  const [timesheet, setTimesheet] = useState([]); // unified list: { date, timeFrom, timeTo, type, source, workOrderNumber? }
  const [loading, setLoading] = useState(true);
  const [sfFetchError, setSfFetchError] = useState(null);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const fetchData = useCallback(async () => {
    setLoading(true);
    setSfFetchError(null);
    try {
      const [milRes, mealRes, jobsRes] = await Promise.all([
        fetch('/api/expenses/mileage').then((r) => r.json()),
        fetch('/api/expenses/meals').then((r) => r.json()),
        fetch('/api/jobs').then((r) => r.json()),
      ]);
      const mileageList = milRes.mileage || [];
      const mealsList = mealRes.meals || [];
      setMileage(mileageList);
      setMeals(mealsList);

      // Collect local timesheet entries from drafts and history (exclude entries sourced from SF)
      const drafts = jobsRes.drafts || {};
      const history = jobsRes.history || [];
      const localEntries = [];
      const collect = (draft) => {
        if (!draft || !Array.isArray(draft.timesheetEntries)) return;
        for (const e of draft.timesheetEntries) {
          if (e.source === 'salesforce') continue;
          if (!e.date || !e.timeFrom || !e.timeTo) continue;
          localEntries.push({
            date: e.date,
            timeFrom: e.timeFrom,
            timeTo: e.timeTo,
            type: e.type || '',
            source: 'local',
            workOrderNumber: draft.workOrderNumber || '',
          });
        }
      };
      Object.values(drafts).forEach(collect);
      history.forEach(collect);

      // Decide SF date range — union of existing dates or fallback to last 90d
      const allDates = [
        ...mileageList.map((e) => e.date),
        ...mealsList.map((e) => e.date),
        ...localEntries.map((e) => e.date),
      ].filter(Boolean).sort();
      const today = new Date();
      const defaultTo = today.toISOString().split('T')[0];
      const defaultFromD = new Date(today);
      defaultFromD.setDate(today.getDate() - 90);
      const defaultFrom = defaultFromD.toISOString().split('T')[0];
      const fromParam = allDates[0] && allDates[0] < defaultFrom ? allDates[0] : defaultFrom;
      const toParam = allDates[allDates.length - 1] && allDates[allDates.length - 1] > defaultTo ? allDates[allDates.length - 1] : defaultTo;

      let sfEntries = [];
      try {
        const sfRes = await fetch(`/api/salesforce/timesheet/range?from=${fromParam}&to=${toParam}`).then((r) => r.json());
        if (sfRes.error) {
          setSfFetchError(sfRes.error);
        } else {
          sfEntries = (sfRes.entries || []).map((e) => ({
            date: isoToLocalDate(e.startTime),
            timeFrom: isoToLocalHHMM(e.startTime),
            timeTo: isoToLocalHHMM(e.endTime),
            startISO: e.startTime,
            endISO: e.endTime,
            type: e.type || '',
            source: 'salesforce',
            workOrderNumber: e.workOrderNumber || '',
          })).filter((e) => e.date && e.timeFrom && e.timeTo);
        }
      } catch (e) {
        console.warn('SF timesheet fetch failed:', e.message);
        setSfFetchError(e.message);
      }

      // Dedup: if a local entry matches an SF entry (date + timeFrom + timeTo), drop the local
      const sfKey = new Set(sfEntries.map((e) => `${e.date}|${e.timeFrom}|${e.timeTo}`));
      const dedupedLocal = localEntries.filter((e) => !sfKey.has(`${e.date}|${e.timeFrom}|${e.timeTo}`));

      setTimesheet([...sfEntries, ...dedupedLocal]);
    } catch (err) {
      console.error('Failed to load summary data:', err);
    }
    setLoading(false);
  }, []);

  useEffect(() => { fetchData(); }, [fetchData, refreshTrigger]);

  // Group by date
  const dateMap = {};
  for (const e of mileage) {
    const d = e.date || 'unknown';
    if (!dateMap[d]) dateMap[d] = { mileage: [], meals: [], timesheet: [] };
    dateMap[d].mileage.push(e);
  }
  for (const e of meals) {
    const d = e.date || 'unknown';
    if (!dateMap[d]) dateMap[d] = { mileage: [], meals: [], timesheet: [] };
    dateMap[d].meals.push(e);
  }
  for (const e of timesheet) {
    const d = e.date || 'unknown';
    if (!dateMap[d]) dateMap[d] = { mileage: [], meals: [], timesheet: [] };
    dateMap[d].timesheet.push(e);
  }

  // Filter by date range
  let dates = Object.keys(dateMap).filter((d) => d !== 'unknown').sort().reverse();
  if (startDate) dates = dates.filter((d) => d >= startDate);
  if (endDate) dates = dates.filter((d) => d <= endDate);

  // Per-date hours (used for pay calculations — OT is per-day, not per-range)
  const hoursByDate = {};
  for (const d of Object.keys(dateMap)) {
    hoursByDate[d] = dateMap[d].timesheet.reduce((s, e) => {
      return s + (e.startISO && e.endISO ? hoursBetweenISO(e.startISO, e.endISO) : hoursFromHHMM(e.timeFrom, e.timeTo));
    }, 0);
  }

  // Compute totals for filtered range
  const filteredMileage = dates.flatMap((d) => dateMap[d].mileage);
  const filteredMeals = dates.flatMap((d) => dateMap[d].meals);
  const totalMiles = filteredMileage.reduce((s, e) => s + (e.totalMiles || 0), 0);
  const totalMileageAmt = totalMiles * MILEAGE_RATE;
  const totalMealsAmt = filteredMeals.reduce((s, e) => s + (e.amount || 0), 0);
  const totalHours = dates.reduce((s, d) => s + (hoursByDate[d] || 0), 0);
  const totalPayAmt = dates.reduce((s, d) => s + calcGrossPay(hoursByDate[d] || 0), 0);

  // Weekly/monthly breakdown
  const now = new Date();
  const weekStart = new Date(now);
  weekStart.setDate(now.getDate() - now.getDay()); // Sunday
  const weekStartISO = weekStart.toISOString().split('T')[0];
  const monthStartISO = now.toISOString().split('T')[0].slice(0, 8) + '01';

  const weekMileage = mileage.filter((e) => e.date >= weekStartISO);
  const weekMeals = meals.filter((e) => e.date >= weekStartISO);
  const weekMilesTotal = weekMileage.reduce((s, e) => s + (e.totalMiles || 0), 0);
  const weekMealsTotal = weekMeals.reduce((s, e) => s + (e.amount || 0), 0);
  const weekPayTotal = Object.keys(hoursByDate)
    .filter((d) => d >= weekStartISO)
    .reduce((s, d) => s + calcGrossPay(hoursByDate[d] || 0), 0);

  const monthMileage = mileage.filter((e) => e.date >= monthStartISO);
  const monthMeals = meals.filter((e) => e.date >= monthStartISO);
  const monthMilesTotal = monthMileage.reduce((s, e) => s + (e.totalMiles || 0), 0);
  const monthMealsTotal = monthMeals.reduce((s, e) => s + (e.amount || 0), 0);
  const monthPayTotal = Object.keys(hoursByDate)
    .filter((d) => d >= monthStartISO)
    .reduce((s, d) => s + calcGrossPay(hoursByDate[d] || 0), 0);

  if (loading) {
    return <div className="text-center py-12"><div className="inline-block w-6 h-6 border-2 border-accent border-t-transparent rounded-full animate-spin" /></div>;
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Weekly / Monthly summary */}
      <div className="grid grid-cols-2 gap-3">
        <div className="card p-3">
          <span className="text-text-muted text-[10px] font-display uppercase tracking-wider block mb-1">This Week</span>
          <span className="text-text-primary font-display font-bold text-lg">${(weekMilesTotal * MILEAGE_RATE + weekMealsTotal + weekPayTotal).toFixed(2)}</span>
          <div className="flex gap-3 mt-1 text-[10px] text-text-muted font-display flex-wrap">
            <span>{weekMilesTotal.toFixed(1)} mi</span>
            <span>${weekMealsTotal.toFixed(2)} meals</span>
            <span className="text-ok">${weekPayTotal.toFixed(2)} pay</span>
          </div>
        </div>
        <div className="card p-3">
          <span className="text-text-muted text-[10px] font-display uppercase tracking-wider block mb-1">This Month</span>
          <span className="text-text-primary font-display font-bold text-lg">${(monthMilesTotal * MILEAGE_RATE + monthMealsTotal + monthPayTotal).toFixed(2)}</span>
          <div className="flex gap-3 mt-1 text-[10px] text-text-muted font-display flex-wrap">
            <span>{monthMilesTotal.toFixed(1)} mi</span>
            <span>${monthMealsTotal.toFixed(2)} meals</span>
            <span className="text-ok">${monthPayTotal.toFixed(2)} pay</span>
          </div>
        </div>
      </div>

      {/* Date range filter */}
      <div className="flex gap-2 items-end">
        <div className="flex-1">
          <span className="text-text-muted text-[10px] font-display uppercase tracking-wider block mb-1">From</span>
          <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="field-input text-xs" />
        </div>
        <div className="flex-1">
          <span className="text-text-muted text-[10px] font-display uppercase tracking-wider block mb-1">To</span>
          <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="field-input text-xs" />
        </div>
        {(startDate || endDate) && (
          <button className="text-text-muted text-[10px] font-display uppercase tracking-wider pb-2" onClick={() => { setStartDate(''); setEndDate(''); }}>Clear</button>
        )}
      </div>

      {/* Filtered range total */}
      {(startDate || endDate) && dates.length > 0 && (
        <div className="card p-3 border-accent/20 bg-accent/5">
          <div className="flex items-center justify-between">
            <span className="text-text-muted text-[10px] font-display uppercase tracking-wider">Filtered Total ({dates.length} {dates.length === 1 ? 'day' : 'days'})</span>
            <span className="text-text-primary font-display font-bold">${(totalMileageAmt + totalMealsAmt + totalPayAmt).toFixed(2)}</span>
          </div>
          <div className="flex gap-3 mt-1 text-[10px] text-text-muted font-display flex-wrap">
            <span>${totalMileageAmt.toFixed(2)} mileage</span>
            <span>${totalMealsAmt.toFixed(2)} meals</span>
            <span className="text-ok">${totalPayAmt.toFixed(2)} pay ({totalHours.toFixed(1)}h)</span>
          </div>
        </div>
      )}

      {sfFetchError && (
        <div className="bg-warn/10 border border-warn/20 rounded-lg p-2 text-[11px] font-display text-warn">
          Salesforce hours unavailable: {sfFetchError}
        </div>
      )}

      {/* Day cards */}
      {dates.length === 0 ? (
        <p className="text-text-muted text-sm text-center py-12 italic">No expense entries{startDate || endDate ? ' in this date range' : ''}</p>
      ) : (
        dates.map((date) => {
          const day = dateMap[date];
          const dayMilesMi = day.mileage.reduce((s, e) => s + (e.totalMiles || 0), 0);
          const dayMileageAmt = dayMilesMi * MILEAGE_RATE;
          const dayMealsAmt = day.meals.reduce((s, e) => s + (e.amount || 0), 0);
          const dayTs = (day.timesheet || []).slice().sort((a, b) => (a.timeFrom || '').localeCompare(b.timeFrom || ''));
          const dayHours = dayTs.reduce((s, e) => {
            return s + (e.startISO && e.endISO ? hoursBetweenISO(e.startISO, e.endISO) : hoursFromHHMM(e.timeFrom, e.timeTo));
          }, 0);
          const { base: dayBaseHours, ot: dayOtHours, dt: dayDtHours } = splitPayHours(dayHours);
          const dayPayAmt = calcGrossPay(dayHours);
          const dayTotal = dayMileageAmt + dayMealsAmt + dayPayAmt;
          const dateLabel = new Date(date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

          return (
            <div key={date} className="flex flex-col gap-3">
              {/* Date header */}
              <div className="flex items-center justify-between gap-2 mt-2">
                <h3 className="font-display font-bold text-sm text-text-primary">{dateLabel}</h3>
                <div className="flex items-center gap-2">
                  {dayHours > 0 && (
                    <span className="font-display font-bold text-xs text-accent bg-accent/10 border border-accent/20 px-2 py-0.5 rounded-full">{dayHours.toFixed(1)} hrs</span>
                  )}
                  <span className="font-display font-bold text-sm text-accent">${dayTotal.toFixed(2)}</span>
                </div>
              </div>

              {/* Hours column */}
              <div className="flex flex-col gap-2">
                <span className="text-text-muted text-[10px] font-display uppercase tracking-wider flex items-center justify-between gap-2 flex-wrap">
                  <span>Hours</span>
                  {dayTs.length > 0 && (
                    <span className="flex items-center gap-3">
                      <span className="text-ok font-bold">${dayPayAmt.toFixed(2)} pay</span>
                      <span className="text-accent font-bold">{dayHours.toFixed(2)} hrs</span>
                    </span>
                  )}
                </span>
                {dayTs.length > 0 && (dayOtHours > 0 || dayDtHours > 0) && (
                  <div className="card p-2 border-ok/20 bg-ok/5 text-[10px] font-display text-text-secondary flex items-center justify-between flex-wrap gap-2">
                    <span>Base {dayBaseHours.toFixed(2)}h × ${BASE_HOURLY_RATE.toFixed(2)}</span>
                    {dayOtHours > 0 && <span className="text-warn">OT {dayOtHours.toFixed(2)}h × ${OT_HOURLY_RATE.toFixed(2)}</span>}
                    {dayDtHours > 0 && <span className="text-danger">DT {dayDtHours.toFixed(2)}h × ${DT_HOURLY_RATE.toFixed(2)}</span>}
                  </div>
                )}
                {dayTs.length > 0 ? (
                  <div className="card p-3 flex flex-col gap-1.5">
                    {dayTs.map((e, i) => (
                      <div key={i} className="flex items-center justify-between gap-2 text-[11px]">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`text-[9px] font-display font-bold px-2 py-0.5 rounded-full uppercase tracking-wider border shrink-0 ${e.source === 'salesforce' ? 'bg-blue-500/15 text-blue-400 border-blue-500/30' : 'bg-surface-700 text-text-secondary border-surface-600'}`}>
                            {e.source === 'salesforce' ? 'SF' : 'Local'}
                          </span>
                          <span className="text-text-primary font-semibold truncate">{e.type || 'Entry'}</span>
                          {e.workOrderNumber && <span className="text-text-muted truncate">{e.workOrderNumber}</span>}
                        </div>
                        <span className="text-text-secondary font-display tracking-wider shrink-0">
                          {fmt12Time(e.timeFrom)} – {fmt12Time(e.timeTo)}
                          <span className="text-accent ml-2">{(e.startISO && e.endISO ? hoursBetweenISO(e.startISO, e.endISO) : hoursFromHHMM(e.timeFrom, e.timeTo)).toFixed(2)}h</span>
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="card p-3 flex items-center justify-center border-dashed border-surface-600">
                    <p className="text-text-muted text-xs italic">No timesheet entries</p>
                  </div>
                )}
              </div>

              {/* Two-column layout: stack on mobile, side-by-side on md+ */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Mileage column */}
                <div className="flex flex-col gap-2">
                  <span className="text-text-muted text-[10px] font-display uppercase tracking-wider flex items-center justify-between">
                    Mileage
                    {day.mileage.length > 0 && <span className="text-ok font-bold">${dayMileageAmt.toFixed(2)}</span>}
                  </span>
                  {day.mileage.length > 0 ? (
                    day.mileage.map((e) => (
                      <div key={e.id} className="card p-3">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <span className="font-display font-bold text-sm text-text-primary truncate">{e.description || 'No description'}</span>
                            <div className="flex items-center gap-2 shrink-0">
                              {e.multiDay && <span className="text-[9px] font-display font-bold px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-400 border border-purple-500/20 uppercase tracking-wider">Multi-day</span>}
                              <span className={`text-[9px] font-display font-bold px-2 py-0.5 rounded-full uppercase tracking-wider border ${e.exported ? 'bg-ok/15 text-ok border-ok/20' : 'bg-warn/15 text-warn border-warn/20'}`}>
                                {e.exported ? 'Exported' : 'Not Exported'}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center gap-3 text-[11px] text-text-muted font-display">
                            {e.totalMiles > 0 && <span className="text-text-primary font-semibold">{e.totalMiles} mi</span>}
                            {e.totalMiles > 0 && <span className="text-ok">${(e.totalMiles * MILEAGE_RATE).toFixed(2)}</span>}
                            <span>{e.stops?.length || 0} stop{(e.stops?.length || 0) !== 1 ? 's' : ''}</span>
                          </div>
                          {e.routeImageBase64 && (
                            <img src={`data:image/png;base64,${e.routeImageBase64}`} alt="Route map" className="mt-2 rounded-lg w-full h-24 object-cover border border-surface-700" />
                          )}
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="card p-4 flex items-center justify-center border-dashed border-surface-600">
                      <p className="text-text-muted text-xs italic">No mileage logged</p>
                    </div>
                  )}
                </div>

                {/* Meals column */}
                <div className="flex flex-col gap-2">
                  <span className="text-text-muted text-[10px] font-display uppercase tracking-wider flex items-center justify-between">
                    Meals
                    {day.meals.length > 0 && <span className="text-ok font-bold">${dayMealsAmt.toFixed(2)}</span>}
                  </span>
                  {day.meals.length > 0 ? (
                    day.meals.map((e) => (
                      <div key={e.id} className="card p-3">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-display font-bold text-sm text-text-primary">${e.amount?.toFixed(2)}</span>
                            <span className={`text-[9px] font-display font-bold px-2 py-0.5 rounded-full uppercase tracking-wider border ${e.exported ? 'bg-ok/15 text-ok border-ok/20' : 'bg-warn/15 text-warn border-warn/20'}`}>
                              {e.exported ? 'Exported' : 'Not Exported'}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 mt-0.5 text-xs text-text-secondary">
                            <span className={`text-[9px] font-display font-bold px-2 py-0.5 rounded-full border ${e.category === 'Breakfast' ? 'bg-warn/15 text-warn border-warn/20' : e.category === 'Dinner' ? 'bg-purple-500/15 text-purple-400 border-purple-500/20' : 'bg-accent/15 text-accent border-accent/20'}`}>
                              {e.category}
                            </span>
                            <span>{e.merchant || '—'}</span>
                          </div>
                          {e.description && <p className="text-text-muted text-xs mt-1">{e.description}</p>}
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="card p-4 flex items-center justify-center border-dashed border-surface-600">
                      <p className="text-text-muted text-xs italic">No meals logged</p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

// ============ Main Expenses Screen ============

export default function ExpensesScreen() {
  const { expenseImport, setExpenseImport, expensesFilter, setExpensesFilter, openWorkOrder, setActiveTab, setView, sfTimesheet, setSfTimesheet } = useApp();
  const [refreshingHours, setRefreshingHours] = useState(false);
  const [refreshError, setRefreshError] = useState(null);
  const [tab, setTab] = useState('mileage');
  const [exporting, setExporting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [mileageSelected, setMileageSelected] = useState(new Set());
  const [mealsSelected, setMealsSelected] = useState(new Set());
  const [combinedExportCopied, setCombinedExportCopied] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [pendingImport, setPendingImport] = useState(null);
  const [pendingMileageDate, setPendingMileageDate] = useState(null);
  const [pendingFilter, setPendingFilter] = useState(null);
  const [returnTo, setReturnTo] = useState(null);
  const { showConfirm, showAlert, ModalRenderer: ExpensesModal } = useModal();

  // Consume expense import from context (set after WO close)
  useEffect(() => {
    if (expenseImport) {
      console.log('[ExpensesScreen] consuming expenseImport:', JSON.stringify(expenseImport));
      setPendingImport(expenseImport);
      // Always bump refresh so tabs re-fetch when they mount
      if (expenseImport.meals?.autoCreated || expenseImport.mileage?.autoCreated) {
        setRefreshTrigger((t) => t + 1);
      }
      // Choose which tab to show first
      if (expenseImport.mileage) {
        setTab('mileage');
      } else if (expenseImport.meals) {
        setTab('meals');
      }
      setExpenseImport(null);
    }
  }, [expenseImport, setExpenseImport]);

  // Consume deep-link filter from context (e.g., from Review tab skip preview)
  useEffect(() => {
    if (expensesFilter) {
      if (expensesFilter.tab) setTab(expensesFilter.tab);
      setPendingFilter({ dateFrom: expensesFilter.dateFrom || '', dateTo: expensesFilter.dateTo || '' });
      if (expensesFilter.returnTo) setReturnTo(expensesFilter.returnTo);
      setExpensesFilter(null);
    }
  }, [expensesFilter, setExpensesFilter]);

  function handleBackToReturn() {
    if (!returnTo) return;
    const rt = returnTo;
    setReturnTo(null);
    if (rt.view === 'workorder' && rt.woNumber) {
      openWorkOrder(rt.woNumber);
      if (rt.activeTab) setActiveTab(rt.activeTab);
    } else if (rt.view) {
      setView(rt.view);
    }
  }

  async function handleRefreshHours() {
    setRefreshingHours(true);
    setRefreshError(null);
    try {
      const [milRes, mealRes] = await Promise.all([
        fetch('/api/expenses/mileage').then((r) => r.json()),
        fetch('/api/expenses/meals').then((r) => r.json()),
      ]);
      const dates = [
        ...(milRes.mileage || []).map((m) => m.date),
        ...(mealRes.meals || []).map((m) => m.date),
      ].filter(Boolean).sort();
      const today = new Date();
      const defaultTo = today.toISOString().split('T')[0];
      const defaultFromD = new Date(today);
      defaultFromD.setDate(today.getDate() - 90);
      const defaultFrom = defaultFromD.toISOString().split('T')[0];
      const from = dates[0] && dates[0] < defaultFrom ? dates[0] : defaultFrom;
      const to = dates[dates.length - 1] && dates[dates.length - 1] > defaultTo ? dates[dates.length - 1] : defaultTo;

      const sfRes = await fetch(`/api/salesforce/timesheet/range?from=${from}&to=${to}`).then((r) => r.json());
      if (sfRes.error) throw new Error(sfRes.error);

      const byDate = {};
      for (const e of (sfRes.entries || [])) {
        const start = new Date(e.startTime);
        const end = new Date(e.endTime);
        if (isNaN(start.getTime()) || isNaN(end.getTime())) continue;
        const pad = (n) => String(n).padStart(2, '0');
        const dateKey = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
        const timeFrom = `${pad(start.getHours())}:${pad(start.getMinutes())}`;
        const timeTo = `${pad(end.getHours())}:${pad(end.getMinutes())}`;
        if (!byDate[dateKey]) byDate[dateKey] = [];
        byDate[dateKey].push({
          type: e.type || 'Entry',
          timeFrom,
          timeTo,
          wo: e.workOrderNumber || '',
        });
      }
      setSfTimesheet({ byDate, fetchedAt: new Date().toISOString(), from, to });
    } catch (err) {
      console.error('Refresh hours failed:', err);
      setRefreshError(err.message || 'Refresh failed');
    }
    setRefreshingHours(false);
  }

  async function fetchFreshData() {
    const [milRes, mealRes] = await Promise.all([
      fetch('/api/expenses/mileage').then((r) => r.json()),
      fetch('/api/expenses/meals').then((r) => r.json()),
    ]);
    return { mileage: milRes.mileage || [], meals: mealRes.meals || [] };
  }

  async function handleCombinedExpensifyCopy() {
    const fresh = await fetchFreshData();
    const milToExport = fresh.mileage.filter((e) => mileageSelected.has(e.id));
    const mealToExport = fresh.meals.filter((e) => mealsSelected.has(e.id));
    if (milToExport.length === 0 && mealToExport.length === 0) return;
    const prompt = generateCombinedExpensifyPrompt(milToExport, mealToExport);
    await navigator.clipboard.writeText(prompt);
    setCombinedExportCopied(true);
    setTimeout(() => setCombinedExportCopied(false), 2000);
  }

  async function handleCombinedExpensifyDownload() {
    const fresh = await fetchFreshData();
    const milToExport = fresh.mileage.filter((e) => mileageSelected.has(e.id));
    const mealToExport = fresh.meals.filter((e) => mealsSelected.has(e.id));
    if (milToExport.length === 0 && mealToExport.length === 0) return;
    const prompt = generateCombinedExpensifyPrompt(milToExport, mealToExport);
    downloadTextFile(prompt, `expensify_combined_${todayISO()}.txt`);
  }

  async function handleExportHTML() {
    const fresh = await fetchFreshData();
    const milToExport = fresh.mileage.filter((e) => mileageSelected.has(e.id));
    const mealToExport = fresh.meals.filter((e) => mealsSelected.has(e.id));

    if (milToExport.length === 0 && mealToExport.length === 0) {
      await showAlert('No entries selected. Check the entries you want to export.', { title: 'Nothing Selected' });
      return;
    }

    const yes = await showConfirm(`Export ${milToExport.length} mileage + ${mealToExport.length} meal entries?`, { title: 'Export Expenses', confirmLabel: 'Export', cancelLabel: 'Cancel' });
    if (!yes) return;

    setExporting(true);
    try {
      const html = generateExpenseReportHTML(milToExport, mealToExport);
      const blob = new Blob([html], { type: 'text/html' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `expense_report_${todayISO()}.html`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      // Mark as exported
      const exportDate = new Date().toISOString();
      const milIds = milToExport.map((e) => e.id);
      const mealIds = mealToExport.map((e) => e.id);

      if (milIds.length > 0) {
        await fetch('/api/expenses/mileage/bulk', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: milIds, changes: { exported: true, exportedDate: exportDate } }),
        });
      }
      if (mealIds.length > 0) {
        await fetch('/api/expenses/meals/bulk', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: mealIds, changes: { exported: true, exportedDate: exportDate } }),
        });
      }

      setMileageSelected(new Set());
      setMealsSelected(new Set());
      setRefreshTrigger((t) => t + 1);
      await showAlert(`Exported ${milIds.length + mealIds.length} expenses successfully.`, { title: 'Export Complete' });
    } catch (err) {
      await showAlert('Export failed: ' + err.message, { title: 'Error' });
    }
    setExporting(false);
  }

  async function handleDownloadCSV() {
    const fresh = await fetchFreshData();
    const milToExport = fresh.mileage.filter((e) => mileageSelected.has(e.id));
    const mealToExport = fresh.meals.filter((e) => mealsSelected.has(e.id));

    if (milToExport.length === 0 && mealToExport.length === 0) {
      await showAlert('No entries selected. Check the entries you want to export.', { title: 'Nothing Selected' });
      return;
    }

    setDownloading(true);
    try {
      const zip = new JSZip();
      const rows = ['Date,Amount,Description,Merchant,Category,Distance,Rate,Department,Attendees,Reimbursable,Currency'];

      for (const e of milToExport) {
        rows.push([e.date, '', csvEscape(e.description), '', 'Miles Driven', e.totalMiles || '', MILEAGE_RATE, csvEscape(DEPARTMENT), csvEscape(ATTENDEES), 'true', 'USD'].join(','));
      }
      for (const e of mealToExport) {
        rows.push([e.date, e.amount?.toFixed(2) || '', csvEscape(e.description || ''), csvEscape(e.merchant), e.category, '', '', csvEscape(DEPARTMENT), csvEscape(ATTENDEES), 'true', 'USD'].join(','));
      }

      zip.file('expense_export.csv', rows.join('\n'));
      for (const e of milToExport) {
        if (e.routeImageBase64) {
          zip.file(`mileage_${e.date}_${(e.id || '').slice(-6)}.png`, e.routeImageBase64, { base64: true });
        }
      }

      const blob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `expense_export_${todayISO()}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      await showAlert('CSV download failed: ' + err.message, { title: 'Error' });
    }
    setDownloading(false);
  }

  return (
    <div className="flex flex-col gap-5 px-4 py-5 pb-10">
      {/* Back-to-WO pill + Refresh Hours button */}
      <div className="flex items-center gap-2 flex-wrap">
        {returnTo?.woNumber && (
          <button
            type="button"
            className="text-xs font-display text-accent hover:text-accent/80 transition-colors flex items-center gap-1.5 bg-accent/10 border border-accent/20 rounded-full px-3 py-1.5"
            onClick={handleBackToReturn}
          >
            <span>←</span>
            <span>Back to {returnTo.woNumber}</span>
          </button>
        )}
        <button
          type="button"
          className="text-[10px] font-display uppercase tracking-wider text-text-muted hover:text-accent transition-colors flex items-center gap-1.5 border border-surface-700 rounded-full px-2.5 py-1 ml-auto disabled:opacity-60"
          onClick={handleRefreshHours}
          disabled={refreshingHours}
          title={sfTimesheet?.fetchedAt ? `Last refreshed ${new Date(sfTimesheet.fetchedAt).toLocaleTimeString()}` : 'Pull latest timesheet from Salesforce'}
        >
          {refreshingHours ? (
            <span className="w-3 h-3 border-[1.5px] border-accent border-t-transparent rounded-full animate-spin" />
          ) : (
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 2v4h-4" />
              <path d="M2 14v-4h4" />
              <path d="M13.5 7a6 6 0 0 0-11-1.5L2 6" />
              <path d="M2.5 9a6 6 0 0 0 11 1.5L14 10" />
            </svg>
          )}
          <span>{refreshingHours ? 'Refreshing…' : sfTimesheet?.fetchedAt ? 'Refresh Hours' : 'Pull SF Hours'}</span>
        </button>
      </div>
      {refreshError && (
        <p className="text-danger text-xs -mt-3">{refreshError}</p>
      )}

      {/* Tab bar */}
      <div className="flex gap-1 bg-surface-800 p-1 rounded-lg">
        <button className={`flex-1 py-2 text-xs font-display font-bold uppercase tracking-wider rounded-md transition-colors ${tab === 'mileage' ? 'bg-surface-700 text-text-primary' : 'text-text-muted hover:text-text-secondary'}`} onClick={() => setTab('mileage')}>Mileage</button>
        <button className={`flex-1 py-2 text-xs font-display font-bold uppercase tracking-wider rounded-md transition-colors ${tab === 'meals' ? 'bg-surface-700 text-text-primary' : 'text-text-muted hover:text-text-secondary'}`} onClick={() => setTab('meals')}>Meals</button>
        <button className={`flex-1 py-2 text-xs font-display font-bold uppercase tracking-wider rounded-md transition-colors ${tab === 'summary' ? 'bg-surface-700 text-text-primary' : 'text-text-muted hover:text-text-secondary'}`} onClick={() => setTab('summary')}>Summary</button>
        <button className={`flex-1 py-2 text-xs font-display font-bold uppercase tracking-wider rounded-md transition-colors ${tab === 'tolls' ? 'bg-surface-700 text-text-primary' : 'text-text-muted hover:text-text-secondary'}`} onClick={() => setTab('tolls')}>Tolls</button>
        <button className={`flex-1 py-2 text-xs font-display font-bold uppercase tracking-wider rounded-md transition-colors ${tab === 'adp' ? 'bg-surface-700 text-text-primary' : 'text-text-muted hover:text-text-secondary'}`} onClick={() => setTab('adp')}>ADP</button>
      </div>

      {/* Export + CSV buttons (hidden on summary + adp tabs) */}
      {tab !== 'summary' && tab !== 'adp' && <div className="flex gap-2">
        <button className="btn-primary py-2.5 flex-1 flex items-center justify-center gap-2" onClick={handleExportHTML} disabled={exporting}>
          {exporting ? (
            <span className="flex items-center gap-2">
              <span className="w-4 h-4 border-2 border-surface-950 border-t-transparent rounded-full animate-spin" />
              Exporting...
            </span>
          ) : (
            <>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                <path d="M8 2v8M4 7l4 4 4-4" />
                <path d="M2 12v2h12v-2" />
              </svg>
              Export to Expensify
            </>
          )}
        </button>
        <button className="btn-ghost py-2.5 px-3 flex items-center justify-center gap-1.5 shrink-0" onClick={handleDownloadCSV} disabled={downloading} title="Download CSV backup">
          {downloading ? (
            <span className="w-4 h-4 border-[1.5px] border-accent border-t-transparent rounded-full animate-spin" />
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="text-accent">
              <path d="M8 2v8M4 7l4 4 4-4" />
              <path d="M2 12v2h12v-2" />
            </svg>
          )}
          <span className="text-xs font-display">CSV</span>
        </button>
      </div>}

      {/* Combined Expensify export — visible when both tabs have selections */}
      {tab !== 'summary' && tab !== 'tolls' && tab !== 'adp' && (mileageSelected.size > 0 || mealsSelected.size > 0) && (
        <div className="card p-3 bg-purple-500/5 border border-purple-500/30 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-col">
              <span className="text-purple-400 text-[10px] font-display font-bold uppercase tracking-[0.15em]">Combined Expensify</span>
              <span className="text-text-secondary text-[11px] font-display">
                {mileageSelected.size} mileage + {mealsSelected.size} meals selected
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                className="btn-primary py-1.5 px-3 text-xs bg-purple-600 hover:bg-purple-500 disabled:opacity-50"
                onClick={handleCombinedExpensifyCopy}
                disabled={mileageSelected.size === 0 && mealsSelected.size === 0}
              >
                {combinedExportCopied ? 'Copied!' : `Copy (${mileageSelected.size + mealsSelected.size})`}
              </button>
              <button
                className="btn-ghost py-1.5 px-2.5 text-[11px] border-purple-500/30 text-purple-400 disabled:opacity-50"
                onClick={handleCombinedExpensifyDownload}
                disabled={mileageSelected.size === 0 && mealsSelected.size === 0}
                title="Download as .txt"
              >
                .txt
              </button>
            </div>
          </div>
          <p className="text-text-muted text-[10px] font-display leading-relaxed">
            One prompt that walks Claude through both mileage and meals in a single Expensify session. Switch tabs to add to either selection.
          </p>
        </div>
      )}

      {/* Missing entries checker (mileage/meals only) */}
      {tab !== 'adp' && tab !== 'tolls' && (
        <MissingEntries
          refreshTrigger={refreshTrigger}
          onCreateMeals={() => setRefreshTrigger(t => t + 1)}
          onCreateMileage={(date) => {
            setPendingMileageDate(date);
            setTab('mileage');
          }}
        />
      )}

      {/* Tab content */}
      {tab === 'adp' ? (
        <ADPTab />
      ) : tab === 'mileage' ? (
        <MileageTab
          selected={mileageSelected}
          setSelected={setMileageSelected}
          refreshTrigger={refreshTrigger}
          initialImport={pendingImport?.mileage || null}
          onImportConsumed={() => setPendingImport((prev) => prev ? { ...prev, mileage: null } : null)}
          prefillDate={pendingMileageDate}
          onPrefillConsumed={() => setPendingMileageDate(null)}
          onDataChange={() => setRefreshTrigger(t => t + 1)}
          initialFilter={pendingFilter}
          onFilterConsumed={() => setPendingFilter(null)}
        />
      ) : tab === 'meals' ? (
        <MealsTab
          selected={mealsSelected}
          setSelected={setMealsSelected}
          refreshTrigger={refreshTrigger}
          initialImport={pendingImport?.meals || null}
          onImportConsumed={() => setPendingImport((prev) => prev ? { ...prev, meals: null } : null)}
          onDataChange={() => setRefreshTrigger(t => t + 1)}
          initialFilter={pendingFilter}
          onFilterConsumed={() => setPendingFilter(null)}
        />
      ) : tab === 'tolls' ? (
        <TollsTab />
      ) : (
        <DailySummaryTab refreshTrigger={refreshTrigger} />
      )}
      <ExpensesModal />
    </div>
  );
}

// ============ HTML Report Generator ============

function escapeHTML(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function generateExpenseReportHTML(mileageItems, mealItems) {
  const allDates = [...mileageItems.map((e) => e.date), ...mealItems.map((e) => e.date)].filter(Boolean).sort();
  const dateRange = allDates.length > 0
    ? `${fmtDate(allDates[0])} &mdash; ${fmtDate(allDates[allDates.length - 1])}`
    : fmtDate(todayISO());

  const totalMilesMi = mileageItems.reduce((s, e) => s + (e.totalMiles || 0), 0);
  const totalMileageAmt = mileageItems.reduce((s, e) => s + (e.totalMiles || 0) * MILEAGE_RATE, 0);
  const totalMealsAmt = mealItems.reduce((s, e) => s + (e.amount || 0), 0);
  const grandTotal = totalMileageAmt + totalMealsAmt;

  let mileageRows = '';
  for (const e of mileageItems) {
    const allStops = [e.startAddress, ...(e.stops || []), e.endAddress].filter(Boolean);
    const stopsHTML = allStops.map((s) => escapeHTML(s)).join(' &rarr; ');
    const reimbursement = (e.totalMiles || 0) * MILEAGE_RATE;
    const routeImg = e.routeImageBase64
      ? `<div style="margin-top:8px;"><img src="data:image/png;base64,${e.routeImageBase64}" style="max-width:100%;height:auto;border-radius:6px;border:1px solid #e0e0e0;" /></div>`
      : '';
    mileageRows += `
      <tr>
        <td style="padding:12px 10px;border-bottom:1px solid #eee;vertical-align:top;white-space:nowrap;">${fmtDate(e.date)}${e.multiDay && e.endDate ? '<br><span style="color:#888;font-size:11px;">to ' + fmtDate(e.endDate) + '</span>' : ''}</td>
        <td style="padding:12px 10px;border-bottom:1px solid #eee;vertical-align:top;font-weight:500;">${escapeHTML(e.description)}</td>
        <td style="padding:12px 10px;border-bottom:1px solid #eee;vertical-align:top;font-size:11px;line-height:1.5;color:#555;">${stopsHTML}${routeImg}</td>
        <td style="padding:12px 10px;border-bottom:1px solid #eee;vertical-align:top;text-align:right;white-space:nowrap;">${e.totalMiles || 0} mi</td>
        <td style="padding:12px 10px;border-bottom:1px solid #eee;vertical-align:top;text-align:right;white-space:nowrap;">$${MILEAGE_RATE.toFixed(3)}/mi</td>
        <td style="padding:12px 10px;border-bottom:1px solid #eee;vertical-align:top;text-align:right;font-weight:600;white-space:nowrap;">$${reimbursement.toFixed(2)}</td>
      </tr>`;
  }

  let mealRows = '';
  for (const e of mealItems) {
    mealRows += `
      <tr>
        <td style="padding:12px 10px;border-bottom:1px solid #eee;vertical-align:top;white-space:nowrap;">${fmtDate(e.date)}</td>
        <td style="padding:12px 10px;border-bottom:1px solid #eee;vertical-align:top;font-weight:500;">${escapeHTML(e.merchant)}</td>
        <td style="padding:12px 10px;border-bottom:1px solid #eee;vertical-align:top;">${escapeHTML(e.category)}</td>
        <td style="padding:12px 10px;border-bottom:1px solid #eee;vertical-align:top;text-align:right;font-weight:600;white-space:nowrap;">$${(e.amount || 0).toFixed(2)}</td>
        <td style="padding:12px 10px;border-bottom:1px solid #eee;vertical-align:top;color:#666;">${escapeHTML(e.description || '')}</td>
      </tr>`;
  }

  const thStyle = 'padding:10px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:0.6px;color:#888;font-weight:600;border-bottom:2px solid #ddd;';
  const thRight = thStyle + 'text-align:right;';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>Expense Report - ${ATTENDEES}</title>
</head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#1a1a1a;background:#fff;font-size:13px;line-height:1.5;">
<div style="max-width:900px;margin:0 auto;padding:40px 32px;">

  <!-- Header -->
  <div style="border-bottom:3px solid #1a1a1a;padding-bottom:16px;margin-bottom:8px;">
    <h1 style="margin:0;font-size:24px;font-weight:700;letter-spacing:-0.3px;">Expense Report &mdash; ${escapeHTML(ATTENDEES)}</h1>
    <p style="margin:6px 0 0;color:#666;font-size:13px;">${dateRange} &nbsp;&bull;&nbsp; Exported ${fmtDate(todayISO())}</p>
  </div>

  <!-- Meta -->
  <table style="width:100%;margin-bottom:28px;font-size:12px;color:#555;">
    <tr>
      <td style="padding:6px 0;">Department: <strong style="color:#1a1a1a;">${escapeHTML(DEPARTMENT)}</strong></td>
      <td style="padding:6px 0;">Attendees: <strong style="color:#1a1a1a;">${escapeHTML(ATTENDEES)}</strong></td>
      <td style="padding:6px 0;">Currency: <strong style="color:#1a1a1a;">USD</strong></td>
    </tr>
  </table>

  <!-- Mileage Section -->
  <h2 style="font-size:16px;font-weight:700;margin:32px 0 12px;padding-bottom:8px;border-bottom:1.5px solid #ddd;">Mileage Expenses</h2>
  ${mileageItems.length > 0 ? `
  <table style="width:100%;border-collapse:collapse;margin-bottom:16px;">
    <thead>
      <tr>
        <th style="${thStyle}">Date</th>
        <th style="${thStyle}">Description</th>
        <th style="${thStyle}">Route</th>
        <th style="${thRight}">Distance</th>
        <th style="${thRight}">Rate</th>
        <th style="${thRight}">Amount</th>
      </tr>
    </thead>
    <tbody>${mileageRows}</tbody>
    <tfoot>
      <tr>
        <td colspan="3" style="padding:12px 10px;font-weight:700;border-top:2px solid #ddd;">Mileage Subtotal</td>
        <td style="padding:12px 10px;text-align:right;border-top:2px solid #ddd;font-weight:600;">${totalMilesMi} mi</td>
        <td style="padding:12px 10px;border-top:2px solid #ddd;"></td>
        <td style="padding:12px 10px;text-align:right;border-top:2px solid #ddd;font-weight:700;font-size:14px;">$${totalMileageAmt.toFixed(2)}</td>
      </tr>
    </tfoot>
  </table>` : '<p style="color:#999;font-style:italic;padding:20px 0;text-align:center;">No mileage entries</p>'}

  <!-- Meals Section -->
  <h2 style="font-size:16px;font-weight:700;margin:32px 0 12px;padding-bottom:8px;border-bottom:1.5px solid #ddd;">Meal Expenses</h2>
  ${mealItems.length > 0 ? `
  <table style="width:100%;border-collapse:collapse;margin-bottom:16px;">
    <thead>
      <tr>
        <th style="${thStyle}">Date</th>
        <th style="${thStyle}">Merchant</th>
        <th style="${thStyle}">Category</th>
        <th style="${thRight}">Amount</th>
        <th style="${thStyle}">Description</th>
      </tr>
    </thead>
    <tbody>${mealRows}</tbody>
    <tfoot>
      <tr>
        <td colspan="3" style="padding:12px 10px;font-weight:700;border-top:2px solid #ddd;">Meals Subtotal</td>
        <td style="padding:12px 10px;text-align:right;border-top:2px solid #ddd;font-weight:700;font-size:14px;">$${totalMealsAmt.toFixed(2)}</td>
        <td style="padding:12px 10px;border-top:2px solid #ddd;"></td>
      </tr>
    </tfoot>
  </table>` : '<p style="color:#999;font-style:italic;padding:20px 0;text-align:center;">No meal entries</p>'}

  <!-- Grand Total -->
  <div style="margin-top:36px;border-top:3px solid #1a1a1a;padding-top:20px;">
    <table style="width:100%;font-size:14px;">
      <tr>
        <td style="padding:6px 0;color:#555;">Mileage Reimbursement (${totalMilesMi} mi @ $${MILEAGE_RATE.toFixed(3)}/mi)</td>
        <td style="padding:6px 0;text-align:right;font-weight:600;">$${totalMileageAmt.toFixed(2)}</td>
      </tr>
      <tr>
        <td style="padding:6px 0;color:#555;">Meals (${mealItems.length} ${mealItems.length === 1 ? 'entry' : 'entries'})</td>
        <td style="padding:6px 0;text-align:right;font-weight:600;">$${totalMealsAmt.toFixed(2)}</td>
      </tr>
      <tr>
        <td style="padding:14px 0 6px;font-size:20px;font-weight:700;border-top:1.5px solid #ddd;">Grand Total</td>
        <td style="padding:14px 0 6px;text-align:right;font-size:20px;font-weight:700;border-top:1.5px solid #ddd;">$${grandTotal.toFixed(2)}</td>
      </tr>
    </table>
  </div>

  <p style="margin-top:40px;text-align:center;color:#bbb;font-size:11px;">Generated by Field Service Companion</p>

</div>
</body>
</html>`;
}

function csvEscape(str) {
  if (!str) return '';
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}
