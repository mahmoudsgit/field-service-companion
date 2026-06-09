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

function readData() {
  // Try primary file first
  if (fs.existsSync(DATA_FILE)) {
    try {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const data = JSON.parse(raw);
      if (data && typeof data === 'object') {
        // Preserve all keys (including expenses) — only ensure drafts/history exist
        if (!data.drafts) data.drafts = {};
        if (!data.history) data.history = [];
        return data;
      }
    } catch (e) {
      console.error('[jobs] Primary data file corrupted, trying backup:', e.message);
    }
  }

  // Fall back to backup
  if (fs.existsSync(BACKUP_FILE)) {
    try {
      const raw = fs.readFileSync(BACKUP_FILE, 'utf8');
      const data = JSON.parse(raw);
      console.log('[jobs] Restored from backup file');
      if (data && typeof data === 'object') {
        // Restore primary from backup
        fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
        if (!data.drafts) data.drafts = {};
        if (!data.history) data.history = [];
        return data;
      }
    } catch (e) {
      console.error('[jobs] Backup file also corrupted:', e.message);
    }
  }

  console.log('[jobs] No existing data found, starting fresh');
  return { drafts: {}, history: [] };
}

function writeData(data) {
  const json = JSON.stringify(data, null, 2);

  // Write to a temp file first, then rename (atomic write to prevent corruption)
  const tmpFile = DATA_FILE + '.tmp';
  fs.writeFileSync(tmpFile, json, 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);

  // Create backup copy
  try {
    fs.writeFileSync(BACKUP_FILE, json, 'utf8');
  } catch (e) {
    console.error('[jobs] Failed to write backup:', e.message);
  }
}

// GET /api/jobs — return all drafts and history
router.get('/', (req, res) => {
  const data = readData();
  res.json(data);
});

// POST /api/jobs — save/update a draft or history entry
// Body: { type: 'draft' | 'history', key: string, value: object }
router.post('/', (req, res) => {
  const { type, key, value } = req.body;

  if (!type || !key || !value) {
    return res.status(400).json({ error: 'Missing type, key, or value' });
  }

  const data = readData();

  if (type === 'draft') {
    data.drafts[key] = value;
  } else if (type === 'history') {
    // Replace existing entry for the same WO, prepend newest first
    data.history = [value, ...data.history.filter(e => e.workOrderNumber !== key)];
  } else {
    return res.status(400).json({ error: 'type must be "draft" or "history"' });
  }

  writeData(data);
  res.json({ ok: true });
});

// DELETE /api/jobs/:id — delete a draft or history entry
// Query param: ?type=draft|history
router.delete('/:id', (req, res) => {
  const { id } = req.params;
  const type = req.query.type;

  const data = readData();

  if (type === 'draft') {
    delete data.drafts[id];
  } else if (type === 'history') {
    data.history = data.history.filter(e => e.workOrderNumber !== id);
  } else if (type === 'all-history') {
    data.history = [];
  } else {
    // Try both
    delete data.drafts[id];
    data.history = data.history.filter(e => e.workOrderNumber !== id);
  }

  writeData(data);
  res.json({ ok: true });
});

// POST /api/jobs/migrate — bulk import drafts and history from localStorage
// Merges with existing server data (never overwrites newer server entries)
router.post('/migrate', (req, res) => {
  const { drafts: clientDrafts, history: clientHistory } = req.body;
  const data = readData();

  // Merge drafts — only add if not already on server
  if (clientDrafts && typeof clientDrafts === 'object') {
    for (const [key, draft] of Object.entries(clientDrafts)) {
      if (!data.drafts[key]) {
        data.drafts[key] = draft;
      }
    }
  }

  // Merge history — only add entries not already on server
  if (Array.isArray(clientHistory)) {
    const existingWOs = new Set(data.history.map(e => e.workOrderNumber));
    for (const entry of clientHistory) {
      if (entry.workOrderNumber && !existingWOs.has(entry.workOrderNumber)) {
        data.history.push(entry);
      }
    }
    // Re-sort newest first by submittedAt
    data.history.sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));
  }

  writeData(data);
  res.json({ ok: true, migrated: { drafts: Object.keys(clientDrafts || {}).length, history: (clientHistory || []).length } });
});

module.exports = router;
