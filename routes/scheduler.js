const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();

const DATA_DIR = path.join(__dirname, '..', 'data');
const SCHEDULE_FILE = path.join(DATA_DIR, 'scheduled.json');

function readScheduled() {
  try {
    if (fs.existsSync(SCHEDULE_FILE)) return JSON.parse(fs.readFileSync(SCHEDULE_FILE, 'utf8'));
  } catch (e) { console.error('[Scheduler] Read error:', e.message); }
  return { jobs: [] };
}

function writeScheduled(data) {
  fs.writeFileSync(SCHEDULE_FILE, JSON.stringify(data, null, 2), 'utf8');
}

// GET /api/scheduler/jobs — list all scheduled jobs
router.get('/jobs', (req, res) => {
  res.json(readScheduled());
});

// POST /api/scheduler/jobs — schedule a new submission
router.post('/jobs', (req, res) => {
  try {
    const { scheduledAt, draft, createMeals, createMileage } = req.body;
    if (!scheduledAt || !draft) return res.status(400).json({ error: 'scheduledAt and draft required' });

    const data = readScheduled();
    const job = {
      id: `sched-${Date.now()}`,
      scheduledAt,
      createdAt: new Date().toISOString(),
      status: 'pending',
      draft,
      createMeals: createMeals !== false,
      createMileage: createMileage !== false,
      result: null,
    };
    data.jobs.push(job);
    writeScheduled(data);
    console.log(`[Scheduler] Job created: ${job.id} for ${scheduledAt}`);
    res.json({ success: true, job });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/scheduler/jobs/:id — cancel a scheduled job
router.delete('/jobs/:id', (req, res) => {
  try {
    const data = readScheduled();
    data.jobs = data.jobs.filter(j => j.id !== req.params.id);
    writeScheduled(data);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============ Background Executor ============

function toLocalISODate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function executeJob(job) {
  const { sfRequest } = require('./sf-helpers');
  const sfFields = require('../config/salesforce-fields');

  console.log(`\n[Scheduler] Executing job ${job.id} for WO ${job.draft.workOrderNumber}`);
  const errors = [];
  const results = [];

  const draft = job.draft;
  const woId = draft.sfRecordId;
  const woNumber = draft.workOrderNumber;

  // Distinct dates from MY timesheet entries only (local + SF-sourced where mine === true).
  // Skip SF entries created by other users so we don't auto-create meals/mileage on their dates.
  const allTs = draft.timesheetEntries || [];
  const myTs = allTs.filter((e) => e.source !== 'salesforce' || e.mine === true);
  const distinctDates = [...new Set(myTs.map((e) => e.date).filter(Boolean))].sort();
  const targetDates = distinctDates.length > 0 ? distinctDates : [toLocalISODate()];

  // 1. Submit notes
  const notes = (draft.notes || []).filter(n => n.source !== 'salesforce');
  const combinedNotes = notes.map(n => n.cleanedText || n.text || '').join('\n\n');
  const validParts = (draft.parts || []).filter(p => (p.name ?? p.description ?? '').trim());
  const partsBlock = validParts.length > 0
    ? '\n\n---\nParts/Products Used:\n' + validParts.map(p => {
        const name = (p.name ?? p.description ?? '').trim();
        const pn = (p.partNumber ?? '').trim();
        const sn = (p.serialNumber ?? '').trim();
        return `- ${name}${pn ? ` | P/N: ${pn}` : ''}${sn ? ` | S/N: ${sn}` : ''}`;
      }).join('\n')
    : '';
  const notesWithParts = combinedNotes + partsBlock;

  if (notesWithParts) {
    try {
      const notesObj = sfFields.workOrderNotes.objectName;
      const childRecord = {
        [sfFields.workOrderNotes.workOrderField]: woId,
        [sfFields.workOrderNotes.contentField]: notesWithParts,
      };
      if (sfFields.workOrderNotes.subjectField) {
        childRecord[sfFields.workOrderNotes.subjectField] = 'Field Service Notes';
      }
      await sfRequest('POST', `/sobjects/${notesObj}`, childRecord);
      results.push('Notes submitted');
    } catch (err) {
      errors.push(`Notes: ${err.response?.data?.[0]?.message || err.message}`);
    }
  }

  // 2. Submit timesheet entries
  const tsEntries = (draft.timesheetEntries || []).filter(e => e.source !== 'salesforce');
  if (tsEntries.length > 0) {
    const mapping = sfFields.timesheet;

    // Fetch existing for dedup
    let existingEntries = [];
    try {
      const q = `SELECT ${mapping.startTimeField}, ${mapping.endTimeField} FROM ${mapping.objectName} WHERE ${mapping.workOrderField} = '${woId}' LIMIT 200`;
      const r = await sfRequest('GET', `/query?q=${encodeURIComponent(q)}`);
      existingEntries = (r.records || []).map(rec => ({
        start: (rec[mapping.startTimeField] || '').substring(0, 16),
        end: (rec[mapping.endTimeField] || '').substring(0, 16),
      }));
    } catch (e) { /* ignore */ }

    for (const entry of tsEntries) {
      try {
        // Auto-detect timezone
        function getPacificOffset(dateStr) {
          const d = new Date(dateStr + 'T12:00:00');
          const year = d.getFullYear();
          const marStart = new Date(year, 2, 1);
          const marSecondSun = new Date(year, 2, 8 + (7 - marStart.getDay()) % 7);
          const novStart = new Date(year, 10, 1);
          const novFirstSun = new Date(year, 10, 1 + (7 - novStart.getDay()) % 7);
          if (d >= marSecondSun && d < novFirstSun) return '-07:00';
          return '-08:00';
        }
        const tz = getPacificOffset(entry.date);
        const startVal = `${entry.date}T${entry.timeFrom}:00${tz}`;
        const endVal = `${entry.date}T${entry.timeTo}:00${tz}`;

        // Dedup check
        if (existingEntries.some(ex => ex.start === startVal.substring(0, 16) && ex.end === endVal.substring(0, 16))) {
          results.push(`Timesheet ${entry.timeFrom}-${entry.timeTo} skipped (duplicate)`);
          continue;
        }

        const record = {
          [mapping.workOrderField]: woId,
          TimeSheetId: process.env.SALESFORCE_TIMESHEET_ID,
          [mapping.startTimeField]: startVal,
          [mapping.endTimeField]: endVal,
        };
        if (mapping.typeField) record[mapping.typeField] = entry.type;
        if (mapping.subjectField) record[mapping.subjectField] = `${entry.type} — ${woNumber}`;

        await sfRequest('POST', `/sobjects/${mapping.objectName}`, record);
        results.push(`Timesheet ${entry.timeFrom}-${entry.timeTo} submitted`);
      } catch (err) {
        errors.push(`Timesheet: ${err.response?.data?.[0]?.message || err.message}`);
      }
    }
  }


  // 4. Create mileage with distance + map image — one entry per distinct timesheet date
  if (job.createMileage) {
    const axios = require('axios');
    try {
      const jobsData = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'jobs.json'), 'utf8'));
      if (!jobsData.expenses) jobsData.expenses = { mileage: [], meals: [], addressBook: [] };
      const existingByDate = new Set(jobsData.expenses.mileage.map(m => m.date));
      const datesToCreate = targetDates.filter(d => !existingByDate.has(d));

      if (datesToCreate.length === 0) {
        for (const d of targetDates) results.push(`Mileage already exists for ${d}`);
      } else {
        const woData = draft.salesforceData?.displayFields || {};
        const address = [woData.Street, woData.City, draft.salesforceData?.state, draft.salesforceData?.postalCode].filter(Boolean).join(', ');
        const startAddr = 'Home Base';
        const stops = [startAddr, ...(address ? [address] : []), startAddr];

        let totalMiles = 0;
        let routeImageBase64 = null;
        let distanceStatus = '';

        const apiKey = process.env.GOOGLE_MAPS_API_KEY;
        if (apiKey && stops.length >= 2) {
          try {
            const origin = encodeURIComponent(stops[0]);
            const destination = encodeURIComponent(stops[stops.length - 1]);
            const waypoints = stops.slice(1, -1).map(s => encodeURIComponent(s)).join('|');
            let dirUrl = `https://maps.googleapis.com/maps/api/directions/json?origin=${origin}&destination=${destination}&units=imperial&key=${apiKey}`;
            if (waypoints) dirUrl += `&waypoints=${waypoints}`;

            console.log('[Scheduler] Calculating distance for', stops.length, 'stops');
            const dirResponse = await axios.get(dirUrl);

            if (dirResponse.data.status === 'OK') {
              const route = dirResponse.data.routes[0];
              let totalMeters = 0;
              for (const leg of route.legs) totalMeters += leg.distance.value;
              totalMiles = Math.round((totalMeters / 1609.344) * 10) / 10;

              const polyline = route.overview_polyline?.points || '';
              if (polyline) {
                let mapUrl = `https://maps.googleapis.com/maps/api/staticmap?size=600x300&maptype=roadmap&key=${apiKey}`;
                mapUrl += `&path=enc:${encodeURIComponent(polyline)}`;
                stops.forEach((stop, i) => {
                  const label = i === 0 ? 'A' : i === stops.length - 1 ? 'B' : String.fromCharCode(65 + i);
                  const color = i === 0 || i === stops.length - 1 ? 'red' : 'blue';
                  mapUrl += `&markers=color:${color}|label:${label}|${encodeURIComponent(stop)}`;
                });

                const mapResponse = await axios.get(mapUrl, { responseType: 'arraybuffer' });
                routeImageBase64 = Buffer.from(mapResponse.data).toString('base64');
                console.log(`[Scheduler] Map image generated (${routeImageBase64.length} chars)`);
              }
            } else {
              distanceStatus = ` (distance calculation failed: ${dirResponse.data.status})`;
              console.error('[Scheduler] Directions API error:', dirResponse.data.status);
            }
          } catch (mapErr) {
            distanceStatus = ` (maps error: ${mapErr.message})`;
            console.error('[Scheduler] Maps API error:', mapErr.message);
          }
        } else {
          distanceStatus = ' (no Google Maps API key — distance not calculated)';
        }

        let milSeq = 0;
        for (const date of datesToCreate) {
          jobsData.expenses.mileage.push({
            id: `mil-${Date.now()}-${milSeq++}`,
            date,
            description: `${woNumber}${woData.Customer ? ' - ' + woData.Customer : ''}`,
            startAddress: startAddr,
            stops: address ? [address] : [''],
            endAddress: startAddr,
            totalMiles,
            routeImageBase64,
            exported: false,
            exportedDate: null,
          });
          results.push(`Mileage created for ${date}: ${totalMiles} mi${distanceStatus}`);
        }

        const tmp = path.join(DATA_DIR, 'jobs.json.tmp');
        fs.writeFileSync(tmp, JSON.stringify(jobsData, null, 2));
        fs.renameSync(tmp, path.join(DATA_DIR, 'jobs.json'));
        fs.copyFileSync(path.join(DATA_DIR, 'jobs.json'), path.join(DATA_DIR, 'jobs.backup.json'));
      }
    } catch (err) {
      errors.push(`Mileage: ${err.message}`);
    }
  }

  return { errors, results, success: errors.length === 0 };
}

// Background check — runs every 60 seconds
let _intervalStarted = false;
function startScheduler() {
  if (_intervalStarted) return;
  _intervalStarted = true;

  setInterval(async () => {
    const data = readScheduled();
    const now = new Date().toISOString();
    const due = data.jobs.filter(j => j.status === 'pending' && j.scheduledAt <= now);

    for (const job of due) {
      try {
        const result = await executeJob(job);
        job.status = result.success ? 'completed' : 'failed';
        job.result = result;
        job.executedAt = new Date().toISOString();
        console.log(`[Scheduler] Job ${job.id} ${job.status}: ${result.results.join(', ')}`);
        if (result.errors.length > 0) console.error(`[Scheduler] Errors: ${result.errors.join(', ')}`);
      } catch (err) {
        job.status = 'failed';
        job.result = { errors: [err.message], results: [], success: false };
        job.executedAt = new Date().toISOString();
        console.error(`[Scheduler] Job ${job.id} failed:`, err.message);
      }
    }

    if (due.length > 0) writeScheduled(data);
  }, 60 * 1000);

  console.log('[Scheduler] Background scheduler started (checking every 60s)');
}

// Start on import
startScheduler();

module.exports = router;
