const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();

// Lazy-load heavy deps
let _pdfParse = null;
let _pdfLib = null;
function getPdfParse() { if (!_pdfParse) _pdfParse = require('pdf-parse'); return _pdfParse; }
function getPdfLib() { if (!_pdfLib) _pdfLib = require('pdf-lib'); return _pdfLib; }

const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'jobs.json');
const BACKUP_FILE = path.join(DATA_DIR, 'jobs.backup.json');
const MAX_HISTORY = 50;

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function readData() {
  if (fs.existsSync(DATA_FILE)) {
    try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
    catch (e) { console.error('[tolls] Primary file corrupted, trying backup:', e.message); }
  }
  if (fs.existsSync(BACKUP_FILE)) {
    try { return JSON.parse(fs.readFileSync(BACKUP_FILE, 'utf8')); }
    catch (e) { console.error('[tolls] Backup also corrupted:', e.message); }
  }
  return {};
}

function writeData(data) {
  const json = JSON.stringify(data, null, 2);
  const tmpFile = DATA_FILE + '.tmp';
  fs.writeFileSync(tmpFile, json, 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
  try { fs.writeFileSync(BACKUP_FILE, json, 'utf8'); }
  catch (e) { console.error('[tolls] Failed to write backup:', e.message); }
}

function getTollHistory() {
  const data = readData();
  return Array.isArray(data.tollHistory) ? data.tollHistory : [];
}

function saveTollHistory(history) {
  const data = readData();
  data.tollHistory = history;
  writeData(data);
}

function parseDate(dateStr) {
  // "02/23/26" -> Date object
  const [mm, dd, yy] = dateStr.split('/');
  return new Date(`20${yy}-${mm}-${dd}T00:00:00`);
}
function isWeekend(dateStr) {
  const d = parseDate(dateStr);
  return d.getDay() === 0 || d.getDay() === 6;
}
function toISO(dateStr) {
  const [mm, dd, yy] = dateStr.split('/');
  return `20${yy}-${mm}-${dd}`;
}

function parseTollText(text) {
  const payments = [];
  const charges = [];

  // Extract account info
  const accountMatch = text.match(/ACCOUNT NUMBER:\s*(\d+)/);
  const dateMatch = text.match(/Statement Date:\s*(\S+)/);
  const periodMatch = text.match(/Statement Activity Period:\s*(.+)/);
  const nameMatch = text.match(/([A-Z]+-?\s*[A-Z]+(?:-[A-Z]+)?)\n(\d+\s+\w+.*)\n(.*\d{5})/);

  const info = {
    accountNumber: accountMatch ? accountMatch[1] : '',
    statementDate: dateMatch ? dateMatch[1] : '',
    period: periodMatch ? periodMatch[1].trim() : '',
    name: nameMatch ? nameMatch[1] : 'ACCOUNT HOLDER',
    address1: nameMatch ? nameMatch[2] : '',
    address2: nameMatch ? nameMatch[3] : '',
  };

  // Parse payment lines: "02/25/26 02:43 AM02/25/2026PAYMENT-AMEX6.72"
  // The amount (e.g. "6.72") merges with "PAYMENT-AMEX" → "PAYMENT-AMEX6.72"
  // Fix: capture amount as the LAST decimal number (d+.dd) at line end
  const paymentRegex = /(\d{2}\/\d{2}\/\d{2}\s+\d{2}:\d{2}\s+[AP]M)(\d{2}\/\d{2}\/\d{4})PAYMENT-AMEX(\d+\.\d{2})/g;
  let m;
  while ((m = paymentRegex.exec(text)) !== null) {
    payments.push({
      date: m[1],
      postDate: m[2],
      detail: 'PAYMENT-AMEX',
      amount: parseFloat(m[3]),
    });
  }

  // Parse charge lines. The text extraction merges everything:
  // "02/23/26 07:13 AM02/24/2026CAXXXXXXX46198535123SR261 Anytown West On Lane 12.24"
  // Problem: location "Lane 1" + amount "2.24" becomes "Lane 12.24"
  // Solution: known amounts are always X.XX format. Parse the line, then separate
  // the amount from the end by looking for the last occurrence of a small decimal.
  const chargeRegex = /(\d{2}\/\d{2}\/\d{2}\s+\d{2}:\d{2}\s+[AP]M)(\d{2}\/\d{2}\/\d{4})(CA\s*\w+|\d{15})(\d{11,})([\s\S]+?)(\d{1,2}\.\d{2})(?=\n|\r|$|(?:\d{2}\/\d{2}\/\d{2}))/g;
  while ((m = chargeRegex.exec(text)) !== null) {
    const detail = m[3].trim();
    let location = m[5].trim();
    let amount = parseFloat(m[6]);

    // Fix merged location+amount: if location ends with digits that are part of
    // the location name (like "Lane 2", "Lane 1", "Lane 11", "I-105"),
    // the extracted amount might be wrong. Check against known toll amounts.
    // Toll amounts are typically: 0.80, 0.90, 1.25, 2.24, 2.65, 2.75, 2.80, 2.85, 3.20, 3.94, 5.90, 21.85
    const knownAmounts = [0.80, 0.90, 1.25, 2.24, 2.65, 2.75, 2.80, 2.85, 3.20, 3.94, 5.90, 21.85];
    if (!knownAmounts.includes(amount)) {
      // Try to find the real amount at the end of the combined location+amount string
      const combined = location + m[6];
      for (const known of knownAmounts) {
        const knownStr = known.toFixed(2);
        if (combined.endsWith(knownStr)) {
          location = combined.substring(0, combined.length - knownStr.length).trim();
          amount = known;
          break;
        }
      }
    }

    charges.push({
      date: m[1].substring(0, 8),
      time: m[1].substring(9),
      postDate: m[2],
      detail: detail,
      ref: m[4],
      location: location,
      amount: amount,
    });
  }

  return { info, payments, charges };
}

function filterCharges(charges, opts) {
  const { removePlate, removeWeekends, excludeDates } = opts;
  const excludeSet = new Set((excludeDates || []).map(d => d.trim()));
  const removed = [];
  const kept = [];

  for (const t of charges) {
    let reason = null;
    if (removePlate && t.detail.includes(removePlate)) {
      reason = `License plate ${removePlate}`;
    } else if (removeWeekends && isWeekend(t.date)) {
      const d = parseDate(t.date);
      reason = `Weekend (${d.toLocaleDateString('en-US', { weekday: 'short' })})`;
    } else if (excludeSet.has(toISO(t.date))) {
      reason = `Excluded date`;
    }
    if (reason) removed.push({ ...t, reason });
    else kept.push(t);
  }
  return { kept, removed };
}

async function generateFilteredPDF(originalPdfBytes, info, payments, kept) {
  const { PDFDocument, rgb, StandardFonts } = getPdfLib();
  const originalDoc = await PDFDocument.load(originalPdfBytes);
  const newDoc = await PDFDocument.create();
  const font = await newDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await newDoc.embedFont(StandardFonts.HelveticaBold);
  const black = rgb(0, 0, 0);
  const white = rgb(1, 1, 1);
  const darkGray = rgb(0.3, 0.3, 0.3);
  const headerBg = rgb(0.85, 0.85, 0.85);
  const lineColor = rgb(0.6, 0.6, 0.6);
  const highlight = rgb(1, 1, 0.7);

  const W = 595, H = 842, LM = 30, RM = 565, ROW_H = 12;
  const paymentsTotal = payments.reduce((s, p) => s + p.amount, 0);
  const chargesTotal = kept.reduce((s, t) => s + t.amount, 0);
  const endingBalance = paymentsTotal - chargesTotal;

  function text(pg, str, x, y, opts = {}) {
    pg.drawText(String(str), { x, y, size: opts.size || 7.5, font: opts.bold ? fontBold : font, color: opts.color || black });
  }
  function line(pg, x1, y1, x2, y2) {
    pg.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 0.5, color: lineColor });
  }
  function tblHeader(pg, y, cols) {
    pg.drawRectangle({ x: LM - 2, y: y - 2, width: RM - LM + 4, height: ROW_H + 2, color: headerBg });
    line(pg, LM - 2, y - 2, RM + 2, y - 2);
    line(pg, LM - 2, y + ROW_H, RM + 2, y + ROW_H);
    cols.forEach(([label, x]) => text(pg, label, x, y + 1, { size: 6.5, bold: true }));
  }

  // Copy page 1 from original (preserves logo, formatting, fonts)
  const [origPage1] = await newDoc.copyPages(originalDoc, [0]);
  newDoc.addPage(origPage1);
  const page1 = newDoc.getPage(0);

  // White out the balance summary values row
  page1.drawRectangle({ x: 0, y: 520, width: W, height: 40, color: white });

  // Redraw balance values
  text(page1, '$0.00', 55, 535, { size: 8 });
  text(page1, '+', 105, 535, { size: 8 });
  text(page1, `$${paymentsTotal.toFixed(2)}`, 135, 535, { size: 8 });
  text(page1, '-', 215, 535, { size: 8 });
  text(page1, `$${chargesTotal.toFixed(2)}`, 240, 535, { size: 8 });
  text(page1, '=', 315, 535, { size: 8 });
  text(page1, `$${endingBalance.toFixed(2)}`, 340, 535, { size: 8 });
  text(page1, '$0.00', 430, 535, { size: 8 });
  text(page1, '$0.00', 520, 535, { size: 8 });

  // White out the charges section on page 1 (below payments table)
  page1.drawRectangle({ x: 0, y: 0, width: W, height: 395, color: white });

  // Draw charges header
  let y = 380;
  text(page1, 'Charges and Fees', 240, y, { size: 10, bold: true });
  y -= 18;

  const chgCols = [['Transaction Date', LM], ['Post Date', 130], ['Transaction Detail', 215], ['Amount', 535]];
  tblHeader(page1, y, chgCols);
  y -= ROW_H + 5;

  let currentPage = page1;

  for (const t of kept) {
    if (y < 40) {
      // New page — copy page 2 from original for header
      const [templatePage] = await newDoc.copyPages(originalDoc, [Math.min(1, originalDoc.getPageCount() - 1)]);
      newDoc.addPage(templatePage);
      currentPage = newDoc.getPage(newDoc.getPageCount() - 1);
      currentPage.drawRectangle({ x: 0, y: 0, width: W, height: 690, color: white });

      y = 675;
      tblHeader(currentPage, y, chgCols);
      y -= ROW_H + 5;
    }

    text(currentPage, `${t.date} ${t.time}`, LM, y, { size: 6.5 });
    text(currentPage, t.postDate, 130, y, { size: 6.5 });
    text(currentPage, `${t.detail}    ${t.ref}    ${t.location}`, 215, y, { size: 6.5 });
    currentPage.drawRectangle({ x: 535, y: y - 2, width: 32, height: ROW_H, color: highlight });
    text(currentPage, t.amount.toFixed(2), 543, y, { size: 6.5 });
    y -= ROW_H;
  }

  // Total line
  y -= 2;
  line(currentPage, 215, y + ROW_H - 2, RM, y + ROW_H - 2);
  currentPage.drawRectangle({ x: 532, y: y - 2, width: 36, height: ROW_H, color: highlight });
  text(currentPage, 'Total charges and fees', 380, y, { bold: true, size: 7 });
  text(currentPage, chargesTotal.toFixed(2), 540, y, { bold: true, size: 7 });

  // Page numbers
  const total = newDoc.getPageCount();
  for (let i = 0; i < total; i++) {
    const p = newDoc.getPage(i);
    text(p, `Page ${i + 1} of ${total}`, 520, 15, { size: 7, color: darkGray });
  }

  return newDoc.save();
}

