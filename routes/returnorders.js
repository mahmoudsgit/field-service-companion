const express = require('express');
const axios = require('axios');
const router = express.Router();
const { getAuth, sfRequest, getUserId } = require('./sf-helpers');

// Log every request hitting this router
router.use((req, res, next) => {
  console.log(`[RMA Router] ${req.method} /api/return-orders${req.path}`);
  next();
});

// GET /api/return-orders/schema — describe the ReturnOrder object to discover field names
router.get('/schema', async (req, res) => {
  console.log('RETURN ORDERS ROUTE HIT — /schema');
  console.log('\n========== RMA SCHEMA ==========');
  try {
    const result = await sfRequest('GET', '/sobjects/ReturnOrder/describe');
    const fields = result.fields?.map((f) => ({
      name: f.name,
      label: f.label,
      type: f.type,
      updateable: f.updateable,
      picklistValues: f.picklistValues?.length ? f.picklistValues.map((p) => p.value) : undefined,
    }));
    console.log(`[RMA] ReturnOrder has ${fields.length} fields`);
    fields.forEach((f) =>
      console.log(`  ${f.name.padEnd(45)} | ${f.type.padEnd(12)} | ${f.label}`)
    );
    console.log('=================================\n');
    res.json({ fields });
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('[RMA] Schema describe error:', msg);
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// GET /api/return-orders/list — fetch ReturnOrder records for the current user
router.get('/list', async (req, res) => {
  console.log('RETURN ORDERS ROUTE HIT — /list');
  console.log('\n========== RMA LIST ==========');
  try {
    // Ensure auth is fresh so getUserId() is populated
    await getAuth();
    const userId = getUserId();
    console.log('[RMA] User ID for filter:', userId);

    // Build WHERE clause — filter by OwnerId if available
    let whereClause = '';
    if (userId) {
      whereClause = `WHERE OwnerId = '${userId}' `;
    }

    const query = `SELECT Id, ReturnOrderNumber, Status, Description, AccountId, Account.Name, ` +
      `Work_Order__c, Work_Order__r.WorkOrderNumber, RMA__c, Return_Type__c, Return_Package_Tracking__c, CreatedDate ` +
      `FROM ReturnOrder ${whereClause}ORDER BY CreatedDate DESC LIMIT 100`;

    console.log('[RMA] Query:', query);
    const result = await sfRequest('GET', `/query?q=${encodeURIComponent(query)}`);
    console.log('[RMA] Got', result.records?.length || 0, 'records');
    if (result.records?.length > 0) {
      const r0 = result.records[0];
      console.log('[RMA] First record raw fields — RMA__c:', r0.RMA__c, '| Work_Order__c:', r0.Work_Order__c, '| Work_Order__r:', JSON.stringify(r0.Work_Order__r), '| Return_Type__c:', r0.Return_Type__c, '| Return_Package_Tracking__c:', r0.Return_Package_Tracking__c);
    }

    const returnOrders = (result.records || []).map((r) => ({
      id: r.Id,
      returnOrderNumber: r.ReturnOrderNumber || '',
      status: r.Status || '',
      description: r.Description || '',
      accountId: r.AccountId || '',
      accountName: r.Account?.Name || '',
      workOrderId: r.Work_Order__c || '',
      workOrderNumber: r.Work_Order__r?.WorkOrderNumber || '',
      rmaNumber: r.RMA__c || '',
      returnType: r.Return_Type__c || '',
      trackingNumber: r.Return_Package_Tracking__c || '',
      createdDate: r.CreatedDate || '',
    }));

    console.log('[RMA] Returning', returnOrders.length, 'return orders');
    console.log('==============================\n');
    res.json({ returnOrders });
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('[RMA] List query error:', msg);
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// GET /api/return-orders/:id — get a single ReturnOrder by Id
router.get('/:id', async (req, res) => {
  console.log('RETURN ORDERS ROUTE HIT — /:id');
  console.log('\n========== RMA DETAIL ==========');
  console.log(`[RMA] Fetching ReturnOrder: ${req.params.id}`);
  try {
    const { id } = req.params;

    const query = `SELECT Id, ReturnOrderNumber, Status, Description, AccountId, Account.Name, ` +
      `Work_Order__c, Work_Order__r.WorkOrderNumber, RMA__c, Return_Type__c, Return_Package_Tracking__c, CreatedDate, LastModifiedDate, OwnerId ` +
      `FROM ReturnOrder WHERE Id = '${id.replace(/'/g, "\\'")}' LIMIT 1`;
    console.log('[RMA] Query:', query);
    const result = await sfRequest('GET', `/query?q=${encodeURIComponent(query)}`);

    if (!result.records || result.records.length === 0) {
      console.log('[RMA] Not found');
      return res.status(404).json({ error: `ReturnOrder "${id}" not found in Salesforce` });
    }

    const r = result.records[0];
    const returnOrder = {
      id: r.Id,
      returnOrderNumber: r.ReturnOrderNumber,
      status: r.Status || '',
      description: r.Description || '',
      accountId: r.AccountId || '',
      accountName: r.Account?.Name || '',
      workOrderId: r.Work_Order__c || '',
      workOrderNumber: r.Work_Order__r?.WorkOrderNumber || '',
      rmaNumber: r.RMA__c || '',
      returnType: r.Return_Type__c || '',
      trackingNumber: r.Return_Package_Tracking__c || '',
      createdDate: r.CreatedDate || '',
      lastModifiedDate: r.LastModifiedDate || '',
      ownerId: r.OwnerId || '',
    };

    console.log(`[RMA] Found: ${returnOrder.returnOrderNumber} — ${returnOrder.status}`);
    console.log('================================\n');
    res.json(returnOrder);
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('[RMA] Detail fetch error:', msg);
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// PATCH /api/return-orders/:id — update fields on a ReturnOrder
router.patch('/:id', async (req, res) => {
  console.log('RETURN ORDERS ROUTE HIT — PATCH /:id');
  console.log('\n========== RMA UPDATE ==========');
  console.log(`[RMA] Updating ReturnOrder: ${req.params.id}`);
  try {
    const { id } = req.params;
    const { fields } = req.body;

    if (!fields || typeof fields !== 'object' || Object.keys(fields).length === 0) {
      return res.status(400).json({ error: 'fields object is required and must not be empty' });
    }

    console.log('[RMA] Fields to update:', JSON.stringify(fields, null, 2));
    await sfRequest('PATCH', `/sobjects/ReturnOrder/${id}`, fields);
    console.log('[RMA] Update successful');
    console.log('================================\n');
    res.json({ success: true, updatedFields: Object.keys(fields) });
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('[RMA] Update error:', msg);
    if (err.response?.data) {
      console.error('[RMA] Salesforce error detail:', JSON.stringify(err.response.data, null, 2));
    }
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// POST /api/return-orders/:id/photos — upload a photo and link to the ReturnOrder
router.post('/:id/photos', async (req, res) => {
  console.log('RETURN ORDERS ROUTE HIT — POST /:id/photos');
  console.log('\n========== RMA PHOTO UPLOAD ==========');
  console.log(`[RMA] Uploading photo for ReturnOrder: ${req.params.id}`);
  try {
    const { id } = req.params;
    const { base64, mediaType, fileName } = req.body;

    if (!base64) {
      return res.status(400).json({ error: 'base64 image data is required' });
    }

    const resolvedFileName = fileName || `RMA_Photo_${Date.now()}.${(mediaType || 'image/jpeg').split('/')[1] || 'jpg'}`;

    // Step 1: Create ContentVersion with the image data
    console.log(`[RMA] Step 1 — Creating ContentVersion: ${resolvedFileName}`);
    const contentVersion = await sfRequest('POST', '/sobjects/ContentVersion', {
      Title: resolvedFileName,
      PathOnClient: resolvedFileName,
      VersionData: base64,
    });
    console.log(`[RMA] ContentVersion created — Id: ${contentVersion.id}`);

    // Step 2: Query the ContentVersion to get the ContentDocumentId
    console.log('[RMA] Step 2 — Querying ContentVersion for ContentDocumentId');
    const cvQuery = `SELECT ContentDocumentId FROM ContentVersion WHERE Id = '${contentVersion.id}' LIMIT 1`;
    const cvResult = await sfRequest('GET', `/query?q=${encodeURIComponent(cvQuery)}`);

    if (!cvResult.records || cvResult.records.length === 0) {
      throw new Error('ContentVersion was created but could not be queried back');
    }

    const contentDocumentId = cvResult.records[0].ContentDocumentId;
    console.log(`[RMA] ContentDocumentId: ${contentDocumentId}`);

    // Step 3: Create ContentDocumentLink to associate the file with the ReturnOrder
    console.log('[RMA] Step 3 — Creating ContentDocumentLink');
    const link = await sfRequest('POST', '/sobjects/ContentDocumentLink', {
      ContentDocumentId: contentDocumentId,
      LinkedEntityId: id,
      ShareType: 'V',
      Visibility: 'AllUsers',
    });
    console.log(`[RMA] ContentDocumentLink created — Id: ${link.id}`);
    console.log('=======================================\n');

    res.json({
      success: true,
      contentVersionId: contentVersion.id,
      contentDocumentId,
      contentDocumentLinkId: link.id,
    });
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('[RMA] Photo upload error:', msg);
    if (err.response?.data) {
      console.error('[RMA] Salesforce error detail:', JSON.stringify(err.response.data, null, 2));
    }
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// GET /api/return-orders/:id/photos — get photos attached to a ReturnOrder
router.get('/:id/photos', async (req, res) => {
  console.log('RETURN ORDERS ROUTE HIT — GET /:id/photos');
  console.log('\n========== RMA PHOTOS LIST ==========');
  console.log(`[RMA] Fetching photos for ReturnOrder: ${req.params.id}`);
  try {
    const { id } = req.params;
    const auth = await getAuth();

    // Step 1: Query ContentDocumentLink to find all files linked to this ReturnOrder
    const linkQuery = `SELECT ContentDocumentId FROM ContentDocumentLink WHERE LinkedEntityId = '${id.replace(/'/g, "\\'")}'`;
    console.log('[RMA] Step 1 — Querying ContentDocumentLinks');
    const linkResult = await sfRequest('GET', `/query?q=${encodeURIComponent(linkQuery)}`);

    const docIds = (linkResult.records || []).map((r) => r.ContentDocumentId);
    console.log(`[RMA] Found ${docIds.length} linked documents`);

    if (docIds.length === 0) {
      console.log('=====================================\n');
      return res.json({ photos: [] });
    }

    // Step 2: Query ContentVersion for each document to get details
    const idList = docIds.map((d) => `'${d}'`).join(',');
    const cvQuery = `SELECT Id, Title, ContentDocumentId, FileType, ContentSize, VersionDataUrl, CreatedDate ` +
      `FROM ContentVersion WHERE ContentDocumentId IN (${idList}) AND IsLatest = true`;
    console.log('[RMA] Step 2 — Querying ContentVersions');
    const cvResult = await sfRequest('GET', `/query?q=${encodeURIComponent(cvQuery)}`);

    const photos = (cvResult.records || []).map((cv) => ({
      id: cv.Id,
      title: cv.Title,
      contentDocumentId: cv.ContentDocumentId,
      fileType: cv.FileType || '',
      contentSize: cv.ContentSize || 0,
      createdDate: cv.CreatedDate || '',
      versionDataUrl: cv.VersionDataUrl || `/sobjects/ContentVersion/${cv.Id}/VersionData`,
      downloadUrl: `${auth.instanceUrl}/services/data/v59.0/sobjects/ContentVersion/${cv.Id}/VersionData`,
    }));

    console.log(`[RMA] Returning ${photos.length} photos`);
    console.log('=====================================\n');
    res.json({ photos });
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('[RMA] Photos list error:', msg);
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// GET /api/return-orders/:id/photos/:contentVersionId/data — proxy photo binary data
router.get('/:id/photos/:contentVersionId/data', async (req, res) => {
  console.log('RETURN ORDERS ROUTE HIT — GET /:id/photos/:cvId/data');
  try {
    const { contentVersionId } = req.params;
    const auth = await getAuth();
    const url = `${auth.instanceUrl}/services/data/v59.0/sobjects/ContentVersion/${contentVersionId}/VersionData`;

    console.log(`[RMA] Proxying photo data for ContentVersion: ${contentVersionId}`);
    const response = await axios.get(url, {
      headers: { Authorization: `Bearer ${auth.token}` },
      responseType: 'arraybuffer',
    });

    const contentType = response.headers['content-type'] || 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(Buffer.from(response.data));
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('[RMA] Photo proxy error:', msg);
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

// GET /api/return-orders/:id/form-data — gather all Salesforce data needed for RMA + Decon forms
router.get('/:id/form-data', async (req, res) => {
  console.log('\n========== RMA FORM DATA ==========');
  try {
    const { id } = req.params;

    // 1. Get Return Order with Work Order relationship
    const roQuery = `SELECT Id, ReturnOrderNumber, RMA__c, Return_Type__c, Description, ` +
      `Account.Name, Work_Order__c, Work_Order__r.WorkOrderNumber, CreatedDate ` +
      `FROM ReturnOrder WHERE Id = '${id.replace(/'/g, "\\'")}' LIMIT 1`;
    const roResult = await sfRequest('GET', `/query?q=${encodeURIComponent(roQuery)}`);
    if (!roResult.records || roResult.records.length === 0) {
      return res.status(404).json({ error: 'Return Order not found' });
    }
    const ro = roResult.records[0];
    console.log('[FormData] Return Order:', ro.ReturnOrderNumber, '| RMA:', ro.RMA__c);

    // 2. Get Return Order Line Items (part #, serial, failure observed)
    const roliQuery = `SELECT Id, Product2Id, Product2.Name, Product2.ProductCode, ` +
      `R_Product_Code__c, Seriel__c, Failure_Observed__c, ReasonForReturn, Description ` +
      `FROM ReturnOrderLineItem WHERE ReturnOrderId = '${id.replace(/'/g, "\\'")}' LIMIT 10`;
    console.log('[FormData] Querying line items...');
    const roliResult = await sfRequest('GET', `/query?q=${encodeURIComponent(roliQuery)}`);
    const lineItems = (roliResult.records || []).map(li => ({
      productName: li.Product2?.Name || '',
      productCode: li.Product2?.ProductCode || li.R_Product_Code__c || '',
      partSerial: li.Seriel__c || '',
      failureObserved: li.Failure_Observed__c || '',
      reasonForReturn: li.ReasonForReturn || '',
      description: li.Description || '',
    }));
    console.log('[FormData] Line items:', lineItems.length);

    // 3. Get Work Order details (case, contact, asset serial, complaint)
    let workOrder = {};
    if (ro.Work_Order__c) {
      const woQuery = `SELECT Id, WorkOrderNumber, CaseId, Case.CaseNumber, ` +
        `ContactId, Contact.Name, Contact.Email, ` +
        `Asset_Serial__c, Complaint__c, Account.Name ` +
        `FROM WorkOrder WHERE Id = '${ro.Work_Order__c.replace(/'/g, "\\'")}' LIMIT 1`;
      console.log('[FormData] Querying Work Order...');
      const woResult = await sfRequest('GET', `/query?q=${encodeURIComponent(woQuery)}`);
      if (woResult.records && woResult.records.length > 0) {
        const wo = woResult.records[0];
        workOrder = {
          id: wo.Id,
          number: wo.WorkOrderNumber || '',
          caseId: wo.CaseId || '',
          caseNumber: wo.Case?.CaseNumber || '',
          contactName: wo.Contact?.Name || '',
          contactEmail: wo.Contact?.Email || '',
          assetSerial: wo.Asset_Serial__c || '',
          complaint: wo.Complaint__c || '',
          accountName: wo.Account?.Name || '',
        };
        console.log('[FormData] WO:', workOrder.number, '| Case:', workOrder.caseNumber, '| Asset:', workOrder.assetSerial);
      }

      // 4. Get a service date from TimeSheetEntry
      const tsQuery = `SELECT StartTime FROM TimeSheetEntry ` +
        `WHERE WorkOrderId = '${ro.Work_Order__c.replace(/'/g, "\\'")}' ` +
        `ORDER BY StartTime DESC LIMIT 1`;
      console.log('[FormData] Querying timesheet entries...');
      try {
        const tsResult = await sfRequest('GET', `/query?q=${encodeURIComponent(tsQuery)}`);
        if (tsResult.records && tsResult.records.length > 0) {
          workOrder.serviceDate = tsResult.records[0].StartTime?.split('T')[0] || '';
          console.log('[FormData] Service date:', workOrder.serviceDate);
        }
      } catch (tsErr) {
        console.log('[FormData] Could not fetch timesheet:', tsErr.message);
      }
    }

    const formData = {
      returnOrder: {
        id: ro.Id,
        number: ro.ReturnOrderNumber || '',
        rmaNumber: ro.RMA__c || '',
        returnType: ro.Return_Type__c || '',
        description: ro.Description || '',
        accountName: ro.Account?.Name || '',
        workOrderNumber: ro.Work_Order__r?.WorkOrderNumber || '',
      },
      lineItems,
      workOrder,
    };

    console.log('[FormData] Complete');
    console.log('===================================\n');
    res.json(formData);
  } catch (err) {
    const msg = err.response?.data?.[0]?.message || err.message;
    console.error('[FormData] Error:', msg);
    res.status(err.response?.status || 500).json({ error: msg });
  }
});

module.exports = router;
