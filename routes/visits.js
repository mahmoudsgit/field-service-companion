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