// POST /api/tolls/filter — upload toll PDF, get filtered PDF back
router.post('/filter', express.json({ limit: '10mb' }), async (req, res) => {
  try {
    const { pdfBase64, fileName, removePlate, removeWeekends, excludeDates } = req.body;
    if (!pdfBase64) return res.status(400).json({ error: 'pdfBase64 is required' });

    const pdfParse = getPdfParse();
    const buf = Buffer.from(pdfBase64, 'base64');
    const parsed = await pdfParse(buf);
    const { info, payments, charges } = parseTollText(parsed.text);

    if (charges.length === 0) {
      return res.status(400).json({ error: 'No toll charges found in the PDF. Is this a Toll Roads statement?' });
    }

    const { kept, removed } = filterCharges(charges, {
      removePlate: removePlate || null,
      removeWeekends: removeWeekends !== false,
      excludeDates: excludeDates || [],
    });

    const originalTotal = charges.reduce((s, t) => s + t.amount, 0);
    const filteredTotal = kept.reduce((s, t) => s + t.amount, 0);

    const pdfBytes = await generateFilteredPDF(buf, info, payments, kept);

    const summary = {
      originalEntries: charges.length,
      removedEntries: removed.length,
      keptEntries: kept.length,
      originalTotal: originalTotal.toFixed(2),
      removedTotal: (originalTotal - filteredTotal).toFixed(2),
      filteredTotal: filteredTotal.toFixed(2),
    };
    const removedList = removed.map(r => ({ date: r.date, time: r.time, location: r.location, amount: r.amount, reason: r.reason }));

    // Save to history (most recent first, capped)
    try {
      const uniqueRemovedDates = Array.from(new Set(removedList.map(r => r.date))).sort();
      const keptDatesISO = kept.map(t => toISO(t.date)).sort();
      const lastKeptISO = keptDatesISO[keptDatesISO.length - 1] || '';
      const firstKeptISO = keptDatesISO[0] || '';
      const entry = {
        id: `toll-${Date.now()}`,
        createdAt: new Date().toISOString(),
        fileName: fileName || 'toll-statement.pdf',
        statementDate: info.statementDate || '',
        period: info.period || '',
        accountNumber: info.accountNumber || '',
        filters: {
          removePlate: removePlate || null,
          removeWeekends: removeWeekends !== false,
          excludeDates: excludeDates || [],
        },
        summary,
        firstKeptDate: firstKeptISO,
        lastKeptDate: lastKeptISO,
        removedDates: uniqueRemovedDates,
        removedEntries: removedList,
      };
      const history = getTollHistory();
      history.unshift(entry);
      if (history.length > MAX_HISTORY) history.length = MAX_HISTORY;
      saveTollHistory(history);
    } catch (e) {
      console.error('[Tolls] Failed to save history:', e.message);
    }

    res.json({
      summary,
      removed: removedList,
      pdfBase64: Buffer.from(pdfBytes).toString('base64'),
    });
  } catch (err) {
    console.error('[Tolls] Filter error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/tolls/history — list saved reports (most recent first)
router.get('/history', (req, res) => {
  try {
    res.json({ history: getTollHistory() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/tolls/history/:id — remove one entry
router.delete('/history/:id', (req, res) => {
  try {
    const history = getTollHistory().filter(h => h.id !== req.params.id);
    saveTollHistory(history);
    res.json({ history });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/tolls/history — clear all
router.delete('/history', (req, res) => {
  try {
    saveTollHistory([]);
    res.json({ history: [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
