const express = require('express');
const axios = require('axios');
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
  if (fs.existsSync(DATA_FILE)) {
    try {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      return JSON.parse(raw);
    } catch (e) {
      console.error('[expenses] Primary file corrupted, trying backup:', e.message);
    }
  }
  if (fs.existsSync(BACKUP_FILE)) {
    try {
      const raw = fs.readFileSync(BACKUP_FILE, 'utf8');
      return JSON.parse(raw);
    } catch (e) {
      console.error('[expenses] Backup also corrupted:', e.message);
    }
  }
  return {};
}

function writeData(data) {
  const json = JSON.stringify(data, null, 2);
  const tmpFile = DATA_FILE + '.tmp';
  fs.writeFileSync(tmpFile, json, 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
  try {
    fs.writeFileSync(BACKUP_FILE, json, 'utf8');
  } catch (e) {
    console.error('[expenses] Failed to write backup:', e.message);
  }
}

function getExpenses() {
  const data = readData();
  if (!data.expenses) {
    data.expenses = {
      mileage: [],
      meals: [],
      addressBook: [
        { id: 'default-office', label: 'Office', address: '123 Main St, Anytown, CA 00000' },
      ],
    };
  }
  return data;
}

// ============ ADDRESS BOOK ============

router.get('/address-book', (req, res) => {
  const data = getExpenses();
  res.json({ addressBook: data.expenses.addressBook || [] });
});

router.post('/address-book', (req, res) => {
  const { id, label, address } = req.body;
  if (!label || !address) return res.status(400).json({ error: 'label and address required' });
  const data = getExpenses();
  if (!data.expenses.addressBook) data.expenses.addressBook = [];
  const entryId = id || `addr-${Date.now()}`;
  const existing = data.expenses.addressBook.findIndex((a) => a.id === entryId);
  if (existing >= 0) {
    data.expenses.addressBook[existing] = { id: entryId, label, address };
  } else {
    data.expenses.addressBook.push({ id: entryId, label, address });
  }
  writeData(data);
  res.json({ ok: true, id: entryId });
});

router.delete('/address-book/:id', (req, res) => {
  const data = getExpenses();
  if (!data.expenses.addressBook) data.expenses.addressBook = [];
  data.expenses.addressBook = data.expenses.addressBook.filter((a) => a.id !== req.params.id);
  writeData(data);
  res.json({ ok: true });
});

// ============ MILEAGE ============

router.get('/mileage', (req, res) => {
  const data = getExpenses();
  res.json({ mileage: data.expenses.mileage || [] });
});

router.post('/mileage', (req, res) => {
  const entry = req.body;
  if (!entry.id) entry.id = `mil-${Date.now()}`;
  if (!entry.createdAt) entry.createdAt = new Date().toISOString();
  const data = getExpenses();
  if (!data.expenses.mileage) data.expenses.mileage = [];
  const idx = data.expenses.mileage.findIndex((m) => m.id === entry.id);
  if (idx >= 0) {
    data.expenses.mileage[idx] = entry;
  } else {
    data.expenses.mileage.unshift(entry);
  }
  writeData(data);
  res.json({ ok: true, id: entry.id });
});

router.delete('/mileage/:id', (req, res) => {
  const data = getExpenses();
  if (!data.expenses.mileage) data.expenses.mileage = [];
  data.expenses.mileage = data.expenses.mileage.filter((m) => m.id !== req.params.id);
  writeData(data);
  res.json({ ok: true });
});

// Bulk update (for marking exported)
router.patch('/mileage/bulk', (req, res) => {
  const { ids, changes } = req.body;
  if (!ids || !changes) return res.status(400).json({ error: 'ids and changes required' });
  const data = getExpenses();
  if (!data.expenses.mileage) data.expenses.mileage = [];
  data.expenses.mileage = data.expenses.mileage.map((m) =>
    ids.includes(m.id) ? { ...m, ...changes } : m
  );
  writeData(data);
  res.json({ ok: true });
});

// ============ MEALS ============

router.get('/meals', (req, res) => {
  const data = getExpenses();
  const meals = data.expenses.meals || [];
  console.log('[expenses] GET /meals — returning', meals.length, 'meals');
  res.json({ meals });
});

router.post('/meals', (req, res) => {
  const entry = req.body;
  if (!entry.id) entry.id = `meal-${Date.now()}`;
  if (!entry.createdAt) entry.createdAt = new Date().toISOString();
  console.log('[expenses] POST /meals — saving', entry.id, entry.category, '$' + entry.amount);
  const data = getExpenses();
  if (!data.expenses.meals) data.expenses.meals = [];
  const idx = data.expenses.meals.findIndex((m) => m.id === entry.id);
  if (idx >= 0) {
    data.expenses.meals[idx] = entry;
  } else {
    data.expenses.meals.unshift(entry);
  }
  writeData(data);
  console.log('[expenses] POST /meals — total meals now:', data.expenses.meals.length);
  res.json({ ok: true, id: entry.id });
});

router.delete('/meals/:id', (req, res) => {
  const data = getExpenses();
  if (!data.expenses.meals) data.expenses.meals = [];
  data.expenses.meals = data.expenses.meals.filter((m) => m.id !== req.params.id);
  writeData(data);
  res.json({ ok: true });
});

// Bulk update (for marking exported)
router.patch('/meals/bulk', (req, res) => {
  const { ids, changes } = req.body;
  if (!ids || !changes) return res.status(400).json({ error: 'ids and changes required' });
  const data = getExpenses();
  if (!data.expenses.meals) data.expenses.meals = [];
  data.expenses.meals = data.expenses.meals.map((m) =>
    ids.includes(m.id) ? { ...m, ...changes } : m
  );
  writeData(data);
  res.json({ ok: true });
});

// ============ GOOGLE MAPS PROXY ============

// POST /api/expenses/calculate-distance — calculate driving distance across stops
router.post('/calculate-distance', async (req, res) => {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'GOOGLE_MAPS_API_KEY not configured' });

  const { stops } = req.body; // Array of address strings: [start, stop1, stop2, ..., end]
  if (!stops || stops.length < 2) {
    return res.status(400).json({ error: 'At least 2 stops (start + end) required' });
  }

  try {
    // Use Directions API for multi-stop route with waypoints
    const origin = encodeURIComponent(stops[0]);
    const destination = encodeURIComponent(stops[stops.length - 1]);
    const waypoints = stops.slice(1, -1).map((s) => encodeURIComponent(s)).join('|');
    let url = `https://maps.googleapis.com/maps/api/directions/json?origin=${origin}&destination=${destination}&units=imperial&key=${apiKey}`;
    if (waypoints) {
      url += `&waypoints=${waypoints}`;
    }

    console.log('[Expenses] Directions API request for', stops.length, 'stops');
    const response = await axios.get(url);

    if (response.data.status !== 'OK') {
      console.error('[Expenses] Directions API error:', response.data.status, response.data.error_message);
      return res.status(400).json({ error: `Google Maps error: ${response.data.status} — ${response.data.error_message || 'Unknown error'}` });
    }

    const route = response.data.routes[0];
    let totalMeters = 0;
    const legs = route.legs.map((leg) => {
      totalMeters += leg.distance.value;
      return {
        start: leg.start_address,
        end: leg.end_address,
        distance: leg.distance.text,
        duration: leg.duration.text,
      };
    });
    const totalMiles = Math.round((totalMeters / 1609.344) * 10) / 10;

    // Extract polyline for static map
    const overviewPolyline = route.overview_polyline?.points || '';

    res.json({ totalMiles, legs, overviewPolyline });
  } catch (err) {
    console.error('[Expenses] Distance calculation error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/expenses/route-image — generate static map image of route
router.post('/route-image', async (req, res) => {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'GOOGLE_MAPS_API_KEY not configured' });

  const { stops, overviewPolyline } = req.body;
  if (!stops || stops.length < 2) {
    return res.status(400).json({ error: 'At least 2 stops required' });
  }

  try {
    // Build static map URL
    let url = `https://maps.googleapis.com/maps/api/staticmap?size=600x300&maptype=roadmap&key=${apiKey}`;

    // Add route polyline if available
    if (overviewPolyline) {
      url += `&path=enc:${encodeURIComponent(overviewPolyline)}`;
    }

    // Add markers for each stop
    stops.forEach((stop, i) => {
      const label = i === 0 ? 'A' : i === stops.length - 1 ? 'B' : String.fromCharCode(65 + i);
      const color = i === 0 || i === stops.length - 1 ? 'red' : 'blue';
      url += `&markers=color:${color}|label:${label}|${encodeURIComponent(stop)}`;
    });

    console.log('[Expenses] Fetching static map image');
    const response = await axios.get(url, { responseType: 'arraybuffer' });
    const base64 = Buffer.from(response.data).toString('base64');
    res.json({ base64, mediaType: 'image/png' });
  } catch (err) {
    console.error('[Expenses] Route image error:', err.message);
    res.status(500).json({ error: err.message });
  }
});


// ============ Dismissed Dates (for Missing Entries) ============

function getDismissed() {
  const data = readData();
  if (!data.expenses) data.expenses = {};
  if (!data.expenses.dismissedDates) data.expenses.dismissedDates = { mileage: [], meals: [] };
  return data.expenses.dismissedDates;
}

// GET /api/expenses/dismissed-dates
router.get('/dismissed-dates', (req, res) => {
  try {
    res.json(getDismissed());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/expenses/dismissed-dates — dismiss a date for mileage or meals
router.post('/dismissed-dates', (req, res) => {
  try {
    const { type, date } = req.body; // type: 'mileage' | 'meals'
    if (!type || !date) return res.status(400).json({ error: 'type and date required' });
    const data = readData();
    if (!data.expenses) data.expenses = {};
    if (!data.expenses.dismissedDates) data.expenses.dismissedDates = { mileage: [], meals: [] };
    if (!data.expenses.dismissedDates[type]) data.expenses.dismissedDates[type] = [];
    if (!data.expenses.dismissedDates[type].includes(date)) {
      data.expenses.dismissedDates[type].push(date);
    }
    writeData(data);
    res.json({ success: true, dismissed: data.expenses.dismissedDates });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/expenses/dismissed-dates — re-flag a date
router.delete('/dismissed-dates', (req, res) => {
  try {
    const { type, date } = req.body;
    if (!type || !date) return res.status(400).json({ error: 'type and date required' });
    const data = readData();
    if (data.expenses?.dismissedDates?.[type]) {
      data.expenses.dismissedDates[type] = data.expenses.dismissedDates[type].filter(d => d !== date);
      writeData(data);
    }
    res.json({ success: true, dismissed: data.expenses?.dismissedDates || { mileage: [], meals: [] } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============ ADP EXPORTED DATES ============
// Tracks which ADP days have already been exported to the timecard, so the
// ADP tab can offer an "export only un-exported days" selection. Stored as a
// flat list of ISO date strings (YYYY-MM-DD) under expenses.adpExportedDates.

function getAdpExported() {
  const data = readData();
  if (!data.expenses) data.expenses = {};
  if (!Array.isArray(data.expenses.adpExportedDates)) data.expenses.adpExportedDates = [];
  return data.expenses.adpExportedDates;
}

// GET /api/expenses/adp-exported — list of dates marked as exported
router.get('/adp-exported', (req, res) => {
  try {
    res.json({ dates: getAdpExported() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/expenses/adp-exported — mark one or more dates as exported
router.post('/adp-exported', (req, res) => {
  try {
    const body = req.body || {};
    const incoming = Array.isArray(body.dates) ? body.dates : (body.date ? [body.date] : []);
    if (!incoming.length) return res.status(400).json({ error: 'date or dates required' });
    const data = readData();
    if (!data.expenses) data.expenses = {};
    if (!Array.isArray(data.expenses.adpExportedDates)) data.expenses.adpExportedDates = [];
    for (const date of incoming) {
      if (date && !data.expenses.adpExportedDates.includes(date)) {
        data.expenses.adpExportedDates.push(date);
      }
    }
    writeData(data);
    res.json({ success: true, dates: data.expenses.adpExportedDates });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/expenses/adp-exported — un-mark one or more dates
router.delete('/adp-exported', (req, res) => {
  try {
    const body = req.body || {};
    const incoming = Array.isArray(body.dates) ? body.dates : (body.date ? [body.date] : []);
    if (!incoming.length) return res.status(400).json({ error: 'date or dates required' });
    const data = readData();
    if (Array.isArray(data.expenses?.adpExportedDates)) {
      const remove = new Set(incoming);
      data.expenses.adpExportedDates = data.expenses.adpExportedDates.filter(d => !remove.has(d));
      writeData(data);
    }
    res.json({ success: true, dates: data.expenses?.adpExportedDates || [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============ INTERNET BILLS ============

function getInternetBills() {
  const data = readData();
  if (!data.expenses) data.expenses = {};
  if (!data.expenses.internetBills) data.expenses.internetBills = [];
  return { data, bills: data.expenses.internetBills };
}

// GET /api/expenses/internet-bills — newest first
router.get('/internet-bills', (req, res) => {
  try {
    const { bills } = getInternetBills();
    const sorted = [...bills].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    res.json({ bills: sorted });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/expenses/internet-bills — create or update
router.post('/internet-bills', (req, res) => {
  try {
    const { id, merchant, date, amount } = req.body;
    if (!date) return res.status(400).json({ error: 'date is required' });
    const { data, bills } = getInternetBills();
    const entryId = id || `bill-${Date.now()}`;
    const entry = {
      id: entryId,
      merchant: merchant || '',
      date,
      amount: typeof amount === 'number' ? amount : Number(amount) || 0,
      createdAt: new Date().toISOString(),
    };
    const idx = bills.findIndex((b) => b.id === entryId);
    if (idx >= 0) bills[idx] = { ...bills[idx], ...entry, createdAt: bills[idx].createdAt };
    else bills.push(entry);
    writeData(data);
    res.json({ success: true, bill: entry });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/expenses/internet-bills/:id
router.delete('/internet-bills/:id', (req, res) => {
  try {
    const { data, bills } = getInternetBills();
    data.expenses.internetBills = bills.filter((b) => b.id !== req.params.id);
    writeData(data);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
