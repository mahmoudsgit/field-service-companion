const express = require('express');
const router = express.Router();
const sfFields = require('../config/salesforce-fields');
const { getAuth, sfRequest, getUserId } = require('./sf-helpers');

// GET /api/salesforce/status
router.get('/status', async (req, res) => {
  try {
    await getAuth();
    // Minimal query to confirm the token works
    await sfRequest('GET', '/query?q=SELECT+Id+FROM+Organization+LIMIT+1');
    res.json({ connected: true });
  } catch (err) {
    const msg =
      err.response?.data?.[0]?.message ||
      err.response?.data?.error_description ||
      err.message;
    res.json({ connected: false, error: msg });
  }
});

// GET /api/salesforce/my-workorders — fetch current user's open work orders
router.get('/my-workorders', async (req, res) => {
  try {
    // Ensure auth is fresh so getUserId() is populated
    const auth = await getAuth();

    console.log('\n========== MY WORK ORDERS ==========');
    console.log('[MyWO] Instance URL:', auth.instanceUrl);
    console.log('[MyWO] User ID:', getUserId());
    console.log('[MyWO] Token (first 20 chars):', auth.token?.substring(0, 20) + '...');

    if (!getUserId()) {
      console.error('[MyWO] No userId — falling back to query without OwnerId filter');
    }

    const obj = sfFields.workOrder.objectName;
    const numField = sfFields.workOrder.numberField;

    // Step 1: Try a minimal query first to confirm the object is queryable
    const testQuery = `SELECT Id, ${numField}, Status, CreatedDate FROM ${obj} LIMIT 5`;
    console.log('[MyWO] Step 1 — Test query:', testQuery);

    let testResult;
    try {
      const testUrl = `/query?q=${encodeURIComponent(testQuery)}`;
      console.log('[MyWO] Step 1 — Full API URL:', `${auth.instanceUrl}/services/data/v59.0${testUrl}`);
      testResult = await sfRequest('GET', testUrl);
      console.log('[MyWO] Step 1 — Success! Got', testResult.records?.length, 'records');
      if (testResult.records?.[0]) {
        console.log('[MyWO] Step 1 — Sample record keys:', Object.keys(testResult.records[0]).join(', '));
      }
    } catch (testErr) {
      console.error('[MyWO] Step 1 — Test query FAILED');
      console.error('[MyWO] Step 1 — Status:', testErr.response?.status);
      console.error('[MyWO] Step 1 — Response data:', JSON.stringify(testErr.response?.data, null, 2));
      console.error('[MyWO] Step 1 — Error message:', testErr.message);
      throw testErr;
    }

    // Step 2: Build the full query with available fields
    // Use relationship fields that we know work from the workorder/:number endpoint
    const selectFields = `Id, ${numField}, Account.Name, Status, CreatedDate, Subject, City, Street, State, PostalCode, Description, WorkType.Name`;
    let whereClause = '';
    if (getUserId()) {
      whereClause = `WHERE OwnerId = '${getUserId()}' `;
    } else {
      whereClause = 'WHERE ';
    }
    // Only exclude clearly terminal statuses
    whereClause += (getUserId() ? 'AND ' : '') +
      `Status != 'Closed' AND Status != 'Canceled' AND Status != 'Completed' AND Status != 'Cannot Complete' AND Status != 'Closed with Sync Errors'`;

    const fullQuery = `SELECT ${selectFields} FROM ${obj} ${whereClause} ORDER BY CreatedDate DESC LIMIT 200`;
    console.log('[MyWO] Step 2 — Full query:', fullQuery);

    let result;
    try {
      result = await sfRequest('GET', `/query?q=${encodeURIComponent(fullQuery)}`);
      console.log('[MyWO] Step 2 — Success! Got', result.records?.length, 'records');
    } catch (fullErr) {
      console.error('[MyWO] Step 2 — Full query FAILED, trying without relationship/address fields');
      console.error('[MyWO] Step 2 — Status:', fullErr.response?.status);
      console.error('[MyWO] Step 2 — Response:', JSON.stringify(fullErr.response?.data, null, 2));

      // Step 3: Fallback — simpler query without potentially missing fields
      const fallbackQuery = `SELECT Id, ${numField}, Status, CreatedDate FROM ${obj} ${whereClause} ORDER BY CreatedDate DESC LIMIT 200`;
      console.log('[MyWO] Step 3 — Fallback query:', fallbackQuery);
      result = await sfRequest('GET', `/query?q=${encodeURIComponent(fallbackQuery)}`);
      console.log('[MyWO] Step 3 — Fallback success! Got', result.records?.length, 'records');
    }

    const workOrders = (result.records || []).map((r) => ({
      id: r.Id,
      workOrderNumber: r[numField],
      customer: r.Account?.Name || '',
      city: r.City || '',
      street: r.Street || '',
      state: r.State || '',
      postalCode: r.PostalCode || '',
      status: r.Status || '',
      subject: r.Subject || '',
      description: r.Description || '',
      createdDate: r.CreatedDate || '',
      workType: r.WorkType?.Name || '',
    }));

    console.log('[MyWO] Returning', workOrders.length, 'work orders');
    console.log('====================================\n');

    res.json({ workOrders, userId: getUserId() });
  } catch (err) {
    console.error('\n[MyWO] FATAL ERROR:');
    console.error('[MyWO] Error message:', err.message);
    console.error('[MyWO] HTTP status:', err.response?.status);
    console.error('[MyWO] Response headers:', JSON.stringify(err.response?.headers, null, 2));
    console.error('[MyWO] Response data:', JSON.stringify(err.response?.data, null, 2));
    console.error('[MyWO] Full error stack:', err.stack);
    const msg =
      err.response?.data?.[0]?.message ||
      err.response?.data?.message ||
      (typeof err.response?.data === 'string' ? err.response.data.substring(0, 500) : null) ||
      err.message;
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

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

// ============================================================================
// Affected Areas (cascading dependent picklists)
// Field API names live in config/salesforce-fields.js → workOrder.affectedAreaGroups
// ============================================================================

// Decode a dependent picklist's validFor bitmap: bit k set = valid under the
// controller's picklistValues[k]. Standard Salesforce describe encoding.
function validForBits(base64) {
  const bytes = Buffer.from(base64, 'base64');
  const bits = [];
  for (let k = 0; k < bytes.length * 8; k++) {
    if (bytes[k >> 3] & (0x80 >> (k % 8))) bits.push(k);
  }
  return bits;
}

// Build { values: [...], byController: { controllerValue: [childValues] } }
// for a dependent picklist field, given the full describe field objects.
function dependentMap(childField, controllerField) {
  const controllerValues = (controllerField.picklistValues || []).map((p) => p.value);
  const byController = {};
  for (const p of childField.picklistValues || []) {
    if (!p.active || !p.validFor) continue;
    for (const k of validForBits(p.validFor)) {
      const ctrl = controllerValues[k];
      if (!ctrl) continue;
      (byController[ctrl] = byController[ctrl] || []).push(p.value);
    }
  }
  return byController;
}

// Options are derived from the WorkOrder describe — cache for an hour since
// picklists rarely change.
let affectedAreaOptionsCache = null;
let affectedAreaOptionsCachedAt = 0;
const AFFECTED_AREA_CACHE_MS = 60 * 60 * 1000;

// GET /api/salesforce/affected-area-options
// Returns per-group cascading picklist options:
// { groups: [ { areas, subIssuesByArea, detailsBySubIssue, resolutions } ] }
router.get('/affected-area-options', async (req, res) => {
  try {
    if (affectedAreaOptionsCache && Date.now() - affectedAreaOptionsCachedAt < AFFECTED_AREA_CACHE_MS) {
      return res.json(affectedAreaOptionsCache);
    }
    await getAuth();
    const obj = sfFields.workOrder.objectName;
    const describe = await sfRequest('GET', `/sobjects/${obj}/describe`);
    const fieldByName = {};
    for (const f of describe.fields) fieldByName[f.name] = f;

    const groups = (sfFields.workOrder.affectedAreaGroups || []).map((g) => {
      const areaField = fieldByName[g.area];
      const subIssueField = fieldByName[g.subIssue];
      const detailField = fieldByName[g.detail];
      const resolutionField = fieldByName[g.resolution];
      return {
        areas: (areaField?.picklistValues || []).filter((p) => p.active).map((p) => p.value),
        subIssuesByArea: subIssueField && areaField ? dependentMap(subIssueField, areaField) : {},
        detailsBySubIssue: detailField && subIssueField ? dependentMap(detailField, subIssueField) : {},
        resolutions: (resolutionField?.picklistValues || []).filter((p) => p.active).map((p) => p.value),
      };
    });

    affectedAreaOptionsCache = { groups };
    affectedAreaOptionsCachedAt = Date.now();
    res.json(affectedAreaOptionsCache);
  } catch (err) {
    console.error('[AffectedAreas] options error:', err.response?.status, err.message);
    const msg = err.response?.data?.[0]?.message || err.response?.data?.message || err.message;
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// GET /api/salesforce/workorder/:id/affected-areas — current values on the WO
router.get('/workorder/:id/affected-areas', async (req, res) => {
  try {
    await getAuth();
    const obj = sfFields.workOrder.objectName;
    const groups = sfFields.workOrder.affectedAreaGroups || [];
    const fields = groups.flatMap((g) => [g.area, g.subIssue, g.detail, g.resolution]);
    const id = req.params.id.replace(/[^a-zA-Z0-9]/g, '');
    const result = await sfRequest('GET', `/sobjects/${obj}/${id}?fields=${fields.join(',')}`);
    res.json({
      groups: groups.map((g) => ({
        area: result[g.area] || '',
        subIssue: result[g.subIssue] || '',
        detail: result[g.detail] || '',
        resolution: result[g.resolution] || '',
      })),
    });
  } catch (err) {
    console.error('[AffectedAreas] read error:', err.response?.status, err.message);
    const msg = err.response?.data?.[0]?.message || err.response?.data?.message || err.message;
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// PATCH /api/salesforce/workorder/:id/affected-areas
// Body: { groups: [ { area, subIssue, detail, resolution }, ... ] }
// Empty string clears the field in Salesforce (sent as null).
router.patch('/workorder/:id/affected-areas', async (req, res) => {
  try {
    await getAuth();
    const obj = sfFields.workOrder.objectName;
    const groupsCfg = sfFields.workOrder.affectedAreaGroups || [];
    const body = Array.isArray(req.body?.groups) ? req.body.groups : [];
    const updateData = {};
    groupsCfg.forEach((g, i) => {
      const vals = body[i];
      if (!vals) return; // group not included — leave untouched
      for (const key of ['area', 'subIssue', 'detail', 'resolution']) {
        if (typeof vals[key] === 'string') {
          updateData[g[key]] = vals[key] === '' ? null : vals[key];
        }
      }
    });
    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({ error: 'No affected-area values provided' });
    }
    const id = req.params.id.replace(/[^a-zA-Z0-9]/g, '');
    await sfRequest('PATCH', `/sobjects/${obj}/${id}`, updateData);
    console.log(`[AffectedAreas] Updated ${Object.keys(updateData).length} fields on ${id}`);
    res.json({ success: true, updatedFields: Object.keys(updateData) });
  } catch (err) {
    console.error('[AffectedAreas] write error:', err.response?.status, err.message);
    const msg = err.response?.data?.[0]?.message || err.response?.data?.message || err.message;
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// ============================================================================
// Product Consumed (van-stock consumption)
// Field/object names: config/salesforce-fields.js → productConsumed
// ============================================================================

const pcCfg = sfFields.productConsumed;

let productItemsCache = null;
let productItemsCachedAt = 0;
let pcOptionsCache = null;
let pcOptionsCachedAt = 0;
const PC_CACHE_MS = 60 * 60 * 1000;

// GET /api/salesforce/product-items — Field Engineer's bin stock (cached ~1h).
// Client does the searching; this returns the whole bin.
router.get('/product-items', async (req, res) => {
  try {
    if (productItemsCache && Date.now() - productItemsCachedAt < PC_CACHE_MS && !req.query.fresh) {
      return res.json(productItemsCache);
    }
    await getAuth();
    const bin = pcCfg.binLocationName.replace(/'/g, "\\'");
    const q = `SELECT Id, Product2.Name, Product2.ProductCode, QuantityOnHand FROM ProductItem WHERE Location.Name = '${bin}' ORDER BY Product2.ProductCode LIMIT 2000`;
    const result = await sfRequest('GET', `/query?q=${encodeURIComponent(q)}`);
    const items = (result.records || []).map((r) => ({
      id: r.Id,
      name: r.Product2?.Name || '',
      partNumber: r.Product2?.ProductCode || '',
      qty: r.QuantityOnHand ?? 0,
    }));
    productItemsCache = { items, binLocationName: pcCfg.binLocationName };
    productItemsCachedAt = Date.now();
    res.json(productItemsCache);
  } catch (err) {
    console.error('[ProductConsumed] items error:', err.response?.status, err.message);
    const msg = err.response?.data?.[0]?.message || err.response?.data?.message || err.message;
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// GET /api/salesforce/product-consumed-options — picklist values (cached ~1h)
router.get('/product-consumed-options', async (req, res) => {
  try {
    if (pcOptionsCache && Date.now() - pcOptionsCachedAt < PC_CACHE_MS) {
      return res.json(pcOptionsCache);
    }
    await getAuth();
    const describe = await sfRequest('GET', `/sobjects/${pcCfg.objectName}/describe`);
    const pick = (fieldName) => {
      const f = describe.fields.find((x) => x.name === fieldName);
      return (f?.picklistValues || []).filter((p) => p.active).map((p) => p.value);
    };
    pcOptionsCache = {
      consumptionTypes: pick(pcCfg.consumptionTypeField),
      decontaminated: pick(pcCfg.decontaminatedField),
      rmaReturnReasons: pick(pcCfg.rmaReturnReasonField),
    };
    pcOptionsCachedAt = Date.now();
    res.json(pcOptionsCache);
  } catch (err) {
    console.error('[ProductConsumed] options error:', err.response?.status, err.message);
    const msg = err.response?.data?.[0]?.message || err.response?.data?.message || err.message;
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// GET /api/salesforce/workorder/:id/products-consumed — existing records on the WO
router.get('/workorder/:id/products-consumed', async (req, res) => {
  try {
    await getAuth();
    const id = req.params.id.replace(/[^a-zA-Z0-9]/g, '');
    const q = `SELECT Id, ${pcCfg.productItemField}, ${pcCfg.quantityField}, ${pcCfg.serialField}, ${pcCfg.consumptionTypeField}, ProductItem.Product2.Name, ProductItem.Product2.ProductCode FROM ${pcCfg.objectName} WHERE ${pcCfg.workOrderField} = '${id}'`;
    const result = await sfRequest('GET', `/query?q=${encodeURIComponent(q)}`);
    res.json({
      records: (result.records || []).map((r) => ({
        id: r.Id,
        productItemId: r[pcCfg.productItemField] || '',
        quantity: r[pcCfg.quantityField] || 0,
        serial: r[pcCfg.serialField] || '',
        consumptionType: r[pcCfg.consumptionTypeField] || '',
        name: r.ProductItem?.Product2?.Name || '',
        partNumber: r.ProductItem?.Product2?.ProductCode || '',
      })),
    });
  } catch (err) {
    console.error('[ProductConsumed] read error:', err.response?.status, err.message);
    const msg = err.response?.data?.[0]?.message || err.response?.data?.message || err.message;
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// POST /api/salesforce/workorder/:id/products-consumed
// Body: { items: [{ partId, productItemId, quantity, consumptionType,
//                   decontaminated, rmaReturnReason, serial, failureObserved }] }
// Per item: dedup against existing records, then live stock pre-flight —
// insufficient stock is SKIPPED (per Field Engineer: never attempt, never error),
// then create. Response: { created, skipped, errors } keyed by partId.
//
// Writes are serialized process-wide: two concurrent requests (Log-now
// double-tap, or a Log-now still in flight when the Submit ride-along fires)
// would each read `existing` before the other's create commits, defeating
// dedup and double-decrementing bin stock. Chaining makes the second request
// see the first's records and skip them.
let pcWriteChain = Promise.resolve();
router.post('/workorder/:id/products-consumed', async (req, res) => {
  const turn = pcWriteChain.then(() => handleProductsConsumedCreate(req, res));
  pcWriteChain = turn.catch(() => {}); // never let a failure wedge the chain
  await turn;
});

async function handleProductsConsumedCreate(req, res) {
  try {
    await getAuth();
    const woId = req.params.id.replace(/[^a-zA-Z0-9]/g, '');
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (items.length === 0) return res.json({ created: [], skipped: [], errors: [] });

    // Existing records on this WO (dedup)
    const existingQ = `SELECT Id, ${pcCfg.productItemField}, ${pcCfg.serialField} FROM ${pcCfg.objectName} WHERE ${pcCfg.workOrderField} = '${woId}'`;
    const existing = (await sfRequest('GET', `/query?q=${encodeURIComponent(existingQ)}`)).records || [];

    // Live stock for all involved product items (pre-flight; cache may be stale)
    const piIds = [...new Set(items.map((i) => String(i.productItemId || '').replace(/[^a-zA-Z0-9]/g, '')).filter(Boolean))];
    const stock = {};
    if (piIds.length > 0) {
      const stockQ = `SELECT Id, QuantityOnHand FROM ProductItem WHERE Id IN (${piIds.map((x) => `'${x}'`).join(', ')})`;
      for (const r of (await sfRequest('GET', `/query?q=${encodeURIComponent(stockQ)}`)).records || []) {
        stock[r.Id] = r.QuantityOnHand ?? 0;
      }
    }

    const created = [];
    const skipped = [];
    const errors = [];

    for (const item of items) {
      const partId = item.partId || '';
      const piId = String(item.productItemId || '').replace(/[^a-zA-Z0-9]/g, '');
      // Clamp to a positive integer: a negative/fractional qty from a bad
      // payload must never pass the onHand pre-flight or hit Salesforce.
      const qty = Math.max(1, Math.floor(Number(item.quantity) || 1));
      if (!piId) {
        skipped.push({ partId, reason: 'no product item linked' });
        continue;
      }
      const serial = (item.serial || '').trim();
      const dup = existing.find(
        (e) => e[pcCfg.productItemField] === piId
          && ((e[pcCfg.serialField] || '').trim() === serial)
      );
      if (dup) {
        skipped.push({ partId, reason: 'already consumed on this work order', existingId: dup.Id });
        continue;
      }
      const onHand = stock[piId] ?? 0;
      if (onHand < qty) {
        skipped.push({ partId, reason: `not enough in bin (have ${onHand}, need ${qty})` });
        continue;
      }
      try {
        const record = {
          [pcCfg.workOrderField]: woId,
          [pcCfg.productItemField]: piId,
          [pcCfg.quantityField]: qty,
        };
        if (item.consumptionType) record[pcCfg.consumptionTypeField] = item.consumptionType;
        if (item.decontaminated) record[pcCfg.decontaminatedField] = item.decontaminated;
        if (item.rmaReturnReason) record[pcCfg.rmaReturnReasonField] = item.rmaReturnReason;
        if (serial) record[pcCfg.serialField] = serial;
        if (item.failureObserved) record[pcCfg.failureObservedField] = item.failureObserved;
        const result = await sfRequest('POST', `/sobjects/${pcCfg.objectName}`, record);
        created.push({ partId, id: result.id });
        // Decrement local stock view so two items consuming the same product
        // in one batch can't both pass pre-flight
        stock[piId] = onHand - qty;
      } catch (err) {
        const msg = err.response?.data?.[0]?.message || err.message;
        console.error(`[ProductConsumed] create failed for part ${partId}:`, msg);
        errors.push({ partId, error: msg });
      }
    }

    // Bin contents changed — drop the cache
    if (created.length > 0) productItemsCache = null;

    console.log(`[ProductConsumed] WO ${woId}: ${created.length} created, ${skipped.length} skipped, ${errors.length} errors`);
    res.json({ created, skipped, errors });
  } catch (err) {
    console.error('[ProductConsumed] write error:', err.response?.status, err.message);
    const msg = err.response?.data?.[0]?.message || err.response?.data?.message || err.message;
    res.status(err.response?.status || 500).json({ error: msg });
  }
}

// GET /api/salesforce/workorder/:number — lookup by work order number
router.get('/workorder/:number', async (req, res) => {
  console.log('\n========== WORK ORDER LOOKUP ==========');
  console.log(`[WO Lookup] Looking up work order: ${req.params.number}`);
  try {
    const { number } = req.params;
    const obj = sfFields.workOrder.objectName;
    const numField = sfFields.workOrder.numberField;

    // Build SELECT field list, deduplicating and filtering nulls
    const extraFields = Object.values(sfFields.workOrder.displayFields).filter(Boolean);
    const allFields = ['Id', numField, ...extraFields, 'State', 'PostalCode'];
    const uniqueFields = [...new Set(allFields)];

    // SOQL doesn't support dotted fields in SELECT unless using relationship queries
    // We'll fetch the top-level fields and handle dot-notation manually after
    const topLevelFields = uniqueFields.filter((f) => !f.includes('.'));
    // For relationship fields like "Account.Name", we need to keep as-is in SOQL
    const relFields = uniqueFields.filter((f) => f.includes('.'));
    const selectFields = [...topLevelFields, ...relFields].join(', ');

    const safeNumber = number.replace(/'/g, "\\'");
    const query = `SELECT ${selectFields} FROM ${obj} WHERE ${numField} = '${safeNumber}' LIMIT 1`;

    const result = await sfRequest('GET', `/query?q=${encodeURIComponent(query)}`);

    if (!result.records || result.records.length === 0) {
      return res.status(404).json({ error: `Work order "${number}" not found in Salesforce` });
    }

    const record = result.records[0];

    // Build display fields map with friendly labels
    const displayFields = {};
    for (const [label, fieldPath] of Object.entries(sfFields.workOrder.displayFields)) {
      if (!fieldPath) continue;
      const parts = fieldPath.split('.');
      let value = record;
      for (const part of parts) {
        value = value?.[part];
      }
      if (value !== undefined && value !== null && value !== '') {
        displayFields[label] = String(value);
      }
    }

    res.json({
      id: record.Id,
      workOrderNumber: record[numField],
      displayFields,
      state: record.State || '',
      postalCode: record.PostalCode || '',
      rawRecord: record,
    });
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('WO lookup error:', msg);
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// PATCH /api/salesforce/workorder/:id/update
router.patch('/workorder/:id/update', async (req, res) => {
  try {
    const { id } = req.params;
    const { notes } = req.body;
    const obj = sfFields.workOrder.objectName;
    const updateData = {};
    const actions = [];

    // Update fields on the Work Order itself (affectedArea, partsNotes)
    if (Object.keys(updateData).length > 0) {
      await sfRequest('PATCH', `/sobjects/${obj}/${id}`, updateData);
      actions.push(...Object.keys(updateData));
    }

    // Create a child notes record linked to the Work Order
    if (notes && sfFields.workOrderNotes.objectName) {
      const childRecord = {
        [sfFields.workOrderNotes.workOrderField]: id,
        [sfFields.workOrderNotes.contentField]: notes,
      };
      if (sfFields.workOrderNotes.subjectField) {
        childRecord[sfFields.workOrderNotes.subjectField] = 'Field Service Notes';
      }
      console.log(`[Notes] Creating child record on ${sfFields.workOrderNotes.objectName}:`, JSON.stringify(childRecord, null, 2));
      const notesResult = await sfRequest('POST', `/sobjects/${sfFields.workOrderNotes.objectName}`, childRecord);
      console.log(`[Notes] Child record created — Salesforce Id: ${notesResult.id}`);
      actions.push(`${sfFields.workOrderNotes.objectName}(child)`);
    } else if (notes && !sfFields.workOrderNotes.objectName) {
      console.warn('[Notes] workOrderNotes.objectName is not configured — notes not saved. Set it in config/salesforce-fields.js.');
    }

    if (actions.length === 0) {
      return res.json({ success: true, message: 'No mapped fields to update' });
    }

    res.json({ success: true, updatedFields: actions });
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('WO update error:', msg);
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// POST /api/salesforce/timesheet — submit one or more timesheet entries
router.post('/timesheet', async (req, res) => {
  console.log('\n========== TIMESHEET SUBMISSION ==========');
  console.log('[Timesheet] Request body:', JSON.stringify(req.body, null, 2));
  console.log('==========================================\n');

  try {
    const { entries, workOrderId, workOrderNumber } = req.body;
    if (!Array.isArray(entries) || entries.length === 0) {
      console.log('[Timesheet] Rejected: entries is missing or not an array');
      return res.status(400).json({ error: 'entries array is required' });
    }

    const mapping = sfFields.timesheet;
    const results = [];
    const errors = [];

    // Fetch existing timesheet entries for this WO to prevent duplicates
    let existingEntries = [];
    if (workOrderId) {
      try {
        const existQuery = `SELECT ${mapping.startTimeField}, ${mapping.endTimeField} FROM ${mapping.objectName} WHERE ${mapping.workOrderField} = '${workOrderId.replace(/'/g, "\\'")}' LIMIT 200`;
        const existResult = await sfRequest('GET', `/query?q=${encodeURIComponent(existQuery)}`);
        existingEntries = (existResult.records || []).map(r => ({
          start: r[mapping.startTimeField] || '',
          end: r[mapping.endTimeField] || '',
        }));
        console.log(`[Timesheet] Found ${existingEntries.length} existing entries for dedup`);
      } catch (e) {
        console.log('[Timesheet] Could not fetch existing entries for dedup:', e.message);
      }
    }

    for (const entry of entries) {
      try {
        const record = {};

        if (mapping.workOrderField && workOrderId) {
          record[mapping.workOrderField] = workOrderId;
        }

        if (process.env.SALESFORCE_TIMESHEET_ID) {
          record['TimeSheetId'] = process.env.SALESFORCE_TIMESHEET_ID;
        }

        // Auto-detect Pacific timezone offset based on the entry date
        // PDT (Mar second Sun – Nov first Sun): -07:00
        // PST (rest of year): -08:00
        function getPacificOffset(dateStr) {
          if (process.env.TIMEZONE_OFFSET) return process.env.TIMEZONE_OFFSET;
          const d = new Date(dateStr + 'T12:00:00');
          const year = d.getFullYear();
          // Second Sunday of March
          const marStart = new Date(year, 2, 1);
          const marSecondSun = new Date(year, 2, 8 + (7 - marStart.getDay()) % 7);
          // First Sunday of November
          const novStart = new Date(year, 10, 1);
          const novFirstSun = new Date(year, 10, 1 + (7 - novStart.getDay()) % 7);
          if (d >= marSecondSun && d < novFirstSun) return '-07:00'; // PDT
          return '-08:00'; // PST
        }
        const tzOffset = getPacificOffset(entry.date);
        if (mapping.startTimeField) {
          if (mapping.dateIsDateTime) {
            record[mapping.startTimeField] = `${entry.date}T${entry.timeFrom}:00${tzOffset}`;
          } else {
            record[mapping.startTimeField] = entry.timeFrom;
          }
        }
        if (mapping.endTimeField) {
          if (mapping.dateIsDateTime) {
            record[mapping.endTimeField] = `${entry.date}T${entry.timeTo}:00${tzOffset}`;
          } else {
            record[mapping.endTimeField] = entry.timeTo;
          }
        }
        if (mapping.dateField && !mapping.dateIsDateTime) {
          record[mapping.dateField] = entry.date;
        }
        // Send the type value exactly as selected — no mapping transformation
        if (mapping.typeField) {
          record[mapping.typeField] = entry.type;
        }
        if (mapping.notesField && entry.notes) {
          record[mapping.notesField] = entry.notes;
        }
        if (mapping.subjectField) {
          record[mapping.subjectField] = `${entry.type} — ${workOrderNumber || 'Field Service'}`;
        }

        const startVal = record[mapping.startTimeField] || '';
        const endVal = record[mapping.endTimeField] || '';

        console.log(`\n[Timesheet] Submitting entry ${entry.id}`);
        console.log(`[Timesheet] Object: ${mapping.objectName}`);
        console.log(`[Timesheet] StartTime raw value: ${startVal}`);
        console.log(`[Timesheet] EndTime raw value:   ${endVal}`);

        // Server-side dedup: check if this entry already exists in SF
        const isDuplicate = existingEntries.some(ex => {
          // Compare by parsing both to comparable strings (strip seconds/ms differences)
          const exStart = ex.start ? ex.start.substring(0, 16) : '';
          const exEnd = ex.end ? ex.end.substring(0, 16) : '';
          const newStart = startVal ? startVal.substring(0, 16) : '';
          const newEnd = endVal ? endVal.substring(0, 16) : '';
          return exStart === newStart && exEnd === newEnd;
        });

        if (isDuplicate) {
          console.log(`[Timesheet] SKIPPED entry ${entry.id} — duplicate already exists in Salesforce`);
          results.push({ entryId: entry.id, skipped: true, reason: 'Duplicate — already in Salesforce' });
          continue;
        }

        console.log('[Timesheet] Full payload:', JSON.stringify(record, null, 2));

        const sfResult = await sfRequest('POST', `/sobjects/${mapping.objectName}`, record);
        console.log(`[Timesheet] Success — Salesforce Id: ${sfResult.id}`);
        results.push({ entryId: entry.id, sfId: sfResult.id, success: true });
      } catch (entryErr) {
        const msg = entryErr.response?.data?.[0]?.message || entryErr.message;
        console.error(`[Timesheet] FAILED entry ${entry.id}:`, msg);
        if (entryErr.response?.data) {
          console.error('[Timesheet] Salesforce error detail:', JSON.stringify(entryErr.response.data, null, 2));
        }
        errors.push({ entryId: entry.id, error: msg });
      }
    }

    res.json({ results, errors, success: errors.length === 0 });
  } catch (err) {
    console.error('Timesheet submit error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/salesforce/schema/object/:objectName — fetch fields for any object
router.get('/schema/object/:objectName', async (req, res) => {
  try {
    const result = await sfRequest('GET', `/sobjects/${req.params.objectName}/describe`);
    res.json({
      fields: result.fields?.map((f) => ({
        name: f.name,
        label: f.label,
        type: f.type,
        picklistValues: f.picklistValues?.length ? f.picklistValues.map((p) => p.value) : undefined,
      })),
    });
  } catch (err) {
    res.status(err.response?.status || 500).json({ error: err.response?.data?.[0]?.message || err.message });
  }
});

// GET /api/salesforce/schema — fetch field metadata for first-run config help
router.get('/schema', async (req, res) => {
  try {
    const [woResult, tsResult] = await Promise.allSettled([
      sfRequest('GET', `/sobjects/${sfFields.workOrder.objectName}/describe`),
      sfRequest('GET', `/sobjects/${sfFields.timesheet.objectName}/describe`),
    ]);

    const schema = {};
    if (woResult.status === 'fulfilled') {
      schema.workOrder = woResult.value.fields?.map((f) => ({
        name: f.name,
        label: f.label,
        type: f.type,
        picklistValues: f.picklistValues?.length ? f.picklistValues.map((p) => p.value) : undefined,
      }));
      schema.workOrderChildRelationships = woResult.value.childRelationships?.map((r) => ({
        childSObject: r.childSObject,
        field: r.field,
        relationshipName: r.relationshipName,
      }));
    } else {
      schema.workOrderError = woResult.reason?.message;
    }

    if (tsResult.status === 'fulfilled') {
      schema.timesheet = tsResult.value.fields?.map((f) => ({
        name: f.name,
        label: f.label,
        type: f.type,
      }));
    } else {
      schema.timesheetError = tsResult.reason?.message;
    }

    res.json(schema);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/salesforce/workorder/:id/timesheet — fetch existing timesheet entries for a WO
router.get('/workorder/:id/timesheet', async (req, res) => {
  try {
    const { id } = req.params;
    const tsObj = sfFields.timesheet.objectName;
    const woField = sfFields.timesheet.workOrderField;
    const startField = sfFields.timesheet.startTimeField;
    const endField = sfFields.timesheet.endTimeField;
    const typeField = sfFields.timesheet.typeField;

    // Ensure auth so getUserId() is populated
    await getAuth();
    const currentUserId = getUserId();
    const myTimeSheetId = process.env.SALESFORCE_TIMESHEET_ID || null;

    const safeId = id.replace(/'/g, "\\'");
    const baseSelect = `Id, ${startField}, ${endField}, ${typeField}, CreatedDate`;
    const ownerSelect = `${baseSelect}, OwnerId, CreatedById, TimeSheetId`;

    // Try the rich query first (with owner fields). If any of those fields aren't
    // queryable on this org's TimeSheetEntry, fall back to the base query so the
    // tab still shows entries — every entry will be flagged as `mine: true`.
    let result;
    let ownerFieldsAvailable = true;
    try {
      const richQuery = `SELECT ${ownerSelect} FROM ${tsObj} WHERE ${woField} = '${safeId}' ORDER BY ${startField} ASC`;
      console.log('[SF Timesheet Fetch] Query:', richQuery);
      result = await sfRequest('GET', `/query?q=${encodeURIComponent(richQuery)}`);
    } catch (richErr) {
      ownerFieldsAvailable = false;
      console.warn('[SF Timesheet Fetch] Rich query failed, falling back without owner fields:', richErr.response?.data?.[0]?.message || richErr.message);
      const fallbackQuery = `SELECT ${baseSelect} FROM ${tsObj} WHERE ${woField} = '${safeId}' ORDER BY ${startField} ASC`;
      result = await sfRequest('GET', `/query?q=${encodeURIComponent(fallbackQuery)}`);
    }

    const entries = (result.records || []).map(r => {
      const ownerId = r.OwnerId || '';
      const createdById = r.CreatedById || '';
      const timeSheetId = r.TimeSheetId || '';
      // If we couldn't read owner fields, treat every entry as mine to preserve the
      // previous behavior. Otherwise mark mine = current user owns/created OR
      // entry is on the user's TimeSheet record.
      const mine = !ownerFieldsAvailable || Boolean(
        (currentUserId && (ownerId === currentUserId || createdById === currentUserId)) ||
        (myTimeSheetId && timeSheetId === myTimeSheetId)
      );
      return {
        sfId: r.Id,
        startTime: r[startField] || '',
        endTime: r[endField] || '',
        type: r[typeField] || '',
        ownerId,
        createdById,
        timeSheetId,
        mine,
        createdDate: r.CreatedDate || '',
        source: 'salesforce',
      };
    });

    const mineCount = entries.filter((e) => e.mine).length;
    console.log(`[SF Timesheet Fetch] Found ${entries.length} entries for WO ${id} (${mineCount} mine, ${entries.length - mineCount} other users, ownerFieldsAvailable=${ownerFieldsAvailable})`);
    res.json({ entries, currentUserId, ownerFieldsAvailable });
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('[SF Timesheet Fetch] Error:', msg);
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// GET /api/salesforce/timesheet/range?from=YYYY-MM-DD&to=YYYY-MM-DD
// Fetch TimeSheetEntry records in a date range (across all work orders) for the summary tab
router.get('/timesheet/range', async (req, res) => {
  try {
    const { from, to } = req.query;
    if (!from || !to) {
      return res.status(400).json({ error: 'from and to query params are required (YYYY-MM-DD)' });
    }

    const tsObj = sfFields.timesheet.objectName;
    const startField = sfFields.timesheet.startTimeField;
    const endField = sfFields.timesheet.endTimeField;
    const typeField = sfFields.timesheet.typeField;
    const woField = sfFields.timesheet.workOrderField;
    const tsId = process.env.SALESFORCE_TIMESHEET_ID;

    // Buffer one day each side (PDT/PST offsets shift day boundaries in UTC)
    const fromDT = `${from}T00:00:00Z`;
    const toDT = `${to}T23:59:59Z`;

    const whereParts = [`${startField} >= ${fromDT}`, `${startField} <= ${toDT}`];
    if (tsId) whereParts.push(`TimeSheetId = '${tsId.replace(/'/g, "\\'")}'`);
    const whereStr = whereParts.join(' AND ');

    const query = `SELECT Id, ${startField}, ${endField}, ${typeField}, ${woField}, WorkOrder.${sfFields.workOrder.numberField} ` +
      `FROM ${tsObj} WHERE ${whereStr} ORDER BY ${startField} ASC LIMIT 500`;

    console.log('[SF Timesheet Range] Query:', query);
    const result = await sfRequest('GET', `/query?q=${encodeURIComponent(query)}`);
    const entries = (result.records || []).map((r) => ({
      sfId: r.Id,
      startTime: r[startField] || '',
      endTime: r[endField] || '',
      type: r[typeField] || '',
      workOrderId: r[woField] || '',
      workOrderNumber: r.WorkOrder?.[sfFields.workOrder.numberField] || '',
      source: 'salesforce',
    }));

    console.log(`[SF Timesheet Range] Found ${entries.length} entries in ${from}..${to}`);
    res.json({ entries });
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('[SF Timesheet Range] Error:', msg);
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// GET /api/salesforce/workorder/:id/notes — fetch existing notes for a WO
router.get('/workorder/:id/notes', async (req, res) => {
  try {
    const { id } = req.params;
    const notesObj = sfFields.workOrderNotes.objectName;
    const woField = sfFields.workOrderNotes.workOrderField;
    const contentField = sfFields.workOrderNotes.contentField;

    if (!notesObj) {
      return res.json({ notes: [] });
    }

    const query = `SELECT Id, ${contentField}, CreatedDate, CreatedById ` +
      `FROM ${notesObj} WHERE ${woField} = '${id.replace(/'/g, "\\'")}' ORDER BY CreatedDate ASC`;

    console.log('[SF Notes Fetch] Query:', query);
    const result = await sfRequest('GET', `/query?q=${encodeURIComponent(query)}`);
    const notes = (result.records || []).map(r => ({
      sfId: r.Id,
      content: r[contentField] || '',
      createdDate: r.CreatedDate || '',
      createdById: r.CreatedById || '',
      source: 'salesforce',
    }));

    console.log(`[SF Notes Fetch] Found ${notes.length} notes for WO ${id}`);
    res.json({ notes });
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('[SF Notes Fetch] Error:', msg);
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

module.exports = router;
